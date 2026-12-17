from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from app.application.helpers import (
    coerce_int_id,
    get_user_related_project_ids,
    load_employees_map,
    model_to_project,
    resolve_employee_id,
    resolve_project_id,
    serialize_issue,
)
from app.domain.common import ActorContext, ensure_aware_dt, format_shanghai_iso, today_ymd
from app.domain.workflow import WorkflowNode, is_done_status
from app.infrastructure.orm.models import (
    AssignmentModel,
    IssueModel,
    MemberProfileModel,
    PlatformAuditLogModel,
    ProjectModel,
    TagModel,
    WorkflowTemplateModel,
)
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession


def accumulate_tag_load(
    filtered_issue_ids: set[int],
    done_issue_ids: set[int],
    assign_map: dict[int, list[Any]],
    profiles_by_employee: dict[Any, Any],
    tag_name_by_id: dict[Any, str],
) -> tuple[dict[str, int], dict[str, int]]:
    """按经办人身上的全部标签汇总工单负载：返回 (各标签工单数, 其中未关闭数)。

    同一工单内多名经办人命中同一标签只计 1；成员标签 ID 指向已不存在的标签直接跳过，不输出裸 ID。
    """
    total_by_tag: dict[str, int] = {}
    open_by_tag: dict[str, int] = {}
    for issue_id in filtered_issue_ids:
        names: set[str] = set()
        for a in assign_map.get(issue_id, []):
            prof = profiles_by_employee.get(a.employee_id)
            for tid in (prof.tag_ids or []) if prof else []:
                if tid in tag_name_by_id:
                    names.add(tag_name_by_id[tid])
        is_open = issue_id not in done_issue_ids
        for name in names:
            total_by_tag[name] = total_by_tag.get(name, 0) + 1
            if is_open:
                open_by_tag[name] = open_by_tag.get(name, 0) + 1
    return total_by_tag, open_by_tag


