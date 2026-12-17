"""OpenAI 兼容流式网关（GLM / DeepSeek / Qwen / OpenAI 通用）。

模块自带的可复用防腐层实现；宿主也可注入自己的 LLMGateway。
"""
from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import httpx
from app.ai.adapters.llm.base import iter_sse_objects, map_http_error, parse_stream_chunk
from app.ai.domain.ports import LLMErrorEvent, LLMEvent


class OpenAICompatGateway:
    """POST {endpoint}/chat/completions，stream=true。"""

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
        url = settings.endpoint.rstrip("/") + "/chat/completions"
        payload: dict[str, Any] = {
            "model": settings.model,
            "messages": messages,
            "stream": True,
            "stream_options": {"include_usage": True},
            "max_tokens": int(preset.get("max_tokens", settings.max_tokens)),
            "temperature": float(preset.get("temperature", settings.temperature)),
        }
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        headers = {"Authorization": f"Bearer {settings.api_key}", "Content-Type": "application/json"}

        timeout = httpx.Timeout(float(preset.get("timeout_sec", settings.timeout_sec)), read=float(preset.get("timeout_sec", settings.timeout_sec)) * 2)
        last_err: LLMErrorEvent | None = None
        for attempt in range(2):  # 最多 1 次重试（research R-3：4xx 不重试）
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
                        async for obj in iter_sse_objects(resp.aiter_lines()):
                            async for ev in parse_stream_chunk(obj):
                                yield ev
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
