from __future__ import annotations

import re
import uuid
from typing import Any

from app.application.helpers import record_platform_audit
from app.domain.common import ActorContext, DomainError, utc_now
from app.domain.member import is_admin
from app.domain.workflow import default_workflow, normalize_workflow
from app.infrastructure.orm.models import EmployeeModel, IssueModel, WorkflowTemplateModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

ISSUE_TYPE_CODE_RE = re.compile(r"^[A-Z0-9_]{2,20}$")

ISSUE_TYPE_TEMPLATES: tuple[dict[str, str], ...] = (
    {
        "issue_type": "BUG",
        "name": "缺陷 (Bug)",
        "description": "缺陷修复标准流转：待处理 → 处理中 → 已解决 → 已关闭，可按需追加验证/回归节点并挂载默认处理人。",
    },
    {
        "issue_type": "REQUIREMENT",
        "name": "需求",
        "description": "产品与业务需求研发流转：支持自由增加评审、开发、测试、验收等自定义状态节点。",
    },
    {
        "issue_type": "TASK",
        "name": "任务",
        "description": "研发与运维常规任务执行流转，可配置各阶段默认负责人与主责人。",
    },
    {
        "issue_type": "SUGGESTION",
        "name": "优化建议",
        "description": "体验改进与技术债优化流转，支持评估、排期与闭环跟踪。",
    },
)

ISSUE_TYPE_ORDER = {item["issue_type"]: idx for idx, item in enumerate(ISSUE_TYPE_TEMPLATES)}


def _serialize_template(m: WorkflowTemplateModel) -> dict[str, Any]:
    return {
        "id": m.id,
        "issueType": m.issue_type,
        "name": m.name,
        "description": m.description,
        "nodes": list(m.nodes or []),
        "rowVersion": m.row_version,
        "updatedAt": m.updated_at.isoformat() if m.updated_at else None,
    }


async def _validate_nodes(
    session: AsyncSession,
    raw_nodes: list[dict[str, Any]],
    *,
    exclude_issue_type: str | None = None,
) -> list[dict[str, Any]]:
    if not raw_nodes:
        return []
    seen_in_req: set[str] = set()
    for item in raw_nodes or []:
        st = str((item or {}).get("status") or "").strip()
        if not st:
            continue
        if st in seen_in_req:
            raise DomainError(
                "DUPLICATE_STATUS_CODE",
                f"状态码「{st}」在当前工单类型中重复，请保持唯一",
                status_code=400,
            )
        seen_in_req.add(st)

    # 校验跨工单类型全局唯一性
    other_rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
    norm_exclude = (exclude_issue_type or "").strip().upper()
    used_by_other: dict[str, str] = {}
    for row in other_rows:
        if (row.issue_type or "").strip().upper() == norm_exclude:
            continue
        for n in row.nodes or []:
            st = str((n or {}).get("status") or "").strip()
            if st and st not in used_by_other:
                used_by_other[st] = row.name or row.issue_type

    active_emps = set(
        (await session.execute(select(EmployeeModel.id).where(EmployeeModel.status == "active"))).scalars().all()
    )
    normalized = normalize_workflow(raw_nodes)
    for node in normalized:
        if node.status in used_by_other:
            raise DomainError(
                "STATUS_CODE_CONFLICT",
                f"状态码「{node.status}」已被工单类型「{used_by_other[node.status]}」占用，不同工单类型的状态码必须全局唯一",
                status_code=409,
                detail={"status": node.status, "conflictType": used_by_other[node.status]},
            )
        inactive = [uid for uid in node.user_ids if uid not in active_emps]
        if inactive:
            raise DomainError(
                "EMPLOYEE_INACTIVE",
                f"状态节点「{node.label}」包含已离职或不存在的成员",
                status_code=410,
                detail={"inactiveUserIds": inactive, "status": node.status},
                suggestion="请移除已离职成员后保存",
            )
    return [n.to_dict() for n in normalized]