class AnalyticsService:
    @staticmethod
    async def get_gantt(
        session: AsyncSession,
        *,
        actor: ActorContext | None = None,
        project_id: int | str = "ALL",
        group_by: str = "TREE",
        root_only: bool = False,
        status: str = "ALL",
        issue_type: str = "ALL",
        assignee_id: int | str = "ALL",
        tag_id: int | str = "ALL",
    ) -> dict[str, Any]:
        issues = list((await session.execute(select(IssueModel).order_by(IssueModel.id.asc()))).scalars().all())
        all_proj_models = list((await session.execute(select(ProjectModel))).scalars().all())
        related_proj_ids = (
            get_user_related_project_ids(all_proj_models, actor.employee_id, is_super_admin=actor.is_super_admin)
            if actor
            else set()
        )
        projects = {p.id: model_to_project(p) for p in all_proj_models}
        emp_map = await load_employees_map(session)
        assigns_res = (await session.execute(select(AssignmentModel))).scalars().all()
        assign_map: dict[int, list[AssignmentModel]] = {}
        for a in assigns_res:
            assign_map.setdefault(a.issue_id, []).append(a)

        target_pid = await resolve_project_id(session, project_id) if str(project_id).upper() != "ALL" else None
        target_aid = await resolve_employee_id(session, assignee_id) if str(assignee_id).upper() != "ALL" else None
        target_tid = coerce_int_id(tag_id)

        tag_emp_ids: set[int] | None = None
        if target_tid is not None:
            profs = (await session.execute(select(MemberProfileModel))).scalars().all()
            tag_emp_ids = {p.employee_id for p in profs if target_tid in (p.tag_ids or [])}

        today = today_ymd()
        items = []
        for m in issues:
            if target_pid is not None and m.project_id != target_pid:
                continue
            if root_only and m.parent_issue_id is not None:
                continue
            if issue_type != "ALL" and m.type != issue_type:
                continue
            proj = projects.get(m.project_id)
            wf = proj.workflow if proj else None
            done = is_done_status(m.status, wf)
            if status == "UNCLOSED" and done:
                continue
            elif status not in ("ALL", "UNCLOSED") and m.status != status:
                continue
            a_list = assign_map.get(m.id, [])
            a_ids = [a.employee_id for a in a_list]
            if actor and not actor.is_super_admin and (
                m.reporter_id != actor.employee_id
                and actor.employee_id not in a_ids
                and m.project_id not in related_proj_ids
            ):
                continue
            if target_aid is not None and target_aid not in a_ids:
                continue
            if tag_emp_ids is not None and not any(eid in tag_emp_ids for eid in a_ids):
                continue

            s_date = m.start_date or (m.created_at.date() if m.created_at else today)
            d_date = m.due_date or (s_date + timedelta(days=3))
            overdue = bool(m.due_date and m.due_date < today and not done)
            due_soon = bool(m.due_date and today <= m.due_date <= (today + timedelta(days=2)) and not done)
            row = serialize_issue(m, a_list, emp_map, proj)
            row["ganttStart"] = s_date.isoformat()
            row["ganttEnd"] = d_date.isoformat()
            row["isOverdue"] = overdue
            row["isDueSoon"] = due_soon
            items.append(row)

        return {"groupBy": group_by, "today": today.isoformat(), "items": items, "total": len(items)}

    @staticmethod
    async def get_stats(
        session: AsyncSession,
        *,
        actor: ActorContext | None = None,
        project_id: int | str = "ALL",
        root_only: bool = False,
        date_range: str = "ALL",
        start_date: date | None = None,
        end_date: date | None = None,
        member_mode: str = "assignee",
    ) -> dict[str, Any]:
        issues = list((await session.execute(select(IssueModel))).scalars().all())
        all_proj_models = list((await session.execute(select(ProjectModel))).scalars().all())
        related_proj_ids = (
            get_user_related_project_ids(all_proj_models, actor.employee_id, is_super_admin=actor.is_super_admin)
            if actor
            else set()
        )
        projects = {p.id: model_to_project(p) for p in all_proj_models}
        tpl_rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        tpl_wf_map: dict[str, list[WorkflowNode]] = {
            (t.issue_type or "").upper(): [WorkflowNode.from_dict(n) for n in (t.nodes or [])]
            for t in tpl_rows
            if t.nodes
        }

        def _eff_wf(m: IssueModel):
            if not getattr(m, "use_project_workflow", True):
                tpl_nodes = tpl_wf_map.get((m.type or "BUG").upper())
                if tpl_nodes:
                    return tpl_nodes
            proj = projects.get(m.project_id)
            return proj.workflow if proj else None

        emp_map = await load_employees_map(session)
        profs = {p.employee_id: p for p in (await session.execute(select(MemberProfileModel))).scalars().all()}
        tags = {t.id: t for t in (await session.execute(select(TagModel))).scalars().all()}
        assigns_res = (await session.execute(select(AssignmentModel))).scalars().all()
        assign_map: dict[int, list[AssignmentModel]] = {}
        for a in assigns_res:
            assign_map.setdefault(a.issue_id, []).append(a)

        target_pid = await resolve_project_id(session, project_id) if str(project_id).upper() != "ALL" else None

        today = today_ymd()
        if date_range == "7D":
            start_date = today - timedelta(days=6)
        elif date_range == "30D":
            start_date = today - timedelta(days=29)
        elif date_range == "MONTH":
            start_date = today.replace(day=1)

        filtered: list[IssueModel] = []
        for m in issues:
            a_ids = [a.employee_id for a in assign_map.get(m.id, [])]
            if actor and not actor.is_super_admin and (
                m.reporter_id != actor.employee_id
                and actor.employee_id not in a_ids
                and m.project_id not in related_proj_ids
            ):
                continue
            if target_pid is not None and m.project_id != target_pid:
                continue
            if root_only and m.parent_issue_id is not None:
                continue
            c_date = m.created_at.date() if m.created_at else today
            if start_date and c_date < start_date:
                continue
            if end_date and c_date > end_date:
                continue
            filtered.append(m)

        total = len(filtered)
        done_count = 0
        overdue_count = 0
        open_count = 0
        in_prog_count = 0
        done_issue_ids: set[int] = set()
        by_project: dict[str, int] = {}
        by_status: dict[str, int] = {}
        by_type: dict[str, int] = {}
        by_priority: dict[str, int] = {}

        for m in filtered:
            wf = _eff_wf(m)
            done = is_done_status(m.status, wf)
            if done:
                done_count += 1
                done_issue_ids.add(m.id)
            elif m.status == "OPEN":
                open_count += 1
            else:
                in_prog_count += 1
            if m.due_date and m.due_date < today and not done:
                overdue_count += 1

            pkey = str(m.project_id)
            by_project[pkey] = by_project.get(pkey, 0) + 1
            by_status[m.status] = by_status.get(m.status, 0) + 1
            by_type[m.type] = by_type.get(m.type, 0) + 1
            by_priority[m.priority] = by_priority.get(m.priority, 0) + 1

        by_tag, by_tag_open = accumulate_tag_load(
            {m.id for m in filtered}, done_issue_ids, assign_map, profs, {tid: t.name for tid, t in tags.items()}
        )

        trend = []
        for off in range(-9, 1):
            d = today + timedelta(days=off)
            created_d = sum(1 for m in filtered if m.created_at and m.created_at.date() == d)
            resolved_d = sum(1 for m in filtered if m.resolved_at and m.resolved_at.date() == d)
            trend.append({"date": d.isoformat(), "created": created_d, "resolved": resolved_d})

        member_rows = []
        for eid, emp in emp_map.items():
            if emp.status != "active":
                continue
            emp_issues = []
            for m in filtered:
                a_ids = [a.employee_id for a in assign_map.get(m.id, [])]
                if (member_mode == "assignee" and eid in a_ids) or (member_mode == "reporter" and m.reporter_id == eid):
                    emp_issues.append(m)
            t_cnt = len(emp_issues)
            if t_cnt == 0:
                continue
            m_open = sum(1 for m in emp_issues if m.status == "OPEN")
            m_prog = sum(1 for m in emp_issues if m.status != "OPEN" and not is_done_status(m.status, _eff_wf(m)))
            m_done = sum(1 for m in emp_issues if is_done_status(m.status, _eff_wf(m)))
            m_over = sum(1 for m in emp_issues if m.due_date and m.due_date < today and not is_done_status(m.status, _eff_wf(m)))
            durations = [
                max((ensure_aware_dt(m.resolved_at) - ensure_aware_dt(m.created_at)).total_seconds() / 3600.0, 0.5)
                for m in emp_issues
                if m.resolved_at and m.created_at
            ]
            avg_hours = round(sum(durations) / len(durations), 1) if durations else 0.0
            rate = round((m_done / t_cnt) * 100, 1) if t_cnt else 0.0
            member_rows.append({
                "employeeId": eid,
                "name": emp.name,
                "avatarBg": emp.avatar_bg,
                "total": t_cnt,
                "open": m_open,
                "inProgress": m_prog,
                "done": m_done,
                "overdue": m_over,
                "avgHours": avg_hours,
                "completionRate": rate,
            })
        member_rows.sort(key=lambda r: (-r["total"], -r["overdue"], r["name"]))

        return {
            "kpi": {
                "total": total,
                "open": open_count,
                "inProgress": in_prog_count,
                "done": done_count,
                "overdue": overdue_count,
                "completionRate": round((done_count / total) * 100, 1) if total else 0.0,
            },
            "trend10d": trend,
            "distributions": {
                "project": by_project,
                "status": by_status,
                "type": by_type,
                "priority": by_priority,
                "tag": by_tag,
                "tagOpen": by_tag_open,
            },
            "members": member_rows,
        }

    @staticmethod
    async def list_audit_logs(
        session: AsyncSession,
        *,
        actor: ActorContext | None = None,
        q: str = "",
        action: str = "ALL",
        module: str = "ALL",
        operator_id: int | str = "ALL",
        project_id: int | str = "ALL",
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        stmt = select(PlatformAuditLogModel).order_by(PlatformAuditLogModel.created_at.desc())
        if action != "ALL":
            stmt = stmt.where(PlatformAuditLogModel.action == action)
        if module != "ALL":
            stmt = stmt.where(PlatformAuditLogModel.module == module)
        if str(project_id).upper() != "ALL":
            target_pid = await resolve_project_id(session, project_id)
            if target_pid is None:
                return []
            all_projs = list((await session.execute(select(ProjectModel.id, ProjectModel.parent_id, ProjectModel.code))).all())
            target_pids: set[int] = {target_pid}
            added = True
            while added:
                added = False
                for pid, parent_id, _code in all_projs:
                    if parent_id in target_pids and pid not in target_pids:
                        target_pids.add(pid)
                        added = True
            target_codes = [code for pid, _parent_id, code in all_projs if pid in target_pids and code]
            target_pid_strs = [str(pid) for pid in target_pids]
            issue_subq = select(IssueModel.id).where(IssueModel.project_id.in_(target_pids))
            proj_conds = [
                and_(PlatformAuditLogModel.module == "PROJECT", PlatformAuditLogModel.target_key.in_(target_pid_strs)),
                and_(PlatformAuditLogModel.module == "ISSUE", PlatformAuditLogModel.target_issue_id.in_(issue_subq)),
            ]
            for code in target_codes:
                proj_conds.append(and_(PlatformAuditLogModel.module == "ISSUE", PlatformAuditLogModel.target_key.like(f"{code}-%")))
                proj_conds.append(
                    and_(
                        PlatformAuditLogModel.module == "ISSUE",
                        PlatformAuditLogModel.target_key == "BATCH",
                        PlatformAuditLogModel.summary.like(f"%{code}-%"),
                    )
                )
            stmt = stmt.where(or_(*proj_conds))
        if actor and not actor.is_super_admin:
            # 非超级管理员严格按当前登录操作人隔离，仅允许查看本人的操作记录
            stmt = stmt.where(PlatformAuditLogModel.operator_id == actor.employee_id)
        elif str(operator_id).upper() != "ALL":
            op_id = await resolve_employee_id(session, operator_id)
            if op_id is not None:
                stmt = stmt.where(PlatformAuditLogModel.operator_id == op_id)
        stmt = stmt.limit(min(limit, 500))
        rows = list((await session.execute(stmt)).scalars().all())

        emp_map = await load_employees_map(session)
        kw = q.strip().lower()
        out = []
        for r in rows:
            if kw and kw not in r.target_key.lower() and kw not in r.target_name.lower() and kw not in r.summary.lower():
                continue
            op = emp_map.get(r.operator_id) if r.operator_id is not None else None
            out.append({
                "id": r.id,
                "operatorId": r.operator_id,
                "operatorName": op.name if op else ("系统自动" if r.operator_id is None else str(r.operator_id)),
                "action": r.action,
                "module": r.module,
                "targetKey": r.target_key,
                "targetName": r.target_name,
                "summary": r.summary,
                "targetIssueId": r.target_issue_id,
                "createdAt": format_shanghai_iso(r.created_at),
            })
        return out
