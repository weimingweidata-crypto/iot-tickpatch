from __future__ import annotations

from dataclasses import dataclass

from app.domain.common import DomainError

MAX_MEMBER_TAGS = 8
DEFAULT_TAG_GROUPS: tuple[str, ...] = ("研发技能", "端侧领域", "质量保障", "角色管理")


def sanitize_tag_name(raw: str) -> str:
    return " ".join((raw or "").strip().split())[:24]


def validate_member_tag_count(tag_ids: list[int]) -> None:
    if len(tag_ids) > MAX_MEMBER_TAGS:
        raise DomainError(
            "TOO_MANY_TAGS",
            f"单名成员最多关联 {MAX_MEMBER_TAGS} 个标签",
            status_code=400,
            suggestion=f"请精简至 {MAX_MEMBER_TAGS} 个以内后重试",
        )


@dataclass
class TagGroup:
    id: int
    name: str
    sort: int = 0


@dataclass
class Tag:
    id: int
    name: str
    group_name: str = "通用分组"
    color: int = 0
    sort: int = 0
