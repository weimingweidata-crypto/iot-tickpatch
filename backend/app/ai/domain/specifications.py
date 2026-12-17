"""工具准入规约：能力上限 × 工具能力 × 确认状态（可组合）。"""
from __future__ import annotations

from typing import Any, Protocol

from app.ai.domain.value_objects import CapabilityCeiling, ToolCapability


class Specification(Protocol):
    def is_satisfied_by(self, tool: Any, ceiling: CapabilityCeiling, *, confirmed: bool = False) -> bool: ...


class ToolPermissionSpecification:
    """READ 工具恒放行；WRITE 工具要求 ceiling=FULL 且调用已确认（FR-009）。"""

    def is_satisfied_by(self, tool: Any, ceiling: CapabilityCeiling, *, confirmed: bool = False) -> bool:
        if getattr(tool, "capability", ToolCapability.READ) is ToolCapability.READ:
            return True
        return ceiling is CapabilityCeiling.FULL and confirmed

    def rejection_reason(self, tool: Any, ceiling: CapabilityCeiling) -> str:
        if ceiling is not CapabilityCeiling.FULL:
            return f"当前能力上限为 READ_ONLY，写工具 {getattr(tool, 'name', '?')} 不可用"
        return f"写工具 {getattr(tool, 'name', '?')} 需要用户确认后执行"

    def and_(self, other: "ToolPermissionSpecification") -> "_AndSpec":
        return _AndSpec(self, other)

    def or_(self, other: "ToolPermissionSpecification") -> "_OrSpec":
        return _OrSpec(self, other)

    @staticmethod
    def always() -> "_AlwaysSpec":
        return _AlwaysSpec()

    @staticmethod
    def never() -> "_NeverSpec":
        return _NeverSpec()


class _AndSpec:
    def __init__(self, a: Specification, b: Specification) -> None:
        self._a, self._b = a, b

    def is_satisfied_by(self, tool: Any, ceiling: CapabilityCeiling, *, confirmed: bool = False) -> bool:
        return self._a.is_satisfied_by(tool, ceiling, confirmed=confirmed) and self._b.is_satisfied_by(tool, ceiling, confirmed=confirmed)


class _OrSpec:
    def __init__(self, a: Specification, b: Specification) -> None:
        self._a, self._b = a, b

    def is_satisfied_by(self, tool: Any, ceiling: CapabilityCeiling, *, confirmed: bool = False) -> bool:
        return self._a.is_satisfied_by(tool, ceiling, confirmed=confirmed) or self._b.is_satisfied_by(tool, ceiling, confirmed=confirmed)


class _AlwaysSpec:
    def is_satisfied_by(self, tool: Any, ceiling: CapabilityCeiling, *, confirmed: bool = False) -> bool:
        return True

    def and_(self, other: Specification) -> "_AndSpec":
        return _AndSpec(self, other)

    def or_(self, other: Specification) -> "_OrSpec":
        return _OrSpec(self, other)


class _NeverSpec:
    def is_satisfied_by(self, tool: Any, ceiling: CapabilityCeiling, *, confirmed: bool = False) -> bool:
        return False

    def and_(self, other: Specification) -> "_AndSpec":
        return _AndSpec(self, other)

    def or_(self, other: Specification) -> "_OrSpec":
        return _OrSpec(self, other)
