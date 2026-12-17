from __future__ import annotations

import base64
import json
from typing import Any
from urllib.parse import urlencode

from app.adapters.inbound.hermes_contract import assignee_lookup_error, normalize_subject
from app.application.auth_svc import AuthService
from app.application.helpers import (
    get_user_related_project_ids,
    invalidate_projects_cache,
    is_project_related_to_user,
    load_actor_context,
)
from app.application.issue_svc import IssueService
from app.application.workflow_svc import WorkflowService
from app.config import settings
from app.domain.common import Channel, DomainError, utc_now
from app.domain.workflow import default_workflow
from app.infrastructure.db import get_db
from app.infrastructure.orm.models import (
    AssignmentModel,
    CommandActionLogModel,
    EmployeeModel,
    IssueModel,
    ProjectModel,
)
from app.infrastructure.workers.outbox_worker import _resolve_card_base_url
from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession


def _check_hermes_source_ip(request: Request) -> None:
    """路由级依赖：配置了 HERMES_ALLOWED_SOURCE_IPS 时，拒绝非白名单来源（规范 v1.1 第 11 节，单令牌的补偿控制）。"""
    allowed = settings.hermes_allowed_source_ip_set
    if not allowed:
        return
    client_host = (request.client.host if request.client else "") or ""
    if client_host not in allowed:
        raise DomainError("FORBIDDEN", f"来源地址 {client_host} 不在 Hermes 接入白名单内", status_code=403)


hermes_router = APIRouter(prefix="/hermes/v1", tags=["hermes"], dependencies=[Depends(_check_hermes_source_ip)])

# 公共兜底项目（未关联任何业务项目的员工在极简2号建单时默认落入此项目，避免暴露其他业务项目名称）
PUBLIC_PROJECT_CODE = "PUB"
PUBLIC_PROJECT_NAME = "公共项目（待分派）"

# 支持的查询 topic 分组
TYPE_TOPICS = {"type", "types", "issue_type", "issue_types"}
TODO_TOPICS = {"todo", "my_todo", "issue", "issues", "ticket", "tickets", "bug"}
DETAIL_TOPICS = {"detail", "issue_detail", "ticket_detail"}

STATUS_LABEL_TO_CODE = {
    "新建": "OPEN",
    "待处理": "OPEN",
    "重开": "OPEN",
    "处理中": "IN_PROGRESS",
    "已修复": "RESOLVED",
    "已解决": "RESOLVED",
    "已关闭": "CLOSED",
    "未关闭": "UNCLOSED",
    "全部": "ALL",
}

# Hermes jxproject 规范第 5/6/7 节固定状态词表：新建 / 处理中 / 重开 / 已修复 / 已关闭
HERMES_BUG_STATUS_MAP = {
    "OPEN": "新建",
    "IN_PROGRESS": "处理中",
    "RESOLVED": "已修复",
    "CLOSED": "已关闭",
}

PRIORITY_RANK = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}

PRIORITY_LABEL_MAP = {
    "P0": "紧急",
    "P1": "高",
    "P2": "中",
    "P3": "低",
}

PRIORITY_INPUT_MAP = {
    "p0": "P0",
    "urgent": "P0",
    "critical": "P0",
    "紧急": "P0",
    "p1": "P1",
    "high": "P1",
    "高": "P1",
    "p2": "P2",
    "medium": "P2",
    "normal": "P2",
    "中": "P2",
    "p3": "P3",
    "low": "P3",
    "低": "P3",
}


def _err_resp(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"ok": False, "error": {"code": code, "message": message}})


def _verify_token(auth_header: str | None, expected: str) -> None:
    if not auth_header or not auth_header.startswith("Bearer "):
        raise DomainError("UNAUTHORIZED", "缺少 Hermes Bearer 令牌", status_code=401)
    token = auth_header.removeprefix("Bearer ").strip()
    if token != expected:
        raise DomainError("UNAUTHORIZED", "Hermes 令牌无效", status_code=401)


def _verify_access_token(auth_header: str | None) -> None:
    """规范 v1.1（2026-12-02）：单令牌覆盖查询 / 详情 / 表单选项 / 操作 / 新建；未配置令牌时一律 401，绝不放行空令牌。"""
    expected = (settings.hermes_token or "").strip()
    if not expected:
        raise DomainError("UNAUTHORIZED", "服务端未配置 HERMES_TOKEN，拒绝所有 Hermes 调用", status_code=401)
    _verify_token(auth_header, expected)


def _to_hermes_bug_status(status_code: str, fallback_label: str = "") -> str:
    code = (status_code or "").upper()
    if code in HERMES_BUG_STATUS_MAP:
        return HERMES_BUG_STATUS_MAP[code]
    if fallback_label in ("新建", "处理中", "重开", "已修复", "已关闭"):
        return fallback_label
    return "处理中"


def _to_priority_label(priority_code: str) -> str:
    return PRIORITY_LABEL_MAP.get((priority_code or "P1").upper(), priority_code or "高")


def _normalize_priority_input(raw_priority: str | None, default: str = "P1") -> str:
    if not raw_priority:
        return default
    key = str(raw_priority).strip().lower()
    return PRIORITY_INPUT_MAP.get(key, default)


async def _resolve_employee_id(db: AsyncSession, raw_identifier: int | str) -> int:
    """兼容 Hermes 传入的员工整型 ID、external_id、wecom_userid（如 J16260049 / huangbenhua）、登录名、工号、手机号或姓名；未知或离职员工统一返回 403。"""
    ident = str(raw_identifier or "").strip()
    if not ident:
        raise DomainError("INVALID_REQUEST", "缺少操作人 actor 参数", status_code=400)

    emp = await db.get(EmployeeModel, int(ident)) if ident.isdigit() else None
    if not emp:
        lowered = ident.lower()
        stmt = (
            select(EmployeeModel)
            .where(
                or_(
                    func.lower(EmployeeModel.external_id) == lowered,
                    func.lower(EmployeeModel.wecom_userid) == lowered,
                    func.lower(EmployeeModel.username) == lowered,
                    func.lower(EmployeeModel.employee_no) == lowered,
                    EmployeeModel.phone == ident,
                    EmployeeModel.name == ident,
                )
            )
            .order_by((EmployeeModel.status == "active").desc(), EmployeeModel.id.asc())
        )
        emp = await db.scalar(stmt)

    if not emp:
        # 规范要求：未知 actor 返回 403（401 严格留给 Bearer Token 鉴权失败，避免 Hermes 误判业务系统不可用）
        raise DomainError("FORBIDDEN", f"未找到员工账号: {ident}", status_code=403)
    if emp.status != "active":
        raise DomainError("FORBIDDEN", f"员工账号 {ident} 已离职，无权调用", status_code=403)
    return emp.id


