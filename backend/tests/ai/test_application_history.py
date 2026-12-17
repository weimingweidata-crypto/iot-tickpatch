"""应用层测试：历史窗口裁剪与保留清理。"""
from __future__ import annotations

from datetime import timedelta

import pytest
from app.ai.application.history import load_history_window, to_wire_messages
from app.ai.application.retention import purge_expired
from app.ai.domain.conversation import ChatMessage, Conversation, MessageRole, MessageStatus
from app.ai.testing.fakes import FakeClock, InMemoryChatMessageRepo, InMemoryConversationRepo, InMemoryToolCallRepo, \
    InMemoryUsageRepo


def msg(seq, role, content, status=MessageStatus.DONE):
    return ChatMessage(id=f"m{seq}", conversation_id="c1", seq=seq, role=role, status=status, run_id="r", content=content)


class TestLoadHistoryWindow:
    def test_limits_to_recent_n(self):
        msgs = [msg(i, MessageRole.USER if i % 2 else MessageRole.ASSISTANT, f"m{i}") for i in range(1, 31)]
        window = load_history_window(msgs, max_messages=6, char_budget=10000)
        assert len(window) <= 6
        assert window[-1].seq == 30

    def test_char_budget_applies(self):
        msgs = [msg(i, MessageRole.USER if i % 2 else MessageRole.ASSISTANT, "x" * 500) for i in range(1, 21)]
        window = load_history_window(msgs, max_messages=20, char_budget=1200)
        assert sum(len(m.content) for m in window) <= 1200 + 500  # 至少保留最新一条

    def test_failed_assistant_messages_excluded(self):
        msgs = [
            msg(1, MessageRole.USER, "问"),
            msg(2, MessageRole.ASSISTANT, "坏", MessageStatus.FAILED),
            msg(3, MessageRole.USER, "再问"),
        ]
        window = load_history_window(msgs, max_messages=10, char_budget=10000)
        assert all(m.status is not MessageStatus.FAILED for m in window)
        assert window[-1].seq == 3

    def test_first_message_is_user(self):
        msgs = [
            msg(1, MessageRole.ASSISTANT, "孤立回复"),
            msg(2, MessageRole.USER, "问"),
            msg(3, MessageRole.ASSISTANT, "答"),
        ]
        window = load_history_window(msgs, max_messages=10, char_budget=10000)
        assert window[0].role is MessageRole.USER

    def test_to_wire_messages_shape(self):
        msgs = [
            msg(1, MessageRole.USER, "问"),
            ChatMessage(id="m2", conversation_id="c1", seq=2, role=MessageRole.ASSISTANT, status=MessageStatus.DONE, run_id="r", content="", tool_calls=[__import__("app.ai.domain.conversation", fromlist=["ToolCall"]).ToolCall(id="t1", name="echo", arguments={"a": 1})]),
        ]
        wire = to_wire_messages("SYS", msgs)
        assert wire[0]["role"] == "system" and wire[0]["content"] == "SYS"
        assert wire[2]["tool_calls"][0]["function"]["name"] == "echo"


class TestPurgeExpired:
    @pytest.mark.asyncio
    async def test_cascade_delete_and_pin_not_exempt(self):
        clock = FakeClock()
        conv_repo = InMemoryConversationRepo()
        old = Conversation(id="old", owner_id="u1", title="旧", channel="WEB", pinned=True, last_message_at=clock.now() - timedelta(days=4), created_at=clock.now() - timedelta(days=10), updated_at=clock.now() - timedelta(days=4))
        fresh = Conversation(id="fresh", owner_id="u1", title="新", channel="WEB", last_message_at=clock.now() - timedelta(days=1), created_at=clock.now(), updated_at=clock.now())
        for c in (old, fresh):
            await conv_repo.save(c)

        rt = type("R", (), {})()
        rt.clock = clock
        rt.settings = type("S", (), {"retention_days": 3})()

        async def _load_settings():
            return rt.settings

        rt.load_settings = _load_settings
        rt.conversation_repo = conv_repo
        rt.tool_call_repo = InMemoryToolCallRepo()
        rt.usage_repo = InMemoryUsageRepo()

        stats = await purge_expired(rt)
        assert stats["conversations"] == 1
        assert await conv_repo.get("old") is None
        assert await conv_repo.get("fresh") is not None
