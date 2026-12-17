from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from enum import Enum

from app.domain.common import ActorContext, Channel, DomainError, utc_now
from app.domain.member import is_admin
from app.domain.project import Project
from app.domain.workflow import (
    get_custom_workflow_targets,
    get_next_workflow_targets,
    get_prev_workflow_node,
    get_status_meta,
    is_done_status,
)

MAX_TREE_DEPTH = 3


class IssueType(str, Enum):
    BUG = "BUG"
    REQUIREMENT = "REQUIREMENT"
    TASK = "TASK"
    SUGGESTION = "SUGGESTION"


class Priority(str, Enum):
    P0 = "P0"
    P1 = "P1"
    P2 = "P2"
    P3 = "P3"



class Env(str, Enum):
    PROD = "PROD"
    PRE = "PRE"
    TEST = "TEST"
    DEV = "DEV"


@dataclass(frozen=True)
class Assignment:
    employee_id: str
    is_primary: bool = False


@dataclass(frozen=True)
class ArtifactLink:
    label: str
    url: str


@dataclass
class TicketEvent:
    event_type: str  # CREATED|CLAIMED|ASSIGNED|STATUS_CHANGED|COMMENTED|ATTACHED|DETACHED|UPDATED
    operator_id: str
    source_channel: Channel
    client_name: str
    summary: str
    detail: str = ""
    is_auto: bool = False
    payload: dict = field(default_factory=dict)
    created_at: datetime = field(default_factory=utc_now)


@dataclass(frozen=True)
class ActionHint:
    action: str
    allowed: bool
    reason: str = ""