async def _resolve_issue_type_map(db: AsyncSession) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """返回 (code -> template, 别名/中文名小写 -> code) 映射。"""
    templates = await WorkflowService.list_templates(db)
    by_code: dict[str, dict[str, Any]] = {}
    alias_to_code: dict[str, str] = {}
    for tpl in templates:
        code = tpl["issueType"].upper()
        name = tpl["name"]
        by_code[code] = tpl
        alias_to_code[code.lower()] = code
        alias_to_code[name.lower()] = code
        short_name = name.split("(")[0].split("（")[0].strip().lower()
        if short_name:
            alias_to_code[short_name] = code
    return by_code, alias_to_code


async def _load_project_name_map(db: AsyncSession) -> dict[int, str]:
    rows = (await db.execute(select(ProjectModel.id, ProjectModel.name))).all()
    return {pid: name for pid, name in rows}


async def _ensure_public_project(db: AsyncSession) -> tuple[ProjectModel, bool]:
    """确保公共兜底项目（PUB）存在，返回 (project_model, created)。"""
    existing = await db.scalar(select(ProjectModel).where(ProjectModel.code == PUBLIC_PROJECT_CODE))
    if existing:
        return existing, False
    pub = ProjectModel(
        code=PUBLIC_PROJECT_CODE,
        name=PUBLIC_PROJECT_NAME,
        version_tag="",
        description="未关联具体业务项目的成员默认建单入口，待管理员分派至对应业务项目",
        color="bg-slate-500",
        issue_seq=100,
        member_ids=[],
        interface_user_id=None,
        tag_ids=[],
        workflow=[n.to_dict() for n in default_workflow()],
    )
    db.add(pub)
    await db.flush()
    invalidate_projects_cache()
    return pub, True


async def _resolve_project_id(db: AsyncSession, raw_project: int | str | None, actor_id: int, *, is_super_admin: bool = False) -> int:
    """按项目整型 ID / 编号 / 名称解析项目，未传时优先取当前用户关联的业务项目，无关联则兜底落到公共项目（PUB）。"""
    projects = list((await db.execute(select(ProjectModel).order_by(ProjectModel.created_at.asc()))).scalars().all())

    if raw_project is not None and str(raw_project).strip():
        target = str(raw_project).strip()
        target_int = int(target) if target.isdigit() else None
        target_upper = target.upper()
        for p in projects:
            if (target_int is not None and p.id == target_int) or p.code.upper() == target_upper or p.name == target:
                return p.id
        if target_upper == PUBLIC_PROJECT_CODE or target == PUBLIC_PROJECT_NAME:
            pub, _ = await _ensure_public_project(db)
            return pub.id
        raise DomainError("NOT_FOUND", f"项目 {target} 不存在", status_code=404)

    related_ids = get_user_related_project_ids(projects, actor_id, is_super_admin=is_super_admin)
    for p in projects:
        if p.id in related_ids and p.code.upper() != PUBLIC_PROJECT_CODE:
            return p.id
    for p in projects:
        if p.id in related_ids:
            return p.id
    pub, _ = await _ensure_public_project(db)
    return pub.id


def _parse_filters(raw_filters: str | None) -> dict[str, Any]:
    if not raw_filters:
        return {}
    try:
        parsed = json.loads(raw_filters)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        raise DomainError("INVALID_REQUEST", "filters 必须为合法的 JSON 字符串", status_code=400)


def _encode_cursor(offset: int) -> str:
    raw = json.dumps({"o": offset}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_cursor(cursor: str | None) -> int:
    if not cursor:
        return 0
    try:
        pad = "=" * (-len(cursor) % 4)
        data = json.loads(base64.urlsafe_b64decode((cursor + pad).encode("ascii")).decode("utf-8"))
        offset = int(data.get("o", 0))
        if offset < 0:
            raise ValueError("negative offset")
        return offset
    except Exception:
        raise DomainError("INVALID_REQUEST", "无效的分页游标 cursor", status_code=400)


async def _issue_actor_token(db: AsyncSession, emp_id: str) -> str:
    emp = await db.get(EmployeeModel, emp_id)
    if emp and emp.status == "active":
        return await AuthService.issue_token_for_employee(emp)
    return ""


def _append_token(url: str, token: str) -> str:
    if not token:
        return url
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}{urlencode({'token': token})}"


def _issue_detail_url(key: str, token: str = "") -> str:
    return _append_token(f"{_resolve_card_base_url()}/issues/{key}", token)


def _domain_err_to_hermes(exc: DomainError) -> JSONResponse:
    code_map = {
        "ACTOR_NOT_FOUND": "unauthorized",
        "UNAUTHORIZED": "unauthorized",
        "FORBIDDEN": "forbidden",
        "FORBIDDEN_TRANSITION": "forbidden",
        "FORBIDDEN_ASSIGN": "forbidden",
        "NOT_PROJECT_MEMBER": "forbidden",
        "NOT_FOUND": "not_found",
        "ISSUE_NOT_FOUND": "not_found",
        "PROJECT_NOT_FOUND": "not_found",
        "INVALID_REQUEST": "invalid_request",
        "MISSING_TITLE": "invalid_request",
        "MISSING_TARGET_ID": "invalid_request",
        "PARENT_BLOCKED_BY_CHILDREN": "parent_blocked",
    }
    return _err_resp(exc.status_code, code_map.get(exc.code, exc.code.lower()), exc.message)


def _check_issue_visibility(issue_m: IssueModel, proj_m: ProjectModel | None, assignee_ids: set[int], emp_id: int, *, is_super_admin: bool = False) -> None:
    if (
        not is_super_admin
        and issue_m.reporter_id != emp_id
        and emp_id not in assignee_ids
        and (not proj_m or not is_project_related_to_user(proj_m, emp_id, is_super_admin=is_super_admin))
    ):
        raise DomainError("FORBIDDEN", f"无权查看工单 {issue_m.key}", status_code=403)


def _format_issue_detail_item(
    detail_res: dict[str, Any],
    type_map: dict[str, dict[str, Any]],
    proj_names: dict[str, str],
    token: str = "",
    *,
    bug_mode: bool = False,
) -> dict[str, Any]:
    issue = detail_res["issue"]
    type_code = (issue.get("type") or "BUG").upper()
    type_name = type_map.get(type_code, {}).get("name", type_code)
    assignees = issue.get("assignees") or []
    assignee_names = [a["name"] for a in assignees]
    primary_name = assignee_names[0] if assignee_names else "未指派"
    children = detail_res.get("children") or []
    recent_events = [
        {
            "type": ev["type"],
            "operator": ev["operator"]["name"],
            "summary": ev["summary"],
            "created_at": ev["createdAt"],
        }
        for ev in (detail_res.get("events") or [])[:5]
    ]
    status_display = (
        _to_hermes_bug_status(issue.get("status", ""), issue.get("statusLabel", ""))
        if bug_mode
        else issue["statusLabel"]
    )
    return {
        "id": issue["key"],
        "title": issue["title"],
        "status": status_display,
        "url": _issue_detail_url(issue["key"], token),
        "updated_at": issue["updatedAt"],
        "extra": {
            "type": type_code,
            "type_name": type_name,
            "priority": _to_priority_label(issue["priority"]) if bug_mode else issue["priority"],
            "priority_code": issue["priority"],
            "env": issue["env"],
            "version": issue.get("versionTag") or "",
            "project": proj_names.get(issue["projectId"], issue["projectId"]),
            "project_id": issue["projectId"],
            "reporter": issue["reporter"]["name"],
            "assignee": primary_name,
            "assignees": assignee_names,
            "due": issue.get("dueDate"),
            "description": issue.get("description") or "",
            "resolution_note": issue.get("resolutionNote") or "",
            "parent_key": detail_res["parent"]["key"] if detail_res.get("parent") else None,
            "children_progress": issue.get("childrenProgress") or {"total": 0, "closed": 0},
            "children": [{"id": c["key"], "title": c["title"], "status": c["statusLabel"]} for c in children],
            "available_actions": [a["action"] for a in (detail_res.get("availableActions") or []) if a.get("allowed")],
            "recent_events": recent_events,
            "row_version": issue["rowVersion"],
        },
    }


