"""组装根：生产环境 AiRuntime 装配（宿主↔模块的唯一接缝，T027）。"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime
from typing import Any

from app.ai.adapters.llm.gateway import MultiProviderGateway
from app.ai.application.chat_service import AiChatService, AiRuntime
from app.ai.application.tools_builtin import AskUserTool, DoneTool
from app.ai.domain.ports import ToolRegistry
from app.domain.common import TZ_SHANGHAI, utc_now
from app.infrastructure.ai.knowledge.retriever import Fts5KnowledgeRetriever
from app.infrastructure.ai.prompt_policy import PROMPT_POLICIES
from app.infrastructure.ai.repositories import (
    ChatMessageRepositoryImpl,
    ConversationRepositoryImpl,
    ToolCallRepositoryImpl,
    UsageRepositoryImpl,
)
from app.infrastructure.ai.settings_provider import AiSettingsProviderImpl
from app.infrastructure.ai.tools import build_tickpatch_tools

logger = logging.getLogger("tickpatch.ai")

_runtime: AiRuntime | None = None
_service: AiChatService | None = None
_settings_provider: AiSettingsProviderImpl | None = None


class SystemClock:
    def now(self) -> datetime:
        return utc_now()


class UuidIdGen:
    def new_id(self) -> str:
        return uuid.uuid4().hex


def get_settings_provider() -> AiSettingsProviderImpl:
    global _settings_provider
    if _settings_provider is None:
        _settings_provider = AiSettingsProviderImpl()
    return _settings_provider


def build_ai_runtime(*, llm_gateway: Any | None = None, settings_provider: Any | None = None) -> AiRuntime:
    global _runtime, _service
    if _runtime is not None and llm_gateway is None and settings_provider is None:
        return _runtime
    provider = settings_provider or get_settings_provider()
    _runtime = AiRuntime(
        settings_provider=provider,  # settings 惰性加载（load_settings）
        llm_gateway=llm_gateway or MultiProviderGateway(provider),
        tool_registry=ToolRegistry([*build_tickpatch_tools(), DoneTool(), AskUserTool()]),
        prompt_policy=PROMPT_POLICIES["WEB"],
        conversation_repo=ConversationRepositoryImpl(),
        message_repo=ChatMessageRepositoryImpl(),
        tool_call_repo=ToolCallRepositoryImpl(),
        usage_repo=UsageRepositoryImpl(),
        clock=SystemClock(),
        id_gen=UuidIdGen(),
        knowledge_retriever=Fts5KnowledgeRetriever(),
    )
    _service = AiChatService(_runtime)
    return _runtime




async def ensure_runtime() -> AiRuntime:
    """异步初始化（启动/首次使用时加载设置）。"""
    rt = build_ai_runtime()
    await rt.load_settings()
    return rt


def get_ai_service() -> AiChatService:
    global _service
    if _service is None:
        build_ai_runtime()
    assert _service is not None
    return _service


async def reset_ai_runtime() -> None:
    """配置更新后重建（测试与热更新用）。"""
    global _runtime, _service
    _runtime = None
    _service = None
    get_settings_provider()._cache = None
    await ensure_runtime()
