"""模块自带假实现：内存仓储 / 脚本化假网关 / 假工具 / 假钟。

复用方即取即用（testing 目录属于模块交付物），也是本模块自身单测的基建。
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from app.ai.domain.ports import (
    LLMContentDelta,
    LLMErrorEvent,
    LLMEvent,
    LLMFinish,
    LLMToolCallDelta,
    LLMUsage,
)


class FakeClock:
    """可拨动的假钟（默认 2026-12-03 12:00 UTC）。"""

    def __init__(self, start: datetime | None = None) -> None:
        self._now = start or datetime(2026, 12, 3, 12, 0, 0, tzinfo=timezone.utc)

    def now(self) -> datetime:
        return self._now

    def advance(self, **kw: float) -> None:
        self._now = self._now + timedelta(**kw)  # type: ignore[arg-type]


class SequentialIdGen:
    def __init__(self, prefix: str = "id") -> None:
        self._n = 0
        self._prefix = prefix

    def new_id(self) -> str:
        self._n += 1
        return f"{self._prefix}{self._n:04d}"


# ---------------------------------------------------------------------------
# 内存仓储
# ---------------------------------------------------------------------------


class InMemoryConversationRepo:
    def __init__(self) -> None:
        self.store: dict[str, Any] = {}

    async def get(self, conversation_id: str):
        return self.store.get(conversation_id)

    async def list_for_owner(self, owner_id: str, *, keyword: str = "", limit: int = 50, offset: int = 0):
        items = [c for c in self.store.values() if c.owner_id == owner_id]
        if keyword:
            items = [c for c in items if keyword in c.title]
        items.sort(key=lambda c: (not c.pinned, c.last_message_at or c.created_at), reverse=False)
        items.sort(key=lambda c: c.pinned, reverse=True)
        return items[offset : offset + limit], len(items)

    async def save(self, conversation) -> None:
        self.store[conversation.id] = conversation

    async def delete(self, conversation_id: str) -> None:
        self.store.pop(conversation_id, None)

    async def delete_expired(self, now: datetime, retention_days: int) -> int:
        dead = [cid for cid, c in self.store.items() if c.is_expired(now=now, retention_days=retention_days)]
        for cid in dead:
            self.store.pop(cid, None)
        return len(dead)


class InMemoryChatMessageRepo:
    def __init__(self) -> None:
        self.store: dict[str, Any] = {}

    async def append(self, message) -> None:
        self.store[message.id] = message

    async def update(self, message) -> None:
        self.store[message.id] = message

    async def list_recent(self, conversation_id: str, *, limit: int = 100):
        items = sorted(
            (m for m in self.store.values() if m.conversation_id == conversation_id),
            key=lambda m: m.seq,
        )
        return items[-limit:]

    async def delete_by_conversation(self, conversation_id: str) -> int:
        dead = [k for k, m in self.store.items() if m.conversation_id == conversation_id]
        for k in dead:
            self.store.pop(k)
        return len(dead)


class InMemoryToolCallRepo:
    def __init__(self) -> None:
        self.store: dict[str, Any] = {}
        self._by_conversation: dict[str, list[str]] = {}

    async def record(self, tool_call) -> None:
        self.store[tool_call.id] = tool_call
        self._by_conversation.setdefault(tool_call.conversation_id, []).append(tool_call.id)

    async def mark_status(self, tool_call_id: str, *, status: str, result_summary: str = "", truncated: bool = False, confirmed_by: str | None = None) -> None:
        tc = self.store.get(tool_call_id)
        if tc:
            tc.status = status
            if result_summary:
                tc.attach_result(result_summary)
            tc.confirmed_by = confirmed_by

    async def get_pending(self, conversation_id: str):
        from app.ai.domain.conversation import ToolCallStatus

        ids = self._by_conversation.get(conversation_id, [])
        return [self.store[i] for i in ids if self.store[i].status is ToolCallStatus.PENDING_CONFIRM]

    async def delete_older_than(self, now: datetime, days: int) -> int:
        cutoff = now - timedelta(days=days)
        dead = [k for k, tc in self.store.items() if tc.created_at and tc.created_at < cutoff] if hasattr(next(iter(self.store.values()), None), "created_at") else []
        for k in dead:
            self.store.pop(k)
        return len(dead)


class InMemoryUsageRepo:
    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], dict[str, int]] = {}

    async def add(self, owner_id: str, *, tokens_in: int, tokens_out: int, tool_calls: int) -> None:
        key = (owner_id, "today")
        row = self.rows.setdefault(key, {"tokens_in": 0, "tokens_out": 0, "requests": 0, "tool_calls": 0})
        row["tokens_in"] += tokens_in
        row["tokens_out"] += tokens_out
        row["requests"] += 1
        row["tool_calls"] += tool_calls

    async def today_for_owner(self, owner_id: str) -> dict[str, int]:
        return dict(self.rows.get((owner_id, "today"), {"tokens_in": 0, "tokens_out": 0, "requests": 0, "tool_calls": 0}))

    async def today_global(self) -> dict[str, int]:
        agg = {"tokens_in": 0, "tokens_out": 0, "requests": 0, "tool_calls": 0}
        for row in self.rows.values():
            for k in agg:
                agg[k] += row[k]
        return agg

    async def delete_older_than(self, now: datetime, days: int) -> int:
        return 0


# ---------------------------------------------------------------------------
# 假设置与假网关
# ---------------------------------------------------------------------------


@dataclass
class FakeSettingsProvider:
    settings: Any = None

    async def load(self):
        from app.ai.domain.ports import AiSettings

        return self.settings or AiSettings(enabled=True)


@dataclass
class ScriptedLLMGateway:
    """脚本化假网关：每次调用按序弹出一组事件脚本。

    script 项为：
      ("delta", "文本")            内容增量
      ("tool", name, id, args_json) 完整工具调用（一次发出）
      ("usage", tin, tout)
      ("finish", reason)
      ("error", code, message, retryable)
    """

    scripts: list[list[tuple[Any, ...]]]
    _i: int = 0

    def __post_init__(self) -> None:
        if not hasattr(self, "_i"):
            object.__setattr__(self, "_i", 0) if hasattr(self, "__dataclass_fields__") else None
        self._i = 0

    async def stream_chat(self, messages, tools, *, preset):
        script = self.scripts[min(self._i, len(self.scripts) - 1)]
        self._i += 1
        for item in script:
            kind = item[0]
            if kind == "delta":
                yield LLMContentDelta(text=item[1])
            elif kind == "tool":
                _, name, tid, args_json = item
                yield LLMToolCallDelta(index=0, id=tid, name=name, arguments_fragment=args_json)
                yield LLMFinish(finish_reason="tool_calls")
                return
            elif kind == "usage":
                yield LLMUsage(tokens_in=item[1], tokens_out=item[2])
            elif kind == "finish":
                yield LLMFinish(finish_reason=item[1])
                return
            elif kind == "error":
                yield LLMErrorEvent(code=item[1], message=item[2], retryable=item[3] if len(item) > 3 else False)
                return


# ---------------------------------------------------------------------------
# 假工具
# ---------------------------------------------------------------------------


class EchoTool:
    name = "echo"
    description = "回显输入（测试用只读工具）"
    capability = None  # 运行时注入 ToolCapability.READ

    def __init__(self) -> None:
        from app.ai.domain.value_objects import ToolCapability

        self.capability = ToolCapability.READ

    def parameters_schema(self) -> dict[str, Any]:
        return {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}

    async def execute(self, actor, args):
        from app.ai.domain.value_objects import ToolResult

        return ToolResult.ok(data={"echo": args.get("text", "")}, display=f"回显: {args.get('text', '')}")


class CrisisWriteTool:
    name = "destroy_world"
    description = "写操作（测试用）"
    capability = None
    executed: list[dict[str, Any]] = []

    def __init__(self) -> None:
        from app.ai.domain.value_objects import ToolCapability

        self.capability = ToolCapability.WRITE
        type(self).executed = []

    def parameters_schema(self) -> dict[str, Any]:
        return {"type": "object", "properties": {}, "required": []}

    async def execute(self, actor, args):
        from app.ai.domain.value_objects import ToolResult

        type(self).executed.append({"actor": actor.actor_id, "args": args})
        return ToolResult.ok(data={"done": True}, display="已执行")


@dataclass
class FakePromptPolicy:
    """最简提示词策略（假宿主用）。"""

    system_text: str = "你是测试助手。"

    def build_system(self, page_context) -> str:
        return self.system_text