async def _query_single_issue_detail(
    db: AsyncSession,
    issue_key: str,
    act_ctx,
    type_map: dict[str, dict[str, Any]],
    proj_names: dict[str, str],
    token: str = "",
    *,
    bug_mode: bool = False,
) -> dict[str, Any]:
    key_norm = issue_key.strip().upper()
    issue_m = await db.scalar(select(IssueModel).where(IssueModel.key == key_norm))
    if not issue_m:
        raise DomainError("NOT_FOUND", f"工单 {key_norm} 不存在", status_code=404)

    proj_m = await db.get(ProjectModel, issue_m.project_id)
    assign_rows = list(
        (await db.execute(select(AssignmentModel).where(AssignmentModel.issue_id == issue_m.id))).scalars().all()
    )
    assignee_ids = {a.employee_id for a in assign_rows}
    _check_issue_visibility(issue_m, proj_m, assignee_ids, act_ctx.employee_id, is_super_admin=act_ctx.is_super_admin)

    detail_res = await IssueService.get_issue_detail(db, key_norm, act_ctx, include_images=False)
    item = _format_issue_detail_item(detail_res, type_map, proj_names, token, bug_mode=bug_mode)
    if bug_mode:
        st_code = (detail_res["issue"].get("status") or "").upper()
        summary = {
            "new": 1 if st_code == "OPEN" else 0,
            "in_progress": 1 if st_code not in ("OPEN", "RESOLVED", "CLOSED") else 0,
            "reopened": 0,
        }
    else:
        summary = {
            "状态": item["status"],
            "类型": item["extra"]["type_name"],
            "优先级": item["extra"]["priority"],
            "经办人": item["extra"]["assignee"],
        }
    return {
        "ok": True,
        "items": [item],
        "item": item,
        "total": 1,
        "next_cursor": None,
        "summary": summary,
        "generated_at": utc_now().isoformat(),
    }


def _apply_sort(items: list[dict[str, Any]], sort: str | None) -> list[dict[str, Any]]:
    if not sort:
        return items
    parts = sort.strip().split(":", 1)
    field = parts[0].strip().lower()
    desc = len(parts) < 2 or parts[1].strip().lower() != "asc"

    if field == "updated_at":
        return sorted(items, key=lambda x: x.get("updated_at") or "", reverse=desc)
    if field == "due":
        return sorted(items, key=lambda x: x.get("extra", {}).get("due") or "9999-12-31", reverse=desc)
    if field == "priority":
        return sorted(
            items,
            key=lambda x: PRIORITY_RANK.get(x.get("extra", {}).get("priority_code") or x.get("extra", {}).get("priority", "P3"), 9),
            reverse=desc,
        )
    return items


def _build_hermes_item_actions(detail_res: dict[str, Any], act_ctx, proj_m: ProjectModel | None) -> list[dict[str, Any]]:
    """按 Hermes jxproject 规范第 6 节生成 start / fix / close / reopen 四个动作按钮状态。"""
    issue = detail_res["issue"]
    st = (issue.get("status") or "").upper()
    avail = {a["action"]: a for a in (detail_res.get("availableActions") or [])}

    # 1. start
    if st == "OPEN":
        claim_hint = avail.get("CLAIM")
        inprog_hint = avail.get("IN_PROGRESS")
        if (claim_hint and claim_hint.get("allowed")) or (inprog_hint and inprog_hint.get("allowed")):
            start_act: dict[str, Any] = {"key": "start", "label": "开始处理", "enabled": True}
        else:
            reason = (inprog_hint or {}).get("reason") or (claim_hint or {}).get("reason") or "当前无权开始处理"
            start_act = {"key": "start", "label": "开始处理", "enabled": False, "reason": reason}
    else:
        start_act = {"key": "start", "label": "开始处理", "enabled": False, "reason": "仅新建状态可开始处理"}

    # 2. fix
    res_hint = avail.get("RESOLVED")
    if res_hint and res_hint.get("allowed"):
        fix_act: dict[str, Any] = {"key": "fix", "label": "标记已修复", "enabled": True}
    else:
        reason = "已处于终态" if st in ("RESOLVED", "CLOSED") else ((res_hint or {}).get("reason") or "当前状态不可标记已修复")
        fix_act = {"key": "fix", "label": "标记已修复", "enabled": False, "reason": reason}

    # 3. close
    close_hint = avail.get("CLOSED")
    if close_hint and close_hint.get("allowed"):
        close_act: dict[str, Any] = {"key": "close", "label": "关闭", "enabled": True}
    else:
        reason = "工单已关闭" if st == "CLOSED" else ((close_hint or {}).get("reason") or "当前无权关闭工单")
        close_act = {"key": "close", "label": "关闭", "enabled": False, "reason": reason}

    # 4. reopen
    if st in ("RESOLVED", "CLOSED"):
        is_reporter = issue.get("reporter", {}).get("id") == act_ctx.employee_id
        is_lead = bool(proj_m and proj_m.interface_user_id == act_ctx.employee_id)
        is_admin_user = act_ctx.is_super_admin or "负责人" in (act_ctx.role or "") or "经理" in (act_ctx.role or "")
        if is_reporter or is_lead or is_admin_user:
            reopen_act: dict[str, Any] = {"key": "reopen", "label": "重新打开", "enabled": True}
        else:
            reopen_act = {"key": "reopen", "label": "重新打开", "enabled": False, "reason": "仅报告人、项目负责人或管理员可重开"}
    else:
        reopen_act = {"key": "reopen", "label": "重新打开", "enabled": False, "reason": "当前状态不可重开"}

    return [start_act, fix_act, close_act, reopen_act]


