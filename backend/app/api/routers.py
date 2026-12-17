from __future__ import annotations

from datetime import date
from typing import Any

from app.adapters.outbound.volcengine_tos import LOCAL_UPLOAD_DIR, resolve_tos_display_urls, upload_attachment_bytes
from app.api.deps import extract_bearer_token, get_actor, parse_if_match
from app.application.analytics_svc import AnalyticsService
from app.application.auth_svc import AuthService
from app.application.issue_svc import IssueService
from app.application.member_svc import MemberService
from app.application.meta_config_notify_svc import ConfigService, MetaService, NotifyService
from app.application.project_svc import ProjectService
from app.application.tag_svc import TagService
from app.application.workflow_svc import WorkflowService
from app.domain.common import ActorContext, DomainError
from app.infrastructure.db import get_db
from app.infrastructure.seed import seed_demo_data
from app.infrastructure.workers.autoclose_worker import run_autoclose_once
from app.infrastructure.workers.employee_sync import run_employee_sync_once
from fastapi import APIRouter, Depends, File, Header, Query, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

api_router = APIRouter(prefix="/api")


# --- Auth (Employee Username + Redis 3-Day Token) ---
@api_router.post("/auth/login")
async def auth_login(payload: dict[str, Any], db: AsyncSession = Depends(get_db)):
    return await AuthService.login(db, payload.get("username", ""), payload.get("password", ""))


@api_router.get("/auth/me")
async def auth_me(
    authorization: str | None = Header(default=None, alias="Authorization"),
    db: AsyncSession = Depends(get_db),
):
    token = extract_bearer_token(authorization)
    if not token:
        raise DomainError("UNAUTHORIZED", "请先登录", status_code=401)
    emp_id = await AuthService.resolve_token_employee_id(token)
    if not emp_id:
        raise DomainError("UNAUTHORIZED", "登录已过期，请重新登录", status_code=401)
    return await AuthService.get_me(db, emp_id)


