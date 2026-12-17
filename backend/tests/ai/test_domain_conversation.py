"""AI 模块领域层测试：Conversation / ChatMessage 聚合与不变量。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from app.ai.domain.conversation import (
    ChatMessage,
    Conversation,
    MessageRole,
    MessageStatus,
    ToolCall,
)
from app.ai.domain.value_objects import ToolActor

NOW = datetime(2026, 12, 3, 12, 0, 0, tzinfo=timezone.utc)


def make_conversation(**kw) -> Conversation:
    defaults = dict(
        id="c1", owner_id="7", title="新对话", channel="WEB",
        page_context={}, created_at=NOW, updated_at=NOW,
    )
    defaults.update(kw)
    return Conversation(**defaults)


class TestConversation:
    def test_title_falls_back_when_blank(self):
        conv = make_conversation(title="   ")
        assert conv.title == "新对话"

    def test_rename_validates_length(self):
        conv = make_conversation()
        conv.rename("项目问题汇总")
        assert conv.title == "项目问题汇总"
        with pytest.raises(ValueError):
            conv.rename("x" * 201)

    def test_touch_advances_counter_and_time(self):
        conv = make_conversation(message_count=0, last_message_at=NOW)
        later = NOW + timedelta(minutes=5)
        conv.touch(message_at=later)
        assert conv.message_count == 1 and conv.last_message_at == later

    def test_pin_does_not_exempt_expiry(self):
        conv = make_conversation(last_message_at=NOW - timedelta(days=4))
        conv.set_pinned(True)
        assert conv.is_expired(now=NOW, retention_days=3) is True

    def test_is_expired_uses_last_message_at(self):
        conv = make_conversation(last_message_at=NOW - timedelta(days=3, seconds=1))
        assert conv.is_expired(now=NOW, retention_days=3) is True
        fresh = make_conversation(last_message_at=NOW - timedelta(days=2))
        assert fresh.is_expired(now=NOW, retention_days=3) is False

    def test_awaiting_confirm_blocks_new_turn_and_resume(self):
        conv = make_conversation()
        conv.mark_awaiting_confirm()
        with pytest.raises(Exception):
            conv.ensure_can_start_turn()
        conv.resume_active()
        conv.ensure_can_start_turn()  # 不抛

    def test_row_version_bump_on_mark_awaiting(self):
        conv = make_conversation(row_version=1)
        conv.mark_awaiting_confirm()
        assert conv.row_version == 2


class TestChatMessage:
    def _msg(self, **kw) -> ChatMessage:
        defaults = dict(id="m1", conversation_id="c1", seq=1, created_at=NOW)
        defaults.update(kw)
        return ChatMessage(**defaults)

    def test_state_machine_positive_path(self):
        m = self._msg(role=MessageRole.ASSISTANT, status=MessageStatus.PENDING, run_id="r1")
        m.start_streaming()
        m.append_delta("你")
        m.append_delta("好")
        m.complete(content="你好", tokens_in=1, tokens_out=2)
        assert m.status is MessageStatus.DONE and m.content == "你好"

    def test_append_delta_only_allowed_while_streaming(self):
        m = self._msg(role=MessageRole.ASSISTANT, status=MessageStatus.PENDING, run_id="r1")
        with pytest.raises(Exception):
            m.append_delta("x")
        m.start_streaming()
        m.append_delta("ok")

    def test_terminal_states_are_final(self):
        m = self._msg(role=MessageRole.ASSISTANT, status=MessageStatus.DONE, run_id="r1", content="x")
        with pytest.raises(Exception):
            m.fail(code="AI_TIMEOUT")
        with pytest.raises(Exception):
            m.cancel()

    def test_fail_and_cancel_from_streaming(self):
        m = self._msg(role=MessageRole.ASSISTANT, status=MessageStatus.STREAMING, run_id="r1")
        m.fail(code="AI_TIMEOUT")
        assert m.status is MessageStatus.FAILED
        m2 = self._msg(role=MessageRole.ASSISTANT, status=MessageStatus.STREAMING, run_id="r1")
        m2.cancel()
        assert m2.status is MessageStatus.CANCELLED

    def test_user_message_is_born_done(self):
        m = self._msg(role=MessageRole.USER, status=MessageStatus.DONE, content="问", run_id="r1")
        with pytest.raises(Exception):
            m.start_streaming()


class TestToolCallValueObject:
    def test_arguments_are_dict(self):
        tc = ToolCall(id="t1", name="list_issues", arguments={"scope": "all"})
        assert tc.arguments["scope"] == "all"
        with pytest.raises(Exception):
            ToolCall(id="t2", name="x", arguments="not-a-dict")  # type: ignore[arg-type]
