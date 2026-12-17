"""OpenAI 兼容流式网关的公共底座：SSE 解析、错误映射、重试。

httpx 依赖仅存在于本目录（adapters），domain/application 不感知。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from app.ai.domain.ports import LLMErrorEvent, LLMFinish, LLMUsage


class ProviderHTTPError(Exception):
    def __init__(self, status: int, body: str) -> None:
        self.status = status
        self.body = body
        super().__init__(f"provider HTTP {status}: {body[:200]}")


def map_http_error(status: int, body: str) -> LLMErrorEvent:
    """错误码映射：保留模型返回的完整原始错误信息，直接透传到前端页面。"""
    raw = (body or "").strip()
    raw_msg = f"HTTP {status}: {raw}" if raw else f"HTTP {status}"
    if status == 401:
        return LLMErrorEvent(code="AI_AUTH_FAILED", message=raw_msg, retryable=False)
    if status == 403:
        return LLMErrorEvent(code="AI_AUTH_FAILED", message=raw_msg, retryable=False)
    if status == 429:
        no_quota = any(k in raw for k in ("余额", "资源包", "充值", "quota", "insufficient", "1113"))
        return LLMErrorEvent(code="AI_RATE_LIMITED", message=raw_msg, retryable=not no_quota)
    if 500 <= status < 600:
        return LLMErrorEvent(code="AI_PROVIDER_ERROR", message=raw_msg, retryable=True)
    return LLMErrorEvent(code="AI_PROVIDER_ERROR", message=raw_msg, retryable=False)


async def iter_sse_objects(line_iter: AsyncIterator[str]) -> AsyncIterator[dict[str, Any]]:
    """把 SSE 文本流解析为 JSON 对象；[DONE] 结束。半行容错由 httpx 的行迭代保证。"""
    buffer = ""
    async for raw in line_iter:
        line = raw.rstrip("\n")
        if line.startswith("data:"):
            buffer += line[5:].strip()
            # OpenAI 风格每个 data: 独立成事件（无多行拼接），遇到完整 JSON 即产出
            if buffer:
                try:
                    obj = json.loads(buffer)
                    buffer = ""
                    yield obj
                except json.JSONDecodeError:
                    continue  # 分片未完整，继续累积
        elif line == "" :
            buffer = buffer  # 事件边界，忽略
        elif line.startswith(":"):
            continue  # 注释/心跳


async def parse_stream_chunk(chunk: dict[str, Any]) -> AsyncIterator[Any]:
    """把一个 OpenAI chat.completion.chunk 转为 LLM 事件（含 tool_calls 拼装信息）。"""
    from app.ai.domain.ports import LLMContentDelta, LLMToolCallDelta

    choices = chunk.get("choices") or []
    if not choices:
        usage = chunk.get("usage")
        if usage:
            yield LLMUsage(tokens_in=int(usage.get("prompt_tokens") or 0), tokens_out=int(usage.get("completion_tokens") or 0))
        return
    choice = choices[0]
    delta = choice.get("delta") or {}
    if delta.get("content"):
        yield LLMContentDelta(text=delta["content"])
    for tc in delta.get("tool_calls") or []:
        fn = tc.get("function") or {}
        yield LLMToolCallDelta(
            index=int(tc.get("index") or 0),
            id=tc.get("id") or "",
            name=fn.get("name") or "",
            arguments_fragment=fn.get("arguments") or "",
        )
    if choice.get("finish_reason"):
        usage = chunk.get("usage")
        if usage:
            yield LLMUsage(tokens_in=int(usage.get("prompt_tokens") or 0), tokens_out=int(usage.get("completion_tokens") or 0))
        yield LLMFinish(finish_reason=choice["finish_reason"])
