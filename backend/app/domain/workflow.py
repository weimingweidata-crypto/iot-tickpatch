from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum


class WorkflowCategory(str, Enum):
    TODO = "TODO"
    IN_PROGRESS = "IN_PROGRESS"
    DONE = "DONE"


WORKFLOW_COLORS = ("slate", "blue", "indigo", "violet", "amber", "orange", "emerald", "rose", "zinc")

LEGACY_COLOR_NAMES = frozenset({"石板灰", "晴空蓝", "靛青蓝", "丁香紫", "琥珀黄", "活力橙", "翡翠绿", "玫瑰红", "沉稳灰"})

BUILTIN_STATUS_META: dict[str, dict[str, str]] = {
    "OPEN": {"label": "待处理", "color": "slate", "category": WorkflowCategory.TODO.value},
    "IN_PROGRESS": {"label": "处理中", "color": "blue", "category": WorkflowCategory.IN_PROGRESS.value},
    "RESOLVED": {"label": "已解决", "color": "emerald", "category": WorkflowCategory.DONE.value},
    "CLOSED": {"label": "已关闭", "color": "zinc", "category": WorkflowCategory.DONE.value},
    # 需求（REQUIREMENT）独立全局唯一内置编码
    "REQ_TO_DEFINE": {"label": "需求待定义", "color": "slate", "category": WorkflowCategory.TODO.value},
    "REQ_PLAN_CONFIRM": {"label": "方案待确认", "color": "violet", "category": WorkflowCategory.TODO.value},
    "REQ_PROTOCOL_CONFIRM": {"label": "协议待确认", "color": "amber", "category": WorkflowCategory.TODO.value},
    "REQ_RESOURCE_WAIT": {"label": "资源待提供", "color": "rose", "category": WorkflowCategory.TODO.value},
    "REQ_IN_PROGRESS": {"label": "实现中", "color": "blue", "category": WorkflowCategory.IN_PROGRESS.value},
    "REQ_VEHICLE_TEST": {"label": "需上车实测", "color": "indigo", "category": WorkflowCategory.IN_PROGRESS.value},
    "REQ_DONE": {"label": "已完成", "color": "emerald", "category": WorkflowCategory.DONE.value},
}

BUILTIN_STATUSES = ("OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED")


def _try_int(val: object) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val
    s = str(val).strip()
    if s.isdigit():
        return int(s)
    return None


@dataclass
class WorkflowNode:
    """Project-level workflow node supporting built-in and custom statuses."""

    status: str
    label: str
    color: str = "indigo"
    category: str = WorkflowCategory.IN_PROGRESS.value
    is_built_in: bool = False
    enabled: bool = True
    user_ids: list[int] = field(default_factory=list)
    primary_id: int | None = None

    def to_dict(self) -> dict:
        return {
            "status": self.status,
            "label": self.label,
            "color": self.color,
            "category": self.category,
            "isBuiltIn": self.is_built_in,
            "enabled": self.enabled,
            "userIds": list(self.user_ids),
            "primaryId": self.primary_id,
        }

    @classmethod
    def from_dict(cls, data: dict) -> "WorkflowNode":
        status = str(data.get("status", "")).strip()
        built_in = BUILTIN_STATUS_META.get(status)
        raw_label = str(data.get("label") or "").strip()
        if built_in and (not raw_label or raw_label in LEGACY_COLOR_NAMES):
            label = built_in["label"]
        else:
            label = raw_label or (built_in["label"] if built_in else status)
        color = str(data.get("color") or "")
        if color not in WORKFLOW_COLORS:
            color = built_in["color"] if built_in else "indigo"
        category = str(data.get("category") or "")
        if category not in {c.value for c in WorkflowCategory}:
            category = built_in["category"] if built_in else WorkflowCategory.IN_PROGRESS.value
        raw_uids = data.get("userIds") or data.get("user_ids") or []
        user_ids: list[int] = []
        for u in raw_uids:
            iu = _try_int(u)
            if iu is not None and iu not in user_ids:
                user_ids.append(iu)
        primary_id = _try_int(data.get("primaryId") if "primaryId" in data else data.get("primary_id"))
        if primary_id not in user_ids:
            primary_id = user_ids[0] if user_ids else None
        enabled = data.get("enabled", True) is not False
        return cls(
            status=status,
            label=label[:16],
            color=color,
            category=category,
            is_built_in=status in BUILTIN_STATUS_META,
            enabled=enabled,
            user_ids=user_ids,
            primary_id=primary_id,
        )


def default_workflow() -> list[WorkflowNode]:
    return [WorkflowNode.from_dict({"status": s}) for s in BUILTIN_STATUSES]


