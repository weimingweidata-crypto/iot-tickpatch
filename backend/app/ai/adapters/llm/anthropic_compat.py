"""Anthropic Messages API 流式网关（Claude 系列原生协议适配）。

将内部 OpenAI 风格的 messages / tools 转换为 Anthropic `/v1/messages` 协议，
并把 Anthropic SSE 事件流翻译为统一的 `LLMEvent` 序列。
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
from app.ai.adapters.llm.base import map_http_error
from app.ai.domain.ports import (
    LLMContentDelta,
    LLMErrorEvent,
    LLMEvent,
    LLMFinish,
    LLMToolCallDelta,
    LLMUsage,
)

ANTHROPIC_VERSION = "2023-06-01"


def _convert_messages(messages: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    """将 OpenAI 风格 messages 转换为 Anthropic (system_prompt, messages)。"""
    system_parts: list[str] = []
    out: list[dict[str, Any]] = []

    def _append(role: str, blocks: list[dict[str, Any]]) -> None:
        if not blocks:
            return
        if out and out[-1]["role"] == role:
            out[-1]["content"].extend(blocks)
        else:
            out.append({"role": role, "content": blocks})

    for msg in messages:
        role = msg.get("role", "")
        content = msg.get("content")
        if role == "system":
            if content:
                system_parts.append(str(content))
        elif role == "user":
            _append("user", [{"type": "text", "text": str(content or "")}])
        elif role == "assistant":
            blocks: list[dict[str, Any]] = []
            if content:
                blocks.append({"type": "text", "text": str(content)})
            for tc in msg.get("tool_calls") or []:
                fn = tc.get("function") or {}
                raw_args = fn.get("arguments") or "{}"
                try:
                    parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                except json.JSONDecodeError:
                    parsed_args = {}
                blocks.append(
                    {
                        "type": "tool_use",
                        "id": tc.get("id") or "",
                        "name": fn.get("name") or "",
                        "input": parsed_args if isinstance(parsed_args, dict) else {},
                    }
                )
            _append("assistant", blocks)
        elif role == "tool":
            _append(
                "user",
                [
                    {
                        "type": "tool_result",
                        "tool_use_id": msg.get("tool_call_id") or "",
                        "content": str(content or ""),
                    }
                ],
            )
    return "\n\n".join(system_parts), out


def _convert_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """将 OpenAI tools schema 转换为 Anthropic tools schema。"""
    result: list[dict[str, Any]] = []
    for t in tools:
        fn = t.get("function") or {}
        if not fn.get("name"):
            continue
        result.append(
            {
                "name": fn["name"],
                "description": fn.get("description") or "",
                "input_schema": fn.get("parameters") or {"type": "object", "properties": {}},
            }
        )
    return result


async def _iter_anthropic_sse(line_iter: AsyncIterator[str]) -> AsyncIterator[tuple[str, dict[str, Any]]]:
    """解析 Anthropic SSE（event: xxx + data: {...}）。"""
    event_name = ""
    async for raw in line_iter:
        line = raw.rstrip("\r\n")
        if line.startswith("event:"):
            event_name = line[6:].strip()
        elif line.startswith("data:"):
            data_str = line[5:].strip()
            if not data_str:
                continue
            try:
                obj = json.loads(data_str)
            except json.JSONDecodeError:
                continue
            yield event_name or str(obj.get("type") or ""), obj


class AnthropicCompatGateway:
    """POST {endpoint}/messages，stream=true。"""

    def __init__(self, settings_provider: Any) -> None:
        self._settings_provider = settings_provider

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        preset: dict[str, Any],
    ) -> AsyncIterator[LLMEvent]:
        settings = await self._settings_provider.load()
        if not settings.enabled or not (settings.endpoint and settings.model):
            yield LLMErrorEvent(code="AI_NOT_ENABLED", message="AI 未启用或配置不完整", retryable=False)
            return

        base = settings.endpoint.rstrip("/")
        url = base if base.endswith("/messages") else f"{base}/messages"

        system_prompt, anthropic_msgs = _convert_messages(messages)
        payload: dict[str, Any] = {
            "model": settings.model,
            "messages": anthropic_msgs,
            "max_tokens": int(preset.get("max_tokens", settings.max_tokens)),
            "temperature": float(preset.get("temperature", settings.temperature)),
            "stream": True,
        }
        if system_prompt:
            payload["system"] = system_prompt
        converted_tools = _convert_tools(tools)
        if converted_tools:
            payload["tools"] = converted_tools

        headers = {
            "x-api-key": settings.api_key,
            "anthropic-version": ANTHROPIC_VERSION,
            "content-type": "application/json",
        }

        timeout_sec = float(preset.get("timeout_sec", settings.timeout_sec))
        timeout = httpx.Timeout(timeout_sec, read=timeout_sec * 2)
        last_err: LLMErrorEvent | None = None

        for attempt in range(2):
            try:
                async with httpx.AsyncClient(timeout=timeout) as client:
                    async with client.stream("POST", url, json=payload, headers=headers) as resp:
                        if resp.status_code != 200:
                            body = (await resp.aread()).decode("utf-8", errors="replace")
                            last_err = map_http_error(resp.status_code, body)
                            if last_err.retryable and attempt == 0:
                                await asyncio.sleep(0.5)
                                continue
                            yield last_err
                            return

                        tokens_in = 0
                        tokens_out = 0
                        tool_idx_map: dict[int, int] = {}
                        next_tool_idx = 0
                        stop_reason = "stop"

                        async for ev_type, obj in _iter_anthropic_sse(resp.aiter_lines()):
                            if ev_type == "error":
                                err_info = obj.get("error") or {}
                                yield LLMErrorEvent(
                                    code="AI_PROVIDER_ERROR",
                                    message=str(err_info.get("message") or obj),
                                    retryable=False,
                                )
                                return
                            elif ev_type == "message_start":
                                usage = (obj.get("message") or {}).get("usage") or {}
                                tokens_in += int(usage.get("input_tokens") or 0)
                            elif ev_type == "content_block_start":
                                block = obj.get("content_block") or {}
                                if block.get("type") == "tool_use":
                                    block_idx = int(obj.get("index") or 0)
                                    t_idx = next_tool_idx
                                    next_tool_idx += 1
                                    tool_idx_map[block_idx] = t_idx
                                    yield LLMToolCallDelta(
                                        index=t_idx,
                                        id=str(block.get("id") or ""),
                                        name=str(block.get("name") or ""),
                                        arguments_fragment="",
                                    )
                            elif ev_type == "content_block_delta":
                                delta = obj.get("delta") or {}
                                d_type = delta.get("type")
                                if d_type == "text_delta" and delta.get("text"):
                                    yield LLMContentDelta(text=str(delta["text"]))
                                elif d_type == "input_json_delta" and delta.get("partial_json"):
                                    block_idx = int(obj.get("index") or 0)
                                    t_idx = tool_idx_map.get(block_idx, 0)
                                    yield LLMToolCallDelta(
                                        index=t_idx,
                                        arguments_fragment=str(delta["partial_json"]),
                                    )
                            elif ev_type == "message_delta":
                                delta = obj.get("delta") or {}
                                sr = delta.get("stop_reason")
                                if sr == "tool_use":
                                    stop_reason = "tool_calls"
                                elif sr:
                                    stop_reason = str(sr)
                                usage = obj.get("usage") or {}
                                tokens_out += int(usage.get("output_tokens") or 0)
                            elif ev_type == "message_stop":
                                if tokens_in or tokens_out:
                                    yield LLMUsage(tokens_in=tokens_in, tokens_out=tokens_out)
                                yield LLMFinish(finish_reason=stop_reason)
                                return
                        return
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last_err = LLMErrorEvent(code="AI_TIMEOUT", message=f"模型连接失败: {exc}", retryable=True)
                if attempt == 0:
                    await asyncio.sleep(0.5)
                    continue
                yield last_err
                return

        if last_err:
            yield last_err
