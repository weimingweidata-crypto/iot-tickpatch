from __future__ import annotations

import json
from typing import Any

from app.application.auth_svc import AuthService
from app.application.helpers import coerce_int_id, is_project_related_to_user, load_actor_context, resolve_employee_id
from app.application.issue_svc import IssueService
from app.application.meta_config_notify_svc import ConfigService, MetaService
from app.domain.common import Channel, DomainError
from app.infrastructure.db import AsyncSessionLocal
from app.infrastructure.orm.models import AssignmentModel, EmployeeModel, IssueModel, McpSessionModel, ProjectModel
from app.mcp.oauth21 import resolve_request_issuer, verify_access_token
from app.mcp.rate_limit import mcp_rate_limiter
from mcp.server.mcpserver import Context, MCPServer
from sqlalchemy import select

mcp_server = MCPServer(name="TickPatchMCP")


async def _resolve_employee_id(session, raw_ident: int | str) -> int:
    ident = str(raw_ident or "").strip()
    if not ident:
        raise DomainError("UNAUTHORIZED", "缺少 MCP 用户身份，请先完成登录授权", status_code=401)
    eid = await resolve_employee_id(session, ident)
    if eid is not None:
        return eid
    raise DomainError("ACTOR_NOT_FOUND", f"未找到员工账号: {ident}", status_code=401)


async def _resolve_mcp_actor(session, ctx: Context | None):
    employee_id: int | None = None
    client_name = "claude-code"
    if ctx and getattr(ctx, "request_context", None):
        req = getattr(ctx.request_context, "request", None)
        if req is not None:
            auth = req.headers.get("authorization", "")
            if auth.lower().startswith("bearer "):
                raw_token = auth[7:].strip()
                if raw_token.startswith("tp_"):
                    employee_id = await AuthService.resolve_token_employee_id(raw_token)
                    if employee_id is None:
                        raise DomainError("UNAUTHORIZED", "登录 Token 已失效，请重新授权", status_code=401)
                else:
                    req_issuer = resolve_request_issuer(req)
                    claims = verify_access_token(raw_token, expected_issuer=req_issuer)
                    employee_id = await _resolve_employee_id(session, claims["sub"])
                    client_name = claims.get("client", "claude-code")
                    sid = coerce_int_id(claims.get("sid"))
                    if sid is not None:
                        sess = await session.get(McpSessionModel, sid)
                        if sess and sess.revoked_at is not None:
                            raise DomainError("MCP_ACCESS_REVOKED", "该 MCP 授权会话已被吊销，请重新登录", status_code=403)
            elif req.headers.get("x-operator-id"):
                employee_id = await _resolve_employee_id(session, req.headers["x-operator-id"])

    if employee_id is None:
        raise DomainError(
            "UNAUTHORIZED",
            "未检测到有效登录身份，请在 Claude Code 中执行 /mcp 完成登录授权",
            status_code=401,
            suggestion="在 Claude Code 会话中输入 /mcp 选择 ticket 完成浏览器登录授权",
        )

    cfg = await ConfigService.get_config(session)
    mcp_rate_limiter.check(str(employee_id), limit=int(cfg.get("mcpRateLimitPerMin", 60)))
    return await load_actor_context(session, employee_id, channel=Channel.MCP, client_name=client_name)


def _format_domain_error(exc: DomainError) -> dict[str, Any]:
    return {"error": {"code": exc.code, "message": exc.message, "detail": exc.detail, "suggestion": exc.suggestion}}