def normalize_workflow(raw_nodes: list[dict | WorkflowNode] | None, valid_user_ids: set[int] | None = None) -> list[WorkflowNode]:
    """Normalize workflow: deduplicate, filter invalid users, ensure at least one enabled node."""
    source = raw_nodes if raw_nodes else [{"status": s} for s in BUILTIN_STATUSES]
    seen: set[str] = set()
    nodes: list[WorkflowNode] = []
    for item in source:
        node = item if isinstance(item, WorkflowNode) else WorkflowNode.from_dict(item)
        if not node.status or node.status in seen:
            continue
        seen.add(node.status)
        if valid_user_ids is not None:
            node.user_ids = [uid for uid in node.user_ids if uid in valid_user_ids]
            node.primary_id = node.primary_id if node.primary_id in node.user_ids else (node.user_ids[0] if node.user_ids else None)
        nodes.append(node)

    if not nodes:
        nodes = default_workflow()
    if not any(n.enabled for n in nodes):
        nodes[0].enabled = True
    return nodes


def get_status_meta(status: str, workflow: list[WorkflowNode] | None = None) -> dict[str, str]:
    if workflow:
        for node in workflow:
            if node.status == status:
                return {"label": node.label, "color": node.color, "category": node.category}
    if status in BUILTIN_STATUS_META:
        return dict(BUILTIN_STATUS_META[status])
    return {"label": status or "未知", "color": "slate", "category": WorkflowCategory.IN_PROGRESS.value}


def is_done_status(status: str, workflow: list[WorkflowNode] | None = None) -> bool:
    meta = get_status_meta(status, workflow)
    return meta["category"] == WorkflowCategory.DONE.value or status in ("RESOLVED", "CLOSED")


def get_next_workflow_targets(current_status: str, workflow: list[WorkflowNode]) -> list[str]:
    """Return quick next-step targets in enabled workflow order (plus reopen to entry node from DONE)."""
    enabled = [n for n in workflow if n.enabled]
    if not enabled:
        return []
    targets: list[str] = []
    cur_idx = next((i for i, n in enumerate(enabled) if n.status == current_status), -1)
    if 0 <= cur_idx < len(enabled) - 1:
        targets.append(enabled[cur_idx + 1].status)
    elif cur_idx == -1:
        first_other = next((n for n in enabled if n.status != current_status), None)
        if first_other:
            targets.append(first_other.status)

    entry_status = enabled[0].status
    if (is_done_status(current_status, workflow) or cur_idx == len(enabled) - 1) and current_status != entry_status:
        if entry_status not in targets:
            targets.append(entry_status)
    return targets


def get_custom_workflow_targets(current_status: str, workflow: list[WorkflowNode]) -> list[str]:
    """Return all enabled statuses in the project other than current_status."""
    return [n.status for n in workflow if n.enabled and n.status != current_status]


def get_next_workflow_node(current_status: str, workflow: list[WorkflowNode]) -> WorkflowNode | None:
    """Return the next enabled workflow node after current_status, or None if at the last node."""
    enabled = [n for n in workflow if n.enabled]
    if not enabled:
        return None
    cur_idx = next((i for i, n in enumerate(enabled) if n.status == current_status), -1)
    if 0 <= cur_idx < len(enabled) - 1:
        return enabled[cur_idx + 1]
    if cur_idx == -1:
        return next((n for n in enabled if n.status != current_status), None)
    return None


def get_prev_workflow_node(current_status: str, workflow: list[WorkflowNode]) -> WorkflowNode | None:
    """Return the previous enabled workflow node before current_status, or None if at the entry node."""
    enabled = [n for n in workflow if n.enabled]
    if not enabled:
        return None
    cur_idx = next((i for i, n in enumerate(enabled) if n.status == current_status), -1)
    if cur_idx > 0:
        return enabled[cur_idx - 1]
    return None


def resolve_default_assignees_for_creation(
    workflow: list[WorkflowNode],
    creator_id: int,
    active_user_ids: set[int] | None = None,
) -> list[tuple[int, bool]]:
    """Domain policy: when creator leaves assignees empty, route to the next enabled workflow node's configured handlers; fallback to creator."""
    enabled = [n for n in workflow if n.enabled]
    candidate_nodes = [n for n in enabled[1:] if n.user_ids] or [n for n in enabled if n.user_ids]
    for node in candidate_nodes:
        valid_ids = [uid for uid in node.user_ids if active_user_ids is None or uid in active_user_ids]
        if valid_ids:
            pid = node.primary_id if node.primary_id in valid_ids else valid_ids[0]
            return [(uid, uid == pid) for uid in valid_ids]
    return [(creator_id, True)]
