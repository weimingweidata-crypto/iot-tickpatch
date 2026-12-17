"""会话聚合：Conversation / ChatMessage / ToolCallRecord（充血模型，无裸 setter）。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import Enum
from typing import Any, ClassVar


class ConversationStatus(str, Enum):
    ACTIVE = "ACTIVE"
    AWAITING_CONFIRM = "AWAITING_CONFIRM"


class MessageRole(str, Enum):
    SYSTEM = "SYSTEM"
    USER = "USER"
    ASSISTANT = "ASSISTANT"
    TOOL = "TOOL"


class MessageStatus(str, Enum):
    PENDING = "PENDING"
    STREAMING = "STREAMING"
    DONE = "DONE"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"


class ToolCallStatus(str, Enum):
    EXECUTED = "EXECUTED"
    PENDING_CONFIRM = "PENDING_CONFIRM"
    REJECTED = "REJECTED"
    FAILED = "FAILED"


_TITLE_MAX = 200
_TITLE_FALLBACK = "新对话"
_RESULT_SUMMARY_MAX = 8000


@dataclass
class ToolCall:
    """助手消息携带的工具调用（值对象）。"""

    id: str
    name: str
    arguments: dict[str, Any]
    pending_confirm: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.arguments, dict):
            raise ValueError("ToolCall.arguments 必须为 dict")


@dataclass
class Conversation:
    """聚合根：一条 AI 对话线程。"""

    id: str
    owner_id: str
    title: str
    channel: str = "WEB"
    page_context: dict[str, Any] = field(default_factory=dict)
    status: ConversationStatus = ConversationStatus.ACTIVE
    pinned: bool = False
    message_count: int = 0
    last_message_at: datetime | None = None
    row_version: int = 1
    created_at: datetime | None = None
    updated_at: datetime | None = None
    pending_events: list[Any] = field(default_factory=list, repr=False)

    def __post_init__(self) -> None:
        if not (self.title or "").strip():
            self.title = _TITLE_FALLBACK
        if self.title and len(self.title) > _TITLE_MAX:
            raise ValueError(f"标题长度不得超过 {_TITLE_MAX}")

    # -- 行为 ---------------------------------------------------------------

    def rename(self, title: str) -> None:
        title = (title or "").strip()
        if not title:
            raise ValueError("标题不能为空")
        if len(title) > _TITLE_MAX:
            raise ValueError(f"标题长度不得超过 {_TITLE_MAX}")
        self.title = title
        self._touch_meta()

    def set_pinned(self, pinned: bool) -> None:
        self.pinned = pinned
        self._touch_meta()

    def touch(self, *, message_at: datetime) -> None:
        """追加消息时推进计数与时间（唯一入口，禁止直接改字段）。"""
        if self.message_count < 0:
            raise ValueError("消息计数不可为负")
        self.message_count += 1
        self.last_message_at = message_at
        self._touch_meta()

    def mark_awaiting_confirm(self) -> None:
        if self.status is ConversationStatus.AWAITING_CONFIRM:
            return
        self.status = ConversationStatus.AWAITING_CONFIRM
        self.row_version += 1
        self._touch_meta()

    def resume_active(self) -> None:
        if self.status is ConversationStatus.ACTIVE:
            return
        self.status = ConversationStatus.ACTIVE
        self.row_version += 1
        self._touch_meta()

    def ensure_can_start_turn(self) -> None:
        if self.status is ConversationStatus.AWAITING_CONFIRM:
            raise ValueError("会话存在待确认的写操作，请先确认或拒绝后再继续")

    def is_expired(self, *, now: datetime, retention_days: int) -> bool:
        """置顶不豁免过期（FR-012）；判定基准 last_message_at。"""
        if self.last_message_at is None:
            return False
        return (now - self.last_message_at) > timedelta(days=retention_days)

    def _touch_meta(self) -> None:
        # updated_at 由仓储按当前时间覆写；此处仅标记脏
        self.updated_at = self.updated_at  # noqa: PLW0127 保持字段存在


@dataclass
class ChatMessage:
    """小聚合：会话内一条消息（仅持 conversation_id）。"""

    id: str
    conversation_id: str
    seq: int
    role: MessageRole
    status: MessageStatus
    run_id: str
    created_at: datetime | None = None
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    tool_call_id: str = ""
    provider_metadata: dict[str, Any] = field(default_factory=dict)
    tokens_in: int = 0
    tokens_out: int = 0
    error_code: str = ""

    _ALLOWED: ClassVar[dict[MessageStatus, set[MessageStatus]]] = {
        MessageStatus.PENDING: {MessageStatus.STREAMING, MessageStatus.DONE, MessageStatus.FAILED, MessageStatus.CANCELLED},
        MessageStatus.STREAMING: {MessageStatus.DONE, MessageStatus.FAILED, MessageStatus.CANCELLED},
        MessageStatus.DONE: set(),
        MessageStatus.FAILED: set(),
        MessageStatus.CANCELLED: set(),
    }

    def __post_init__(self) -> None:
        if self.seq < 1:
            raise ValueError("seq 必须为正整数（会话内单调递增）")
        if self.role is MessageRole.USER and self.status is not MessageStatus.DONE:
            # 用户消息生而终态；工具消息不流式
            if self.status not in (MessageStatus.DONE, MessageStatus.FAILED, MessageStatus.CANCELLED):
                raise ValueError("用户/工具消息必须以终态创建")
        if self.role in (MessageRole.TOOL, MessageRole.SYSTEM) and self.status is MessageStatus.STREAMING:
            raise ValueError("工具/系统消息不可进入流式状态")

    # -- 状态机 -------------------------------------------------------------

    def start_streaming(self) -> None:
        if self.status is MessageStatus.STREAMING:
            return  # 幂等：跨迭代继续同一流
        self._transition(MessageStatus.STREAMING)

    def append_delta(self, text: str) -> None:
        if self.status is not MessageStatus.STREAMING:
            raise ValueError("仅流式中的消息可追加内容")
        self.content += text

    def complete(self, *, content: str | None = None, tokens_in: int = 0, tokens_out: int = 0) -> None:
        if content is not None:
            self.content = content
        self.tokens_in, self.tokens_out = tokens_in, tokens_out
        self._transition(MessageStatus.DONE)

    def fail(self, *, code: str) -> None:
        self.error_code = code
        self._transition(MessageStatus.FAILED)

    def cancel(self) -> None:
        self._transition(MessageStatus.CANCELLED)

    def _transition(self, target: MessageStatus) -> None:
        if target not in self._ALLOWED[self.status]:
            raise ValueError(f"非法状态迁移: {self.status.value} -> {target.value}")
        self.status = target


@dataclass
class ToolCallRecord:
    """工具调用审计实体。"""

    id: str
    message_id: str
    conversation_id: str
    owner_id: str
    tool_name: str
    args: dict[str, Any]
    capability: str
    status: ToolCallStatus = ToolCallStatus.EXECUTED
    result_summary: str = ""
    truncated: bool = False
    confirmed_by: str | None = None
    duration_ms: int = 0
    idempotency_key: str = ""

    def __post_init__(self) -> None:
        if not self.idempotency_key:
            raise ValueError("工具调用必须携带幂等键")
        self._truncate()

    def attach_result(self, summary: str) -> None:
        self.result_summary = summary
        self._truncate()

    def _truncate(self) -> None:
        if len(self.result_summary) > _RESULT_SUMMARY_MAX:
            self.result_summary = self.result_summary[:_RESULT_SUMMARY_MAX]
            self.truncated = True