REQUIREMENT_DEFAULT_NODES: list[dict[str, Any]] = [
    {"status": "REQ_TO_DEFINE", "label": "需求待定义", "color": "slate", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
    {"status": "REQ_PLAN_CONFIRM", "label": "方案待确认", "color": "violet", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
    {"status": "REQ_PROTOCOL_CONFIRM", "label": "协议待确认", "color": "amber", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
    {"status": "REQ_RESOURCE_WAIT", "label": "资源待提供", "color": "rose", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
    {"status": "REQ_IN_PROGRESS", "label": "实现中", "color": "blue", "category": "IN_PROGRESS", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
    {"status": "REQ_VEHICLE_TEST", "label": "需上车实测", "color": "indigo", "category": "IN_PROGRESS", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
    {"status": "REQ_DONE", "label": "已完成", "color": "emerald", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
]


def _make_type_default_nodes(issue_type: str) -> list[dict[str, Any]]:
    """按工单类型生成全局唯一状态码的默认节点集合。"""
    code = issue_type.strip().upper()
    if code == "BUG":
        return [n.to_dict() for n in default_workflow()]
    if code == "REQUIREMENT":
        return [dict(n) for n in REQUIREMENT_DEFAULT_NODES]
    return [
        {**n.to_dict(), "status": f"{code}_{n.status}", "isBuiltIn": False}
        for n in default_workflow()
    ]


class WorkflowService:
    """按工单类型管理全局状态节点编排模板（支持工单类型的增删改查）。"""

    @staticmethod
    async def ensure_defaults(session: AsyncSession) -> None:
        total = await session.scalar(select(func.count(WorkflowTemplateModel.id)))
        if total and total > 0:
            return
        now = utc_now()
        for meta in ISSUE_TYPE_TEMPLATES:
            session.add(
                WorkflowTemplateModel(
                    issue_type=meta["issue_type"],
                    name=meta["name"],
                    description=meta["description"],
                    nodes=_make_type_default_nodes(meta["issue_type"]),
                    row_version=1,
                    updated_at=now,
                )
            )
        await session.commit()

    @staticmethod
    async def get_global_statuses(session: AsyncSession) -> list[dict[str, Any]]:
        """获取全局唯一一份状态枚举值（与工单类型解耦）。"""
        await WorkflowService.ensure_defaults(session)
        rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        # 优先取最近更新且非空的节点集合，兼容历史按类型分别保存过的环境
        valid_rows = [r for r in rows if r.nodes]
        if valid_rows:
            valid_rows.sort(
                key=lambda r: (
                    r.updated_at.timestamp() if r.updated_at else 0.0,
                    len(r.nodes or []),
                ),
                reverse=True,
            )
            return list(valid_rows[0].nodes)
        return [n.to_dict() for n in default_workflow()]

    @staticmethod
    async def update_global_statuses(
        session: AsyncSession,
        actor: ActorContext,
        raw_nodes: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """保存全局唯一一份状态枚举值，并同步应用到所有模板记录。"""
        if not is_admin(actor.role) and not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅技术负责人或项目经理可修改全局状态枚举", status_code=403)

        await WorkflowService.ensure_defaults(session)
        cleaned_input = [
            {**(n or {}), "userIds": [], "primaryId": None}
            for n in (raw_nodes or [])
            if isinstance(n, dict)
        ]
        nodes = await _validate_nodes(session, cleaned_input)
        now = utc_now()
        rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        for r in rows:
            r.nodes = nodes
            r.row_version += 1
            r.updated_at = now

        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="CONFIG",
            target_key="GLOBAL_STATUS",
            target_name="全局状态枚举",
            summary=f"更新了全局状态枚举（共 {len(nodes)} 项）",
        )
        await session.commit()
        return nodes

    @staticmethod
    async def _sync_bug_to_req_task_once(session: AsyncSession) -> None:
        """一次性将缺陷(BUG)当前状态节点同步给需求(REQUIREMENT)与任务(TASK)，之后各类型仍可独立自定义。"""
        from app.infrastructure.orm.models import AppConfigModel

        flag_key = "wf_sync_bug_to_req_task_v1"
        flag = await session.scalar(select(AppConfigModel).where(AppConfigModel.key == flag_key))
        if flag is not None:
            return
        rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        by_type = {(r.issue_type or "").upper(): r for r in rows}
        bug = by_type.get("BUG")
        if bug and bug.nodes:
            now = utc_now()
            bug_nodes = list(bug.nodes)
            for target_code in ("REQUIREMENT", "TASK"):
                target = by_type.get(target_code)
                if target is not None:
                    target.nodes = bug_nodes
                    target.row_version += 1
                    target.updated_at = now
        session.add(AppConfigModel(key=flag_key, value_json={"done": True}))
        await session.commit()

    @staticmethod
    async def _apply_requirement_7_nodes_once(session: AsyncSession) -> None:
        """一次性将工单类型「需求(REQUIREMENT)」配置为 7 个标准原子状态，后续仍可自由编辑。"""
        from app.infrastructure.orm.models import AppConfigModel

        flag_key = "wf_req_7_nodes_v1"
        flag = await session.scalar(select(AppConfigModel).where(AppConfigModel.key == flag_key))
        if flag is not None:
            return
        req_row = await session.scalar(select(WorkflowTemplateModel).where(WorkflowTemplateModel.issue_type == "REQUIREMENT"))
        if req_row is not None:
            req_row.nodes = [dict(n) for n in REQUIREMENT_DEFAULT_NODES]
            req_row.row_version += 1
            req_row.updated_at = utc_now()
        session.add(AppConfigModel(key=flag_key, value_json={"done": True}))
        await session.commit()

    @staticmethod
    async def _ensure_unique_status_codes_once(session: AsyncSession) -> None:
        """一次性迁移：确保所有工单类型的状态码全局唯一，并同步迁移已有工单状态。"""
        from app.infrastructure.orm.models import AppConfigModel
        from sqlalchemy import update

        flag_key = "wf_unique_status_codes_v2"
        if await session.scalar(select(AppConfigModel).where(AppConfigModel.key == flag_key)) is not None:
            return

        rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        rows.sort(key=lambda r: (ISSUE_TYPE_ORDER.get(r.issue_type, 999), r.issue_type))
        used_codes: set[str] = set()
        now = utc_now()

        req_old_to_new = {
            "OPEN": "REQ_TO_DEFINE",
            "CUSTOM_PLAN_CONFIRM": "REQ_PLAN_CONFIRM",
            "CUSTOM_PROTOCOL_CONFIRM": "REQ_PROTOCOL_CONFIRM",
            "CUSTOM_RESOURCE_WAIT": "REQ_RESOURCE_WAIT",
            "IN_PROGRESS": "REQ_IN_PROGRESS",
            "RESOLVED": "REQ_VEHICLE_TEST",
            "CLOSED": "REQ_DONE",
        }

        for r in rows:
            tcode = (r.issue_type or "").strip().upper()
            if tcode == "REQUIREMENT":
                r.nodes = [dict(n) for n in REQUIREMENT_DEFAULT_NODES]
                r.row_version += 1
                r.updated_at = now
                for n in r.nodes:
                    used_codes.add(n["status"])
                for old_st, new_st in req_old_to_new.items():
                    await session.execute(
                        update(IssueModel)
                        .where(IssueModel.type == "REQUIREMENT", IssueModel.status == old_st)
                        .values(status=new_st)
                    )
                continue

            changed = False
            new_nodes: list[dict[str, Any]] = []
            rename_map: dict[str, str] = {}
            for raw_n in r.nodes or []:
                n = dict(raw_n)
                st = str(n.get("status") or "").strip()
                if not st:
                    continue
                if st in used_codes:
                    candidate = f"{tcode}_{st}"
                    idx = 2
                    while candidate in used_codes:
                        candidate = f"{tcode}_{st}_{idx}"
                        idx += 1
                    rename_map[st] = candidate
                    n["status"] = candidate
                    n["isBuiltIn"] = False
                    changed = True
                    st = candidate
                used_codes.add(st)
                new_nodes.append(n)

            if changed:
                r.nodes = new_nodes
                r.row_version += 1
                r.updated_at = now
                for old_st, new_st in rename_map.items():
                    await session.execute(
                        update(IssueModel)
                        .where(IssueModel.type == tcode, IssueModel.status == old_st)
                        .values(status=new_st)
                    )

        session.add(AppConfigModel(key=flag_key, value_json={"done": True}))
        await session.commit()

    @staticmethod
    async def _cleanup_task_issues_once(session: AsyncSession) -> None:
        """一次性清理所有类型为 TASK（任务）的工单及其关联记录。"""
        from app.infrastructure.orm.models import (
            AppConfigModel,
            AssignmentModel,
            IssueDetailModel,
            NotificationModel,
            TicketEventModel,
        )
        from sqlalchemy import delete, update

        flag_key = "cleanup_task_issues_v1"
        if await session.scalar(select(AppConfigModel).where(AppConfigModel.key == flag_key)) is not None:
            return

        task_ids = list(
            (await session.execute(select(IssueModel.id).where(IssueModel.type == "TASK"))).scalars().all()
        )
        if task_ids:
            await session.execute(
                update(IssueModel).where(IssueModel.parent_issue_id.in_(task_ids)).values(parent_issue_id=None)
            )
            await session.execute(delete(NotificationModel).where(NotificationModel.issue_id.in_(task_ids)))
            await session.execute(delete(TicketEventModel).where(TicketEventModel.issue_id.in_(task_ids)))
            await session.execute(delete(AssignmentModel).where(AssignmentModel.issue_id.in_(task_ids)))
            await session.execute(delete(IssueDetailModel).where(IssueDetailModel.issue_id.in_(task_ids)))
            await session.execute(delete(IssueModel).where(IssueModel.id.in_(task_ids)))

        session.add(AppConfigModel(key=flag_key, value_json={"deleted": len(task_ids)}))
        await session.commit()

    @staticmethod
    async def list_templates(session: AsyncSession) -> list[dict[str, Any]]:
        await WorkflowService.ensure_defaults(session)
        await WorkflowService._sync_bug_to_req_task_once(session)
        await WorkflowService._apply_requirement_7_nodes_once(session)
        await WorkflowService._ensure_unique_status_codes_once(session)
        await WorkflowService._cleanup_task_issues_once(session)
        rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        rows.sort(key=lambda r: (ISSUE_TYPE_ORDER.get(r.issue_type, 999), r.issue_type))
        return [_serialize_template(r) for r in rows]

    @staticmethod
    async def create_template(
        session: AsyncSession,
        actor: ActorContext,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        if not is_admin(actor.role) and not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅技术负责人或项目经理可新增工单类型", status_code=403)

        await WorkflowService.ensure_defaults(session)
        name = str(payload.get("name") or "").strip()
        if not name:
            raise DomainError("INVALID_NAME", "工单类型名称不能为空", status_code=400)
        name = name[:64]

        raw_code = str(payload.get("issueType") or "").strip().upper()
        if raw_code:
            if not ISSUE_TYPE_CODE_RE.match(raw_code):
                raise DomainError(
                    "INVALID_ISSUE_TYPE",
                    "工单类型编码需为 2-20 位大写字母、数字或下划线（如 INCIDENT）",
                    status_code=400,
                )
            code = raw_code
        else:
            code = f"TYPE_{uuid.uuid4().hex[:6].upper()}"

        if await session.scalar(select(WorkflowTemplateModel).where(WorkflowTemplateModel.issue_type == code)):
            raise DomainError("ISSUE_TYPE_EXISTS", f"工单类型编码 {code} 已存在", status_code=409)

        description = str(payload.get("description") or "").strip()
        raw_nodes = payload.get("nodes")
        if raw_nodes:
            nodes = await _validate_nodes(session, raw_nodes, exclude_issue_type=code)
        else:
            nodes = _make_type_default_nodes(code)

        m = WorkflowTemplateModel(
            issue_type=code,
            name=name,
            description=description,
            nodes=nodes,
            row_version=1,
            updated_at=utc_now(),
        )
        session.add(m)
        await session.flush()
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="CREATE",
            module="CONFIG",
            target_key=m.issue_type,
            target_name=m.name,
            summary=f"新增了工单类型「{m.name}」({m.issue_type})",
        )
        await session.commit()
        return _serialize_template(m)

    @staticmethod
    async def update_template(
        session: AsyncSession,
        issue_type: str,
        actor: ActorContext,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        if not is_admin(actor.role) and not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅技术负责人或项目经理可修改工单类型与状态编排", status_code=403)

        norm_type = issue_type.strip().upper()
        await WorkflowService.ensure_defaults(session)
        m = await session.scalar(select(WorkflowTemplateModel).where(WorkflowTemplateModel.issue_type == norm_type))
        if not m:
            raise DomainError("WORKFLOW_TEMPLATE_NOT_FOUND", f"工单类型 {norm_type} 不存在", status_code=404)

        if "name" in payload and payload["name"] is not None:
            new_name = str(payload["name"]).strip()
            if not new_name:
                raise DomainError("INVALID_NAME", "工单类型名称不能为空", status_code=400)
            m.name = new_name[:64]

        if "description" in payload and payload["description"] is not None:
            m.description = str(payload["description"]).strip()

        raw_nodes = payload.get("nodes")
        if raw_nodes is not None:
            m.nodes = await _validate_nodes(session, raw_nodes, exclude_issue_type=norm_type)

        m.row_version += 1
        m.updated_at = utc_now()

        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="CONFIG",
            target_key=m.issue_type,
            target_name=f"{m.name} 状态编排",
            summary=f"更新了工单类型「{m.name}」({m.issue_type}) 的配置与状态编排",
        )
        await session.commit()
        return _serialize_template(m)

    @staticmethod
    async def delete_template(
        session: AsyncSession,
        issue_type: str,
        actor: ActorContext,
    ) -> None:
        if not is_admin(actor.role) and not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅技术负责人或项目经理可删除工单类型", status_code=403)

        norm_type = issue_type.strip().upper()
        await WorkflowService.ensure_defaults(session)
        m = await session.scalar(select(WorkflowTemplateModel).where(WorkflowTemplateModel.issue_type == norm_type))
        if not m:
            raise DomainError("WORKFLOW_TEMPLATE_NOT_FOUND", f"工单类型 {norm_type} 不存在", status_code=404)

        total_types = await session.scalar(select(func.count(WorkflowTemplateModel.id)))
        if (total_types or 0) <= 1:
            raise DomainError("LAST_ISSUE_TYPE", "系统至少需要保留一个工单类型", status_code=400)

        used_cnt = await session.scalar(select(func.count(IssueModel.id)).where(IssueModel.type == norm_type))
        if used_cnt and used_cnt > 0:
            raise DomainError(
                "ISSUE_TYPE_IN_USE",
                f"工单类型「{m.name}」下仍有 {used_cnt} 条关联工单，请先修改或清理后再删除",
                status_code=409,
            )

        t_code, t_name = m.issue_type, m.name
        await session.delete(m)
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="DELETE",
            module="CONFIG",
            target_key=t_code,
            target_name=t_name,
            summary=f"删除了工单类型「{t_name}」({t_code})",
        )
        await session.commit()
