from __future__ import annotations

from typing import Any

from app.application.helpers import record_platform_audit, resolve_project_id
from app.domain.common import ActorContext, DomainError, utc_now
from app.domain.issue import Env, IssueType, Priority
from app.domain.member import ADMIN_ROLES, ROLE_OPTIONS, is_admin
from app.domain.workflow import BUILTIN_STATUS_META, WORKFLOW_COLORS, WorkflowCategory
from app.infrastructure.orm.models import AppConfigModel, NotificationModel, ProjectModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession


class MetaService:
    @staticmethod
    async def get_meta(session: AsyncSession, project_id: int | str | None = None) -> dict[str, Any]:
        projects = list((await session.execute(select(ProjectModel))).scalars().all())
        if project_id is not None and str(project_id).strip() and str(project_id).upper() != "ALL":
            resolved_pid = await resolve_project_id(session, project_id)
            projects = [p for p in projects if p.id == resolved_pid]
        return {
            "builtInStatuses": BUILTIN_STATUS_META,
            "workflowCategories": [c.value for c in WorkflowCategory],
            "workflowColors": list(WORKFLOW_COLORS),
            "issueTypes": [t.value for t in IssueType],
            "priorities": [p.value for p in Priority],
            "envs": [e.value for e in Env],
            "roles": list(ROLE_OPTIONS),
            "adminRoles": list(ADMIN_ROLES),
            "projects": [{"id": p.id, "code": p.code, "name": p.name, "workflow": p.workflow} for p in projects],
            "mcpRestrictions": {"closeAllowed": False, "reason": "MCP 渠道禁止直接关闭工单，验收闸口保留给人工"},
        }


class ConfigService:
    @staticmethod
    async def get_config(session: AsyncSession) -> dict[str, Any]:
        cfg = await session.scalar(select(AppConfigModel).where(AppConfigModel.key == "global"))
        return dict(cfg.value_json) if cfg else {"autoCloseDays": 3, "mcpRateLimitPerMin": 60, "mcpMaxBatchSize": 50}

    @staticmethod
    async def update_config(session: AsyncSession, actor: ActorContext, payload: dict[str, Any]) -> dict[str, Any]:
        if not is_admin(actor.role) and not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅管理员可修改全局配置", status_code=403)
        cfg = await session.scalar(select(AppConfigModel).where(AppConfigModel.key == "global"))
        val = dict(cfg.value_json) if cfg else {"autoCloseDays": 3, "mcpRateLimitPerMin": 60, "mcpMaxBatchSize": 50}
        for k in ("autoCloseDays", "mcpRateLimitPerMin", "mcpMaxBatchSize"):
            if k in payload and payload[k] is not None:
                val[k] = int(payload[k])
        if cfg:
            cfg.value_json = val
        else:
            session.add(AppConfigModel(key="global", value_json=val))
        await record_platform_audit(session, operator_id=actor.employee_id, action="UPDATE", module="CONFIG", target_key="CONFIG", target_name="全局系统配置", summary=f"更新系统配置: {val}")
        await session.commit()
        return val


class NotifyService:
    @staticmethod
    async def list_notifications(session: AsyncSession, *, status: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        stmt = select(NotificationModel).order_by(NotificationModel.created_at.desc()).limit(min(limit, 200))
        if status and status != "ALL":
            stmt = stmt.where(NotificationModel.status == status)
        rows = (await session.execute(stmt)).scalars().all()
        return [
            {
                "id": r.id,
                "eventId": r.event_id,
                "issueId": r.issue_id,
                "recipientId": r.recipient_id,
                "kind": r.kind,
                "status": r.status,
                "attempts": r.attempts,
                "nextRetryAt": r.next_retry_at.isoformat() if r.next_retry_at else None,
                "externalRequestId": r.external_request_id,
                "lastError": r.last_error,
                "createdAt": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ]

    @staticmethod
    async def retry_notification(session: AsyncSession, notif_id: int, actor: ActorContext) -> dict[str, Any]:
        if not is_admin(actor.role) and not actor.is_super_admin:
            raise DomainError("FORBIDDEN", "仅管理员可手动重发通知", status_code=403)
        n = await session.get(NotificationModel, notif_id)
        if not n:
            raise DomainError("NOT_FOUND", "通知记录不存在", status_code=404)
        if n.status == "SENT":
            raise DomainError("ALREADY_SENT", "该通知已发送成功，禁止重试", status_code=409)
        n.status = "PENDING"
        n.next_retry_at = utc_now()
        n.attempts = 0
        await session.commit()
        return {"id": n.id, "status": n.status, "nextRetryAt": n.next_retry_at.isoformat()}
