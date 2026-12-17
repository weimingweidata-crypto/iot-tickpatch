"""AI 模块公开导出：复用方 `from app.ai import ...` 即得全套。"""
from app.ai.adapters.llm.openai_compat import OpenAICompatGateway
from app.ai.application.chat_service import AiChatService, AiRuntime
from app.ai.application.retention import purge_expired
from app.ai.application.tools_builtin import AskUserTool, DoneTool
from app.ai.domain import conversation, events, ports, specifications, value_objects
from app.ai.testing.fakes import (
    EchoTool,
    FakeClock,
    FakePromptPolicy,
    FakeSettingsProvider,
    InMemoryChatMessageRepo,
    InMemoryConversationRepo,
    InMemoryToolCallRepo,
    InMemoryUsageRepo,
    ScriptedLLMGateway,
    SequentialIdGen,
)

__all__ = [
    "AiChatService", "AiRuntime", "OpenAICompatGateway", "purge_expired",
    "DoneTool", "AskUserTool",
    "conversation", "events", "ports", "specifications", "value_objects",
    "EchoTool", "FakeClock", "FakePromptPolicy", "FakeSettingsProvider",
    "InMemoryChatMessageRepo", "InMemoryConversationRepo", "InMemoryToolCallRepo", "InMemoryUsageRepo",
    "ScriptedLLMGateway", "SequentialIdGen",
]