@dataclass
class Issue:
    id: int | None
    key: str
    project_id: str
    title: str
    reporter_id: str
    status: str = "OPEN"
    parent_issue_id: int | None = None
    issue_type: str = IssueType.BUG.value
    description: str = ""
    priority: str = Priority.P1.value
    env: str = Env.TEST.value
    version_tag: str = ""
    start_date: date | None = None
    due_date: date | None = None
    notify_enabled: bool = True
    use_project_workflow: bool = True
    resolution_note: str = ""
    artifact_links: list[dict[str, str]] = field(default_factory=list)
    images: list[dict[str, str]] = field(default_factory=list)
    resolved_at: datetime | None = None
    row_version: int = 1
    created_at: datetime = field(default_factory=utc_now)
    updated_at: datetime = field(default_factory=utc_now)
    assignees: list[Assignment] = field(default_factory=list)
    events: list[TicketEvent] = field(default_factory=list)

    def is_assignee(self, employee_id: str) -> bool:
        return any(a.employee_id == employee_id for a in self.assignees)

    def primary_assignee_id(self) -> str | None:
        for a in self.assignees:
            if a.is_primary:
                return a.employee_id
        return self.assignees[0].employee_id if self.assignees else None

    def _is_workflow_node_member(self, project: Project, employee_id: str, status_key: str | None = None) -> bool:
        node = project.get_workflow_node(status_key or self.status)
        return bool(node and node.enabled and employee_id in node.user_ids)

    @staticmethod
    def _is_project_lead(actor: ActorContext, project: Project | None) -> bool:
        return bool(project and project.interface_user_id and project.interface_user_id == actor.employee_id)

    def can_assign(self, actor: ActorContext, project: Project | None = None) -> bool:
        if project is not None:
            return self.can_view(actor, project)
        return actor.is_super_admin or is_admin(actor.role) or self.reporter_id == actor.employee_id

    def can_view(self, actor: ActorContext, project: Project) -> bool:
        """与列表/详情数据隔离保持一致：超管/管理员、报告人、经办人、项目负责人、项目成员或任意流程节点人员均可见。"""
        if actor.is_super_admin or is_admin(actor.role):
            return True
        if self.reporter_id == actor.employee_id or self.is_assignee(actor.employee_id):
            return True
        if self._is_project_lead(actor, project) or project.is_member(actor.employee_id):
            return True
        return any(actor.employee_id in n.user_ids for n in project.workflow)

    @staticmethod
    def _is_close_target(target: str, workflow: list[WorkflowNode]) -> bool:
        """判定目标状态是否为“关闭/终态验收”节点（排除开发侧的 RESOLVED/修好）。"""
        t = (target or "").strip().upper()
        if t in ("CLOSED", "REQ_DONE") or t.endswith("_CLOSED"):
            return True
        if t == "RESOLVED" or t.endswith("_RESOLVED"):
            return False
        meta = get_status_meta(target, workflow)
        lbl = meta.get("label", "")
        return meta.get("category") == "DONE" and any(k in lbl for k in ("关", "已完成"))

    def can_transition(self, target: str, actor: ActorContext, project: Project, allow_custom_jump: bool = False) -> bool:
        pool = get_custom_workflow_targets(self.status, project.workflow) if allow_custom_jump else get_next_workflow_targets(self.status, project.workflow)
        if target not in pool:
            return False
        if not project.is_node_enabled(target):
            return False
        if target == "CLOSED" and actor.channel == Channel.MCP:
            return False
        if self._is_close_target(target, project.workflow) and self.reporter_id != actor.employee_id:
            return False
        return self.can_view(actor, project)

    def claim(
        self,
        actor: ActorContext,
        project: Project,
        *,
        start_immediately: bool = True,
        comment: str = "",
        now: datetime | None = None,
    ) -> TicketEvent:
        ts = now or utc_now()
        if self.assignees:
            raise DomainError(
                "ALREADY_CLAIMED",
                f"工单 {self.key} 已被其他成员认领",
                status_code=409,
                detail={"primaryAssignee": self.primary_assignee_id()},
                suggestion="请刷新列表并选择其他待认领工单",
            )
        if is_done_status(self.status, project.workflow):
            raise DomainError(
                "INVALID_STATE",
                f"已完成/关闭的工单不支持认领，当前为 {self.status}",
                status_code=400,
                suggestion="请查看工单当前状态后再决定是否协同处理",
            )
        if not project.is_member(actor.employee_id) and not is_admin(actor.role) and not self._is_project_lead(actor, project):
            raise DomainError(
                "NOT_PROJECT_MEMBER",
                "仅项目成员可认领该项目下的无主工单",
                status_code=403,
                suggestion="请联系项目管理员将您加入项目成员后重试",
            )

        self.assignees = [Assignment(employee_id=actor.employee_id, is_primary=True)]
        if start_immediately and project.is_node_enabled("IN_PROGRESS"):
            self.status = "IN_PROGRESS"
        self.updated_at = ts
        ev = TicketEvent(
            event_type="CLAIMED",
            operator_id=actor.employee_id,
            source_channel=actor.channel,
            client_name=actor.client_name,
            summary=f"{actor.employee_name or actor.employee_id} 认领了工单，开始处理",
            detail=comment.strip(),
            created_at=ts,
        )
        self.events.insert(0, ev)
        return ev

    def assign(
        self,
        actor: ActorContext,
        assignees: list[Assignment],
        *,
        project: Project | None = None,
        inactive_ids: set[str] | None = None,
        now: datetime | None = None,
    ) -> TicketEvent:
        if not self.can_assign(actor, project):
            raise DomainError(
                "FORBIDDEN_ASSIGN",
                "仅项目主负责人、管理员或工单报告人可指派/调整经办人",
                status_code=403,
                suggestion="请联系项目主负责人、报告人或管理员调整经办人",
            )
        if inactive_ids:
            bad = [a.employee_id for a in assignees if a.employee_id in inactive_ids]
            if bad:
                raise DomainError(
                    "EMPLOYEE_INACTIVE",
                    "无法指派给已离职员工",
                    status_code=410,
                    detail={"inactiveEmployeeIds": bad},
                    suggestion="请从在职项目成员中重新选择经办人",
                )

        normalized: list[Assignment] = []
        seen: set[str] = set()
        for a in assignees:
            if a.employee_id not in seen:
                seen.add(a.employee_id)
                normalized.append(Assignment(employee_id=a.employee_id, is_primary=a.is_primary))
        if normalized and not any(a.is_primary for a in normalized):
            first = normalized[0]
            normalized[0] = Assignment(employee_id=first.employee_id, is_primary=True)
        elif sum(1 for a in normalized if a.is_primary) > 1:
            primary_seen = False
            fixed: list[Assignment] = []
            for a in normalized:
                is_p = a.is_primary and not primary_seen
                if is_p:
                    primary_seen = True
                fixed.append(Assignment(employee_id=a.employee_id, is_primary=is_p))
            normalized = fixed

        ts = now or utc_now()
        self.assignees = normalized
        self.updated_at = ts
        ev = TicketEvent(
            event_type="ASSIGNED",
            operator_id=actor.employee_id,
            source_channel=actor.channel,
            client_name=actor.client_name,
            summary="调整了经办人",
            payload={"assignees": [{"id": a.employee_id, "isPrimary": a.is_primary} for a in normalized]},
            created_at=ts,
        )
        self.events.insert(0, ev)
        return ev

    def transition_to(
        self,
        target: str,
        actor: ActorContext,
        project: Project,
        open_children_keys: list[str],
        *,
        note: str = "",
        artifact_links: list[dict[str, str]] | None = None,
        allow_custom_jump: bool = False,
        custom_assignees: list[Assignment] | None = None,
        inactive_ids: set[str] | None = None,
        is_auto: bool = False,
        now: datetime | None = None,
    ) -> tuple[TicketEvent, bool]:
        """Execute 5-step transition pipeline. Returns (TicketEvent, auto_assigned_by_workflow)."""
        ts = now or utc_now()
        # Step 1: Valid transition path
        if not is_auto:
            pool = get_custom_workflow_targets(self.status, project.workflow) if allow_custom_jump else get_next_workflow_targets(self.status, project.workflow)
            if target not in pool:
                raise DomainError(
                    "INVALID_TRANSITION",
                    f"不允许从 {self.status} 流转至 {target}",
                    status_code=400,
                    detail={"currentStatus": self.status, "allowedTargets": pool},
                    suggestion=f"可选目标状态为：{', '.join(pool) or '无'}",
                )

        # Step 2: Workflow node enabled
        if not project.is_node_enabled(target):
            raise DomainError(
                "NODE_DISABLED",
                f"目标状态节点 {target} 在项目中已停用",
                status_code=403,
                suggestion="请联系项目管理员在流程编排中启用该节点",
            )

        # Step 3: Role & Channel permissions (MCP close guard + reporter-only close guard)
        if self._is_close_target(target, project.workflow) and actor.channel == Channel.MCP:
            raise DomainError(
                "FORBIDDEN_MCP_CLOSE",
                "MCP 渠道禁止直接关闭工单，验收闸口保留给人工确认",
                status_code=403,
                suggestion="请先流转为 RESOLVED 并通知报告人，由人工在 Web 端或企微确认关闭",
            )
        if not is_auto and self._is_close_target(target, project.workflow) and self.reporter_id != actor.employee_id:
            raise DomainError(
                "FORBIDDEN_CLOSE_NOT_REPORTER",
                "仅工单提出人可执行关闭操作，请联系提出人验收关闭",
                status_code=403,
                suggestion="请联系工单提出人进行最终验收并关闭工单",
            )
        if not is_auto and not self.can_transition(target, actor, project, allow_custom_jump=allow_custom_jump):
            raise DomainError(
                "FORBIDDEN_TRANSITION",
                f"当前操作人无权将工单流转至 {target}",
                status_code=403,
                suggestion="关闭/重开需报告人、管理员或节点配置人员；推进需经办人或管理员",
            )

        # Step 4: Parent-child blocking guard (Q1=A)
        if (is_done_status(target, project.workflow) or target in ("RESOLVED", "CLOSED")) and open_children_keys:
            raise DomainError(
                "PARENT_BLOCKED_BY_CHILDREN",
                "存在未关闭的原子工单，无法流转为已完成/已解决",
                status_code=409,
                detail={"openChildrenKeys": list(open_children_keys)},
                suggestion=f"请先完成并关闭 {', '.join(open_children_keys)} 后再重试",
            )

        # Step 5: Optional resolution note for RESOLVED
        clean_note = (note or "").strip()

        prev_status = self.status
        prev_meta = get_status_meta(prev_status, project.workflow)
        prev_node = get_prev_workflow_node(self.status, project.workflow)
        is_reject_prev = bool(prev_node and prev_node.status == target)
        next_targets = get_next_workflow_targets(self.status, project.workflow)
        is_custom_jump = bool(allow_custom_jump and not is_reject_prev and target not in next_targets)

        # Apply state change
        self.status = target
        if clean_note and target == "RESOLVED":
            self.resolution_note = clean_note
        if target == "RESOLVED":
            self.resolved_at = ts
        if artifact_links:
            self.artifact_links = [*self.artifact_links, *artifact_links]

        # Apply explicit custom_assignees if provided (workflow node auto-assign removed)
        auto_assigned = False
        if custom_assignees is not None:
            if inactive_ids:
                bad = [a.employee_id for a in custom_assignees if a.employee_id in inactive_ids]
                if bad:
                    raise DomainError("EMPLOYEE_INACTIVE", "所选指派人包含已离职员工", status_code=410)
            normalized_custom: list[Assignment] = []
            seen_ids: set[str] = set()
            for a in custom_assignees:
                if a.employee_id not in seen_ids:
                    seen_ids.add(a.employee_id)
                    normalized_custom.append(Assignment(employee_id=a.employee_id, is_primary=a.is_primary))
            if normalized_custom and not any(a.is_primary for a in normalized_custom):
                first = normalized_custom[0]
                normalized_custom[0] = Assignment(employee_id=first.employee_id, is_primary=True)
            self.assignees = normalized_custom

        self.updated_at = ts
        meta = get_status_meta(target, project.workflow)
        action_summary = f"将状态变更为：「{prev_meta['label']}」→「{meta['label']}」"
        ev = TicketEvent(
            event_type="STATUS_CHANGED",
            operator_id=actor.employee_id,
            source_channel=actor.channel,
            client_name=actor.client_name,
            is_auto=is_auto,
            summary=action_summary + ("（系统自动）" if is_auto else ""),
            detail=clean_note,
            payload={
                "fromStatus": prev_status,
                "target": target,
                "allowCustomJump": bool(allow_custom_jump),
                "autoAssigned": auto_assigned,
                "assignees": [{"id": a.employee_id, "isPrimary": a.is_primary} for a in self.assignees],
                "artifactLinks": artifact_links or [],
            },
            created_at=ts,
        )
        self.events.insert(0, ev)
        return ev, auto_assigned

    def add_comment(
        self,
        actor: ActorContext,
        project: Project,
        content: str,
        *,
        artifact_links: list[dict[str, str]] | None = None,
        now: datetime | None = None,
    ) -> TicketEvent:
        text = (content or "").strip()
        if not text:
            raise DomainError("EMPTY_COMMENT", "进展说明不能为空", status_code=400, suggestion="请输入有效说明内容")
        if not self.can_view(actor, project):
            raise DomainError("FORBIDDEN_COMMENT", "无权在该工单下发表评论", status_code=403)
        ts = now or utc_now()
        if artifact_links:
            self.artifact_links = [*self.artifact_links, *artifact_links]
        self.updated_at = ts
        ev = TicketEvent(
            event_type="COMMENTED",
            operator_id=actor.employee_id,
            source_channel=actor.channel,
            client_name=actor.client_name,
            summary="添加了评论",
            detail=text,
            payload={"artifactLinks": artifact_links or []},
            created_at=ts,
        )
        self.events.insert(0, ev)
        return ev

    def attach_to(
        self,
        parent: "Issue",
        actor: ActorContext,
        *,
        descendant_ids: set[int],
        parent_depth: int,
        self_subtree_height: int,
        parent_workflow=None,
        now: datetime | None = None,
    ) -> TicketEvent:
        if self.id is not None and parent.id == self.id:
            raise DomainError("CYCLE_DETECTED", "不能挂靠到自己", status_code=400)
        if self.project_id != parent.project_id:
            raise DomainError("PROJECT_MISMATCH", "父工单与原子工单必须属于同一项目", status_code=400)
        if is_done_status(parent.status, parent_workflow):
            raise DomainError("PARENT_CLOSED", "父工单已解决或关闭，不能新增原子工单", status_code=400)
        if parent.reporter_id != actor.employee_id:
            raise DomainError("FORBIDDEN_ATTACH", "仅父工单创建人可添加子工单", status_code=403)
        if parent.id is not None and parent.id in descendant_ids:
            raise DomainError("CYCLE_DETECTED", "不能挂到自己或自己的后代下（循环引用）", status_code=400)
        if parent_depth + self_subtree_height > MAX_TREE_DEPTH:
            raise DomainError("DEPTH_EXCEEDED", f"组合层级最多 {MAX_TREE_DEPTH} 层", status_code=400)

        ts = now or utc_now()
        self.parent_issue_id = parent.id
        self.updated_at = ts
        ev = TicketEvent(
            event_type="ATTACHED",
            operator_id=actor.employee_id,
            source_channel=actor.channel,
            client_name=actor.client_name,
            summary=f"挂靠到 {parent.key} 成为原子工单",
            created_at=ts,
        )
        self.events.insert(0, ev)
        return ev

    def detach(self, actor: ActorContext, *, now: datetime | None = None) -> TicketEvent:
        if self.parent_issue_id is None:
            raise DomainError("NOT_ATTACHED", "该工单当前已是独立顶层工单", status_code=400)
        ts = now or utc_now()
        self.parent_issue_id = None
        self.updated_at = ts
        ev = TicketEvent(
            event_type="DETACHED",
            operator_id=actor.employee_id,
            source_channel=actor.channel,
            client_name=actor.client_name,
            summary="移出组合，成为独立工单",
            created_at=ts,
        )
        self.events.insert(0, ev)
        return ev

    @staticmethod
    def validate_create_subticket(
        actor: ActorContext,
        parent: "Issue",
        parent_depth: int,
        parent_workflow=None,
        project: Project | None = None,
    ) -> None:
        if is_done_status(parent.status, parent_workflow):
            raise DomainError("PARENT_CLOSED", "父工单已解决或关闭，不能拆解原子工单", status_code=400)
        if parent_depth >= MAX_TREE_DEPTH:
            raise DomainError("DEPTH_EXCEEDED", f"组合层级最多 {MAX_TREE_DEPTH} 层", status_code=400)
        if parent.reporter_id != actor.employee_id:
            raise DomainError("FORBIDDEN_SUBTASK", "仅父工单创建人可添加子工单", status_code=403)

    @classmethod
    def duplicate_from(
        cls,
        source: "Issue",
        new_key: str,
        actor: ActorContext,
        *,
        now: datetime | None = None,
    ) -> tuple["Issue", TicketEvent]:
        """Rich domain factory: create a new OPEN copy inheriting key attributes, assignees & images."""
        ts = now or utc_now()
        copy = cls(
            id=None,
            key=new_key,
            project_id=source.project_id,
            parent_issue_id=source.parent_issue_id,
            issue_type=source.issue_type,
            title=f"{source.title} (副本)",
            description=source.description,
            status="OPEN",
            priority=source.priority,
            env=source.env,
            version_tag=source.version_tag,
            start_date=source.start_date,
            due_date=source.due_date,
            reporter_id=actor.employee_id,
            notify_enabled=source.notify_enabled,
            use_project_workflow=source.use_project_workflow,
            resolution_note="",
            artifact_links=[],
            images=list(source.images[:5]),
            resolved_at=None,
            row_version=1,
            created_at=ts,
            updated_at=ts,
            assignees=list(source.assignees),
        )
        ev = TicketEvent(
            event_type="CREATED",
            operator_id=actor.employee_id,
            source_channel=actor.channel,
            client_name=actor.client_name,
            summary=f"由 {source.key} 复制创建工单 {new_key}",
            created_at=ts,
        )
        copy.events.insert(0, ev)
        return copy, ev

    def available_actions(self, actor: ActorContext, project: Project, open_children_keys: list[str]) -> list[ActionHint]:
        hints: list[ActionHint] = []
        is_lead = self._is_project_lead(actor, project)
        can_claim = self.status == "OPEN" and not self.assignees and (project.is_member(actor.employee_id) or is_admin(actor.role) or is_lead)
        hints.append(ActionHint("CLAIM", can_claim, "" if can_claim else "仅项目成员可认领待处理且无主工单"))

        can_comment = is_admin(actor.role) or is_lead or self.reporter_id == actor.employee_id or self.is_assignee(actor.employee_id) or project.is_member(actor.employee_id)
        hints.append(ActionHint("COMMENT", can_comment, "" if can_comment else "无评论权限"))

        ordered_targets: list[str] = []
        for t in ("IN_PROGRESS", "RESOLVED", "CLOSED", *get_next_workflow_targets(self.status, project.workflow)):
            if t not in ordered_targets:
                ordered_targets.append(t)

        for target in ordered_targets:
            if not project.is_node_enabled(target):
                hints.append(ActionHint(target, False, f"节点 {target} 未启用"))
                continue
            if target == "CLOSED" and actor.channel == Channel.MCP:
                hints.append(ActionHint(target, False, "MCP 渠道禁止关闭工单"))
                continue
            if (is_done_status(target, project.workflow) or target in ("RESOLVED", "CLOSED")) and open_children_keys:
                hints.append(ActionHint(target, False, f"存在未关闭原子项 {', '.join(open_children_keys)}"))
                continue
            allowed = self.can_transition(target, actor, project, allow_custom_jump=False)
            hints.append(ActionHint(target, allowed, "" if allowed else "当前状态路径或角色权限不支持"))
        return hints
