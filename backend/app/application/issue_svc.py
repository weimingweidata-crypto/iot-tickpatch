from __future__ import annotations

import asyncio
import logging
from dataclasses import replace
from datetime import date, datetime
from typing import Any

logger = logging.getLogger("tickpatch.issue_svc")

from app.application.helpers import (
    coerce_int_id,
    dump_text_json_list,
    enqueue_notifications,
    get_user_related_project_ids,
    is_project_related_to_user,
    load_actor_context,
    load_employees_lite_cached,
    load_employees_map,
    load_projects_cached,
    model_to_issue,
    model_to_project,
    normalize_attachment_item,
    parse_text_json_list,
    record_platform_audit,
    resolve_employee_id,
    resolve_project_id,
    sanitize_remote_attachments,
    serialize_issue,
)
from app.application.idempotency import check_idempotency, save_idempotency
from app.domain.common import ActorContext, Channel, DomainError, format_shanghai_iso, today_ymd, utc_now
from app.domain.issue import Assignment, Issue, TicketEvent
from app.domain.project import Project
from app.domain.workflow import (
    WorkflowNode,
    get_next_workflow_node,
    get_prev_workflow_node,
    is_done_status,
    resolve_default_assignees_for_creation,
)
from app.infrastructure.db import AsyncSessionLocal, is_sqlite_engine
from app.infrastructure.orm.models import (
    AssignmentModel,
    EmployeeModel,
    IssueDetailModel,
    IssueModel,
    MemberProfileModel,
    NotificationModel,
    ProjectModel,
    TicketEventModel,
    WorkflowTemplateModel,
)
from sqlalchemy import and_, case, exists, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased


async def _load_project_or_404(session: AsyncSession, project_id: int | str, *, for_update: bool = False) -> ProjectModel:
    resolved = await resolve_project_id(session, project_id)
    if resolved is None:
        raise DomainError("PROJECT_NOT_FOUND", f"项目 {project_id} 不存在", status_code=404)
    stmt = select(ProjectModel).where(ProjectModel.id == resolved)
    if for_update and not is_sqlite_engine():
        stmt = stmt.with_for_update()
    proj = await session.scalar(stmt)
    if not proj:
        raise DomainError("PROJECT_NOT_FOUND", f"项目 {project_id} 不存在", status_code=404)
    return proj


async def _resolve_effective_project(
    session: AsyncSession,
    project: Project,
    issue_type: str,
    use_project_workflow: bool,
) -> Project:
    """根据工单是否使用默认项目编排，决定采用项目状态编排还是按工单类型的全局状态编排。"""
    if use_project_workflow:
        return project
    tpl = await session.scalar(
        select(WorkflowTemplateModel).where(WorkflowTemplateModel.issue_type == (issue_type or "BUG").upper())
    )
    if tpl and tpl.nodes:
        return replace(project, workflow=[WorkflowNode.from_dict(n) for n in tpl.nodes])
    return project


def _issue_lookup_cond(key_or_id: int | str):
    if isinstance(key_or_id, int):
        return IssueModel.id == key_or_id
    raw = str(key_or_id).strip()
    if raw.startswith("#") and raw[1:].isdigit():
        return IssueModel.id == int(raw[1:])
    if raw.isdigit():
        return IssueModel.id == int(raw)
    return IssueModel.key == raw


async def _load_issue_or_404(session: AsyncSession, key: int | str, *, for_update: bool = False) -> IssueModel:
    stmt = select(IssueModel).where(_issue_lookup_cond(key))
    if for_update and not is_sqlite_engine():
        stmt = stmt.with_for_update()
    m = await session.scalar(stmt)
    if not m:
        raise DomainError("ISSUE_NOT_FOUND", f"工单 {key} 不存在", status_code=404)
    return m


async def _load_assignments(session: AsyncSession, issue_ids: list[int]) -> dict[int, list[AssignmentModel]]:
    if not issue_ids:
        return {}
    res = await session.execute(select(AssignmentModel).where(AssignmentModel.issue_id.in_(issue_ids)))
    grouped: dict[int, list[AssignmentModel]] = {iid: [] for iid in issue_ids}
    for row in res.scalars().all():
        grouped.setdefault(row.issue_id, []).append(row)
    return grouped


async def _get_open_children_keys(session: AsyncSession, issue_id: int, project_workflow) -> list[str]:
    res = await session.execute(select(IssueModel).where(IssueModel.parent_issue_id == issue_id))
    return [c.key for c in res.scalars().all() if not is_done_status(c.status, project_workflow)]


async def _collect_descendant_issue_ids(session: AsyncSession, root_issue_id: int) -> list[int]:
    """递归收集某工单下的所有子孙工单 ID（按层级 BFS，带防环保护）。"""
    descendants: list[int] = []
    visited: set[int] = {root_issue_id}
    frontier: list[int] = [root_issue_id]
    while frontier:
        rows = list(
            (
                await session.execute(
                    select(IssueModel.id).where(IssueModel.parent_issue_id.in_(frontier))
                )
            ).scalars().all()
        )
        next_frontier: list[int] = []
        for cid in rows:
            if cid not in visited:
                visited.add(cid)
                descendants.append(cid)
                next_frontier.append(cid)
        frontier = next_frontier
    return descendants


async def _inactive_employee_ids(session: AsyncSession, employee_ids: list[int]) -> set[int]:
    if not employee_ids:
        return set()
    res = await session.execute(select(EmployeeModel).where(EmployeeModel.id.in_(employee_ids)))
    found = {e.id: e for e in res.scalars().all()}
    return {eid for eid in employee_ids if eid not in found or found[eid].status != "active"}


async def _load_detail(session: AsyncSession, issue_id: int) -> IssueDetailModel | None:
    return await session.scalar(select(IssueDetailModel).where(IssueDetailModel.issue_id == issue_id))


async def _upsert_detail(session: AsyncSession, issue: Issue) -> IssueDetailModel:
    assert issue.id is not None
    links_text = dump_text_json_list(issue.artifact_links)
    imgs_text = dump_text_json_list(sanitize_remote_attachments(issue.images))
    d = await _load_detail(session, issue.id)
    if d is None:
        d = IssueDetailModel(
            issue_id=issue.id,
            description=issue.description,
            resolution_note=issue.resolution_note,
            artifact_links=links_text,
            images=imgs_text,
            updated_at=issue.updated_at,
        )
        session.add(d)
    else:
        d.description = issue.description
        d.resolution_note = issue.resolution_note
        d.artifact_links = links_text
        d.images = imgs_text
        d.updated_at = issue.updated_at
    await session.flush()
    return d


async def _optimistic_update_issue(
    session: AsyncSession,
    issue: Issue,
    expected_row_version: int,
    *,
    sync_detail: bool = False,
) -> int:
    stmt = (
        update(IssueModel)
        .where(and_(IssueModel.id == issue.id, IssueModel.row_version == expected_row_version))
        .values(
            project_id=issue.project_id,
            parent_issue_id=issue.parent_issue_id,
            type=issue.issue_type,
            title=issue.title,
            status=issue.status,
            priority=issue.priority,
            env=issue.env,
            version_tag=issue.version_tag,
            start_date=issue.start_date,
            due_date=issue.due_date,
            notify_enabled=issue.notify_enabled,
            use_project_workflow=issue.use_project_workflow,
            resolved_at=issue.resolved_at,
            updated_at=issue.updated_at,
            row_version=expected_row_version + 1,
        )
        .returning(IssueModel.row_version)
    )
    new_ver = await session.scalar(stmt)
    if new_ver is None:
        latest = await session.get(IssueModel, issue.id)
        raise DomainError(
            "CONFLICT",
            "工单已被其他人修改，为避免覆盖，本次操作未生效",
            status_code=409,
            detail={"latestRowVersion": latest.row_version if latest else None, "latestStatus": latest.status if latest else None},
            suggestion="请加载最新工单状态后再试",
        )
    issue.row_version = new_ver
    if sync_detail:
        await _upsert_detail(session, issue)
    return new_ver


