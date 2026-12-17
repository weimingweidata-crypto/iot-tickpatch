from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime

from app.domain.common import DomainError, utc_now
from app.domain.workflow import WorkflowNode, default_workflow, normalize_workflow

PROJECT_CODE_RE = re.compile(r"^[A-Z0-9]{2,6}$")


@dataclass
class Project:
    id: int | None
    code: str
    name: str
    parent_id: int | None = None
    version_tag: str = ""
    description: str = ""
    color: str = "bg-indigo-500"
    issue_seq: int = 100
    member_ids: list[int] = field(default_factory=list)
    creator_id: int | None = None
    interface_user_id: int | None = None
    tag_ids: list[int] = field(default_factory=list)
    workflow: list[WorkflowNode] = field(default_factory=default_workflow)
    row_version: int = 1
    created_at: datetime = field(default_factory=utc_now)

    def __post_init__(self) -> None:
        self.code = self.code.upper().strip()
        if not PROJECT_CODE_RE.match(self.code):
            raise DomainError(
                "INVALID_PROJECT_CODE",
                "项目编号必须为 2-6 位大写字母或数字",
                status_code=400,
                suggestion="例如 APP、IOT、ADM",
            )
        self.workflow = normalize_workflow(self.workflow)

    def allocate_issue_key(self) -> str:
        self.issue_seq += 1
        return f"{self.code}-{self.issue_seq}"

    def is_member(self, employee_id: int | None) -> bool:
        return employee_id is not None and employee_id in self.member_ids

    def get_workflow_node(self, status: str) -> WorkflowNode | None:
        for node in self.workflow:
            if node.status == status:
                return node
        return None

    def is_node_enabled(self, status: str) -> bool:
        node = self.get_workflow_node(status)
        return True if node is None else node.enabled

    def entry_status(self) -> str:
        for node in self.workflow:
            if node.enabled:
                return node.status
        return "OPEN"

    def update_workflow(self, raw_nodes: list[dict | WorkflowNode], active_user_ids: set[int] | None = None) -> None:
        normalized = normalize_workflow(raw_nodes)
        if active_user_ids is not None:
            for node in normalized:
                inactive = [uid for uid in node.user_ids if uid not in active_user_ids]
                if inactive:
                    raise DomainError(
                        "EMPLOYEE_INACTIVE",
                        f"状态节点「{node.label}」包含已离职或不存在的成员",
                        status_code=410,
                        detail={"inactiveUserIds": inactive, "status": node.status},
                        suggestion="请移除已离职成员后保存",
                    )
        self.workflow = normalized