@mcp_server.tool()
async def list_issues(
    scope: str = "assigned_to_me",
    projectId: str | None = None,
    status: str = "UNCLOSED",
    type: str | None = None,
    limit: int = 20,
    ctx: Context | None = None,
) -> dict[str, Any]:
    """查询工单摘要列表（默认仅未关闭工单，单次最多 50 条）。scope 可选 assigned_to_me / reported_by_me / unassigned / overdue / all。"""
    async with AsyncSessionLocal() as session:
        try:
            actor = await _resolve_mcp_actor(session, ctx)
            return await IssueService.list_issues(
                session, actor, project_id=projectId, scope=scope, status=status, issue_type=type, limit=min(limit, 50)
            )
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.tool()
async def get_issue_context(key: str, ctx: Context | None = None) -> dict[str, Any]:
    """一次读取工单完整上下文：字段、父子工单、时间轴事件及当前可执行动作 availableActions。"""
    async with AsyncSessionLocal() as session:
        try:
            actor = await _resolve_mcp_actor(session, ctx)
            key_norm = key.strip().upper()
            issue_m = await session.scalar(select(IssueModel).where(IssueModel.key == key_norm))
            if not issue_m:
                raise DomainError("ISSUE_NOT_FOUND", f"工单 {key_norm} 不存在", status_code=404)
            proj_m = await session.get(ProjectModel, issue_m.project_id)
            assign_rows = list(
                (await session.execute(select(AssignmentModel).where(AssignmentModel.issue_id == issue_m.id))).scalars().all()
            )
            assignee_ids = {a.employee_id for a in assign_rows}
            if (
                not actor.is_super_admin
                and issue_m.reporter_id != actor.employee_id
                and actor.employee_id not in assignee_ids
                and (not proj_m or not is_project_related_to_user(proj_m, actor.employee_id, is_super_admin=actor.is_super_admin))
            ):
                raise DomainError("FORBIDDEN", "无权查看非本人关联项目的工单", status_code=403)
            return await IssueService.get_issue_detail(session, key_norm, actor, include_images=False)
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.tool()
async def claim_issue(key: str, idempotencyKey: str, comment: str = "", ctx: Context | None = None) -> dict[str, Any]:
    """原子认领一张待处理且无人指派的工单并置为处理中。"""
    async with AsyncSessionLocal() as session:
        try:
            actor = await _resolve_mcp_actor(session, ctx)
            return await IssueService.claim_issue(
                session, key.strip().upper(), actor, start_immediately=True, comment=comment, idempotency_key=idempotencyKey
            )
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.tool()
async def start_issue(key: str, rowVersion: int, idempotencyKey: str, ctx: Context | None = None) -> dict[str, Any]:
    """将已指派给自己的待处理工单流转为处理中（IN_PROGRESS）。"""
    async with AsyncSessionLocal() as session:
        try:
            actor = await _resolve_mcp_actor(session, ctx)
            return await IssueService.transition_issue(
                session, key.strip().upper(), actor, rowVersion, target="IN_PROGRESS", idempotency_key=idempotencyKey
            )
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.tool()
async def add_issue_comment(
    key: str,
    content: str,
    idempotencyKey: str,
    artifactLinks: list[dict[str, str]] | None = None,
    ctx: Context | None = None,
) -> dict[str, Any]:
    """追加处理进展说明与产出物链接（不改变工单状态）。"""
    async with AsyncSessionLocal() as session:
        try:
            actor = await _resolve_mcp_actor(session, ctx)
            return await IssueService.add_comment(
                session, key.strip().upper(), actor, content, artifact_links=artifactLinks, idempotency_key=idempotencyKey
            )
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.tool()
async def resolve_issue(
    key: str,
    rowVersion: int,
    resolutionNote: str,
    idempotencyKey: str,
    artifactLinks: list[dict[str, str]] | None = None,
    ctx: Context | None = None,
) -> dict[str, Any]:
    """提交解决说明与产出物链接，将工单流转至已解决（RESOLVED）；存在未关闭子单时拦截返回。"""
    async with AsyncSessionLocal() as session:
        try:
            actor = await _resolve_mcp_actor(session, ctx)
            return await IssueService.transition_issue(
                session,
                key.strip().upper(),
                actor,
                rowVersion,
                target="RESOLVED",
                note=resolutionNote,
                artifact_links=artifactLinks,
                idempotency_key=idempotencyKey,
            )
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.tool()
async def create_subticket(
    parentKey: str,
    title: str,
    idempotencyKey: str,
    description: str = "",
    priority: str = "P1",
    assigneeIds: list[str] | None = None,
    ctx: Context | None = None,
) -> dict[str, Any]:
    """在父工单下拆解原子子工单（自动继承父单项目）。"""
    async with AsyncSessionLocal() as session:
        try:
            actor = await _resolve_mcp_actor(session, ctx)
            resolved_ids = [await _resolve_employee_id(session, eid) for eid in (assigneeIds or [])]
            assignees = [{"id": eid, "isPrimary": i == 0} for i, eid in enumerate(resolved_ids)]
            return await IssueService.create_issue(
                session,
                actor,
                {
                    "parentKey": parentKey.strip().upper(),
                    "title": title,
                    "description": description,
                    "priority": priority,
                    "assignees": assignees,
                },
                idempotency_key=idempotencyKey,
            )
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.tool()
async def get_system_meta(projectId: str | None = None, ctx: Context | None = None) -> dict[str, Any]:
    """获取系统状态枚举、项目流程编排配置与权限约束。"""
    async with AsyncSessionLocal() as session:
        try:
            await _resolve_mcp_actor(session, ctx)
            return await MetaService.get_meta(session, project_id=projectId)
        except DomainError as exc:
            return _format_domain_error(exc)


@mcp_server.resource("ticket://meta/workflow")
async def resource_workflow() -> str:
    async with AsyncSessionLocal() as session:
        meta = await MetaService.get_meta(session)
        return json.dumps({"projects": meta["projects"], "builtInStatuses": meta["builtInStatuses"]}, ensure_ascii=False)


@mcp_server.resource("ticket://meta/permissions")
async def resource_permissions() -> str:
    async with AsyncSessionLocal() as session:
        meta = await MetaService.get_meta(session)
        return json.dumps({"roles": meta["roles"], "adminRoles": meta["adminRoles"], "mcpRestrictions": meta["mcpRestrictions"]}, ensure_ascii=False)
