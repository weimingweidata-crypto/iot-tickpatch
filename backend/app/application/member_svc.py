from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from app.application.helpers import coerce_int_id, coerce_int_id_list, invalidate_actor_cache, record_platform_audit, \
    resolve_employee_id
from app.domain.common import ActorContext, DomainError, ensure_aware_dt, utc_now
from app.domain.member import is_admin, is_super_admin_username
from app.domain.tag import validate_member_tag_count
from app.domain.workflow import is_done_status
from app.infrastructure.orm.models import (
    AssignmentModel,
    DepartmentModel,
    EmployeeModel,
    IssueModel,
    MemberProfileModel,
    OrgNodeModel,
    ProjectModel,
    SyncStateModel,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession


class MemberService:
    @staticmethod
    async def list_employees(
        session: AsyncSession,
        *,
        q: str = "",
        department: str = "",
        role: str = "",
        tag_id: int | str = "",
        start_date: date | None = None,
        end_date: date | None = None,
        include_inactive: bool = True,
        priority_ids: list[int | str] | None = None,
        page: int | None = None,
        page_size: int | None = None,
    ) -> tuple[list[dict[str, Any]], int, bool]:
        emps = list((await session.execute(select(EmployeeModel).order_by(EmployeeModel.id.asc()))).scalars().all())
        profs = {p.employee_id: p for p in (await session.execute(select(MemberProfileModel))).scalars().all()}
        projects = list((await session.execute(select(ProjectModel))).scalars().all())
        issues = list((await session.execute(select(IssueModel))).scalars().all())
        assigns = list((await session.execute(select(AssignmentModel))).scalars().all())

        issue_map = {i.id: i for i in issues}
        open_count_by_emp: dict[int, int] = {}
        total_count_by_emp: dict[int, int] = {}
        for a in assigns:
            total_count_by_emp[a.employee_id] = total_count_by_emp.get(a.employee_id, 0) + 1
            iss = issue_map.get(a.issue_id)
            if iss and not is_done_status(iss.status):
                open_count_by_emp[a.employee_id] = open_count_by_emp.get(a.employee_id, 0) + 1

        sync_state = await session.scalar(select(SyncStateModel).where(SyncStateModel.key == "employee_directory"))
        stale = False
        if sync_state:
            last_ok = ensure_aware_dt(sync_state.last_success_at)
            if sync_state.consecutive_failures >= 3:
                stale = True
            elif last_ok and (utc_now() - last_ok) > timedelta(minutes=30):
                stale = True

        kw = q.strip().lower()
        target_tag_id = coerce_int_id(tag_id)
        prio_order = {eid: idx for idx, eid in enumerate(coerce_int_id_list(priority_ids))}
        items = []
        for e in emps:
            if not include_inactive and e.status != "active":
                continue
            prof = profs.get(e.id)
            emp_role = prof.role if prof else e.title
            emp_tags = coerce_int_id_list(prof.tag_ids) if prof else []
            if department and department != "ALL" and e.department != department:
                continue
            if role and role != "ALL" and emp_role != role:
                continue
            if target_tag_id is not None and target_tag_id not in emp_tags:
                continue
            if start_date and e.joined_at and e.joined_at < start_date:
                continue
            if end_date and e.joined_at and e.joined_at > end_date:
                continue
            if (
                kw
                and kw not in e.name.lower()
                and kw not in e.username.lower()
                and kw not in (e.employee_no or "").lower()
                and kw not in e.department.lower()
                and kw not in (emp_role or "").lower()
            ):
                continue

            builtin_admin = is_super_admin_username(e.username) or is_super_admin_username(e.external_id)
            super_admin = builtin_admin or bool(prof.is_super_admin if prof else False)
            member_projects = [{"id": p.id, "code": p.code, "name": p.name, "color": p.color} for p in projects if e.id in (p.member_ids or [])]
            items.append({
                "id": e.id,
                "externalId": e.external_id,
                "employeeNo": e.employee_no,
                "name": e.name,
                "username": e.username,
                "loginName": e.username,
                "department": e.department,
                "title": e.title,
                "role": emp_role,
                "isAdmin": super_admin or is_admin(emp_role),
                "isSuperAdmin": super_admin,
                "isBuiltinAdmin": builtin_admin,
                "avatarBg": e.avatar_bg,
                "status": e.status,
                "wecomReady": e.wecom_ready,
                "tagIds": emp_tags,
                "mcpEnabled": prof.mcp_enabled if prof else True,
                "joinedAt": e.joined_at.isoformat() if e.joined_at else None,
                "projects": member_projects,
                "issueCount": total_count_by_emp.get(e.id, 0),
                "openIssueCount": open_count_by_emp.get(e.id, 0),
            })

        if prio_order:
            items.sort(key=lambda x: (0 if x["id"] in prio_order else 1, prio_order.get(x["id"], 999999)))

        total = len(items)
        if page is not None and page_size is not None:
            safe_page = max(1, page)
            safe_size = min(max(1, page_size), 100)
            start = (safe_page - 1) * safe_size
            items = items[start : start + safe_size]
        return items, total, stale

    @staticmethod
    async def update_member_profile(session: AsyncSession, emp_id: int | str, actor: ActorContext, payload: dict[str, Any]) -> dict[str, Any]:
        if not is_admin(actor.role) and not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅技术负责人或项目经理可修改成员配置", status_code=403)
        resolved_eid = await resolve_employee_id(session, emp_id)
        emp = await session.get(EmployeeModel, resolved_eid) if resolved_eid is not None else None
        if not emp:
            raise DomainError("EMPLOYEE_NOT_FOUND", f"成员 {emp_id} 不存在", status_code=404)
        prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp.id))
        if not prof:
            prof = MemberProfileModel(employee_id=emp.id, role=emp.title or "后端开发", tag_ids=[], mcp_enabled=True)
            session.add(prof)

        if "role" in payload and payload["role"] is not None:
            prof.role = payload["role"]
        if "tagIds" in payload and payload["tagIds"] is not None:
            clean_tags = coerce_int_id_list(payload["tagIds"])
            validate_member_tag_count(clean_tags)
            prof.tag_ids = clean_tags
        if "mcpEnabled" in payload and payload["mcpEnabled"] is not None:
            prof.mcp_enabled = bool(payload["mcpEnabled"])
        prof.row_version += 1

        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="CONFIG",
            target_key=str(emp.id),
            target_name=emp.name,
            summary=f"更新了成员 {emp.name} 的角色/标签/MCP 配置",
        )
        await session.commit()
        invalidate_actor_cache(emp.id)
        builtin_admin = is_super_admin_username(emp.username) or is_super_admin_username(emp.external_id)
        return {
            "employeeId": emp.id,
            "role": prof.role,
            "tagIds": prof.tag_ids,
            "mcpEnabled": prof.mcp_enabled,
            "isSuperAdmin": builtin_admin or bool(prof.is_super_admin),
            "rowVersion": prof.row_version,
        }

    @staticmethod
    async def set_super_admin(
        session: AsyncSession,
        emp_id: int | str,
        actor: ActorContext,
        enabled: bool,
    ) -> dict[str, Any]:
        if not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅超级管理员可配置系统管理员权限", status_code=403)
        resolved_eid = await resolve_employee_id(session, emp_id)
        emp = await session.get(EmployeeModel, resolved_eid) if resolved_eid is not None else None
        if not emp:
            raise DomainError("EMPLOYEE_NOT_FOUND", f"成员 {emp_id} 不存在", status_code=404)

        builtin_admin = is_super_admin_username(emp.username) or is_super_admin_username(emp.external_id)
        if not enabled and builtin_admin:
            raise DomainError("BUILTIN_ADMIN_PROTECTED", "内置 admin 账号的超级管理员权限不可取消", status_code=400)
        if not enabled and emp.id == actor.employee_id:
            raise DomainError("CANNOT_REVOKE_SELF", "不能取消当前登录账号自身的超级管理员权限", status_code=400)
        if enabled and emp.status != "active":
            raise DomainError("INACTIVE_EMPLOYEE", f"员工 {emp.name} 非在职状态，无法授予超级管理员权限", status_code=400)

        prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp.id))
        if not prof:
            prof = MemberProfileModel(
                employee_id=emp.id,
                role=emp.title or "后端开发",
                tag_ids=[],
                mcp_enabled=True,
                is_super_admin=bool(enabled),
            )
            session.add(prof)
        else:
            prof.is_super_admin = bool(enabled)
            prof.row_version += 1

        action_label = "授予" if enabled else "取消"
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="CONFIG",
            target_key=str(emp.id),
            target_name=emp.name,
            summary=f"{action_label}了 {emp.name}({emp.username}) 的系统超级管理员(admin)权限",
        )
        await session.commit()
        invalidate_actor_cache(emp.id)
        return {
            "employeeId": emp.id,
            "name": emp.name,
            "username": emp.username,
            "isSuperAdmin": builtin_admin or bool(prof.is_super_admin),
            "isBuiltinAdmin": builtin_admin,
            "rowVersion": prof.row_version,
        }

    @staticmethod
    async def batch_grant_super_admins(
        session: AsyncSession,
        emp_ids: list[int | str],
        actor: ActorContext,
    ) -> dict[str, Any]:
        if not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅超级管理员可配置系统管理员权限", status_code=403)
        if not emp_ids:
            raise DomainError("EMPTY_SELECTION", "请至少选择一名员工", status_code=400)

        resolved_ids: list[int] = []
        seen: set[int] = set()
        for raw in emp_ids:
            eid = await resolve_employee_id(session, raw)
            if eid is not None and eid not in seen:
                seen.add(eid)
                resolved_ids.append(eid)

        if not resolved_ids:
            raise DomainError("EMPLOYEE_NOT_FOUND", "未找到有效的目标员工", status_code=404)

        emps = list((await session.execute(select(EmployeeModel).where(EmployeeModel.id.in_(resolved_ids)))).scalars().all())
        emp_map = {e.id: e for e in emps}
        profs = {
            p.employee_id: p
            for p in (await session.execute(select(MemberProfileModel).where(MemberProfileModel.employee_id.in_(resolved_ids)))).scalars().all()
        }

        granted: list[dict[str, Any]] = []
        skipped: list[dict[str, Any]] = []
        for eid in resolved_ids:
            emp = emp_map.get(eid)
            if not emp:
                continue
            if emp.status != "active":
                skipped.append({"employeeId": emp.id, "name": emp.name, "reason": "非在职状态"})
                continue
            builtin_admin = is_super_admin_username(emp.username) or is_super_admin_username(emp.external_id)
            prof = profs.get(emp.id)
            if builtin_admin or (prof and prof.is_super_admin):
                skipped.append({"employeeId": emp.id, "name": emp.name, "reason": "已是超级管理员"})
                continue
            if not prof:
                prof = MemberProfileModel(
                    employee_id=emp.id,
                    role=emp.title or "后端开发",
                    tag_ids=[],
                    mcp_enabled=True,
                    is_super_admin=True,
                )
                session.add(prof)
            else:
                prof.is_super_admin = True
                prof.row_version += 1
            granted.append({"employeeId": emp.id, "name": emp.name, "username": emp.username})

        if granted:
            names = "、".join(f"{g['name']}({g['username']})" for g in granted)
            await record_platform_audit(
                session,
                operator_id=actor.employee_id,
                action="UPDATE",
                module="CONFIG",
                target_key=",".join(str(g["employeeId"]) for g in granted)[:64],
                target_name=f"{len(granted)} 名成员",
                summary=f"批量授予系统超级管理员(admin)权限：{names}",
            )
            await session.commit()
            for g in granted:
                invalidate_actor_cache(g["employeeId"])

        return {"granted": granted, "skipped": skipped, "count": len(granted)}

    @staticmethod
    async def list_departments(session: AsyncSession) -> dict[str, Any]:
        rows = list((await session.execute(select(DepartmentModel).order_by(DepartmentModel.department.asc()))).scalars().all())
        state = await session.scalar(select(SyncStateModel).where(SyncStateModel.key == "departments"))
        return {
            "items": [
                {
                    "id": r.id,
                    "department": r.department,
                    "parentDepartment": r.parent_department,
                    "name": r.name,
                    "count": r.member_count,
                    "etag": r.etag,
                    "syncedAt": r.synced_at.isoformat() if r.synced_at else None,
                }
                for r in rows
            ],
            "total": len(rows),
            "etag": state.etag if state else (rows[0].etag if rows else ""),
            "syncedAt": state.last_success_at.isoformat() if (state and state.last_success_at) else None,
        }

    @staticmethod
    async def get_org_tree(session: AsyncSession) -> dict[str, Any]:
        rows = list(
            (await session.execute(select(OrgNodeModel).order_by(OrgNodeModel.depth.asc(), OrgNodeModel.sort.asc(), OrgNodeModel.id.asc())))
            .scalars()
            .all()
        )
        node_map: dict[int, dict[str, Any]] = {}
        roots: list[dict[str, Any]] = []
        for r in rows:
            node_map[r.id] = {
                "id": r.id,
                "parentId": r.parent_id,
                "name": r.name,
                "fullPath": r.full_path,
                "depth": r.depth,
                "count": r.member_count,
                "children": [],
            }
        for r in rows:
            cur = node_map[r.id]
            if r.parent_id is not None and r.parent_id in node_map:
                node_map[r.parent_id]["children"].append(cur)
            else:
                roots.append(cur)
        state = await session.scalar(select(SyncStateModel).where(SyncStateModel.key == "org_tree"))
        return {
            "items": roots,
            "totalNodes": len(rows),
            "etag": state.etag if state else (rows[0].etag if rows else ""),
            "syncedAt": state.last_success_at.isoformat() if (state and state.last_success_at) else None,
        }
