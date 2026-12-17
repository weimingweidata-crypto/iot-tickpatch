from __future__ import annotations

from typing import Any

from app.application.helpers import (
    coerce_int_id_list,
    invalidate_projects_cache,
    is_project_related_to_user,
    model_to_project,
    record_platform_audit,
    resolve_employee_id,
    resolve_project_id,
)
from app.domain.common import ActorContext, DomainError, utc_now
from app.domain.member import is_admin
from app.domain.project import Project
from app.infrastructure.orm.models import (
    AssignmentModel,
    CommandActionLogModel,
    EmployeeModel,
    IssueDetailModel,
    IssueModel,
    NotificationModel,
    PlatformAuditLogModel,
    ProjectModel,
    TicketEventModel,
)
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession


def _serialize_project(p: ProjectModel, issue_count: int = 0) -> dict[str, Any]:
    return {
        "id": p.id,
        "parentId": getattr(p, "parent_id", None),
        "code": p.code,
        "name": p.name,
        "versionTag": getattr(p, "version_tag", "") or "",
        "description": p.description,
        "color": p.color,
        "issueSeq": p.issue_seq,
        "memberIds": coerce_int_id_list(p.member_ids),
        "creatorId": getattr(p, "creator_id", None) if getattr(p, "creator_id", None) is not None else p.interface_user_id,
        "interfaceUserId": p.interface_user_id,
        "tagIds": coerce_int_id_list(p.tag_ids),
        "workflow": list(p.workflow or []),
        "rowVersion": p.row_version,
        "issueCount": issue_count,
        "createdAt": p.created_at.isoformat() if p.created_at else None,
    }


async def _resolve_member_id_list(session: AsyncSession, raw_ids: list | None) -> list[int]:
    out: list[int] = []
    for item in raw_ids or []:
        eid = await resolve_employee_id(session, item)
        if eid is not None and eid not in out:
            out.append(eid)
    return out