async def _sync_assignments_db(session: AsyncSession, issue_id: int, assignees: list[Assignment]) -> None:
    existing_rows = list(
        (await session.execute(select(AssignmentModel).where(AssignmentModel.issue_id == issue_id))).scalars().all()
    )
    existing_by_emp = {row.employee_id: row for row in existing_rows}
    desired_by_emp = {a.employee_id: a for a in assignees}

    # 第一阶段：先删除已移除的经办人，并将现有行的 is_primary 清为 False 后立即 flush，
    # 避免 PostgreSQL 唯一部分索引 ix_iot_assignment_primary_unique (issue_id WHERE is_primary=TRUE)
    # 因 SQLAlchemy 先 INSERT 后 DELETE/UPDATE 的顺序触发 IntegrityError。
    need_pre_flush = False
    for emp_id, row in existing_by_emp.items():
        if emp_id not in desired_by_emp:
            await session.delete(row)
            need_pre_flush = True
        elif row.is_primary and not desired_by_emp[emp_id].is_primary:
            row.is_primary = False
            need_pre_flush = True
    if need_pre_flush:
        await session.flush()

    # 第二阶段：再设置新的主责人与新增经办人
    for emp_id, a in desired_by_emp.items():
        if emp_id in existing_by_emp:
            existing_by_emp[emp_id].is_primary = a.is_primary
        else:
            session.add(AssignmentModel(issue_id=issue_id, employee_id=a.employee_id, is_primary=a.is_primary))

    await session.flush()


async def _persist_event(session: AsyncSession, issue_id: int, ev: TicketEvent) -> TicketEventModel:
    m = TicketEventModel(
        issue_id=issue_id,
        event_type=ev.event_type,
        operator_id=ev.operator_id,
        source_channel=ev.source_channel.value,
        client_name=ev.client_name,
        is_auto=ev.is_auto,
        summary=ev.summary,
        detail=ev.detail,
        payload=ev.payload,
        created_at=ev.created_at,
    )
    session.add(m)
    await session.flush()
    return m


