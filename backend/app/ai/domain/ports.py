"""AI 模块端口（出站接口）定义——跨项目复用的稳定契约。

实现方（宿主/基础设施）实现这些接口；模块 domain+application 只依赖本文件。
"""
from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol, runtime_checkable

from app.ai.domain.value_objects import ToolActor, ToolCapability, ToolResult


# ---------------------------------------------------------------------------
# LLM 网关
# ---------------------------------------------------------------------------


class LLMEvent:
    """网关输出事件的轻量标记基类。"""


@dataclass(frozen=True)
class LLMContentDelta(LLMEvent):
    text: str


@dataclass(frozen=True)
class LLMToolCallDelta(LLMEvent):
    """工具调用增量：同 index 的分片按序拼接。"""

    index: int
    id: str = ""
    name: str = ""
    arguments_fragment: str = ""


@dataclass(frozen=True)
class LLMUsage(LLMEvent):
    tokens_in: int
    tokens_out: int


@dataclass(frozen=True)
class LLMFinish(LLMEvent):
    finish_reason: str


@dataclass(frozen=True)
class LLMErrorEvent(LLMEvent):
    code: str
    message: str
    retryable: bool = False


@runtime_checkable
class LLMGateway(Protocol):
    """LLM 防腐层端口：把供应商差异翻译为统一的流式事件。"""

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        preset: dict[str, Any],
    ) -> AsyncIterator[LLMEvent]: ...


# ---------------------------------------------------------------------------
# 业务工具
# ---------------------------------------------------------------------------


@runtime_checkable
class AgentTool(Protocol):
    """宿主注册的业务工具协议。"""

    @property
    def name(self) -> str: ...
    @property
    def description(self) -> str: ...
    @property
    def capability(self) -> ToolCapability: ...

    def parameters_schema(self) -> dict[str, Any]: ...

    async def execute(self, actor: ToolActor, args: dict[str, Any]) -> ToolResult: ...


class ToolRegistry:
    """工具注册表（策略注册，新增工具零修改主流程）。"""

    def __init__(self, tools: list[AgentTool] | None = None) -> None:
        self._tools: dict[str, AgentTool] = {}
        for t in tools or []:
            self.register(t)

    def register(self, tool: AgentTool) -> None:
        if tool.name in self._tools:
            raise ValueError(f"工具重复注册: {tool.name}")
        self._tools[tool.name] = tool

    def get(self, name: str) -> AgentTool | None:
        return self._tools.get(name)

    def all(self) -> list[AgentTool]:
        return list(self._tools.values())

    def schemas_for_ceiling(self, ceiling: Any) -> list[dict[str, Any]]:
        """按能力上限输出 OpenAI 风格 tools 定义（READ 工具恒放行）。"""
        from app.ai.domain.specifications import ToolPermissionSpecification

        spec = ToolPermissionSpecification()
        return [
            {"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.parameters_schema()}}
            for t in self._tools.values()
            if spec.is_satisfied_by(t, ceiling, confirmed=False)
        ]


# ---------------------------------------------------------------------------
# 仓储
# ---------------------------------------------------------------------------


@runtime_checkable
class ConversationRepository(Protocol):
    async def get(self, conversation_id: str) -> Any | None: ...
    async def list_for_owner(self, owner_id: str, *, keyword: str = "", limit: int = 50, offset: int = 0) -> tuple[list[Any], int]: ...
    async def save(self, conversation: Any) -> None: ...
    async def delete(self, conversation_id: str) -> None: ...
    async def delete_expired(self, now: datetime, retention_days: int) -> int: ...


@runtime_checkable
class ChatMessageRepository(Protocol):
    async def append(self, message: Any) -> None: ...
    async def update(self, message: Any) -> None: ...
    async def list_recent(self, conversation_id: str, *, limit: int = 100) -> list[Any]: ...
    async def delete_by_conversation(self, conversation_id: str) -> int: ...


@runtime_checkable
class ToolCallRepository(Protocol):
    async def record(self, tool_call: Any) -> None: ...
    async def mark_status(self, tool_call_id: str, *, status: str, result_summary: str = "", truncated: bool = False, confirmed_by: str | None = None) -> None: ...
    async def get_pending(self, conversation_id: str) -> list[Any]: ...
    async def delete_older_than(self, now: datetime, days: int) -> int: ...


@runtime_checkable
class UsageRepository(Protocol):
    async def add(self, owner_id: str, *, tokens_in: int, tokens_out: int, tool_calls: int) -> None: ...
    async def today_for_owner(self, owner_id: str) -> dict[str, int]: ...
    async def today_global(self) -> dict[str, int]: ...
    async def delete_older_than(self, now: datetime, days: int) -> int: ...


# ---------------------------------------------------------------------------
# 配置 / 知识检索 / 基础设施
# ---------------------------------------------------------------------------


@dataclass
class AiSettings:
    """模块视角的运行配置（宿主负责来源与加密；api_key 仅存在于内存）。"""

    enabled: bool = False
    provider: str = "openai-compatible"
    endpoint: str = ""
    model: str = ""
    api_key: str = ""
    max_tokens: int = 4096
    temperature: float = 0.2
    timeout_sec: float = 60.0
    max_iterations: int = 12
    max_history_messages: int = 20
    history_char_budget: int = 24000
    tool_result_char_limit: int = 8000
    capability: str = "READ_ONLY"
    per_user_per_min: int = 20
    per_user_daily_tokens: int = 20000
    global_daily_tokens: int = 200000
    retention_days: int = 3
    presets: dict[str, dict[str, Any]] = field(default_factory=lambda: {"chat": {}, "compact": {"max_tokens": 512, "temperature": 0.1}})

    @property
    def ceiling(self) -> Any:
        from app.ai.domain.value_objects import CapabilityCeiling

        return CapabilityCeiling.FULL if self.capability == "FULL" else CapabilityCeiling.READ_ONLY


@runtime_checkable
class AiSettingsProvider(Protocol):
    async def load(self) -> AiSettings: ...


@dataclass(frozen=True)
class KnowledgeChunk:
    heading: str
    content: str
    source_path: str


@runtime_checkable
class KnowledgeRetriever(Protocol):
    async def search(self, query: str, top_k: int, owner_id: str) -> list[KnowledgeChunk]: ...


@runtime_checkable
class Clock(Protocol):
    def now(self) -> datetime: ...


@runtime_checkable
class IdGenerator(Protocol):
    def new_id(self) -> str: ...
