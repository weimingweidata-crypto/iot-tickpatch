"""多厂商 LLM 路由网关：按 settings.provider 自动分派 OpenAI 兼容或 Anthropic 原生协议。"""
from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

from app.ai.adapters.llm.anthropic_compat import AnthropicCompatGateway
from app.ai.adapters.llm.openai_compat import OpenAICompatGateway
from app.ai.domain.ports import LLMEvent


class MultiProviderGateway:
    """根据配置的 provider 动态选择 OpenAI 兼容网关或 Anthropic 原生网关。"""

    def __init__(self, settings_provider: Any) -> None:
        self._settings_provider = settings_provider
        self._openai = OpenAICompatGateway(settings_provider)
        self._anthropic = AnthropicCompatGateway(settings_provider)

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        preset: dict[str, Any],
    ) -> AsyncIterator[LLMEvent]:
        settings = await self._settings_provider.load()
        gateway = self._anthropic if settings.provider == "anthropic" else self._openai
        async for ev in gateway.stream_chat(messages, tools, preset=preset):
            yield ev