@api_router.post("/auth/change-password")
async def auth_change_password(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await AuthService.change_password(
        db,
        actor,
        payload.get("oldPassword", ""),
        payload.get("newPassword", ""),
    )


@api_router.post("/auth/reset-password")
async def auth_reset_password(
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await AuthService.reset_password(db, actor)


@api_router.post("/auth/change-password-public")
async def auth_change_password_public(
    payload: dict[str, Any],
    db: AsyncSession = Depends(get_db),
):
    return await AuthService.change_password_by_credentials(
        db,
        payload.get("username", ""),
        payload.get("oldPassword", ""),
        payload.get("newPassword", ""),
    )


@api_router.post("/auth/logout")
async def auth_logout(authorization: str | None = Header(default=None, alias="Authorization")):
    return await AuthService.logout(extract_bearer_token(authorization))


# --- Issues ---
@api_router.get("/issues")
async def list_issues(
    projectId: str | None = None,
    view: str = "tree",
    scope: str = "all",
    status: str | None = None,
    type: str | None = None,
    priority: str | None = None,
    versionTag: str | None = None,
    assigneeId: str | None = None,
    tagId: str | None = None,
    reporterId: str | None = None,
    startDate: date | None = None,
    endDate: date | None = None,
    dueBefore: date | None = None,
    q: str | None = None,
    limit: int = Query(default=50, le=100),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.list_issues(
        db,
        actor,
        project_id=projectId,
        view=view,
        scope=scope,
        status=status,
        issue_type=type,
        priority=priority,
        version_tag=versionTag,
        assignee_id=assigneeId,
        tag_id=tagId,
        reporter_id=reporterId,
        start_date=startDate,
        end_date=endDate,
        due_before=dueBefore,
        q=q,
        limit=limit,
    )


@api_router.post("/issues", status_code=201)
async def create_issue(
    payload: dict[str, Any],
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.create_issue(db, actor, payload, idempotency_key=idempotency_key)


@api_router.get("/issues/{key}")
async def get_issue_detail(
    key: str,
    includeImages: bool = True,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.get_issue_detail(db, key, actor, include_images=includeImages)


@api_router.get("/issues/{key}/images")
async def get_issue_images(
    key: str,
    mode: str = "thumb",
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.get_issue_images(db, key, mode=mode)


@api_router.get("/issues/{key}/images/{image_index}")
async def get_issue_image_full(
    key: str,
    image_index: int,
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.get_issue_image_full(db, key, image_index)


# --- Attachments (Volcengine TOS / Local Fallback) ---
@api_router.post("/attachments/upload", status_code=201)
async def upload_attachment(
    file: UploadFile = File(...),
    actor: ActorContext = Depends(get_actor),
):
    data = await file.read()
    return await upload_attachment_bytes(
        filename=file.filename or "attachment",
        content_type=file.content_type or "application/octet-stream",
        data=data,
    )


@api_router.get("/attachments/local/{file_path:path}")
async def serve_local_attachment(file_path: str):
    base = LOCAL_UPLOAD_DIR.resolve()
    target = (base / file_path).resolve()
    if not str(target).startswith(str(base)) or not target.is_file():
        raise DomainError("ATTACHMENT_NOT_FOUND", "附件不存在", status_code=404)
    return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@api_router.get("/attachments/tos/{object_key:path}")
async def serve_tos_attachment(object_key: str):
    """为正文内嵌的火山云 TOS 图片提供永久短链接，按需动态签发预签名 URL 并 302 跳转。"""
    key = object_key.strip().lstrip("/")
    if not key or ".." in key:
        raise DomainError("ATTACHMENT_NOT_FOUND", "附件不存在", status_code=404)
    full_url, _ = resolve_tos_display_urls("", key=key, is_image=True)
    if not full_url:
        raise DomainError("ATTACHMENT_NOT_FOUND", "附件地址生成失败", status_code=404)
    return RedirectResponse(url=full_url, status_code=302, headers={"Cache-Control": "private, max-age=1800"})


@api_router.post("/issues/{key}/duplicate", status_code=201)
async def duplicate_issue(
    key: str,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.duplicate_issue(db, key, actor)


@api_router.patch("/issues/{key}")
async def update_issue(
    key: str,
    payload: dict[str, Any],
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    ver = parse_if_match(if_match)
    return await IssueService.update_issue(db, key, actor, ver, payload, idempotency_key=idempotency_key)


@api_router.post("/issues/{key}/claim")
async def claim_issue(
    key: str,
    payload: dict[str, Any] | None = None,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    body = payload or {}
    return await IssueService.claim_issue(
        db,
        key,
        actor,
        start_immediately=body.get("startImmediately", True),
        comment=body.get("comment", ""),
        idempotency_key=idempotency_key,
    )


@api_router.post("/issues/{key}/transitions")
async def transition_issue(
    key: str,
    payload: dict[str, Any],
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    ver = parse_if_match(if_match)
    return await IssueService.transition_issue(
        db,
        key,
        actor,
        ver,
        target=payload["target"],
        note=payload.get("note", ""),
        artifact_links=payload.get("artifactLinks"),
        allow_custom_jump=payload.get("allowCustomJump", False),
        custom_assignees=payload.get("customAssignees"),
        notify_enabled=payload.get("notifyEnabled"),
        idempotency_key=idempotency_key,
    )


@api_router.put("/issues/{key}/assignees")
async def replace_assignees(
    key: str,
    payload: dict[str, Any],
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    ver = parse_if_match(if_match)
    return await IssueService.replace_assignees(
        db,
        key,
        actor,
        ver,
        payload.get("assignees", []),
        notify_enabled=payload.get("notifyEnabled"),
        idempotency_key=idempotency_key,
    )


@api_router.post("/issues/{key}/comments", status_code=201)
async def add_comment(
    key: str,
    payload: dict[str, Any],
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.add_comment(
        db,
        key,
        actor,
        payload.get("content", ""),
        artifact_links=payload.get("artifactLinks"),
        idempotency_key=idempotency_key,
    )


@api_router.post("/issues/{key}/parent")
async def attach_or_detach(
    key: str,
    payload: dict[str, Any],
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    ver = parse_if_match(if_match)
    return await IssueService.attach_or_detach_parent(
        db,
        key,
        actor,
        ver,
        action=payload["action"],
        parent_key=payload.get("parentKey"),
        idempotency_key=idempotency_key,
    )


@api_router.post("/batch/assign")
async def batch_assign(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await IssueService.batch_assign(
        db,
        actor,
        payload.get("issueKeys", []),
        payload.get("mode", "REPLACE"),
        payload.get("assignees", []),
        auto_start=payload.get("autoStart", True),
    )


# --- Analytics & Audit ---
@api_router.get("/gantt")
async def get_gantt(
    projectId: str = "ALL",
    groupBy: str = "TREE",
    rootOnly: bool = False,
    status: str = "ALL",
    type: str = "ALL",
    assigneeId: str = "ALL",
    tagId: str = "ALL",
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await AnalyticsService.get_gantt(
        db,
        actor=actor,
        project_id=projectId,
        group_by=groupBy,
        root_only=rootOnly,
        status=status,
        issue_type=type,
        assignee_id=assigneeId,
        tag_id=tagId,
    )


@api_router.get("/stats")
async def get_stats(
    projectId: str = "ALL",
    rootOnly: bool = False,
    range: str = "ALL",
    startDate: date | None = None,
    endDate: date | None = None,
    memberMode: str = "assignee",
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await AnalyticsService.get_stats(
        db,
        actor=actor,
        project_id=projectId,
        root_only=rootOnly,
        date_range=range,
        start_date=startDate,
        end_date=endDate,
        member_mode=memberMode,
    )


@api_router.get("/audit-logs")
async def list_audit_logs(
    q: str = "",
    action: str = "ALL",
    module: str = "ALL",
    operatorId: str = "ALL",
    projectId: str = "ALL",
    limit: int = 100,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return {
        "items": await AnalyticsService.list_audit_logs(
            db,
            actor=actor,
            q=q,
            action=action,
            module=module,
            operator_id=operatorId,
            project_id=projectId,
            limit=limit,
        )
    }


# --- Projects ---
@api_router.get("/projects")
async def list_projects(
    q: str = "",
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return {"items": await ProjectService.list_projects(db, q=q, actor=actor)}


@api_router.get("/projects/check-name")
async def check_project_name(
    name: str = "",
    excludeId: str | None = None,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await ProjectService.check_name_duplicate(db, name, exclude_id=excludeId)


@api_router.post("/projects", status_code=201)
async def create_project(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await ProjectService.create_project(db, actor, payload)


@api_router.patch("/projects/{project_id}")
async def update_project(
    project_id: str,
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await ProjectService.update_project(db, project_id, actor, payload)


@api_router.delete("/projects/{project_id}", status_code=204)
async def delete_project(
    project_id: str,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    await ProjectService.delete_project(db, project_id, actor)
    return Response(status_code=204)


# --- Employees & Members ---
@api_router.get("/employees")
async def list_employees(
    response: Response,
    q: str = "",
    department: str = "",
    role: str = "",
    tagId: str = "",
    include_inactive: bool = True,
    priorityIds: str = "",
    page: int | None = Query(default=None, ge=1),
    pageSize: int | None = Query(default=None, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    prio_list = [x.strip() for x in priorityIds.split(",") if x.strip()] if priorityIds else None
    items, total, stale = await MemberService.list_employees(
        db,
        q=q,
        department=department,
        role=role,
        tag_id=tagId,
        include_inactive=include_inactive,
        priority_ids=prio_list,
        page=page,
        page_size=pageSize,
    )
    if stale:
        response.headers["X-Directory-Stale"] = "true"
    has_more = bool(page is not None and pageSize is not None and (page * pageSize) < total)
    return {
        "items": items,
        "total": total,
        "page": page or 1,
        "pageSize": pageSize or total,
        "hasMore": has_more,
        "stale": stale,
    }


@api_router.post("/employees/refresh")
async def refresh_employees(
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await run_employee_sync_once(db)


@api_router.patch("/members/{emp_id}")
async def update_member(
    emp_id: str,
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await MemberService.update_member_profile(db, emp_id, actor, payload)


# --- Permissions (Super Admin Management) ---
@api_router.put("/permissions/super-admins/{emp_id}")
async def set_super_admin_permission(
    emp_id: str,
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await MemberService.set_super_admin(db, emp_id, actor, bool(payload.get("isSuperAdmin", False)))


@api_router.post("/permissions/super-admins/batch")
async def batch_grant_super_admins(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await MemberService.batch_grant_super_admins(db, payload.get("employeeIds", []), actor)


# --- Tags & Tag Groups ---
@api_router.get("/tag-groups")
async def list_tag_groups(db: AsyncSession = Depends(get_db)):
    return {"items": await TagService.list_groups(db)}


@api_router.post("/tag-groups", status_code=201)
async def create_tag_group(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    name = await TagService.create_group(db, actor, payload.get("name", ""))
    return {"name": name}


@api_router.get("/tags")
async def list_tags(group: str = "ALL", db: AsyncSession = Depends(get_db)):
    return {"items": await TagService.list_tags(db, group_name=group)}


@api_router.post("/tags", status_code=201)
async def create_tag(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await TagService.create_tag(db, actor, payload)


@api_router.patch("/tags/{tag_id}")
async def update_tag(
    tag_id: str,
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await TagService.update_tag(db, tag_id, actor, payload)


@api_router.delete("/tags/{tag_id}", status_code=204)
async def delete_tag(
    tag_id: str,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    await TagService.delete_tag(db, tag_id, actor)
    return Response(status_code=204)


# --- Workflow Templates (Issue Types) & Global Status Enums ---
@api_router.get("/status-enums")
async def get_global_status_enums(db: AsyncSession = Depends(get_db)):
    return {"items": await WorkflowService.get_global_statuses(db)}


@api_router.put("/status-enums")
async def update_global_status_enums(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return {"items": await WorkflowService.update_global_statuses(db, actor, payload.get("nodes", []))}


@api_router.get("/workflow-templates")
async def list_workflow_templates(db: AsyncSession = Depends(get_db)):
    return {"items": await WorkflowService.list_templates(db)}


@api_router.post("/workflow-templates", status_code=201)
async def create_workflow_template(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await WorkflowService.create_template(db, actor, payload)


@api_router.put("/workflow-templates/{issue_type}")
async def update_workflow_template(
    issue_type: str,
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await WorkflowService.update_template(db, issue_type, actor, payload)


@api_router.delete("/workflow-templates/{issue_type}", status_code=204)
async def delete_workflow_template(
    issue_type: str,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    await WorkflowService.delete_template(db, issue_type, actor)
    return Response(status_code=204)


# --- Meta, Config, Notifications, Health, Demo Reset ---
@api_router.get("/meta")
async def get_meta(projectId: str | None = None, db: AsyncSession = Depends(get_db)):
    return await MetaService.get_meta(db, project_id=projectId)


@api_router.get("/config")
async def get_config(db: AsyncSession = Depends(get_db)):
    return await ConfigService.get_config(db)


@api_router.put("/config")
async def update_config(
    payload: dict[str, Any],
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await ConfigService.update_config(db, actor, payload)


@api_router.post("/autoclose/run")
async def trigger_autoclose(db: AsyncSession = Depends(get_db)):
    closed = await run_autoclose_once(db)
    return {"closedKeys": closed}


@api_router.get("/notifications")
async def list_notifications(status: str = "ALL", limit: int = 50, db: AsyncSession = Depends(get_db)):
    return {"items": await NotifyService.list_notifications(db, status=status, limit=limit)}


@api_router.post("/notifications/{notif_id}/retry")
async def retry_notification(
    notif_id: int,
    actor: ActorContext = Depends(get_actor),
    db: AsyncSession = Depends(get_db),
):
    return await NotifyService.retry_notification(db, notif_id, actor)


@api_router.post("/demo/reset")
async def reset_demo(db: AsyncSession = Depends(get_db)):
    await seed_demo_data(db, force_reset=True)
    return {"ok": True}


@api_router.get("/healthz")
async def healthz(db: AsyncSession = Depends(get_db)):
    await db.execute(text("SELECT 1"))
    return {"db": "ok", "status": "healthy"}
