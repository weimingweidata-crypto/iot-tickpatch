from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime

ADMIN_ROLES: frozenset[str] = frozenset({"超级管理员", "技术负责人", "项目经理"})
SUPER_ADMIN_USERNAME = "admin"


def is_super_admin_username(username_or_ext: str | None) -> bool:
    return (username_or_ext or "").strip().lower() == SUPER_ADMIN_USERNAME


ROLE_OPTIONS: tuple[str, ...] = (
    "前端开发",
    "后端开发",
    "嵌入式开发",
    "测试工程师",
    "技术负责人",
    "产品经理",
    "UI 设计师",
    "运维工程师",
    "项目经理",
)


@dataclass
class Employee:
    id: int
    employee_no: str
    name: str
    username: str
    department: str
    external_id: str = ""
    title: str = ""
    avatar_bg: str = "bg-indigo-600"
    status: str = "active"  # active | inactive
    wecom_ready: bool = True
    joined_at: date | None = None
    synced_at: datetime | None = None


@dataclass
class MemberProfile:
    employee_id: int
    role: str = "后端开发"
    tag_ids: list[int] = field(default_factory=list)
    mcp_enabled: bool = True
    row_version: int = 1


def is_admin(role: str | None) -> bool:
    return bool(role and role in ADMIN_ROLES)