class IssueService:
    @staticmethod
    async def list_issues(
        session: AsyncSession,
        actor: ActorContext,
        *,
        project_id: str | None = None,
        view: str = "tree",
        scope: str = "all",
        status: str | None = None,
        issue_type: str | None = None,
        priority: str | None = None,
        version_tag: str | None = None,
        assignee_id: str | None = None,
        tag_id: str | None = None,
        reporter_id: str | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        due_before: date | None = None,
        q: str | None = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        limit = min(max(limit, 1), 100)
        today = today_ymd()
        # 1. 热缓存读取项目与轻量员工字典（热请求 0 次 DB RTT；项目增删改与员工同步时主动失效）
        proj_snaps, proj_map = await load_projects_cached(session)
        emp_map = await load_employees_lite_cached(session)
        tpl_rows = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        tpl_wf_map: dict[str, list[WorkflowNode]] = {
            (t.issue_type or "").upper(): [WorkflowNode.from_dict(n) for n in (t.nodes or [])]
            for t in tpl_rows
            if t.nodes
        }
        related_proj_ids = get_user_related_project_ids(proj_snaps, actor.employee_id, is_super_admin=actor.is_super_admin)

        resolved_project_id = await resolve_project_id(session, project_id) if project_id and str(project_id).upper() != "ALL" else None
        resolved_reporter_id = await resolve_employee_id(session, reporter_id) if reporter_id and str(reporter_id).upper() != "ALL" else None
        resolved_assignee_id = await resolve_employee_id(session, assignee_id) if assignee_id and str(assignee_id).upper() != "ALL" else None
        resolved_tag_id = coerce_int_id(tag_id)

        # 2. 单次 SQL OUTER JOIN 一次性查回工单 + 经办人，并将过滤/可见性/搜索/标签全部下推至数据库
        stmt = (
            select(IssueModel, AssignmentModel)
            .outerjoin(AssignmentModel, AssignmentModel.issue_id == IssueModel.id)
            .order_by(IssueModel.id.desc())
        )
        if project_id and str(project_id).upper() != "ALL":
            if resolved_project_id is None:
                return {"items": [], "total": 0, "nextCursor": None}
            stmt = stmt.where(IssueModel.project_id == resolved_project_id)
        if issue_type and issue_type != "ALL":
            stmt = stmt.where(IssueModel.type == issue_type)
        if priority and priority != "ALL":
            stmt = stmt.where(IssueModel.priority == priority)
        if version_tag and str(version_tag).strip() and str(version_tag).strip().upper() != "ALL":
            stmt = stmt.where(IssueModel.version_tag == str(version_tag).strip())
        if reporter_id and str(reporter_id).upper() != "ALL":
            if resolved_reporter_id is None:
                return {"items": [], "total": 0, "nextCursor": None}
            stmt = stmt.where(IssueModel.reporter_id == resolved_reporter_id)
        if start_date:
            stmt = stmt.where(IssueModel.created_at >= datetime.combine(start_date, datetime.min.time()))
        if end_date:
            stmt = stmt.where(IssueModel.created_at <= datetime.combine(end_date, datetime.max.time()))
        if due_before:
            stmt = stmt.where(IssueModel.due_date <= due_before)

        # EXISTS 子查询使用独立别名并显式关联 IssueModel，避免与外层 outerjoin(AssignmentModel) 触发 auto-correlation 报错
        assign_sub = aliased(AssignmentModel)

        # 数据隔离下推（超级管理员全量可见；普通成员按所属项目/报告人/经办人过滤）
        if not actor.is_super_admin:
            vis_conds = [
                IssueModel.reporter_id == actor.employee_id,
                exists(
                    select(1)
                    .where(
                        assign_sub.issue_id == IssueModel.id,
                        assign_sub.employee_id == actor.employee_id,
                    )
                    .correlate(IssueModel)
                ),
            ]
            if related_proj_ids:
                vis_conds.append(IssueModel.project_id.in_(list(related_proj_ids)))
            stmt = stmt.where(or_(*vis_conds))

        # 状态精确下推（UNCLOSED / DONE 留待后置按每条工单自身的 use_project_workflow 精确判定）
        if status and status not in ("ALL", "UNCLOSED", "DONE"):
            stmt = stmt.where(IssueModel.status == status)

        # 视角与经办人下推
        if scope == "involved":
            stmt = stmt.where(
                or_(
                    IssueModel.reporter_id == actor.employee_id,
                    exists(
                        select(1)
                        .where(
                            assign_sub.issue_id == IssueModel.id,
                            assign_sub.employee_id == actor.employee_id,
                        )
                        .correlate(IssueModel)
                    ),
                )
            )
        elif scope == "assigned_to_me":
            stmt = stmt.where(
                exists(
                    select(1)
                    .where(
                        assign_sub.issue_id == IssueModel.id,
                        assign_sub.employee_id == actor.employee_id,
                    )
                    .correlate(IssueModel)
                )
            )
        elif scope == "reported_by_me":
            stmt = stmt.where(IssueModel.reporter_id == actor.employee_id)
        elif scope == "unassigned":
            stmt = stmt.where(
                ~exists(select(1).where(assign_sub.issue_id == IssueModel.id).correlate(IssueModel)),
            )
        elif scope == "overdue":
            stmt = stmt.where(IssueModel.due_date.is_not(None), IssueModel.due_date < today)

        if assignee_id and str(assignee_id).upper() != "ALL":
            if resolved_assignee_id is None:
                return {"items": [], "total": 0, "nextCursor": None}
            stmt = stmt.where(
                exists(
                    select(1)
                    .where(
                        assign_sub.issue_id == IssueModel.id,
                        assign_sub.employee_id == resolved_assignee_id,
                    )
                    .correlate(IssueModel)
                )
            )
        if tag_id and str(tag_id).upper() != "ALL":
            if resolved_tag_id is None:
                return {"items": [], "total": 0, "nextCursor": None}
            if is_sqlite_engine():
                tag_emp_subq = select(MemberProfileModel.employee_id).where(
                    text(
                        "EXISTS (SELECT 1 FROM json_each(iot_member_profile.tag_ids) WHERE json_each.value = :tag_id_val)"
                    ).bindparams(tag_id_val=resolved_tag_id)
                )
            else:
                tag_emp_subq = select(MemberProfileModel.employee_id).where(MemberProfileModel.tag_ids.contains([resolved_tag_id]))
            stmt = stmt.where(
                exists(
                    select(1)
                    .where(
                        assign_sub.issue_id == IssueModel.id,
                        assign_sub.employee_id.in_(tag_emp_subq),
                    )
                    .correlate(IssueModel)
                )
            )

        kw = (q or "").strip()
        if kw:
            like_kw = f"%{kw}%"
            search_conds = [
                IssueModel.key.ilike(like_kw),
                IssueModel.title.ilike(like_kw),
                exists(
                    select(1).where(
                        IssueDetailModel.issue_id == IssueModel.id,
                        IssueDetailModel.description.ilike(like_kw),
                    )
                ),
            ]
            raw_num = kw[1:] if kw.startswith("#") else kw
            if raw_num.isdigit():
                search_conds.append(IssueModel.id == int(raw_num))
            stmt = stmt.where(or_(*search_conds))

        joined_rows = (await session.execute(stmt)).all()
        all_rows: list[IssueModel] = []
        seen_ids: set[int] = set()
        assign_map: dict[int, list[AssignmentModel]] = {}
        for r_iss, r_assign in joined_rows:
            if r_iss.id not in seen_ids:
                seen_ids.add(r_iss.id)
                all_rows.append(r_iss)
                assign_map[r_iss.id] = []
            if r_assign is not None:
                assign_map[r_iss.id].append(r_assign)

        # 子单进度统计
        children_by_parent: dict[int, list[IssueModel]] = {}
        for r in all_rows:
            if r.parent_issue_id:
                children_by_parent.setdefault(r.parent_issue_id, []).append(r)

        def _eff_project(r: IssueModel) -> Project | None:
            base = proj_map.get(r.project_id)
            if base is None:
                return None
            if not getattr(r, "use_project_workflow", True):
                tpl_nodes = tpl_wf_map.get((r.type or "BUG").upper())
                if tpl_nodes:
                    return replace(base, workflow=tpl_nodes)
            return base

        filtered: list[IssueModel] = []
        for r in all_rows:
            eff_proj = _eff_project(r)
            wf = eff_proj.workflow if eff_proj else None
            done = is_done_status(r.status, wf)
            if status == "UNCLOSED" and done:
                continue
            if status == "DONE" and not done:
                continue
            if scope == "overdue" and done:
                continue
            if scope == "assigned_to_me" and (not status or status == "ALL") and done:
                continue
            if view == "top" and r.parent_issue_id is not None:
                continue
            filtered.append(r)

        def _prog(iid: int) -> dict[str, int]:
            kids = children_by_parent.get(iid, [])
            closed = sum(
                1
                for k in kids
                if is_done_status(k.status, (_eff_project(k).workflow if _eff_project(k) else None))
            )
            return {"total": len(kids), "closed": closed}

        items = [
            serialize_issue(r, assign_map.get(r.id, []), emp_map, _eff_project(r), _prog(r.id))
            for r in filtered[:limit]
        ]
        return {"items": items, "total": len(filtered), "nextCursor": None}

    @staticmethod
    async def get_issue_detail(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        *,
        include_images: bool = True,
    ) -> dict[str, Any]:
        # 第 1 轮（仅 1 次 PG RTT）：合并读取主表 + 项目 + 详情轻量化投影 + 工单类型流程模板 + 报告人
        if is_sqlite_engine():
            has_b64_expr = func.instr(func.coalesce(IssueDetailModel.images, ""), "data:image") > 0
            json_len_expr = func.json_array_length(func.coalesce(IssueDetailModel.images, "[]"))
        else:
            has_b64_expr = func.strpos(func.coalesce(IssueDetailModel.images, ""), "data:image") > 0
            json_len_expr = func.jsonb_array_length(func.cast(func.coalesce(IssueDetailModel.images, "[]"), JSONB))
        images_proj = (
            IssueDetailModel.images
            if include_images
            else case((has_b64_expr, "[]"), else_=func.coalesce(IssueDetailModel.images, "[]"))
        ).label("detail_images")
        legacy_count_expr = case(
            (has_b64_expr, json_len_expr),
            else_=0,
        ).label("legacy_img_count")

        row = (
            await session.execute(
                select(
                    IssueModel,
                    ProjectModel,
                    IssueDetailModel.description,
                    IssueDetailModel.resolution_note,
                    IssueDetailModel.artifact_links,
                    images_proj,
                    has_b64_expr.label("has_legacy_b64"),
                    legacy_count_expr,
                    WorkflowTemplateModel.nodes,
                    EmployeeModel,
                )
                .join(ProjectModel, ProjectModel.id == IssueModel.project_id)
                .outerjoin(IssueDetailModel, IssueDetailModel.issue_id == IssueModel.id)
                .outerjoin(WorkflowTemplateModel, WorkflowTemplateModel.issue_type == IssueModel.type)
                .outerjoin(EmployeeModel, EmployeeModel.id == IssueModel.reporter_id)
                .where(_issue_lookup_cond(key))
            )
        ).first()
        if not row:
            raise DomainError("ISSUE_NOT_FOUND", f"工单 {key} 不存在", status_code=404)

        m, proj_m, desc_val, res_note_val, links_val, imgs_val, has_legacy_b64, legacy_img_count, tpl_nodes, main_reporter = row
        base_project = model_to_project(proj_m)
        if not getattr(m, "use_project_workflow", True) and tpl_nodes:
            project = replace(base_project, workflow=[WorkflowNode.from_dict(n) for n in tpl_nodes])
        else:
            project = base_project
        detail_m = IssueDetailModel(
            issue_id=m.id,
            description=desc_val or "",
            resolution_note=res_note_val or "",
            artifact_links=links_val or "[]",
            images=imgs_val or "[]",
            updated_at=m.updated_at,
        )

        # 第 2 轮（仅 1 次 PG RTT，并发执行 4 条独立只读查询并顺带 JOIN 员工信息，彻底消除串行等待）
        rel_cond = IssueModel.parent_issue_id == m.id
        if m.parent_issue_id:
            rel_cond = or_(rel_cond, IssueModel.id == m.parent_issue_id)

        child_ids_subq = select(IssueModel.id).where(IssueModel.parent_issue_id == m.id)
        assign_cond = or_(AssignmentModel.issue_id == m.id, AssignmentModel.issue_id.in_(child_ids_subq))
        if m.parent_issue_id:
            assign_cond = or_(assign_cond, AssignmentModel.issue_id == m.parent_issue_id)

        async def _q_rel():
            async with AsyncSessionLocal() as s:
                return list(
                    (
                        await s.execute(
                            select(IssueModel, EmployeeModel)
                            .outerjoin(EmployeeModel, EmployeeModel.id == IssueModel.reporter_id)
                            .where(rel_cond)
                            .order_by(IssueModel.id.asc())
                        )
                    ).all()
                )

        async def _q_assigns():
            async with AsyncSessionLocal() as s:
                return list(
                    (
                        await s.execute(
                            select(AssignmentModel, EmployeeModel)
                            .outerjoin(EmployeeModel, EmployeeModel.id == AssignmentModel.employee_id)
                            .where(assign_cond)
                        )
                    ).all()
                )

        async def _q_events():
            async with AsyncSessionLocal() as s:
                return list(
                    (
                        await s.execute(
                            select(TicketEventModel, EmployeeModel)
                            .outerjoin(EmployeeModel, EmployeeModel.id == TicketEventModel.operator_id)
                            .where(TicketEventModel.issue_id == m.id)
                            .order_by(TicketEventModel.created_at.desc(), TicketEventModel.id.desc())
                        )
                    ).all()
                )

        async def _q_notifs():
            async with AsyncSessionLocal() as s:
                return list(
                    (
                        await s.execute(
                            select(NotificationModel.status, func.count(NotificationModel.id))
                            .where(NotificationModel.issue_id == m.id)
                            .group_by(NotificationModel.status)
                        )
                    ).all()
                )

        rel_pairs, assign_pairs, event_pairs, notif_counts = await asyncio.gather(
            _q_rel(), _q_assigns(), _q_events(), _q_notifs()
        )

        emp_map: dict[str, EmployeeModel] = {}
        if main_reporter:
            emp_map[main_reporter.id] = main_reporter

        parent_m: IssueModel | None = None
        kids: list[IssueModel] = []
        for r_iss, r_rep in rel_pairs:
            if r_rep:
                emp_map[r_rep.id] = r_rep
            if m.parent_issue_id and r_iss.id == m.parent_issue_id:
                parent_m = r_iss
            elif r_iss.parent_issue_id == m.id:
                kids.append(r_iss)

        assign_map: dict[int, list[AssignmentModel]] = {}
        for a_row, a_emp in assign_pairs:
            assign_map.setdefault(a_row.issue_id, []).append(a_row)
            if a_emp:
                emp_map[a_emp.id] = a_emp

        if actor.channel == Channel.WEB and not actor.is_super_admin:
            issue_assignee_ids = {a.employee_id for a in assign_map.get(m.id, [])}
            if (
                m.reporter_id != actor.employee_id
                and actor.employee_id not in issue_assignee_ids
                and not is_project_related_to_user(proj_m, actor.employee_id, is_super_admin=actor.is_super_admin)
            ):
                raise DomainError("FORBIDDEN", "无权查看非本人关联项目的工单", status_code=403)

        issue = model_to_issue(m, assign_map.get(m.id, []), detail=detail_m)
        open_children_keys = [k.key for k in kids if not is_done_status(k.status, project.workflow)]
        actions = issue.available_actions(actor, project, open_children_keys)

        events = []
        for ev, op in event_pairs:
            if op:
                emp_map[op.id] = op
            events.append({
                "id": ev.id,
                "type": ev.event_type,
                "operator": {
                    "id": ev.operator_id,
                    "name": op.name if op else ("系统自动" if ev.operator_id is None else str(ev.operator_id)),
                    "username": op.username if op else "",
                },
                "sourceChannel": ev.source_channel,
                "clientName": ev.client_name,
                "isAuto": ev.is_auto,
                "summary": ev.summary,
                "detail": ev.detail,
                "payload": ev.payload,
                "createdAt": format_shanghai_iso(ev.created_at),
            })

        notif_summary = {"sent": 0, "pending": 0, "failed": 0, "skipped": 0}
        for st_val, cnt in notif_counts:
            k = (st_val or "").lower()
            if k in notif_summary:
                notif_summary[k] = int(cnt)

        override_cnt = int(legacy_img_count) if (not include_images and has_legacy_b64) else None
        return {
            "issue": serialize_issue(
                m,
                assign_map.get(m.id, []),
                emp_map,
                project,
                {"total": len(kids), "closed": len(kids) - len(open_children_keys)},
                detail=detail_m,
                include_images=include_images,
                override_image_count=override_cnt,
                has_legacy_base64=bool(has_legacy_b64),
            ),
            "parent": serialize_issue(parent_m, assign_map.get(parent_m.id, []), emp_map, project) if parent_m else None,
            "children": [serialize_issue(k, assign_map.get(k.id, []), emp_map, project) for k in kids],
            "openChildrenKeys": open_children_keys,
            "availableActions": [{"action": a.action, "allowed": a.allowed, "reason": a.reason} for a in actions],
            "events": events,
            "notificationSummary": notif_summary,
        }

    @staticmethod
    async def get_issue_images(
        session: AsyncSession,
        key: str,
        *,
        mode: str = "thumb",
    ) -> dict[str, Any]:
        m = await _load_issue_or_404(session, key)
        detail_m = await _load_detail(session, m.id)
        raw_images = [normalize_attachment_item(im, idx) for idx, im in enumerate(parse_text_json_list(detail_m.images))] if detail_m else []
        items: list[dict[str, Any]] = []
        for idx, im in enumerate(raw_images):
            name = im.get("name") or f"图片 {idx + 1}"
            thumb = im.get("thumbUrl") or im.get("url", "")
            full = im.get("url") or im.get("dataUrl", "")
            if mode == "full":
                items.append({"index": idx, "name": name, "url": full, "thumbUrl": thumb, "dataUrl": full})
            else:
                items.append({"index": idx, "name": name, "url": "" if full.startswith("data:") else full, "thumbUrl": thumb, "hasFull": bool(full)})
        return {"items": items, "total": len(items)}

    @staticmethod
    async def get_issue_image_full(
        session: AsyncSession,
        key: str,
        image_index: int,
    ) -> dict[str, Any]:
        m = await _load_issue_or_404(session, key)
        detail_m = await _load_detail(session, m.id)
        raw_images = [normalize_attachment_item(im, idx) for idx, im in enumerate(parse_text_json_list(detail_m.images))] if detail_m else []
        if image_index < 0 or image_index >= len(raw_images):
            raise DomainError("IMAGE_NOT_FOUND", "图片附件不存在", status_code=404)
        im = raw_images[image_index]
        full = im.get("url") or im.get("dataUrl", "")
        return {
            "index": image_index,
            "name": im.get("name", f"图片 {image_index + 1}"),
            "url": full,
            "dataUrl": full,
        }

    @staticmethod
    async def create_issue(
        session: AsyncSession,
        actor: ActorContext,
        payload: dict[str, Any],
        *,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, payload)
        if cached:
            return cached[1]

        parent_key = payload.get("parentKey")
        parent_m: IssueModel | None = None
        parent_depth = 0
        if parent_key:
            parent_m = await _load_issue_or_404(session, parent_key)
            # Compute depth
            cur = parent_m
            parent_depth = 1
            while cur.parent_issue_id and parent_depth < 10:
                parent_depth += 1
                cur = await session.get(IssueModel, cur.parent_issue_id)
                if not cur:
                    break
            parent_proj_m = await _load_project_or_404(session, parent_m.project_id)
            parent_proj = model_to_project(parent_proj_m)
            parent_assigns = (await _load_assignments(session, [parent_m.id])).get(parent_m.id, [])
            parent_issue = model_to_issue(parent_m, parent_assigns)
            Issue.validate_create_subticket(actor, parent_issue, parent_depth, parent_proj.workflow, project=parent_proj)
            project_ids = [parent_m.project_id]
        else:
            raw_pids = payload.get("projectIds") or ([payload["projectId"]] if payload.get("projectId") else [])
            project_ids = [p for p in dict.fromkeys(raw_pids) if p is not None and str(p).strip()]
            if not project_ids:
                pub = await session.scalar(select(ProjectModel).where(ProjectModel.code == "PUB"))
                if not pub:
                    first_proj = await session.scalar(select(ProjectModel).order_by(ProjectModel.id.asc()).limit(1))
                    if first_proj:
                        project_ids = [first_proj.id]
                    else:
                        from app.domain.workflow import default_workflow

                        pub = ProjectModel(
                            code="PUB",
                            name="公共项目（待分派）",
                            version_tag="",
                            description="未关联具体业务项目的成员默认建单入口，待管理员分派至对应业务项目",
                            color="bg-slate-500",
                            issue_seq=100,
                            member_ids=[],
                            interface_user_id=None,
                            tag_ids=[],
                            workflow=[n.to_dict() for n in default_workflow()],
                        )
                        session.add(pub)
                        await session.flush()
                        project_ids = [pub.id]
                else:
                    project_ids = [pub.id]

        raw_assignees = payload.get("assignees") or []
        resolved_assignee_pairs: list[tuple[int, bool]] = []
        for idx, a in enumerate(raw_assignees):
            raw_eid = a["id"] if isinstance(a, dict) else a
            eid = await resolve_employee_id(session, raw_eid)
            if eid is None:
                raise DomainError("EMPLOYEE_INACTIVE", f"指派人 {raw_eid} 不存在或已离职", status_code=410)
            is_p = a.get("isPrimary", idx == 0) if isinstance(a, dict) else (idx == 0)
            resolved_assignee_pairs.append((eid, is_p))
        assignee_ids = [eid for eid, _ in resolved_assignee_pairs]
        inactive = await _inactive_employee_ids(session, assignee_ids)
        if inactive:
            raise DomainError("EMPLOYEE_INACTIVE", "指派人包含已离职员工", status_code=410, detail={"inactiveEmployeeIds": list(inactive)})

        assignees_domain: list[Assignment] = [
            Assignment(employee_id=eid, is_primary=is_p) for eid, is_p in resolved_assignee_pairs
        ]
        if assignees_domain and not any(a.is_primary for a in assignees_domain):
            assignees_domain[0] = Assignment(assignees_domain[0].employee_id, True)

        created_items: list[dict[str, Any]] = []
        total_notify = {"queued": 0, "skipped": 0}
        emp_map = await load_employees_map(session)

        active_user_ids = {eid for eid, emp in emp_map.items() if emp.status == "active"}

        operator_name = actor.employee_name or (emp_map[actor.employee_id].name if actor.employee_id in emp_map else str(actor.employee_id))

        for pid in project_ids:
            proj_m = await _load_project_or_404(session, pid, for_update=True)
            base_project = model_to_project(proj_m)
            key = base_project.allocate_issue_key()
            proj_m.issue_seq = base_project.issue_seq
            issue_type_val = payload.get("type", "BUG")
            use_proj_wf = bool(payload.get("useProjectWorkflow", False))
            project = await _resolve_effective_project(session, base_project, issue_type_val, use_proj_wf)

            effective_assignees = list(assignees_domain)

            entry_st = project.entry_status()
            requested_status = payload.get("status") or entry_st
            if project.get_workflow_node(requested_status) is None:
                requested_status = entry_st
            initial_status = requested_status

            now = utc_now()
            start_d = date.fromisoformat(payload["startDate"]) if payload.get("startDate") else today_ymd(now)
            due_d = date.fromisoformat(payload["dueDate"]) if payload.get("dueDate") else None

            m = IssueModel(
                key=key,
                project_id=proj_m.id,
                parent_issue_id=parent_m.id if parent_m else None,
                type=issue_type_val,
                title=payload["title"].strip(),
                status=initial_status,
                priority=payload.get("priority", "P1"),
                env=payload.get("env", "TEST"),
                version_tag=(str(payload.get("versionTag") or "").strip() or (proj_m.version_tag or "")),
                start_date=start_d,
                due_date=due_d,
                reporter_id=actor.employee_id,
                notify_enabled=payload.get("notifyEnabled", True),
                use_project_workflow=use_proj_wf,
                resolved_at=now if initial_status in ("RESOLVED", "CLOSED") else None,
                created_at=now,
                updated_at=now,
            )
            session.add(m)
            await session.flush()

            detail_m = IssueDetailModel(
                issue_id=m.id,
                description=payload.get("description", ""),
                resolution_note=payload.get("resolutionNote", "") if initial_status == "RESOLVED" else "",
                artifact_links=dump_text_json_list(payload.get("artifactLinks", [])),
                images=dump_text_json_list(sanitize_remote_attachments(payload.get("images") or [])),
                updated_at=now,
            )
            session.add(detail_m)
            await session.flush()

            for a in effective_assignees:
                session.add(AssignmentModel(issue_id=m.id, employee_id=a.employee_id, is_primary=a.is_primary))

            assignee_names = [emp_map[a.employee_id].name for a in effective_assignees if a.employee_id in emp_map]
            create_summary = f"创建了工单 {key}" + (f"（父单 {parent_key}）" if parent_key else "")
            if assignee_names:
                create_summary += f"，由 {operator_name} 指派给 {'、'.join(assignee_names)}"

            ev = TicketEventModel(
                issue_id=m.id,
                event_type="CREATED",
                operator_id=actor.employee_id,
                source_channel=actor.channel.value,
                client_name=actor.client_name,
                summary=create_summary,
                payload={"assignees": [{"id": a.employee_id, "isPrimary": a.is_primary} for a in effective_assignees]},
                created_at=now,
            )
            session.add(ev)
            await session.flush()

            assign_models = [AssignmentModel(issue_id=m.id, employee_id=a.employee_id, is_primary=a.is_primary) for a in effective_assignees]
            issue_dom = model_to_issue(m, assign_models, detail=detail_m)
            create_recipients = list(dict.fromkeys([a.employee_id for a in effective_assignees]))
            if create_recipients:
                n_res = await enqueue_notifications(
                    session,
                    event_id=ev.id,
                    issue=issue_dom,
                    kind="CREATED",
                    operator_id=actor.employee_id,
                    recipient_ids=create_recipients,
                )
            else:
                n_res = {"queued": 0, "skipped": 0}
            total_notify["queued"] += n_res["queued"]
            total_notify["skipped"] += n_res["skipped"]

            await record_platform_audit(
                session,
                operator_id=actor.employee_id,
                action="CREATE",
                module="ISSUE",
                target_key=key,
                target_name=m.title,
                summary=create_summary,
                target_issue_id=m.id,
            )

            created_items.append(serialize_issue(m, assign_models, emp_map, project, detail=detail_m))

        resp = {**created_items[0], "createdItems": created_items, "notificationPreview": total_notify}
        await save_idempotency(session, actor.employee_id, idempotency_key, payload, 201, resp)
        await session.commit()
        return resp

    @staticmethod
    async def update_issue(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        expected_row_version: int,
        payload: dict[str, Any],
        *,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, {"key": key, **payload})
        if cached:
            return cached[1]

        m = await _load_issue_or_404(session, key)
        proj_m = await _load_project_or_404(session, m.project_id)
        old_proj_name = proj_m.name
        project = model_to_project(proj_m)
        assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        detail_m = await _load_detail(session, m.id)
        issue = model_to_issue(m, assigns, detail=detail_m)

        old_title = issue.title
        old_description = issue.description
        old_type = issue.issue_type
        old_priority = issue.priority
        old_env = issue.env
        old_version_tag = (issue.version_tag or "").strip()
        old_start_date = issue.start_date
        old_due_date = issue.due_date
        old_notify_enabled = bool(issue.notify_enabled)
        old_images_clean = sanitize_remote_attachments(issue.images)

        changes: list[str] = []
        sync_descendant_ids: list[int] = []

        if "projectId" in payload and payload["projectId"] not in (None, ""):
            new_pid = await resolve_project_id(session, payload["projectId"])
            if new_pid is None:
                raise DomainError("PROJECT_NOT_FOUND", f"项目 {payload['projectId']} 不存在", status_code=404)
            if new_pid != issue.project_id:
                if issue.parent_issue_id is not None:
                    raise DomainError("PARENT_PROJECT_LOCKED", "已关联父工单，请先解除父工单关联后再修改所属项目", status_code=400)
                new_proj_m = await _load_project_or_404(session, new_pid)
                issue.project_id = new_proj_m.id
                project = model_to_project(new_proj_m)
                desc_ids = await _collect_descendant_issue_ids(session, m.id)
                if desc_ids:
                    sync_descendant_ids = list(
                        (
                            await session.execute(
                                select(IssueModel.id).where(
                                    IssueModel.id.in_(desc_ids),
                                    IssueModel.project_id != new_proj_m.id,
                                )
                            )
                        ).scalars().all()
                    )
                suffix = f"（同步更新 {len(sync_descendant_ids)} 条子工单）" if sync_descendant_ids else ""
                changes.append(f"所属项目：「{old_proj_name}」→「{new_proj_m.name}」{suffix}")
            elif issue.parent_issue_id is None:
                # 兜底修复历史遗留：若父单与已有子孙单所属项目不一致，保存时一并同步
                desc_ids = await _collect_descendant_issue_ids(session, m.id)
                if desc_ids:
                    sync_descendant_ids = list(
                        (
                            await session.execute(
                                select(IssueModel.id).where(
                                    IssueModel.id.in_(desc_ids),
                                    IssueModel.project_id != issue.project_id,
                                )
                            )
                        ).scalars().all()
                    )
                    if sync_descendant_ids:
                        changes.append(f"同步 {len(sync_descendant_ids)} 条子工单所属项目至「{project.name}」")

        for field_name, attr in [
            ("title", "title"),
            ("description", "description"),
            ("type", "issue_type"),
            ("priority", "priority"),
            ("env", "env"),
            ("versionTag", "version_tag"),
            ("notifyEnabled", "notify_enabled"),
            ("useProjectWorkflow", "use_project_workflow"),
            ("images", "images"),
        ]:
            if field_name in payload and payload[field_name] is not None:
                val = payload[field_name][:5] if field_name == "images" else payload[field_name]
                if field_name == "title":
                    val = str(val).strip()
                elif field_name == "versionTag":
                    val = str(val).strip()
                setattr(issue, attr, val)
        if "startDate" in payload:
            issue.start_date = date.fromisoformat(payload["startDate"]) if payload["startDate"] else None
        if "dueDate" in payload:
            issue.due_date = date.fromisoformat(payload["dueDate"]) if payload["dueDate"] else None

        if issue.title != old_title:
            changes.append(f"标题：「{old_title}」→「{issue.title}」")
        if issue.issue_type != old_type:
            builtin_types = {"BUG": "缺陷 (Bug)", "REQUIREMENT": "需求", "TASK": "任务", "SUGGESTION": "优化建议"}
            tpl_rows = list((await session.execute(select(WorkflowTemplateModel.issue_type, WorkflowTemplateModel.name))).all())
            type_label_map = {**builtin_types, **{str(r[0]).upper(): str(r[1]) for r in tpl_rows if r[0] and r[1]}}
            old_t_lbl = type_label_map.get(str(old_type).upper(), str(old_type))
            new_t_lbl = type_label_map.get(str(issue.issue_type).upper(), str(issue.issue_type))
            changes.append(f"工单类型：「{old_t_lbl}」→「{new_t_lbl}」")
        if issue.env != old_env:
            env_labels = {"PROD": "生产环境", "PRE": "预发布环境", "TEST": "测试环境", "DEV": "开发环境"}
            changes.append(f"环境：「{env_labels.get(old_env, old_env)}」→「{env_labels.get(issue.env, issue.env)}」")
        new_version_tag = (issue.version_tag or "").strip()
        if new_version_tag != old_version_tag:
            changes.append(f"版本号：「{old_version_tag or '无'}」→「{new_version_tag or '无'}」")
        if issue.priority != old_priority:
            pri_labels = {"P0": "P0 · 紧急", "P1": "P1 · 高", "P2": "P2 · 中", "P3": "P3 · 低"}
            changes.append(f"优先级：「{pri_labels.get(old_priority, old_priority)}」→「{pri_labels.get(issue.priority, issue.priority)}」")
        if issue.start_date != old_start_date:
            old_sd = old_start_date.isoformat() if old_start_date else "无"
            new_sd = issue.start_date.isoformat() if issue.start_date else "无"
            changes.append(f"开始时间：「{old_sd}」→「{new_sd}」")
        if issue.due_date != old_due_date:
            old_dd = old_due_date.isoformat() if old_due_date else "无"
            new_dd = issue.due_date.isoformat() if issue.due_date else "无"
            changes.append(f"截止日期：「{old_dd}」→「{new_dd}」")
        if bool(issue.notify_enabled) != old_notify_enabled:
            changes.append(f"消息通知：「{'开启' if old_notify_enabled else '关闭'}」→「{'开启' if issue.notify_enabled else '关闭'}」")
        if issue.description != old_description:
            changes.append("问题描述已更新")
        if "images" in payload and payload["images"] is not None:
            new_images_clean = sanitize_remote_attachments(issue.images)
            if [im.get("url") for im in new_images_clean] != [im.get("url") for im in old_images_clean]:
                changes.append(f"图片附件：{len(old_images_clean)} 张 → {len(new_images_clean)} 张")

        project = await _resolve_effective_project(session, project, issue.issue_type, issue.use_project_workflow)
        n_res = {"queued": 0, "skipped": 0}

        if changes:
            issue.updated_at = utc_now()
            await _optimistic_update_issue(session, issue, expected_row_version, sync_detail=True)
            if sync_descendant_ids:
                await session.execute(
                    update(IssueModel)
                    .where(IssueModel.id.in_(sync_descendant_ids))
                    .values(
                        project_id=issue.project_id,
                        updated_at=issue.updated_at,
                        row_version=IssueModel.row_version + 1,
                    )
                )
                for cid in sync_descendant_ids:
                    await _persist_event(
                        session,
                        cid,
                        TicketEvent(
                            event_type="UPDATED",
                            operator_id=actor.employee_id,
                            source_channel=actor.channel,
                            client_name=actor.client_name,
                            is_auto=True,
                            summary=f"随父工单 #{m.id} 同步更新所属项目",
                            detail=f"所属项目同步变更为「{project.name}」",
                            payload={"projectId": issue.project_id, "parentIssueId": m.id},
                            created_at=issue.updated_at,
                        ),
                    )
            ev_m = await _persist_event(
                session,
                m.id,
                TicketEvent(
                    event_type="UPDATED",
                    operator_id=actor.employee_id,
                    source_channel=actor.channel,
                    client_name=actor.client_name,
                    summary="更新了工单信息",
                    detail="\n".join(changes),
                    payload={"changes": changes},
                ),
            )
            if issue.notify_enabled and not payload.get("skipNotify"):
                edit_recipients = list(dict.fromkeys([a.employee_id for a in issue.assignees]))
                if edit_recipients:
                    n_res = await enqueue_notifications(
                        session,
                        event_id=ev_m.id,
                        issue=issue,
                        kind="UPDATED",
                        operator_id=actor.employee_id,
                        recipient_ids=edit_recipients,
                    )
            await record_platform_audit(
                session,
                operator_id=actor.employee_id,
                action="UPDATE",
                module="ISSUE",
                target_key=m.key,
                target_name=issue.title,
                summary="更新了工单信息：" + "；".join(changes),
                target_issue_id=m.id,
            )
        await session.refresh(m)
        updated_detail = await _load_detail(session, m.id)
        emp_map = await load_employees_map(session)
        resp = {**serialize_issue(m, assigns, emp_map, project, detail=updated_detail), "notificationPreview": n_res}
        await save_idempotency(session, actor.employee_id, idempotency_key, {"key": key, **payload}, 200, resp)
        await session.commit()
        return resp

    @staticmethod
    async def claim_issue(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        *,
        start_immediately: bool = True,
        comment: str = "",
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        req_payload = {"key": key, "startImmediately": start_immediately, "comment": comment}
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, req_payload)
        if cached:
            return cached[1]

        m = await _load_issue_or_404(session, key, for_update=True)
        proj_m = await _load_project_or_404(session, m.project_id)
        project = model_to_project(proj_m)
        assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        issue = model_to_issue(m, assigns)

        ev = issue.claim(actor, project, start_immediately=start_immediately, comment=comment)
        await _optimistic_update_issue(session, issue, m.row_version)
        await _sync_assignments_db(session, m.id, issue.assignees)
        ev_m = await _persist_event(session, m.id, ev)
        claim_recipients = list(dict.fromkeys([a.employee_id for a in issue.assignees]))
        if claim_recipients:
            await enqueue_notifications(
                session,
                event_id=ev_m.id,
                issue=issue,
                kind="CLAIMED",
                operator_id=actor.employee_id,
                recipient_ids=claim_recipients,
            )
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="ISSUE",
            target_key=key,
            target_name=issue.title,
            summary="认领了工单",
            target_issue_id=m.id,
        )
        emp_map = await load_employees_map(session)
        await session.refresh(m)
        new_assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        resp = {
            **serialize_issue(m, new_assigns, emp_map, project),
            "event": {"id": ev_m.id, "type": ev.event_type, "sourceChannel": ev.source_channel.value},
        }
        await save_idempotency(session, actor.employee_id, idempotency_key, req_payload, 200, resp)
        await session.commit()
        return resp

    @staticmethod
    async def transition_issue(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        expected_row_version: int,
        *,
        target: str,
        note: str = "",
        artifact_links: list[dict[str, str]] | None = None,
        allow_custom_jump: bool = False,
        custom_assignees: list[dict[str, Any]] | None = None,
        is_auto: bool = False,
        notify_enabled: bool | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        req_payload = {"key": key, "target": target, "note": note, "artifactLinks": artifact_links or [], "allowCustomJump": allow_custom_jump, "notifyEnabled": notify_enabled}
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, req_payload)
        if cached:
            return cached[1]

        m = await _load_issue_or_404(session, key)
        proj_m = await _load_project_or_404(session, m.project_id)
        base_project = model_to_project(proj_m)
        project = await _resolve_effective_project(
            session, base_project, m.type, getattr(m, "use_project_workflow", True)
        )
        assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        detail_m = await _load_detail(session, m.id)
        issue = model_to_issue(m, assigns, detail=detail_m)

        open_children_keys = await _get_open_children_keys(session, m.id, project.workflow)
        custom_a_domain: list[Assignment] | None = None
        check_emp_ids: list[str] = []
        if custom_assignees is not None:
            custom_a_domain = []
            for i, a in enumerate(custom_assignees):
                eid = await resolve_employee_id(session, a["id"] if isinstance(a, dict) else a)
                if eid is None:
                    raise DomainError("EMPLOYEE_INACTIVE", "下一环节处理人不存在或已离职", status_code=410)
                custom_a_domain.append(Assignment(employee_id=eid, is_primary=a.get("isPrimary", i == 0) if isinstance(a, dict) else (i == 0)))
            check_emp_ids.extend([a.employee_id for a in custom_a_domain])
        node = project.get_workflow_node(target)
        if node and node.user_ids:
            check_emp_ids.extend(node.user_ids)
        inactive = await _inactive_employee_ids(session, check_emp_ids)

        prev_node = get_prev_workflow_node(issue.status, project.workflow)
        is_reject_prev = bool(prev_node and prev_node.status == target)

        ev, auto_assigned = issue.transition_to(
            target,
            actor,
            project,
            open_children_keys,
            note=note,
            artifact_links=artifact_links,
            allow_custom_jump=allow_custom_jump,
            custom_assignees=custom_a_domain,
            inactive_ids=inactive,
            is_auto=is_auto,
        )
        emp_map = await load_employees_map(session)
        operator_name = actor.employee_name or (emp_map[actor.employee_id].name if actor.employee_id in emp_map else str(actor.employee_id))
        old_assignee_ids = [a.employee_id for a in assigns]
        new_assignee_ids = [a.employee_id for a in issue.assignees]
        assignee_names = [emp_map[a.employee_id].name for a in issue.assignees if a.employee_id in emp_map]
        if custom_a_domain is not None and new_assignee_ids != old_assignee_ids:
            if assignee_names:
                ev.summary = f"{ev.summary}，由 {operator_name} 指派给 {'、'.join(assignee_names)}"
            else:
                ev.summary = f"{ev.summary}，由 {operator_name} 清空了指派人"

        await _optimistic_update_issue(session, issue, expected_row_version, sync_detail=True)
        await _sync_assignments_db(session, m.id, issue.assignees)
        ev_m = await _persist_event(session, m.id, ev)

        recipients = list(dict.fromkeys([a.employee_id for a in issue.assignees]))
        should_notify = bool(notify_enabled) if notify_enabled is not None else bool(issue.notify_enabled)
        if recipients and should_notify:
            issue.notify_enabled = True
            n_res = await enqueue_notifications(
                session,
                event_id=ev_m.id,
                issue=issue,
                kind="STATUS_CHANGED",
                operator_id=actor.employee_id,
                recipient_ids=recipients,
            )
        else:
            n_res = {"queued": 0, "skipped": 0}
        audit_summary = ev.summary
        if ev.detail:
            audit_summary = f"{audit_summary}；备注：{ev.detail[:120]}"
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="ISSUE",
            target_key=m.key,
            target_name=issue.title,
            summary=audit_summary,
            target_issue_id=m.id,
        )
        logger.info(
            "Issue transition key=%s from=%s to=%s operator=%s(%s) custom=%s assignees=%s note=%s",
            m.key,
            ev.payload.get("fromStatus"),
            target,
            actor.employee_id,
            actor.employee_name,
            bool(allow_custom_jump),
            ",".join(assignee_names),
            (ev.detail or "")[:120],
        )
        await session.refresh(m)
        updated_detail = await _load_detail(session, m.id)
        new_assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        resp = {
            **serialize_issue(m, new_assigns, emp_map, project, detail=updated_detail),
            "autoAssignedByWorkflow": auto_assigned,
            "notificationPreview": n_res,
        }
        await save_idempotency(session, actor.employee_id, idempotency_key, req_payload, 200, resp)
        await session.commit()
        return resp

    @staticmethod
    async def replace_assignees(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        expected_row_version: int,
        assignees: list[dict[str, Any]],
        *,
        notify_enabled: bool | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        req_payload = {"key": key, "assignees": assignees, "notifyEnabled": notify_enabled}
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, req_payload)
        if cached:
            return cached[1]

        m = await _load_issue_or_404(session, key)
        proj_m = await _load_project_or_404(session, m.project_id)
        project = model_to_project(proj_m)
        old_assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        issue = model_to_issue(m, old_assigns)

        new_domain: list[Assignment] = []
        for i, a in enumerate(assignees):
            eid = await resolve_employee_id(session, a["id"] if isinstance(a, dict) else a)
            if eid is None:
                raise DomainError("EMPLOYEE_INACTIVE", "所选处理人不存在或已离职", status_code=410)
            new_domain.append(Assignment(employee_id=eid, is_primary=a.get("isPrimary", i == 0) if isinstance(a, dict) else (i == 0)))
        inactive = await _inactive_employee_ids(session, [a.employee_id for a in new_domain])
        ev = issue.assign(actor, new_domain, project=project, inactive_ids=inactive)

        emp_map = await load_employees_map(session)
        operator_name = actor.employee_name or (emp_map[actor.employee_id].name if actor.employee_id in emp_map else str(actor.employee_id))
        new_names = [emp_map[a.employee_id].name for a in issue.assignees if a.employee_id in emp_map]
        ev.summary = f"由 {operator_name} 指派给 {'、'.join(new_names)}" if new_names else f"由 {operator_name} 清空了指派人"

        await _optimistic_update_issue(session, issue, expected_row_version)
        await _sync_assignments_db(session, m.id, issue.assignees)
        ev_m = await _persist_event(session, m.id, ev)

        old_ids = {a.employee_id for a in old_assigns}
        new_ids = {a.employee_id for a in issue.assignees}
        added = list(new_ids - old_ids)
        removed = list(old_ids - new_ids)
        notify_ids = added or list(new_ids)
        should_notify = bool(notify_enabled) if notify_enabled is not None else bool(issue.notify_enabled)
        if notify_ids and should_notify:
            issue.notify_enabled = True
            n_res = await enqueue_notifications(
                session,
                event_id=ev_m.id,
                issue=issue,
                kind="ASSIGNED",
                operator_id=actor.employee_id,
                recipient_ids=notify_ids,
            )
        else:
            n_res = {"queued": 0, "skipped": 0}
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="ISSUE",
            target_key=m.key,
            target_name=issue.title,
            summary=ev.summary,
            target_issue_id=m.id,
        )
        await session.refresh(m)
        new_assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        resp = {
            **serialize_issue(m, new_assigns, emp_map, project),
            "added": added,
            "removed": removed,
            "notificationPreview": n_res,
        }
        await save_idempotency(session, actor.employee_id, idempotency_key, req_payload, 200, resp)
        await session.commit()
        return resp

    @staticmethod
    async def add_comment(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        content: str,
        *,
        artifact_links: list[dict[str, str]] | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        req_payload = {"key": key, "content": content, "artifactLinks": artifact_links or []}
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, req_payload)
        if cached:
            return cached[1]

        m = await _load_issue_or_404(session, key)
        proj_m = await _load_project_or_404(session, m.project_id)
        project = model_to_project(proj_m)
        assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        detail_m = await _load_detail(session, m.id)
        issue = model_to_issue(m, assigns, detail=detail_m)

        ev = issue.add_comment(actor, project, content, artifact_links=artifact_links)
        await _optimistic_update_issue(session, issue, m.row_version, sync_detail=bool(artifact_links))
        ev_m = await _persist_event(session, m.id, ev)

        recipients = list(dict.fromkeys([a.employee_id for a in issue.assignees]))
        if recipients:
            await enqueue_notifications(
                session,
                event_id=ev_m.id,
                issue=issue,
                kind="COMMENTED",
                operator_id=actor.employee_id,
                recipient_ids=recipients,
            )
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="ISSUE",
            target_key=m.key,
            target_name=issue.title,
            summary=f"添加了评论：{ev.detail[:120]}",
            target_issue_id=m.id,
        )
        resp = {
            "eventId": ev_m.id,
            "issueKey": m.key,
            "type": ev.event_type,
            "operator": {"id": actor.employee_id, "name": actor.employee_name},
            "sourceChannel": actor.channel.value,
            "clientName": actor.client_name,
            "summary": ev.summary,
            "detail": ev.detail,
            "rowVersion": issue.row_version,
            "createdAt": format_shanghai_iso(ev.created_at),
        }
        await save_idempotency(session, actor.employee_id, idempotency_key, req_payload, 201, resp)
        await session.commit()
        return resp

    @staticmethod
    async def attach_or_detach_parent(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        expected_row_version: int,
        action: str,
        parent_key: str | None = None,
        *,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        req_payload = {"key": key, "action": action, "parentKey": parent_key}
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, req_payload)
        if cached:
            return cached[1]

        m = await _load_issue_or_404(session, key)
        proj_m = await _load_project_or_404(session, m.project_id)
        project = model_to_project(proj_m)
        assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
        issue = model_to_issue(m, assigns)

        if action == "DETACH":
            ev = issue.detach(actor)
        elif action == "ATTACH":
            if not parent_key:
                raise DomainError("PARENT_KEY_REQUIRED", "挂靠操作必须指定 parentKey", status_code=400)
            parent_m = await _load_issue_or_404(session, parent_key)
            parent_issue = model_to_issue(parent_m, [])

            # Compute descendants of self & depth of parent & subtree height of self
            all_issues = list((await session.execute(select(IssueModel).where(IssueModel.project_id == m.project_id))).scalars().all())
            by_parent: dict[int | None, list[IssueModel]] = {}
            by_id: dict[int, IssueModel] = {}
            for row in all_issues:
                by_id[row.id] = row
                by_parent.setdefault(row.parent_issue_id, []).append(row)

            def _desc(nid: int) -> set[int]:
                res_s: set[int] = set()
                for c in by_parent.get(nid, []):
                    res_s.add(c.id)
                    res_s |= _desc(c.id)
                return res_s

            def _height(nid: int) -> int:
                kids = by_parent.get(nid, [])
                return 1 + (max((_height(k.id) for k in kids), default=0))

            p_depth = 1
            cur = parent_m
            while cur.parent_issue_id and cur.parent_issue_id in by_id and p_depth < 16:
                p_depth += 1
                cur = by_id[cur.parent_issue_id]

            ev = issue.attach_to(
                parent_issue,
                actor,
                descendant_ids=_desc(m.id),
                parent_depth=p_depth,
                self_subtree_height=_height(m.id),
                parent_workflow=project.workflow,
            )
        else:
            raise DomainError("INVALID_ACTION", "action 必须为 ATTACH 或 DETACH", status_code=400)

        await _optimistic_update_issue(session, issue, expected_row_version)
        await _persist_event(session, m.id, ev)
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="ISSUE",
            target_key=m.key,
            target_name=issue.title,
            summary=ev.summary,
            target_issue_id=m.id,
        )
        await session.refresh(m)
        emp_map = await load_employees_map(session)
        resp = serialize_issue(m, assigns, emp_map, project)
        await save_idempotency(session, actor.employee_id, idempotency_key, req_payload, 200, resp)
        await session.commit()
        return resp

    @staticmethod
    async def batch_assign(
        session: AsyncSession,
        actor: ActorContext,
        issue_keys: list[str],
        mode: str,
        assignees: list[dict[str, Any]],
        auto_start: bool = True,
    ) -> dict[str, Any]:
        if len(issue_keys) > 50:
            raise DomainError("BATCH_LIMIT_EXCEEDED", "单次批量分发最多支持 50 条工单", status_code=429)
        resolved_batch: list[tuple[int, bool]] = []
        for i, a in enumerate(assignees):
            eid = await resolve_employee_id(session, a["id"] if isinstance(a, dict) else a)
            if eid is None:
                raise DomainError("EMPLOYEE_INACTIVE", "所选处理人不存在或已离职", status_code=410)
            resolved_batch.append((eid, a.get("isPrimary", i == 0) if isinstance(a, dict) else (i == 0)))
        inactive = await _inactive_employee_ids(session, [eid for eid, _ in resolved_batch])
        if inactive:
            raise DomainError("EMPLOYEE_INACTIVE", "所选处理人包含已离职员工", status_code=410)

        results: list[dict[str, Any]] = []
        for k in issue_keys:
            try:
                m = await _load_issue_or_404(session, k)
                proj_m = await _load_project_or_404(session, m.project_id)
                project = model_to_project(proj_m)
                old_assigns = (await _load_assignments(session, [m.id])).get(m.id, [])
                issue = model_to_issue(m, old_assigns)

                if mode == "REPLACE":
                    new_domain = [Assignment(eid, is_p) for eid, is_p in resolved_batch]
                else:  # APPEND
                    existing_ids = {a.employee_id for a in issue.assignees}
                    new_domain = list(issue.assignees)
                    for eid, is_p in resolved_batch:
                        if eid not in existing_ids:
                            new_domain.append(Assignment(eid, is_primary=(len(new_domain) == 0 and is_p)))

                emp_map_batch = await load_employees_map(session)
                op_name_batch = actor.employee_name or (emp_map_batch[actor.employee_id].name if actor.employee_id in emp_map_batch else str(actor.employee_id))
                ev = issue.assign(actor, new_domain, project=project)
                batch_names = [emp_map_batch[a.employee_id].name for a in issue.assignees if a.employee_id in emp_map_batch]
                ev.summary = f"由 {op_name_batch} 指派给 {'、'.join(batch_names)}" if batch_names else f"由 {op_name_batch} 清空了指派人"
                if mode == "REPLACE" and auto_start and issue.status == "OPEN" and issue.primary_assignee_id() and project.is_node_enabled("IN_PROGRESS"):
                    issue.status = "IN_PROGRESS"

                await _optimistic_update_issue(session, issue, m.row_version)
                await _sync_assignments_db(session, m.id, issue.assignees)
                ev_m = await _persist_event(session, m.id, ev)
                await enqueue_notifications(
                    session,
                    event_id=ev_m.id,
                    issue=issue,
                    kind="ASSIGNED",
                    operator_id=actor.employee_id,
                    recipient_ids=[a.employee_id for a in issue.assignees],
                )
                results.append({"key": k, "ok": True})
            except DomainError as exc:
                results.append({"key": k, "ok": False, "error": {"code": exc.code, "message": exc.message}})

        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="ISSUE",
            target_key="BATCH",
            target_name=f"{len(issue_keys)} 条工单",
            summary=f"批量分发处理人（模式：{mode}）",
        )
        await session.commit()
        return {"results": results}

    @staticmethod
    async def duplicate_issue(
        session: AsyncSession,
        key: str,
        actor: ActorContext,
        *,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        req_payload = {"sourceKey": key}
        cached = await check_idempotency(session, actor.employee_id, idempotency_key, req_payload)
        if cached:
            return cached[1]

        src_m = await _load_issue_or_404(session, key)
        proj_m = await _load_project_or_404(session, src_m.project_id, for_update=True)
        project = model_to_project(proj_m)
        src_assigns = (await _load_assignments(session, [src_m.id])).get(src_m.id, [])
        src_detail = await _load_detail(session, src_m.id)
        src_issue = model_to_issue(src_m, src_assigns, detail=src_detail)

        new_key = project.allocate_issue_key()
        proj_m.issue_seq = project.issue_seq
        dup_issue, ev = Issue.duplicate_from(src_issue, new_key, actor)

        now = dup_issue.created_at
        m = IssueModel(
            key=dup_issue.key,
            project_id=dup_issue.project_id,
            parent_issue_id=dup_issue.parent_issue_id,
            type=dup_issue.issue_type,
            title=dup_issue.title,
            status=dup_issue.status,
            priority=dup_issue.priority,
            env=dup_issue.env,
            version_tag=dup_issue.version_tag,
            start_date=dup_issue.start_date,
            due_date=dup_issue.due_date,
            reporter_id=dup_issue.reporter_id,
            notify_enabled=dup_issue.notify_enabled,
            resolved_at=None,
            created_at=now,
            updated_at=now,
        )
        session.add(m)
        await session.flush()

        dup_detail = IssueDetailModel(
            issue_id=m.id,
            description=dup_issue.description,
            resolution_note="",
            artifact_links="[]",
            images=dump_text_json_list(sanitize_remote_attachments(dup_issue.images)),
            updated_at=now,
        )
        session.add(dup_detail)
        await session.flush()

        for a in dup_issue.assignees:
            session.add(AssignmentModel(issue_id=m.id, employee_id=a.employee_id, is_primary=a.is_primary))
        await _persist_event(session, m.id, ev)

        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="CREATE",
            module="ISSUE",
            target_key=new_key,
            target_name=m.title,
            summary=f"复制自工单 {key} 创建了 {new_key}",
            target_issue_id=m.id,
        )
        emp_map = await load_employees_map(session)
        assign_models = [AssignmentModel(issue_id=m.id, employee_id=a.employee_id, is_primary=a.is_primary) for a in dup_issue.assignees]
        resp = serialize_issue(m, assign_models, emp_map, project, detail=dup_detail)
        await save_idempotency(session, actor.employee_id, idempotency_key, req_payload, 201, resp)
        await session.commit()
        return resp