class ProjectService:
    @staticmethod
    async def check_name_duplicate(
        session: AsyncSession,
        raw_name: str,
        *,
        exclude_id: int | str | None = None,
    ) -> dict[str, Any]:
        clean_name = (raw_name or "").strip()
        if not clean_name:
            return {"exists": False, "conflictId": None, "conflictName": None}
        stmt = select(ProjectModel.id, ProjectModel.name).where(
            func.lower(func.trim(ProjectModel.name)) == clean_name.lower()
        )
        if exclude_id is not None and str(exclude_id).strip() != "":
            resolved_exclude = await resolve_project_id(session, exclude_id)
            if resolved_exclude is not None:
                stmt = stmt.where(ProjectModel.id != resolved_exclude)
        row = (await session.execute(stmt.limit(1))).first()
        if row:
            return {"exists": True, "conflictId": row[0], "conflictName": row[1]}
        return {"exists": False, "conflictId": None, "conflictName": None}

    @staticmethod
    async def _validate_unique_name(
        session: AsyncSession,
        raw_name: str,
        *,
        exclude_id: int | None = None,
    ) -> str:
        clean_name = (raw_name or "").strip()
        if not clean_name:
            raise DomainError("INVALID_PROJECT_NAME", "项目名称不能为空", status_code=400)
        dup = await ProjectService.check_name_duplicate(session, clean_name, exclude_id=exclude_id)
        if dup["exists"]:
            raise DomainError(
                "PROJECT_NAME_EXISTS",
                f"项目名称「{clean_name}」已存在（#{dup['conflictId']}），请使用其他名称",
                status_code=409,
            )
        return clean_name

    @staticmethod
    async def _allocate_auto_code(session: AsyncSession) -> str:
        existing_codes = set((await session.execute(select(ProjectModel.code))).scalars().all())
        for idx in range(1, 10000):
            cand = f"P{idx:02d}" if idx < 100 else f"P{idx}"
            if cand not in existing_codes:
                return cand
        raise DomainError("PROJECT_CODE_EXHAUSTED", "自动分配项目内部编号失败", status_code=500)

    @staticmethod
    async def _validate_parent_id(
        session: AsyncSession,
        parent_id: int | str | None,
        *,
        self_id: int | None = None,
    ) -> int | None:
        if parent_id is None or str(parent_id).strip() == "":
            return None
        pid = await resolve_project_id(session, parent_id)
        if pid is None:
            raise DomainError("PARENT_PROJECT_NOT_FOUND", f"上级项目 {parent_id} 不存在", status_code=404)
        if self_id is not None and pid == self_id:
            raise DomainError("INVALID_PARENT_PROJECT", "不能将项目自身设为上级项目", status_code=400)
        if self_id is not None:
            all_rows = list((await session.execute(select(ProjectModel.id, ProjectModel.parent_id))).all())
            parent_map = {r[0]: r[1] for r in all_rows}
            cur: int | None = pid
            visited: set[int] = set()
            while cur is not None and cur not in visited:
                if cur == self_id:
                    raise DomainError("PROJECT_CYCLE_DETECTED", "不能将项目挂载到自己的子项目下", status_code=400)
                visited.add(cur)
                cur = parent_map.get(cur)
        return pid

    @staticmethod
    async def _validate_parent_creator(
        session: AsyncSession,
        parent_id: int | None,
        actor: ActorContext,
    ) -> None:
        if parent_id is None:
            return
        parent_m = await session.get(ProjectModel, parent_id)
        if not parent_m:
            raise DomainError("PARENT_PROJECT_NOT_FOUND", f"上级项目 {parent_id} 不存在", status_code=404)
        owner_id = parent_m.creator_id if parent_m.creator_id is not None else parent_m.interface_user_id
        if owner_id is None or owner_id != actor.employee_id:
            creator_name = None
            if owner_id is not None:
                emp = await session.get(EmployeeModel, owner_id)
                creator_name = emp.name if emp else str(owner_id)
            msg = (
                f"仅父项目「{parent_m.name}」的创建人（{creator_name}）可创建子项目"
                if creator_name
                else f"仅父项目「{parent_m.name}」的创建人可创建子项目"
            )
            raise DomainError("FORBIDDEN_SUBPROJECT", msg, status_code=403)

    @staticmethod
    async def list_projects(
        session: AsyncSession,
        q: str = "",
        actor: ActorContext | None = None,
    ) -> list[dict[str, Any]]:
        projects = list((await session.execute(select(ProjectModel).order_by(ProjectModel.created_at.desc()))).scalars().all())
        counts_res = await session.execute(select(IssueModel.project_id, func.count(IssueModel.id)).group_by(IssueModel.project_id))
        counts = dict(counts_res.all())
        kw = q.strip().lower()
        out = []
        for p in projects:
            if actor and not is_project_related_to_user(p, actor.employee_id, is_super_admin=actor.is_super_admin):
                continue
            ver = (getattr(p, "version_tag", "") or "").lower()
            raw_num = kw[1:] if kw.startswith("#") else kw
            if kw and raw_num != str(p.id) and kw not in p.name.lower() and kw not in p.code.lower() and kw not in ver and kw not in (p.description or "").lower():
                continue
            out.append(_serialize_project(p, counts.get(p.id, 0)))
        return out

    @staticmethod
    async def create_project(session: AsyncSession, actor: ActorContext, payload: dict[str, Any]) -> dict[str, Any]:
        clean_name = await ProjectService._validate_unique_name(session, str(payload.get("name", "")))
        code = str(payload.get("code", "")).upper().strip()
        if not code:
            code = await ProjectService._allocate_auto_code(session)
        else:
            existing = await session.scalar(select(ProjectModel.code).where(ProjectModel.code == code))
            if existing:
                raise DomainError("PROJECT_CODE_EXISTS", f"项目编号 {code} 已被占用", status_code=409)
        version_tag = str(payload.get("versionTag", "")).strip()[:64]
        parent_id = await ProjectService._validate_parent_id(session, payload.get("parentId"))
        if parent_id is not None:
            await ProjectService._validate_parent_creator(session, parent_id, actor)

        active_emps = set((await session.execute(select(EmployeeModel.id).where(EmployeeModel.status == "active"))).scalars().all())
        raw_lead = payload.get("interfaceUserId")
        interface_uid = await resolve_employee_id(session, raw_lead) if raw_lead not in (None, "") else None
        if interface_uid is None and actor.employee_id is not None:
            interface_uid = actor.employee_id
        member_ids = await _resolve_member_id_list(session, payload.get("memberIds"))
        if interface_uid is not None and interface_uid not in member_ids:
            member_ids.append(interface_uid)
        if actor.employee_id is not None and actor.employee_id not in member_ids:
            member_ids.append(actor.employee_id)

        proj = Project(
            id=None,
            code=code,
            name=clean_name,
            parent_id=parent_id,
            version_tag=version_tag,
            description=payload.get("description", ""),
            color=payload.get("color", "bg-indigo-500"),
            member_ids=member_ids,
            interface_user_id=interface_uid,
            tag_ids=coerce_int_id_list(payload.get("tagIds")),
        )
        if payload.get("workflow"):
            proj.update_workflow(payload["workflow"], active_user_ids=active_emps)

        m = ProjectModel(
            parent_id=proj.parent_id,
            code=proj.code,
            name=proj.name,
            version_tag=proj.version_tag,
            description=proj.description,
            color=proj.color,
            issue_seq=proj.issue_seq,
            member_ids=proj.member_ids,
            creator_id=actor.employee_id,
            interface_user_id=proj.interface_user_id,
            tag_ids=proj.tag_ids,
            workflow=[n.to_dict() for n in proj.workflow],
            created_at=utc_now(),
        )
        session.add(m)
        await session.flush()
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="CREATE",
            module="PROJECT",
            target_key=str(m.id),
            target_name=proj.name,
            summary=f"创建了{'子' if proj.parent_id else ''}项目 {proj.name}" + (f"（版本 {proj.version_tag}）" if proj.version_tag else ""),
        )
        await session.commit()
        invalidate_projects_cache()
        return _serialize_project(m, 0)

    @staticmethod
    async def update_project(session: AsyncSession, project_id: int | str, actor: ActorContext, payload: dict[str, Any]) -> dict[str, Any]:
        resolved_pid = await resolve_project_id(session, project_id)
        m = await session.get(ProjectModel, resolved_pid) if resolved_pid is not None else None
        if not m:
            raise DomainError("PROJECT_NOT_FOUND", f"项目 {project_id} 不存在", status_code=404)
        has_lead = m.interface_user_id is not None
        if has_lead and not is_admin(actor.role) and not actor.is_super_admin and m.interface_user_id != actor.employee_id:
            lead_emp = await session.get(EmployeeModel, m.interface_user_id)
            lead_name = lead_emp.name if lead_emp else str(m.interface_user_id)
            raise DomainError("FORBIDDEN", f"当前项目主负责人为「{lead_name}」，仅项目主负责人或管理员可编辑该项目", status_code=403)
        proj = model_to_project(m)
        active_emps = set((await session.execute(select(EmployeeModel.id).where(EmployeeModel.status == "active"))).scalars().all())

        if "parentId" in payload:
            new_parent_id = await ProjectService._validate_parent_id(session, payload.get("parentId"), self_id=m.id)
            if new_parent_id is not None and new_parent_id != m.parent_id:
                await ProjectService._validate_parent_creator(session, new_parent_id, actor)
            m.parent_id = new_parent_id
        if "name" in payload and payload["name"] is not None:
            m.name = await ProjectService._validate_unique_name(session, str(payload["name"]), exclude_id=m.id)
        if "versionTag" in payload and payload["versionTag"] is not None:
            m.version_tag = str(payload["versionTag"]).strip()[:64]
        if "description" in payload and payload["description"] is not None:
            m.description = payload["description"]
        if "color" in payload and payload["color"] is not None:
            m.color = payload["color"]
        if "memberIds" in payload and payload["memberIds"] is not None:
            m.member_ids = await _resolve_member_id_list(session, payload["memberIds"])
        old_lead_uid = m.interface_user_id
        if "interfaceUserId" in payload:
            raw_lead = payload.get("interfaceUserId")
            lead_uid = await resolve_employee_id(session, raw_lead) if raw_lead not in (None, "") else None
            m.interface_user_id = lead_uid
            if lead_uid is not None and lead_uid not in (m.member_ids or []):
                m.member_ids = [*(m.member_ids or []), lead_uid]
        if "tagIds" in payload and payload["tagIds"] is not None:
            m.tag_ids = coerce_int_id_list(payload["tagIds"])
        if "workflow" in payload and payload["workflow"] is not None:
            proj.update_workflow(payload["workflow"], active_user_ids=active_emps)
            m.workflow = [n.to_dict() for n in proj.workflow]

        if "memberIds" in payload or "workflow" in payload:
            allowed_members = set(coerce_int_id_list(m.member_ids))
            if m.interface_user_id is not None:
                allowed_members.add(m.interface_user_id)
            synced_nodes: list[dict[str, Any]] = []
            for raw_node in (m.workflow or []):
                if not isinstance(raw_node, dict):
                    continue
                node_copy = dict(raw_node)
                next_users = [uid for uid in coerce_int_id_list(node_copy.get("userIds")) if uid in allowed_members]
                orig_primary = node_copy.get("primaryId")
                node_copy["userIds"] = next_users
                node_copy["primaryId"] = orig_primary if orig_primary in next_users else (next_users[0] if next_users else None)
                synced_nodes.append(node_copy)
            m.workflow = synced_nodes
        m.row_version += 1

        audit_summary = "更新了项目配置或状态节点编排"
        if m.interface_user_id is not None and m.interface_user_id != old_lead_uid:
            new_lead_emp = await session.get(EmployeeModel, m.interface_user_id)
            new_lead_name = new_lead_emp.name if new_lead_emp else str(m.interface_user_id)
            audit_summary = f"更新了项目配置，并将项目主负责人与管理权限移交至 {new_lead_name}"

        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="PROJECT",
            target_key=str(m.id),
            target_name=m.name,
            summary=audit_summary,
        )
        await session.commit()
        invalidate_projects_cache()
        cnt = await session.scalar(select(func.count(IssueModel.id)).where(IssueModel.project_id == m.id))
        return _serialize_project(m, cnt or 0)

    @staticmethod
    async def delete_project(session: AsyncSession, project_id: int | str, actor: ActorContext) -> None:
        resolved_pid = await resolve_project_id(session, project_id)
        m = await session.get(ProjectModel, resolved_pid) if resolved_pid is not None else None
        if not m:
            raise DomainError("PROJECT_NOT_FOUND", f"项目 {project_id} 不存在", status_code=404)
        has_lead = m.interface_user_id is not None
        if has_lead and not is_admin(actor.role) and not actor.is_super_admin and m.interface_user_id != actor.employee_id:
            lead_emp = await session.get(EmployeeModel, m.interface_user_id)
            lead_name = lead_emp.name if lead_emp else str(m.interface_user_id)
            raise DomainError("FORBIDDEN", f"当前项目主负责人为「{lead_name}」，仅项目主负责人或管理员可删除该项目", status_code=403)
        child_cnt = await session.scalar(select(func.count(ProjectModel.id)).where(ProjectModel.parent_id == m.id))
        if child_cnt and child_cnt > 0:
            raise DomainError("PROJECT_HAS_CHILDREN", f"项目 {m.name} 下仍有 {child_cnt} 个子项目，请先清理或调整子项目层级后再删除", status_code=409)
        unclosed_cnt = await session.scalar(
            select(func.count(IssueModel.id)).where(IssueModel.project_id == m.id, IssueModel.status != "CLOSED")
        )
        if unclosed_cnt and unclosed_cnt > 0:
            raise DomainError("PROJECT_HAS_ISSUES", f"项目 {m.name} 下仍有 {unclosed_cnt} 条未关闭工单，请先全部关闭后再删除", status_code=409)
        closed_issue_ids = list(
            (await session.execute(select(IssueModel.id).where(IssueModel.project_id == m.id))).scalars().all()
        )
        if closed_issue_ids:
            await session.execute(
                update(IssueModel).where(IssueModel.parent_issue_id.in_(closed_issue_ids)).values(parent_issue_id=None)
            )
            await session.execute(
                update(PlatformAuditLogModel)
                .where(PlatformAuditLogModel.target_issue_id.in_(closed_issue_ids))
                .values(target_issue_id=None)
            )
            await session.execute(
                update(CommandActionLogModel)
                .where(CommandActionLogModel.target_issue_id.in_(closed_issue_ids))
                .values(target_issue_id=None)
            )
            await session.execute(delete(NotificationModel).where(NotificationModel.issue_id.in_(closed_issue_ids)))
            await session.execute(delete(TicketEventModel).where(TicketEventModel.issue_id.in_(closed_issue_ids)))
            await session.execute(delete(AssignmentModel).where(AssignmentModel.issue_id.in_(closed_issue_ids)))
            await session.execute(delete(IssueDetailModel).where(IssueDetailModel.issue_id.in_(closed_issue_ids)))
            await session.execute(delete(IssueModel).where(IssueModel.id.in_(closed_issue_ids)))
        pid_str, name = str(m.id), m.name
        await session.delete(m)
        audit_summary = f"删除了项目 {name} (#{pid_str})"
        if closed_issue_ids:
            audit_summary += f"（同步清理 {len(closed_issue_ids)} 条已关闭工单）"
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="DELETE",
            module="PROJECT",
            target_key=pid_str,
            target_name=name,
            summary=audit_summary,
        )
        await session.commit()
        invalidate_projects_cache()
