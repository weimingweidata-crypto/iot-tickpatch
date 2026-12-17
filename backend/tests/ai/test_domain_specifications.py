"""AI 模块领域层测试：工具准入规约。"""
from __future__ import annotations

from app.ai.domain.specifications import ToolPermissionSpecification
from app.ai.domain.value_objects import CapabilityCeiling, ToolCapability, ToolResult


class FakeTool:
    def __init__(self, name: str, capability: ToolCapability):
        self.name = name
        self.capability = capability

    async def execute(self, actor, args):  # pragma: no cover - 规约测试不执行
        return ToolResult.ok(data={})


READ_TOOL = FakeTool("list_issues", ToolCapability.READ)
WRITE_TOOL = FakeTool("claim_issue", ToolCapability.WRITE)


class TestToolPermissionSpecification:
    def test_read_tool_always_allowed(self):
        spec = ToolPermissionSpecification()
        assert spec.is_satisfied_by(READ_TOOL, CapabilityCeiling.READ_ONLY, confirmed=False)
        assert spec.is_satisfied_by(READ_TOOL, CapabilityCeiling.FULL, confirmed=False)

    def test_write_tool_requires_full_ceiling_and_confirmation(self):
        spec = ToolPermissionSpecification()
        assert not spec.is_satisfied_by(WRITE_TOOL, CapabilityCeiling.READ_ONLY, confirmed=True)
        assert not spec.is_satisfied_by(WRITE_TOOL, CapabilityCeiling.FULL, confirmed=False)
        assert spec.is_satisfied_by(WRITE_TOOL, CapabilityCeiling.FULL, confirmed=True)

    def test_reason_for_rejection(self):
        spec = ToolPermissionSpecification()
        assert "READ_ONLY" in spec.rejection_reason(WRITE_TOOL, CapabilityCeiling.READ_ONLY)
        assert "确认" in spec.rejection_reason(WRITE_TOOL, CapabilityCeiling.FULL)

    def test_and_or_composition(self):
        always = ToolPermissionSpecification.always()
        never = ToolPermissionSpecification.never()
        assert (always.and_(never)).is_satisfied_by(READ_TOOL, CapabilityCeiling.READ_ONLY) is False
        assert (never.or_(always)).is_satisfied_by(READ_TOOL, CapabilityCeiling.READ_ONLY) is True
