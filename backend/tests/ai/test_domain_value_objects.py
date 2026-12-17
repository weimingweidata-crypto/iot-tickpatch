"""AI 模块领域层测试：值对象。

只依赖 app.ai.domain 与标准库（模块独立性门禁见 test_module_isolation.py）。
"""
from __future__ import annotations

import pytest
from app.ai.domain.value_objects import (
    CapabilityCeiling,
    PageContext,
    ToolActor,
    ToolCapability,
    ToolResult,
    TurnBudget,
    TurnEvent,
    TurnEventName,
)


class TestTurnBudget:
    def test_unexhausted_when_all_within_limits(self):
        budget = TurnBudget(max_iterations=12, max_tokens=5000, max_seconds=60)
        assert budget.is_exhausted(iterations=11, tokens=4999, elapsed=59.9) is False

    def test_exhausted_by_iterations(self):
        budget = TurnBudget(max_iterations=12, max_tokens=5000, max_seconds=60)
        assert budget.is_exhausted(iterations=12, tokens=10, elapsed=1.0) is True

    def test_exhausted_by_tokens(self):
        budget = TurnBudget(max_iterations=12, max_tokens=5000, max_seconds=60)
        assert budget.is_exhausted(iterations=1, tokens=5001, elapsed=1.0) is True

    def test_exhausted_by_seconds(self):
        budget = TurnBudget(max_iterations=12, max_tokens=5000, max_seconds=60)
        assert budget.is_exhausted(iterations=1, tokens=10, elapsed=60.0) is True

    def test_boundary_values_exhaust(self):
        budget = TurnBudget(max_iterations=3, max_tokens=100, max_seconds=10)
        # 恰好等于上限即视为耗尽
        assert budget.is_exhausted(iterations=3, tokens=0, elapsed=0) is True
        assert budget.is_exhausted(iterations=0, tokens=100, elapsed=0) is True
        assert budget.is_exhausted(iterations=0, tokens=0, elapsed=10) is True


class TestTurnEvent:
    def test_event_is_immutable(self):
        ev = TurnEvent(name=TurnEventName.CONTENT_DELTA, payload={"text": "你"})
        with pytest.raises(Exception):
            ev.payload = {}  # type: ignore[misc]

    def test_all_contract_event_names_defined(self):
        expected = {
            "message.start", "content.delta", "tool.call", "tool.result",
            "confirm.required", "usage", "done", "error",
        }
        assert {e.value for e in TurnEventName} == expected


class TestToolResult:
    def test_error_factory(self):
        r = ToolResult.error(code="TOOL_FORBIDDEN", message="无权限")
        assert r.ok is False and r.error is not None and r.error["code"] == "TOOL_FORBIDDEN"

    def test_ok_factory_carries_data_and_display(self):
        r = ToolResult.ok(data={"n": 1}, display="1 张工单")
        assert r.ok and r.data == {"n": 1} and r.display == "1 张工单"


class TestPageContext:
    def test_describe_renders_known_fields(self):
        ctx = PageContext(data={"view": "list", "issueKey": "APP-117", "projectId": 3})
        text = ctx.describe()
        assert "list" in text and "APP-117" in text

    def test_empty_context_describes_nothing(self):
        assert PageContext(data={}).describe() == ""


class TestToolActor:
    def test_fields(self):
        a = ToolActor(actor_id="7", display_name="张三", channel="WEB")
        assert (a.actor_id, a.display_name, a.channel) == ("7", "张三", "WEB")


def test_capability_enums():
    assert {c.value for c in ToolCapability} == {"READ", "WRITE"}
    assert {c.value for c in CapabilityCeiling} == {"READ_ONLY", "FULL"}