@hermes_router.get("/query")
async def hermes_query(
    topic: str = Query(..., description="查询主题：bug / todo / type / detail"),
    scope: str = Query("self", description="查询范围，当前仅支持 self"),
    actor: str = Query(..., description="操作人账号（支持员工ID/登录名/工号/姓名）"),
    target_id: str | None = Query(default=None, description="单条查询时的工单编号，如 APP-102"),
    limit: int = Query(50, ge=1, le=100),
    cursor: str | None = Query(default=None),
    filters: str | None = Query(default=None, description="URL 编码 JSON 过滤条件"),
    sort: str | None = Query(default="updated_at:desc"),
    x_request_id: str | None = Header(default=None, alias="X-Request-Id"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    try:
        _verify_access_token(authorization)
    except DomainError as exc:
        return _domain_err_to_hermes(exc)

    norm_topic = (topic or "").strip().lower()
    if scope != "self":
        return _err_resp(403, "forbidden", "actor 无权查看该范围")

    if norm_topic not in (TYPE_TOPICS | TODO_TOPICS | DETAIL_TOPICS):
        return _err_resp(400, "invalid_request", f"不支持的 topic: {topic}，可选: bug / todo / type / detail")

    bug_mode = norm_topic == "bug"
    try:
        emp_id = await _resolve_employee_id(db, actor)
        act_ctx = await load_actor_context(
            db,
            emp_id,
            channel=Channel.WECOM_BOT,
            client_name="jixing2",
            request_id=x_request_id or "",
        )
        filter_obj = _parse_filters(filters)
        type_map, type_alias_map = await _resolve_issue_type_map(db)
        proj_names = await _load_project_name_map(db)
        actor_token = await _issue_actor_token(db, emp_id)

        # 1. 工单类型查询（topic=type / types / issue_type / issue_types）
        if norm_topic in TYPE_TOPICS:
            my_open = await IssueService.list_issues(
                db,
                act_ctx,
                scope="involved",
                status="UNCLOSED",
                limit=100,
            )
            open_by_type: dict[str, int] = {}
            for it in my_open["items"]:
                tc = (it.get("type") or "BUG").upper()
                open_by_type[tc] = open_by_type.get(tc, 0) + 1

            base_url = _append_token(f"{_resolve_card_base_url()}/", actor_token)
            type_items = []
            for code, tpl in type_map.items():
                nodes = [
                    n.get("label") or n.get("status")
                    for n in (tpl.get("nodes") or [])
                    if isinstance(n, dict) and n.get("enabled", True)
                ]
                type_items.append({
                    "id": code,
                    "title": tpl["name"],
                    "status": "启用",
                    "url": base_url,
                    "updated_at": tpl.get("updatedAt") or utc_now().isoformat(),
                    "extra": {
                        "code": code,
                        "description": tpl.get("description") or "",
                        "nodes": nodes,
                        "node_count": len(nodes),
                        "my_open_count": open_by_type.get(code, 0),
                    },
                })
            offset = _decode_cursor(cursor)
            page_types = type_items[offset : offset + limit]
            next_c = _encode_cursor(offset + limit) if (offset + limit) < len(type_items) else None
            return {
                "ok": True,
                "items": page_types,
                "total": len(type_items),
                "next_cursor": next_c,
                "summary": {"工单类型总数": len(type_items), "我的未关闭工单": my_open["total"]},
                "generated_at": utc_now().isoformat(),
            }

        # 2. 单条详情查询（topic=detail 或携带 target_id / filters.id / filters.key）
        lookup_key = target_id or filter_obj.get("target_id") or filter_obj.get("key") or filter_obj.get("id")
        if norm_topic in DETAIL_TOPICS or lookup_key:
            if not lookup_key:
                return _err_resp(400, "invalid_request", "查询工单详情需传入 target_id（如 APP-102）")
            return await _query_single_issue_detail(
                db, str(lookup_key), act_ctx, type_map, proj_names, actor_token, bug_mode=bug_mode
            )

        # 3. 列表查询（topic=bug 严格对齐 jxproject 规范；topic=todo/ticket 保留全类型待办）
        offset = _decode_cursor(cursor)
        raw_status = str(filter_obj.get("status") or "UNCLOSED").strip()
        status_filter = STATUS_LABEL_TO_CODE.get(raw_status, raw_status.upper())

        raw_type = filter_obj.get("type") or filter_obj.get("issue_type")
        if raw_type:
            issue_type_filter = type_alias_map.get(str(raw_type).strip().lower(), str(raw_type).strip().upper())
        elif bug_mode:
            issue_type_filter = "BUG"
        else:
            issue_type_filter = None

        raw_project = filter_obj.get("projectId") or filter_obj.get("project")
        project_filter = await _resolve_project_id(db, str(raw_project), emp_id) if raw_project else None

        list_scope = str(filter_obj.get("scope") or "involved").strip()
        if list_scope not in ("involved", "assigned_to_me", "reported_by_me"):
            list_scope = "involved"
        res = await IssueService.list_issues(
            db,
            act_ctx,
            project_id=project_filter,
            scope=list_scope,
            issue_type=issue_type_filter,
            status=status_filter,
            priority=_normalize_priority_input(filter_obj.get("priority"), default="") or None
            if filter_obj.get("priority")
            else None,
            q=filter_obj.get("q") or filter_obj.get("keyword"),
            limit=100,
        )
        all_items = []
        bug_summary = {"new": 0, "in_progress": 0, "reopened": 0}
        todo_summary: dict[str, int] = {"待处理": 0, "处理中": 0, "已解决": 0}

        for it in res["items"]:
            st_code = (it.get("status") or "").upper()
            lbl = it["statusLabel"]
            if st_code == "OPEN":
                bug_summary["new"] += 1
            elif st_code not in ("RESOLVED", "CLOSED"):
                bug_summary["in_progress"] += 1
            todo_summary[lbl] = todo_summary.get(lbl, 0) + 1

            t_code = (it.get("type") or "BUG").upper()
            primary_assignee = it["assignees"][0]["name"] if it.get("assignees") else "未指派"
            proj_name = proj_names.get(it["projectId"], it["projectId"])
            all_items.append({
                "id": it["key"],
                "title": it["title"],
                "status": _to_hermes_bug_status(st_code, lbl) if bug_mode else lbl,
                "url": _issue_detail_url(it["key"], actor_token),
                "updated_at": it["updatedAt"],
                "extra": {
                    "type": t_code,
                    "type_name": type_map.get(t_code, {}).get("name", t_code),
                    "priority": _to_priority_label(it["priority"]) if bug_mode else it["priority"],
                    "priority_code": it["priority"],
                    "project": proj_name,
                    "project_id": it["projectId"],
                    "assignee": primary_assignee,
                    "due": it["dueDate"],
                    "children_progress": it.get("childrenProgress") or {"total": 0, "closed": 0},
                },
            })

        all_items = _apply_sort(all_items, sort)
        page_items = all_items[offset : offset + limit]
        next_c = _encode_cursor(offset + limit) if (offset + limit) < len(all_items) else None
        return {
            "ok": True,
            "items": page_items,
            "total": res["total"],
            "next_cursor": next_c,
            "summary": bug_summary if bug_mode else todo_summary,
            "generated_at": utc_now().isoformat(),
        }
    except DomainError as exc:
        return _domain_err_to_hermes(exc)


@hermes_router.get("/item")
async def hermes_item_detail(
    id: str = Query(..., description="Bug/工单编号，如 APP-109"),
    actor: str = Query(..., description="操作人账号（支持员工ID/登录名/工号/姓名）"),
    topic: str = Query("bug", description="主题，固定 bug"),
    x_request_id: str | None = Header(default=None, alias="X-Request-Id"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Hermes jxproject 规范第 6 节：单条详情接口（供 17899 托管详情页与确认卡预检使用）。"""
    try:
        _verify_access_token(authorization)
        emp_id = await _resolve_employee_id(db, actor)
        act_ctx = await load_actor_context(
            db,
            emp_id,
            channel=Channel.WECOM_BOT,
            client_name="jixing2",
            request_id=x_request_id or "",
        )
        key_norm = id.strip().upper()
        issue_m = await db.scalar(select(IssueModel).where(IssueModel.key == key_norm))
        if not issue_m:
            raise DomainError("NOT_FOUND", f"工单 {key_norm} 不存在", status_code=404)

        proj_m = await db.get(ProjectModel, issue_m.project_id)
        assign_rows = list(
            (await db.execute(select(AssignmentModel).where(AssignmentModel.issue_id == issue_m.id))).scalars().all()
        )
        assignee_ids = {a.employee_id for a in assign_rows}
        _check_issue_visibility(issue_m, proj_m, assignee_ids, act_ctx.employee_id, is_super_admin=act_ctx.is_super_admin)

        detail_res = await IssueService.get_issue_detail(db, key_norm, act_ctx, include_images=False)
        issue = detail_res["issue"]
        type_map, _ = await _resolve_issue_type_map(db)
        t_code = (issue.get("type") or "BUG").upper()
        type_label = "Bug" if t_code == "BUG" else type_map.get(t_code, {}).get("name", t_code)
        assignees = issue.get("assignees") or []
        assignee_name = assignees[0]["name"] if assignees else "未指派"
        actor_token = await _issue_actor_token(db, emp_id)
        view_url = _issue_detail_url(issue["key"], actor_token)

        work_package = {
            "id": issue["key"],
            "subject": issue["title"],
            "description": issue.get("description") or "",
            "status": {"name": _to_hermes_bug_status(issue.get("status", ""), issue.get("statusLabel", ""))},
            "type": {"name": type_label},
            "priority": {"name": _to_priority_label(issue.get("priority", "P1"))},
            "project": {"name": proj_m.name if proj_m else issue["projectId"]},
            "assignee": {"name": assignee_name},
            "author": {"name": issue["reporter"]["name"]},
            "updated_at": issue["updatedAt"],
            "version": f"v{issue['rowVersion']}",
            "actions": _build_hermes_item_actions(detail_res, act_ctx, proj_m),
        }
        return {"ok": True, "work_package": work_package, "view_url": view_url}
    except DomainError as exc:
        return _domain_err_to_hermes(exc)


@hermes_router.get("/issues/{key}")
async def hermes_issue_detail(
    key: str,
    actor: str = Query(..., description="操作人账号（支持员工ID/登录名/工号/姓名）"),
    x_request_id: str | None = Header(default=None, alias="X-Request-Id"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """工单详情直查接口（与 GET /hermes/v1/query?topic=detail&target_id=<key> 返回格式完全一致）。"""
    try:
        _verify_access_token(authorization)
        emp_id = await _resolve_employee_id(db, actor)
        act_ctx = await load_actor_context(
            db,
            emp_id,
            channel=Channel.WECOM_BOT,
            client_name="jixing2",
            request_id=x_request_id or "",
        )
        type_map, _ = await _resolve_issue_type_map(db)
        proj_names = await _load_project_name_map(db)
        actor_token = await _issue_actor_token(db, emp_id)
        return await _query_single_issue_detail(db, key, act_ctx, type_map, proj_names, actor_token)
    except DomainError as exc:
        return _domain_err_to_hermes(exc)


@hermes_router.get("/form_options")
async def hermes_form_options(
    actor: str = Query(..., description="操作人账号（支持员工ID/登录名/工号/姓名）"),
    project_id: str | None = Query(default=None, description="可选项目 ID/编号过滤"),
    include_assignees: int = Query(1, description="是否返回项目可指派成员列表（1/0）"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Hermes jxproject 规范第 8 节：新建 Bug 表单选项接口（项目/优先级/可指派成员）。"""
    try:
        _verify_access_token(authorization)
        emp_id = await _resolve_employee_id(db, actor)
        act_ctx = await load_actor_context(db, emp_id, channel=Channel.WECOM_BOT, client_name="jixing2")
        all_projects = list((await db.execute(select(ProjectModel).order_by(ProjectModel.created_at.asc()))).scalars().all())
        if act_ctx.is_super_admin:
            visible_projects = all_projects
        else:
            visible_projects = [p for p in all_projects if is_project_related_to_user(p, emp_id, is_super_admin=act_ctx.is_super_admin)]
            if not visible_projects:
                pub_proj, created = await _ensure_public_project(db)
                if created:
                    await db.commit()
                visible_projects = [pub_proj]

        if project_id and project_id.strip():
            pid_target = project_id.strip()
            pid_int = int(pid_target) if pid_target.isdigit() else None
            pid_upper = pid_target.upper()
            visible_projects = [
                p for p in visible_projects if (pid_int is not None and p.id == pid_int) or p.code.upper() == pid_upper or p.name == pid_target
            ]

        emp_rows = list(
            (await db.execute(select(EmployeeModel).where(EmployeeModel.status == "active").order_by(EmployeeModel.name.asc())))
            .scalars()
            .all()
        )
        emp_by_id = {e.id: e for e in emp_rows}

        projects_out: list[dict[str, Any]] = []
        for p in visible_projects:
            entry: dict[str, Any] = {"id": str(p.id), "code": p.code, "name": p.name}
            if include_assignees:
                member_ids = list(dict.fromkeys(([p.interface_user_id] if p.interface_user_id else []) + list(p.member_ids or [])))
                members = [emp_by_id[mid] for mid in member_ids if mid in emp_by_id]
                if not members:
                    members = emp_rows[:50]
                entry["assignees"] = [
                    {
                        "id": str(e.wecom_userid or e.username or e.id),
                        "employee_id": str(e.id),
                        "name": e.name,
                        "username": e.username,
                        "wecom_userid": e.wecom_userid,
                    }
                    for e in members
                ]
            projects_out.append(entry)

        templates = await WorkflowService.list_templates(db)
        types_out = [
            {
                "id": t["issueType"].upper(),
                "name": t["name"],
                "default": t["issueType"].upper() == "BUG",
            }
            for t in templates
        ] or [{"id": "BUG", "name": "缺陷 (Bug)", "default": True}]

        priorities = [
            {"id": "P0", "name": "紧急"},
            {"id": "P1", "name": "高", "default": True},
            {"id": "P2", "name": "中"},
            {"id": "P3", "name": "低"},
        ]
        return {"ok": True, "projects": projects_out, "types": types_out, "priorities": priorities}
    except DomainError as exc:
        return _domain_err_to_hermes(exc)


@hermes_router.post("/work_packages")
async def hermes_create_work_package(
    payload: dict[str, Any],
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Hermes jxproject 规范第 8 节：幂等新建 Bug 接口。"""
    try:
        _verify_access_token(authorization)
    except DomainError as exc:
        return _domain_err_to_hermes(exc)

    raw_actor = str(payload.get("actor") or "").strip()
    idem_key = str(payload.get("idempotency_key") or "").strip()
    subject_raw = payload.get("subject") or payload.get("title") or ""
    description = str(payload.get("description") or "").strip()
    raw_project = payload.get("project_id") or payload.get("projectId")
    raw_priority = payload.get("priority_id") or payload.get("priority")
    raw_assignee = payload.get("assignee_id") or payload.get("assignee")

    if not idem_key:
        return _err_resp(400, "invalid_request", "idempotency_key 必填")
    try:
        subject = normalize_subject(subject_raw)
    except DomainError as exc:
        return _domain_err_to_hermes(exc)

    existing = await db.scalar(select(CommandActionLogModel).where(CommandActionLogModel.idempotency_key == idem_key))
    if existing:
        after = dict(existing.after_json or {})
        url_val = after.get("url") or _issue_detail_url(str(after.get("id") or existing.target_id or ""))
        wp_id = after.get("id") or existing.target_id
        wp_title = after.get("title") or subject
        wp_status = after.get("status") or "新建"
        wp_cached = after.get("work_package") or {
            "id": wp_id,
            "subject": wp_title,
            "status": {"name": wp_status},
            "type": {"name": "Bug"},
            "priority": {"name": after.get("priority") or "高"},
            "project": {"name": after.get("project") or ""},
            "assignee": {"name": after.get("assignee") or "未指派"},
        }
        return {
            "ok": True,
            "already": True,
            "item": {"id": wp_id, "title": wp_title, "status": wp_status},
            "work_package": wp_cached,
            "url": url_val,
            "view_url": url_val,
        }

    try:
        emp_id = await _resolve_employee_id(db, raw_actor)
        act_ctx = await load_actor_context(
            db,
            emp_id,
            channel=Channel.WECOM_BOT,
            client_name="jixing2",
            request_id=str(payload.get("request_id") or ""),
        )
        project_id = await _resolve_project_id(db, raw_project, emp_id, is_super_admin=act_ctx.is_super_admin)
        proj_m = await db.get(ProjectModel, project_id)
        is_public_proj = bool(proj_m and proj_m.code.upper() == PUBLIC_PROJECT_CODE)
        if not act_ctx.is_super_admin and proj_m and not is_public_proj and not is_project_related_to_user(proj_m, emp_id, is_super_admin=act_ctx.is_super_admin):
            raise DomainError("FORBIDDEN", f"无权在项目 {proj_m.name} 下新建 Bug", status_code=403)

        resolved_assignees: list[dict[str, Any]] = []
        if raw_assignee and str(raw_assignee).strip():
            # 指派人是提交方的输入：查不到或已离职返 400，而不是让 Hermes 把 401 当成"业务系统不可用"
            try:
                uid = await _resolve_employee_id(db, str(raw_assignee))
            except DomainError as exc:
                raise assignee_lookup_error(str(raw_assignee), exc) from exc
            resolved_assignees.append({"id": uid, "isPrimary": True})

        create_payload: dict[str, Any] = {
            "projectId": project_id,
            "type": "BUG",
            "title": subject,
            "description": description,
            "priority": _normalize_priority_input(str(raw_priority) if raw_priority else None, default="P1"),
            "env": "TEST",
            "assignees": resolved_assignees,
            "flowMode": "MANUAL",
            "useWorkflowDefault": not resolved_assignees,
            "useProjectWorkflow": True,
        }
        res = await IssueService.create_issue(db, act_ctx, create_payload, idempotency_key=idem_key)
        actor_token = await _issue_actor_token(db, emp_id)
        view_url = _issue_detail_url(res["key"], actor_token)
        status_display = _to_hermes_bug_status(res.get("status", "OPEN"), res.get("statusLabel", "新建"))
        primary_assignee = res["assignees"][0]["name"] if res.get("assignees") else "未指派"
        wp_out = {
            "id": res["key"],
            "subject": res["title"],
            "description": res.get("description") or description,
            "status": {"name": status_display},
            "type": {"name": "Bug"},
            "priority": {"name": _to_priority_label(res.get("priority", "P1"))},
            "project": {"name": proj_m.name if proj_m else project_id},
            "assignee": {"name": primary_assignee},
            "author": {"name": res.get("reporter", {}).get("name") or act_ctx.employee_name},
            "updated_at": res.get("updatedAt") or utc_now().isoformat(),
            "version": f"v{res.get('rowVersion', 1)}",
        }
        item_out = {
            "id": res["key"],
            "title": res["title"],
            "status": status_display,
            "priority": wp_out["priority"]["name"],
            "project": wp_out["project"]["name"],
            "assignee": primary_assignee,
            "url": view_url,
            "work_package": wp_out,
        }
        db.add(
            CommandActionLogModel(
                idempotency_key=idem_key,
                actor=emp_id,
                action="create",
                target_id=res["key"],
                target_issue_id=res.get("id"),
                before_json={},
                after_json=item_out,
                request_id=str(payload.get("request_id") or ""),
            )
        )
        await db.commit()
        return {
            "ok": True,
            "already": False,
            "item": {"id": item_out["id"], "title": item_out["title"], "status": item_out["status"]},
            "work_package": wp_out,
            "url": view_url,
            "view_url": view_url,
        }
    except DomainError as exc:
        return _domain_err_to_hermes(exc)


@hermes_router.post("/action")
async def hermes_action(
    payload: dict[str, Any],
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Hermes jxproject 规范第 7 节：执行动作（start / fix / close / reopen，兼容 claim / create）。"""
    try:
        _verify_access_token(authorization)
    except DomainError as exc:
        return _domain_err_to_hermes(exc)

    action = (payload.get("action") or "").strip().lower()
    target_id = payload.get("target_id")
    raw_actor = payload.get("actor", "")
    params = payload.get("params") or {}
    request_id = str(payload.get("request_id") or "")
    idem_key = str(payload.get("idempotency_key") or "").strip()

    if action not in ("start", "claim", "fix", "close", "reopen", "create"):
        return _err_resp(400, "invalid_request", f"不支持的动作: {action}，可选: start / fix / close / reopen")
    if not idem_key:
        return _err_resp(400, "invalid_request", "idempotency_key 必填")

    existing = await db.scalar(select(CommandActionLogModel).where(CommandActionLogModel.idempotency_key == idem_key))
    if existing:
        after = dict(existing.after_json or {})
        view_url = after.get("url") or _issue_detail_url(str(after.get("id") or existing.target_id or ""))
        wp_cached = after.get("work_package") or {
            "id": after.get("id") or existing.target_id,
            "subject": after.get("title") or "",
            "status": {"name": after.get("status") or ""},
            "type": {"name": after.get("type_name") or "Bug"},
            "priority": {"name": after.get("priority") or "高"},
            "project": {"name": after.get("project") or ""},
            "assignee": {"name": after.get("assignee") or "未指派"},
            "updated_at": existing.created_at.isoformat(),
        }
        return {
            "ok": True,
            "already": True,
            "message": "幂等重放成功",
            "item": after,
            "work_package": wp_cached,
            "view_url": view_url,
            "updated_at": existing.created_at.isoformat(),
        }

    try:
        emp_id = await _resolve_employee_id(db, raw_actor)
        act_ctx = await load_actor_context(
            db,
            emp_id,
            channel=Channel.WECOM_BOT,
            client_name="jixing2",
            request_id=request_id,
        )
        type_map, type_alias_map = await _resolve_issue_type_map(db)

        before_json: dict[str, Any] = {}
        norm_target_id = str(target_id).strip().upper() if target_id else None
        if norm_target_id:
            m = await db.scalar(select(IssueModel).where(IssueModel.key == norm_target_id))
            if m:
                before_json = {"key": m.key, "status": m.status, "rowVersion": m.row_version}

        if action == "start":
            if not norm_target_id:
                raise DomainError("INVALID_REQUEST", "start 动作必须指定 target_id", status_code=400)
            m = await db.scalar(select(IssueModel).where(IssueModel.key == norm_target_id))
            if not m:
                raise DomainError("NOT_FOUND", f"工单 {norm_target_id} 不存在", status_code=404)
            assign_rows = list(
                (await db.execute(select(AssignmentModel).where(AssignmentModel.issue_id == m.id))).scalars().all()
            )
            if m.status == "OPEN" and not assign_rows:
                res = await IssueService.claim_issue(db, norm_target_id, act_ctx, idempotency_key=idem_key)
            else:
                res = await IssueService.transition_issue(
                    db,
                    norm_target_id,
                    act_ctx,
                    m.row_version,
                    target="IN_PROGRESS",
                    note=params.get("note") or "通过极简2号开始处理",
                    idempotency_key=idem_key,
                )
            msg = f"已开始处理 {norm_target_id}"
        elif action == "claim":
            if not norm_target_id:
                raise DomainError("INVALID_REQUEST", "claim 动作必须指定 target_id", status_code=400)
            res = await IssueService.claim_issue(db, norm_target_id, act_ctx, idempotency_key=idem_key)
            msg = f"已认领并开始处理 {norm_target_id}"
        elif action == "fix":
            if not norm_target_id:
                raise DomainError("INVALID_REQUEST", "fix 动作必须指定 target_id", status_code=400)
            m = await db.scalar(select(IssueModel).where(IssueModel.key == norm_target_id))
            if not m:
                raise DomainError("NOT_FOUND", f"工单 {norm_target_id} 不存在", status_code=404)
            res = await IssueService.transition_issue(
                db,
                norm_target_id,
                act_ctx,
                m.row_version,
                target="RESOLVED",
                note=params.get("note") or "通过极简2号机器人标记已修复",
                idempotency_key=idem_key,
            )
            msg = f"已标记 {norm_target_id} 为已修复"
        elif action == "close":
            if not norm_target_id:
                raise DomainError("INVALID_REQUEST", "close 动作必须指定 target_id", status_code=400)
            m = await db.scalar(select(IssueModel).where(IssueModel.key == norm_target_id))
            if not m:
                raise DomainError("NOT_FOUND", f"工单 {norm_target_id} 不存在", status_code=404)
            res = await IssueService.transition_issue(
                db,
                norm_target_id,
                act_ctx,
                m.row_version,
                target="CLOSED",
                note=params.get("note") or "通过极简2号确认关闭",
                idempotency_key=idem_key,
            )
            msg = f"已关闭工单 {norm_target_id}"
        elif action == "reopen":
            if not norm_target_id:
                raise DomainError("INVALID_REQUEST", "reopen 动作必须指定 target_id", status_code=400)
            m = await db.scalar(select(IssueModel).where(IssueModel.key == norm_target_id))
            if not m:
                raise DomainError("NOT_FOUND", f"工单 {norm_target_id} 不存在", status_code=404)
            if m.status not in ("RESOLVED", "CLOSED"):
                raise DomainError("INVALID_REQUEST", f"当前状态为 {m.status}，不可重新打开", status_code=400)
            res = await IssueService.transition_issue(
                db,
                norm_target_id,
                act_ctx,
                m.row_version,
                target="OPEN",
                allow_custom_jump=True,
                note=params.get("note") or "通过极简2号重新打开",
                idempotency_key=idem_key,
            )
            msg = f"已重新打开 {norm_target_id}"
        else:  # create
            title = str(params.get("title") or params.get("subject") or "").strip()
            if not title:
                raise DomainError("INVALID_REQUEST", "新建工单必须提供标题 title", status_code=400)

            raw_type = params.get("type") or params.get("issueType") or "BUG"
            issue_type = type_alias_map.get(str(raw_type).strip().lower())
            if not issue_type:
                valid_types = ", ".join(f"{k}({v['name']})" for k, v in type_map.items())
                raise DomainError("INVALID_REQUEST", f"不支持的工单类型: {raw_type}，可选: {valid_types}", status_code=400)

            project_id = await _resolve_project_id(db, params.get("projectId") or params.get("project"), emp_id)

            raw_assignees = params.get("assigneeIds") or params.get("assignees") or []
            if isinstance(raw_assignees, str):
                raw_assignees = [s.strip() for s in raw_assignees.split(",") if s.strip()]
            resolved_assignees: list[dict[str, Any]] = []
            for idx, item in enumerate(raw_assignees):
                raw_uid = item["id"] if isinstance(item, dict) else str(item)
                uid = await _resolve_employee_id(db, raw_uid)
                is_p = item.get("isPrimary", idx == 0) if isinstance(item, dict) else (idx == 0)
                resolved_assignees.append({"id": uid, "isPrimary": is_p})

            create_payload: dict[str, Any] = {
                "projectId": project_id,
                "type": issue_type,
                "title": title,
                "description": str(params.get("description") or "").strip(),
                "priority": _normalize_priority_input(params.get("priority"), default="P1"),
                "env": str(params.get("env") or "TEST").strip().upper(),
                "assignees": resolved_assignees,
                "useWorkflowDefault": bool(params.get("useWorkflowDefault", not resolved_assignees)),
                "useProjectWorkflow": bool(params.get("useProjectWorkflow", True)),
            }
            if params.get("dueDate") or params.get("due"):
                create_payload["dueDate"] = str(params.get("dueDate") or params.get("due")).strip()
            if params.get("parentKey"):
                create_payload["parentKey"] = str(params["parentKey"]).strip().upper()

            res = await IssueService.create_issue(db, act_ctx, create_payload, idempotency_key=idem_key)
            type_label = type_map.get(issue_type, {}).get("name", issue_type)
            msg = f"已创建{type_label}工单 {res['key']}"
    except DomainError as exc:
        return _domain_err_to_hermes(exc)

    primary_name = res["assignees"][0]["name"] if res.get("assignees") else "未指派"
    t_code = (res.get("type") or "BUG").upper()
    type_label = "Bug" if t_code == "BUG" else type_map.get(t_code, {}).get("name", t_code)
    proj_names = await _load_project_name_map(db)
    proj_label = proj_names.get(res.get("projectId", ""), res.get("projectId", ""))
    actor_token = await _issue_actor_token(db, emp_id)
    view_url = _issue_detail_url(res["key"], actor_token)
    status_display = "重开" if action == "reopen" else _to_hermes_bug_status(res.get("status", ""), res.get("statusLabel", ""))
    updated_at_val = res.get("updatedAt") or utc_now().isoformat()
    wp_out = {
        "id": res["key"],
        "subject": res["title"],
        "status": {"name": status_display},
        "type": {"name": type_label},
        "priority": {"name": _to_priority_label(res.get("priority", "P1"))},
        "project": {"name": proj_label},
        "assignee": {"name": primary_name},
        "author": {"name": res.get("reporter", {}).get("name") or ""},
        "updated_at": updated_at_val,
        "version": f"v{res.get('rowVersion', 1)}",
    }
    item_card = {
        "id": res["key"],
        "title": res["title"],
        "type": t_code,
        "type_name": type_map.get(t_code, {}).get("name", t_code),
        "status": status_display,
        "priority": wp_out["priority"]["name"],
        "project": proj_label,
        "assignee": primary_name,
        "url": view_url,
        "work_package": wp_out,
    }
    db.add(
        CommandActionLogModel(
            idempotency_key=idem_key,
            actor=emp_id,
            action=action,
            target_id=res["key"],
            target_issue_id=res.get("id"),
            before_json=before_json,
            after_json=item_card,
            request_id=request_id,
        )
    )
    await db.commit()
    return {
        "ok": True,
        "already": False,
        "message": msg,
        "item": item_card,
        "work_package": wp_out,
        "view_url": view_url,
        "updated_at": updated_at_val,
    }


@hermes_router.get("/commands/manifest")
async def hermes_commands_manifest(
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """输出严格对齐 Hermes 命令接入规范 v1.3 的纯业务命令声明清单（不含平台元数据与令牌）。"""
    try:
        _verify_access_token(authorization)
    except DomainError as exc:
        return _domain_err_to_hermes(exc)

    templates = await WorkflowService.list_templates(db)

    return {
        "version": "1.3",
        "commands": [
            {
                "command": "ticket",
                "aliases": ["tickets", "工单", "我的工单", "我的待办", "待办"],
                "create_aliases": ["new", "新建", "创建", "新增"],
                "description": "我的未关闭待办工单（支持单条详情、新建、认领、已解决与关闭）",
                "topics": ["ticket", "todo"],
                "default_scope": "self",
                "card": {
                    "template": "summary-action@1",
                    "title": "🎫 我的待办工单",
                    "desc": "TickPatch 工单系统 · 未关闭",
                    "summary_template": "共 {total} 条 · 处理中 {summary.处理中} · 待处理 {summary.待处理}",
                },
                "actions": [
                    {
                        "key": "claim",
                        "verb": "claim",
                        "aliases": ["认领"],
                        "label": "认领",
                        "confirm": False,
                        "success_text": "已认领并开始处理",
                    },
                    {
                        "key": "fix",
                        "verb": "fix",
                        "aliases": ["修复", "已解决", "解决"],
                        "label": "已解决",
                        "confirm": False,
                        "success_text": "已标记为已解决",
                    },
                    {
                        "key": "close",
                        "verb": "close",
                        "aliases": ["关闭", "关掉"],
                        "label": "关闭",
                        "confirm": True,
                        "danger": True,
                        "success_text": "已关闭",
                    },
                ],
                "view": {
                    "layout": "table",
                    "columns": [
                        {"key": "id", "label": "编号"},
                        {"key": "extra.type_name", "label": "类型"},
                        {"key": "title", "label": "标题", "link": True},
                        {"key": "status", "label": "状态", "badge": True},
                        {"key": "extra.priority", "label": "优先级"},
                        {"key": "extra.project", "label": "项目"},
                        {"key": "updated_at", "label": "更新", "format": "relative"},
                    ],
                    "filters": [
                        {"key": "status", "label": "状态", "options": ["待处理", "处理中", "已解决"]},
                        {"key": "type", "label": "工单类型", "options": [t["issueType"] for t in templates]},
                    ],
                    "default_sort": [{"key": "updated_at", "dir": "desc"}],
                    "page_size": 50,
                    "empty_text": "没有未关闭的待办工单 🎉",
                },
            },
            {
                "command": "ticket-type",
                "aliases": ["工单类型"],
                "description": "查看系统支持的工单类型及状态节点",
                "topics": ["type"],
                "default_scope": "self",
                "card": {
                    "template": "summary-action@1",
                    "title": "🏷️ 工单类型",
                    "desc": "TickPatch 工单系统 · 已启用类型",
                    "summary_template": "共 {total} 种类型 · 我的未关闭工单 {summary.我的未关闭工单} 条",
                },
                "actions": [],
                "view": {
                    "layout": "table",
                    "columns": [
                        {"key": "id", "label": "编码"},
                        {"key": "title", "label": "类型名称", "link": True},
                        {"key": "status", "label": "状态", "badge": True},
                        {"key": "extra.description", "label": "说明"},
                        {"key": "extra.my_open_count", "label": "我的未关闭"},
                    ],
                    "page_size": 50,
                    "empty_text": "暂无可用工单类型",
                },
            },
            {
                "command": "ticket-detail",
                "aliases": ["工单详情"],
                "description": "按编号查看指定工单详情（如 工单详情 APP-109）",
                "topics": ["detail"],
                "default_scope": "self",
                "card": {
                    "template": "summary-action@1",
                    "title": "🔎 工单详情",
                    "desc": "TickPatch 工单系统 · 详情视图",
                    "summary_template": "状态：{summary.状态} · 类型：{summary.类型} · 优先级：{summary.优先级} · 经办人：{summary.经办人}",
                },
                "actions": [],
                "view": {
                    "layout": "table",
                    "columns": [
                        {"key": "id", "label": "编号"},
                        {"key": "title", "label": "标题", "link": True},
                        {"key": "status", "label": "状态", "badge": True},
                        {"key": "extra.type_name", "label": "类型"},
                        {"key": "extra.priority", "label": "优先级"},
                        {"key": "extra.assignee", "label": "经办人"},
                        {"key": "extra.description", "label": "描述"},
                    ],
                    "page_size": 10,
                    "empty_text": "未找到该工单",
                },
            },
        ],
    }
