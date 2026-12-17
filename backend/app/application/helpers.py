from __future__ import annotations

import json
import time
from typing import Any

from app.adapters.outbound.volcengine_tos import resolve_tos_display_urls, strip_url_query
from app.domain.common import ActorContext, Channel, DomainError, format_shanghai_iso, utc_now
from app.domain.issue import Assignment, Issue
from app.domain.member import Employee, is_super_admin_username
from app.domain.notification import NotificationPolicy
from app.domain.project import Project
from app.domain.workflow import WorkflowNode, get_status_meta, is_done_status
from app.infrastructure.orm.models import (
    AssignmentModel,
    EmployeeModel,
    IssueDetailModel,
    IssueModel,
    MemberProfileModel,
    NotificationModel,
    PlatformAuditLogModel,
    ProjectModel,
)
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession


def coerce_int_id(val: object) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val
    s = str(val).strip()
    if not s or s.upper() == "ALL":
        return None
    if s.isdigit():
        return int(s)
    return None


def coerce_int_id_list(raw: list | None) -> list[int]:
    out: list[int] = []
    for item in raw or []:
        iv = coerce_int_id(item)
        if iv is not None and iv not in out:
            out.append(iv)
    return out


async def resolve_employee_id(session: AsyncSession, raw: int | str | None) -> int | None:
    """将整型 ID、数字字符串、external_id、username、wecom_userid、employee_no 或手机号解析为员工整型主键 ID。"""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        emp = await session.get(EmployeeModel, raw)
        return emp.id if emp else None
    ident = str(raw).strip()
    if not ident or ident.upper() == "ALL":
        return None
    if ident.isdigit():
        emp = await session.get(EmployeeModel, int(ident))
        if emp:
            return emp.id
    lowered = ident.lower()
    emp = await session.scalar(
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
    return emp.id if emp else None


async def resolve_project_id(session: AsyncSession, raw: int | str | None) -> int | None:
    """将整型 ID、数字字符串、项目 code 或项目名称解析为项目整型主键 ID。"""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        p = await session.get(ProjectModel, raw)
        return p.id if p else None
    ident = str(raw).strip()
    if not ident or ident.upper() == "ALL":
        return None
    if ident.isdigit():
        p = await session.get(ProjectModel, int(ident))
        if p:
            return p.id
    upper = ident.upper()
    p = await session.scalar(
        select(ProjectModel).where(or_(ProjectModel.code == upper, ProjectModel.name == ident))
    )
    return p.id if p else None


def model_to_project(m: ProjectModel) -> Project:
    return Project(
        id=m.id,
        code=m.code,
        name=m.name,
        parent_id=getattr(m, "parent_id", None),
        version_tag=getattr(m, "version_tag", "") or "",
        description=m.description,
        color=m.color,
        issue_seq=m.issue_seq,
        member_ids=coerce_int_id_list(m.member_ids),
        creator_id=getattr(m, "creator_id", None),
        interface_user_id=m.interface_user_id,
        tag_ids=coerce_int_id_list(m.tag_ids),
        workflow=[WorkflowNode.from_dict(n) for n in (m.workflow or [])],
        row_version=m.row_version,
        created_at=m.created_at,
    )


def model_to_employee(m: EmployeeModel) -> Employee:
    return Employee(
        id=m.id,
        external_id=m.external_id,
        employee_no=m.employee_no,
        name=m.name,
        username=m.username,
        department=m.department,
        title=m.title,
        avatar_bg=m.avatar_bg,
        status=m.status,
        wecom_ready=m.wecom_ready,
        joined_at=m.joined_at,
        synced_at=m.synced_at,
    )


def parse_text_json_list(raw: str | list | None) -> list:
    if raw is None:
        return []
    if isinstance(raw, list):
        return list(raw)
    s = str(raw).strip()
    if not s:
        return []
    try:
        parsed = json.loads(s)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def dump_text_json_list(val: list | str | None) -> str:
    if val is None:
        return "[]"
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return "[]"
        try:
            parsed = json.loads(s)
            if isinstance(parsed, list):
                return json.dumps(parsed, ensure_ascii=False)
        except Exception:
            pass
        return "[]"
    return json.dumps(list(val), ensure_ascii=False)


def normalize_attachment_item(im: dict | str, idx: int = 0) -> dict:
    """统一附件对象结构，火山云 TOS 地址自动签发 3600s 预签名原图/缩略图 URL。"""
    if isinstance(im, str):
        full, thumb = resolve_tos_display_urls(im)
        return {"name": f"图片 {idx + 1}", "url": full, "thumbUrl": thumb, "dataUrl": full}
    if not isinstance(im, dict):
        return {"name": f"图片 {idx + 1}", "url": "", "thumbUrl": "", "dataUrl": ""}
    raw_url = (im.get("canonicalUrl") or im.get("url") or im.get("dataUrl") or "").strip()
    obj_key = (im.get("key") or "").strip()
    ct = (im.get("contentType") or "").lower()
    is_img = (not ct) or ct.startswith("image/")
    if raw_url.startswith("data:"):
        full = raw_url
        thumb = (im.get("thumbUrl") or raw_url).strip()
    else:
        full, thumb = resolve_tos_display_urls(raw_url, key=obj_key, is_image=is_img)
    out = {
        "name": im.get("name") or f"图片 {idx + 1}",
        "url": full,
        "thumbUrl": thumb,
        "dataUrl": full,
    }
    if obj_key:
        out["key"] = obj_key
    if im.get("contentType"):
        out["contentType"] = im["contentType"]
    if im.get("size") is not None:
        out["size"] = im["size"]
    if im.get("storage"):
        out["storage"] = im["storage"]
    return out


def sanitize_remote_attachments(raw_list: list | str | None) -> list[dict]:
    """持久化前只保留干净的永久远程地址与 object key，剥离临时签名与 Base64。"""
    items = parse_text_json_list(raw_list)[:5]
    cleaned: list[dict] = []
    for idx, im in enumerate(items):
        if isinstance(im, str):
            raw_url = im.strip()
            name = f"图片 {idx + 1}"
            meta = {}
        elif isinstance(im, dict):
            raw_url = (im.get("canonicalUrl") or im.get("url") or im.get("dataUrl") or "").strip()
            name = im.get("name") or f"图片 {idx + 1}"
            meta = im
        else:
            continue
        if not raw_url or raw_url.startswith("data:"):
            continue
        clean_url = strip_url_query(raw_url)
        rec: dict = {
            "name": name,
            "url": clean_url,
        }
        if meta.get("key"):
            rec["key"] = meta["key"]
        if meta.get("contentType"):
            rec["contentType"] = meta["contentType"]
        if meta.get("size") is not None:
            rec["size"] = meta["size"]
        if meta.get("storage"):
            rec["storage"] = meta["storage"]
        cleaned.append(rec)
    return cleaned


def model_to_issue(
    m: IssueModel,
    assignments: list[AssignmentModel],
    detail: IssueDetailModel | None = None,
) -> Issue:
    return Issue(
        id=m.id,
        key=m.key,
        project_id=m.project_id,
        parent_issue_id=m.parent_issue_id,
        issue_type=m.type,
        title=m.title,
        description=detail.description if detail else "",
        status=m.status,
        priority=m.priority,
        env=m.env,
        version_tag=m.version_tag,
        start_date=m.start_date,
        due_date=m.due_date,
        reporter_id=m.reporter_id,
        notify_enabled=m.notify_enabled,
        use_project_workflow=getattr(m, "use_project_workflow", True),
        resolution_note=detail.resolution_note if detail else "",
        artifact_links=parse_text_json_list(detail.artifact_links) if detail else [],
        images=parse_text_json_list(detail.images) if detail else [],
        resolved_at=m.resolved_at,
        row_version=m.row_version,
        created_at=m.created_at,
        updated_at=m.updated_at,
        assignees=[Assignment(employee_id=a.employee_id, is_primary=a.is_primary) for a in assignments],
    )


_ACTOR_CACHE_TTL_SECONDS = 15.0
_ACTOR_CACHE: dict[int, tuple[tuple[int, str, str, bool, str, bool], float]] = {}


def invalidate_actor_cache(employee_id: int | None = None) -> None:
    if employee_id is None:
        _ACTOR_CACHE.clear()
    else:
        _ACTOR_CACHE.pop(employee_id, None)


async def load_actor_context(
    session: AsyncSession,
    employee_id: int | str | None,
    *,
    channel: Channel = Channel.WEB,
    client_name: str = "web",
    request_id: str = "",
) -> ActorContext:
    if channel == Channel.SYSTEM and (employee_id is None or str(employee_id).upper() == "SYSTEM"):
        return ActorContext(
            employee_id=None,
            employee_name="系统自动",
            role="技术负责人",
            channel=Channel.SYSTEM,
            client_name="autoclose-worker",
            request_id=request_id,
            is_super_admin=True,
        )

    resolved_id = await resolve_employee_id(session, employee_id)
    if resolved_id is None:
        raise DomainError("ACTOR_NOT_FOUND", f"操作人 {employee_id} 不存在", status_code=401)

    now = time.time()
    cached_row: tuple[int, str, str, bool, str, bool] | None = None
    if channel != Channel.MCP:
        hit = _ACTOR_CACHE.get(resolved_id)
        if hit and hit[1] > now:
            cached_row = hit[0]
        elif hit:
            _ACTOR_CACHE.pop(resolved_id, None)

    if cached_row is None:
        row = (
            await session.execute(
                select(
                    EmployeeModel.id,
                    EmployeeModel.name,
                    EmployeeModel.title,
                    EmployeeModel.status,
                    EmployeeModel.username,
                    EmployeeModel.external_id,
                    MemberProfileModel.role,
                    MemberProfileModel.mcp_enabled,
                    MemberProfileModel.is_super_admin,
                )
                .outerjoin(MemberProfileModel, MemberProfileModel.employee_id == EmployeeModel.id)
                .where(EmployeeModel.id == resolved_id)
            )
        ).first()
        if not row:
            raise DomainError("ACTOR_NOT_FOUND", f"操作人 {employee_id} 不存在", status_code=401)
        emp_id, emp_name, emp_title, emp_status, emp_uname, emp_ext, prof_role, prof_mcp, prof_super_admin = row
        role = prof_role if prof_role is not None else emp_title
        mcp_enabled = bool(prof_mcp) if prof_mcp is not None else True
        super_admin = is_super_admin_username(emp_uname) or is_super_admin_username(emp_ext) or bool(prof_super_admin)
        cached_row = (emp_id, emp_name, role, mcp_enabled, emp_status, super_admin)
        _ACTOR_CACHE[resolved_id] = (cached_row, now + _ACTOR_CACHE_TTL_SECONDS)

    emp_id, emp_name, role, mcp_enabled, emp_status, super_admin = cached_row
    if channel == Channel.MCP and (emp_status != "active" or not mcp_enabled):
        raise DomainError(
            "MCP_ACCESS_REVOKED",
            "您的 MCP 访问权限已被停用或账号已离职",
            status_code=403,
            suggestion="请联系技术负责人或在成员管理中开启 MCP 权限",
        )
    if emp_status != "active":
        raise DomainError("EMPLOYEE_INACTIVE", "当前操作人账号已离职", status_code=403)

    return ActorContext(
        employee_id=emp_id,
        employee_name=emp_name,
        role=role,
        channel=channel,
        client_name=client_name,
        request_id=request_id,
        mcp_enabled=mcp_enabled,
        is_active=True,
        is_super_admin=super_admin,
    )


async def record_platform_audit(
    session: AsyncSession,
    *,
    operator_id: int | None,
    action: str,
    module: str,
    target_key: str,
    target_name: str,
    summary: str,
    target_issue_id: int | None = None,
) -> None:
    session.add(
        PlatformAuditLogModel(
            operator_id=operator_id,
            action=action,
            module=module,
            target_key=str(target_key or "-"),
            target_name=target_name or "",
            summary=summary or "",
            target_issue_id=target_issue_id,
            created_at=utc_now(),
        )
    )


async def enqueue_notifications(
    session: AsyncSession,
    *,
    event_id: int,
    issue: Issue,
    kind: str,
    operator_id: int | None,
    recipient_ids: list[int],
) -> dict[str, int]:
    clean_ids = coerce_int_id_list(recipient_ids)
    if not clean_ids:
        return {"queued": 0, "skipped": 0}
    res = await session.execute(select(EmployeeModel).where(EmployeeModel.id.in_(clean_ids)))
    emps = {m.id: model_to_employee(m) for m in res.scalars().all()}
    records = NotificationPolicy.build_records(
        event_id=event_id,
        issue=issue,
        kind=kind,
        operator_id=operator_id,
        recipient_ids=clean_ids,
        employees_by_id=emps,
    )
    queued = 0
    skipped = 0
    for rec in records:
        session.add(
            NotificationModel(
                event_id=rec.event_id,
                issue_id=rec.issue_id,
                recipient_id=rec.recipient_id,
                kind=rec.kind,
                status=rec.status,
                idempotency_key=rec.idempotency_key,
                attempts=0,
                next_retry_at=rec.next_retry_at,
                last_error=rec.last_error,
            )
        )
        if rec.status == "PENDING":
            queued += 1
        elif rec.status == "SKIPPED":
            skipped += 1
    return {"queued": queued, "skipped": skipped}


def is_project_related_to_user(p: ProjectModel | Any, employee_id: int | None, *, is_super_admin: bool = False) -> bool:
    """判断项目是否与当前登录用户相关（超级管理员拥有全量视野；其他用户按主负责人 / 项目成员 / 状态节点挂人过滤）。"""
    if is_super_admin or employee_id is None:
        return True
    if p.interface_user_id == employee_id:
        return True
    if employee_id in (p.member_ids or []):
        return True
    for node in p.workflow or []:
        if isinstance(node, dict) and employee_id in (node.get("userIds") or node.get("user_ids") or []):
            return True
    return False


def get_user_related_project_ids(
    projects: list[ProjectModel | Any],
    employee_id: int | None,
    *,
    is_super_admin: bool = False,
) -> set[int]:
    return {p.id for p in projects if is_project_related_to_user(p, employee_id, is_super_admin=is_super_admin)}


_META_CACHE_TTL_SECONDS = 30.0
_PROJECTS_CACHE: tuple[list[Any], dict[int, Project], float] | None = None
_EMPLOYEES_LITE_CACHE: tuple[dict[int, Any], float] | None = None


def invalidate_projects_cache() -> None:
    global _PROJECTS_CACHE
    _PROJECTS_CACHE = None


def invalidate_employees_cache() -> None:
    global _EMPLOYEES_LITE_CACHE
    _EMPLOYEES_LITE_CACHE = None


class _ProjectRelSnap:
    __slots__ = ("id", "code", "interface_user_id", "member_ids", "workflow")

    def __init__(self, p: ProjectModel) -> None:
        self.id = p.id
        self.code = p.code
        self.interface_user_id = p.interface_user_id
        self.member_ids = coerce_int_id_list(p.member_ids)
        self.workflow = list(p.workflow or [])


class _EmployeeLiteSnap:
    __slots__ = ("id", "external_id", "name", "username", "avatar_bg", "status")

    def __init__(self, eid: int, external_id: str, name: str, username: str, avatar_bg: str, status: str) -> None:
        self.id = eid
        self.external_id = external_id
        self.name = name
        self.username = username
        self.avatar_bg = avatar_bg
        self.status = status


async def load_projects_cached(session: AsyncSession) -> tuple[list[Any], dict[int, Project]]:
    """30 秒进程内项目元数据热缓存（项目增删改时主动失效），消除高频列表查询重复拉取 iot_project。"""
    global _PROJECTS_CACHE
    now = time.time()
    if _PROJECTS_CACHE and _PROJECTS_CACHE[2] > now:
        return _PROJECTS_CACHE[0], _PROJECTS_CACHE[1]
    proj_models = list((await session.execute(select(ProjectModel))).scalars().all())
    snaps = [_ProjectRelSnap(p) for p in proj_models]
    proj_map = {p.id: model_to_project(p) for p in proj_models}
    _PROJECTS_CACHE = (snaps, proj_map, now + _META_CACHE_TTL_SECONDS)
    return snaps, proj_map


async def load_employees_lite_cached(session: AsyncSession) -> dict[int, Any]:
    """30 秒进程内轻量员工字典热缓存（仅查列表展示所需列，员工同步时主动失效）。"""
    global _EMPLOYEES_LITE_CACHE
    now = time.time()
    if _EMPLOYEES_LITE_CACHE and _EMPLOYEES_LITE_CACHE[1] > now:
        return _EMPLOYEES_LITE_CACHE[0]
    rows = (
        await session.execute(
            select(
                EmployeeModel.id,
                EmployeeModel.external_id,
                EmployeeModel.name,
                EmployeeModel.username,
                EmployeeModel.avatar_bg,
                EmployeeModel.status,
            )
        )
    ).all()
    emp_map = {r[0]: _EmployeeLiteSnap(r[0], r[1], r[2], r[3], r[4], r[5]) for r in rows}
    _EMPLOYEES_LITE_CACHE = (emp_map, now + _META_CACHE_TTL_SECONDS)
    return emp_map


async def load_employees_map(session: AsyncSession) -> dict[int, EmployeeModel]:
    res = await session.execute(select(EmployeeModel))
    return {e.id: e for e in res.scalars().all()}


def serialize_issue(
    m: IssueModel,
    assignments: list[AssignmentModel],
    emp_map: dict[int, Any],
    project: Project | None = None,
    children_progress: dict[str, int] | None = None,
    detail: IssueDetailModel | None = None,
    *,
    include_images: bool = True,
    override_image_count: int | None = None,
    has_legacy_base64: bool = False,
) -> dict:
    rep = emp_map.get(m.reporter_id)
    wf = project.workflow if project else None
    meta = get_status_meta(m.status, wf)
    sorted_a = sorted(assignments, key=lambda x: (0 if x.is_primary else 1, x.employee_id))
    raw_images = [normalize_attachment_item(im, idx) for idx, im in enumerate(parse_text_json_list(detail.images))] if detail else []
    is_remote_only = all(not (im.get("url", "").startswith("data:")) for im in raw_images)
    image_metas = [
        {
            "index": idx,
            "name": im.get("name") or f"图片 {idx + 1}",
            "hasThumb": bool(im.get("thumbUrl")),
            "url": "" if im.get("url", "").startswith("data:") else im.get("url", ""),
            "thumbUrl": "" if im.get("thumbUrl", "").startswith("data:") else im.get("thumbUrl", ""),
        }
        for idx, im in enumerate(raw_images)
    ]
    out_images = raw_images if (include_images or (is_remote_only and not has_legacy_base64)) else []
    img_count = override_image_count if override_image_count is not None else len(raw_images)
    return {
        "id": m.id,
        "key": m.key,
        "projectId": m.project_id,
        "parentIssueId": m.parent_issue_id,
        "type": m.type,
        "title": m.title,
        "description": detail.description if detail else "",
        "status": m.status,
        "statusLabel": meta["label"],
        "statusColor": meta["color"],
        "statusCategory": meta["category"],
        "isDone": is_done_status(m.status, wf),
        "priority": m.priority,
        "env": m.env,
        "versionTag": (m.version_tag or "").strip(),
        "startDate": m.start_date.isoformat() if m.start_date else None,
        "dueDate": m.due_date.isoformat() if m.due_date else None,
        "reporterId": m.reporter_id,
        "reporter": {"id": m.reporter_id, "name": rep.name if rep else str(m.reporter_id), "username": rep.username if rep else ""},
        "assignees": [
            {
                "id": a.employee_id,
                "name": emp_map[a.employee_id].name if a.employee_id in emp_map else str(a.employee_id),
                "username": emp_map[a.employee_id].username if a.employee_id in emp_map else "",
                "avatarBg": emp_map[a.employee_id].avatar_bg if a.employee_id in emp_map else "bg-slate-400",
                "isPrimary": a.is_primary,
            }
            for a in sorted_a
        ],
        "notifyEnabled": m.notify_enabled,
        "useProjectWorkflow": getattr(m, "use_project_workflow", True),
        "resolutionNote": detail.resolution_note if detail else "",
        "artifactLinks": parse_text_json_list(detail.artifact_links) if detail else [],
        "images": out_images,
        "imageCount": img_count,
        "imageMetas": image_metas,
        "resolvedAt": format_shanghai_iso(m.resolved_at),
        "rowVersion": m.row_version,
        "createdAt": format_shanghai_iso(m.created_at),
        "updatedAt": format_shanghai_iso(m.updated_at),
        "childrenProgress": children_progress or {"total": 0, "closed": 0},
    }
