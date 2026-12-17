"""AI 模块领域事件（过去式，表达已发生的不可变业务事实）。"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any


def _event_id() -> str:
    return uuid.uuid4().hex


@dataclass(frozen=True)
class ConversationMessageAppended:
    """会话追加了一条消息。"""

    event_id: str = field(default_factory=_event_id)
    occurred_at: datetime | None = None
    aggregate_id: str = ""
    operator_id: str = ""
    message_id: str = ""
    role: str = ""
    schema_version: int = 1


@dataclass(frozen=True)
class ToolCallExecuted:
    """一次工具调用执行完成（无论成败）。"""

    event_id: str = field(default_factory=_event_id)
    occurred_at: datetime | None = None
    aggregate_id: str = ""  # conversation_id
    operator_id: str = ""
    tool_name: str = ""
    ok: bool = False
    duration_ms: int = 0
    extra: dict[str, Any] = field(default_factory=dict)
    schema_version: int = 1


@dataclass(frozen=True)
class ConversationRemoved:
    """会话被删除（人工或保留策略）。"""

    event_id: str = field(default_factory=_event_id)
    occurred_at: datetime | None = None
    aggregate_id: str = ""
    operator_id: str = ""
    reason: str = "manual"  # manual | retention
    schema_version: int = 1
