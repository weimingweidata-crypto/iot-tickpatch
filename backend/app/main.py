from __future__ import annotations

import asyncio
import contextlib
import uuid

from app.adapters.inbound.hermes_command import hermes_router
from app.api.ai_router import router as ai_router
from app.api.deps import domain_error_handler
from app.api.routers import api_router
from app.application.auth_svc import AuthService
from app.config import settings
from app.domain.common import DomainError
from app.infrastructure.ai.migrations import migrate_ai_tables
from app.infrastructure.ai.retention_worker import ai_retention_worker_loop
from app.infrastructure.db import AsyncSessionLocal, Base, engine
from app.infrastructure.db import Base, engine
from app.infrastructure.logging import configure_logging
from app.infrastructure.logging import configure_logging, reset_trace_id, set_trace_id
from app.infrastructure.migrations import (
    migrate_app_project_lead_to_weimingwei,
    migrate_employee_password_hash,
    migrate_member_profile_super_admin,
    migrate_employee_wecom_userid,
    migrate_ensure_public_project,
    migrate_issue_detail_to_text,
    migrate_issue_list_indexes,
    migrate_issue_workflow_mode,
    migrate_pk_associations,
    migrate_project_creator_id,
    migrate_project_parent_id,
    migrate_project_version_tag,
    migrate_remove_demo_employees,
    migrate_split_issue_detail,
    migrate_sync_state_etag,
    sync_all_table_and_column_comments,
)
from app.infrastructure.orm import models  # noqa: F401
from app.infrastructure.redis_client import cleanup_expired_kv_entries
from app.infrastructure.workers.employee_sync import employee_sync_loop
from app.infrastructure.workers.outbox_worker import outbox_worker_loop
from app.mcp.oauth21 import oauth_router, resolve_request_issuer, verify_access_token
from app.mcp.server import mcp_server
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from mcp.server.transport_security import TransportSecuritySettings

configure_logging()


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await migrate_issue_detail_to_text(conn)
        await migrate_split_issue_detail(conn)
        await migrate_project_version_tag(conn)
        await migrate_project_parent_id(conn)
        await migrate_project_creator_id(conn)
        await migrate_issue_workflow_mode(conn)
        await migrate_employee_password_hash(conn)
        await migrate_member_profile_super_admin(conn)
        await migrate_employee_wecom_userid(conn)
        await migrate_remove_demo_employees(conn)
        await migrate_app_project_lead_to_weimingwei(conn)
        await migrate_ensure_public_project(conn)
        await migrate_sync_state_etag(conn)
        await migrate_pk_associations(conn)
        await migrate_issue_list_indexes(conn)
        await migrate_ai_tables(conn)
        await sync_all_table_and_column_comments(conn)
    await cleanup_expired_kv_entries()
    # AI 助手：初始化运行时 + 增量索引知识库
    try:
        from app.application.ai_integration import ensure_runtime
        from app.infrastructure.ai.knowledge.indexer import rebuild_knowledge_index

        await ensure_runtime()
        await rebuild_knowledge_index()
    except Exception:
        logging.getLogger("tickpatch.ai").exception("AI 助手初始化失败（不影响主服务）")

    async def _kv_cleanup_loop(ev: asyncio.Event) -> None:
        while not ev.is_set():
            try:
                await asyncio.wait_for(ev.wait(), timeout=3600.0)
            except asyncio.TimeoutError:
                await cleanup_expired_kv_entries()

    stop_event = asyncio.Event()
    tasks: list[asyncio.Task] = []
    if settings.enable_background_workers:
        tasks = [
            asyncio.create_task(outbox_worker_loop(stop_event)),
            asyncio.create_task(_kv_cleanup_loop(stop_event)),
            asyncio.create_task(ai_retention_worker_loop(stop_event)),
        ]

    async with mcp_server.session_manager.run():
        try:
            yield
        finally:
            stop_event.set()
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


app = FastAPI(title="TickPatch", version="2.0.0", lifespan=lifespan)

import logging

logger = logging.getLogger(__name__)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Directory-Stale", "Mcp-Session-Id", "WWW-Authenticate"],
)


@app.middleware("http")
async def mcp_oauth_challenge(request: Request, call_next):
    path = request.url.path
    # Normalize trailing slash (/mcp/ -> /mcp) so neither /mcp nor /mcp/ ever triggers a 307 redirect.
    if path == "/mcp/":
        request.scope["path"] = "/mcp"
        path = "/mcp"
    if (path == "/mcp" or path.startswith("/mcp/")) and request.method != "OPTIONS":
        auth = request.headers.get("authorization", "")
        op_hdr = (request.headers.get("x-operator-id") or "").strip()
        issuer = resolve_request_issuer(request)
        resource_meta_url = f"{issuer}/.well-known/oauth-protected-resource/mcp"
        www_auth = (
            f'Bearer error="invalid_token", '
            f'error_description="Authentication required", '
            f'resource_metadata="{resource_meta_url}"'
        )
        if auth.lower().startswith("bearer "):
            raw_token = auth[7:].strip()
            if raw_token.startswith("tp_"):
                emp_id = await AuthService.resolve_token_employee_id(raw_token)
                if not emp_id:
                    logger.warning("MCP auth rejected (tp_ token expired) method=%s path=%s", request.method, path)
                    return JSONResponse(
                        status_code=401,
                        content={"error": "invalid_token", "error_description": "Token 已过期，请重新登录授权"},
                        headers={"WWW-Authenticate": www_auth},
                    )
            else:
                try:
                    claims = verify_access_token(raw_token, expected_issuer=issuer)
                    logger.info("MCP auth ok sub=%s method=%s path=%s", claims.get("sub"), request.method, path)
                except DomainError as exc:
                    logger.warning("MCP auth rejected (JWT invalid): %s method=%s path=%s", exc.message, request.method, path)
                    return JSONResponse(
                        status_code=401,
                        content={"error": "invalid_token", "error_description": "MCP Access Token 无效或已过期"},
                        headers={"WWW-Authenticate": www_auth},
                    )
        elif not op_hdr:
            logger.info("MCP auth challenge (401) method=%s path=%s host=%s", request.method, path, request.headers.get("host"))
            return JSONResponse(
                status_code=401,
                content={"error": "invalid_token", "error_description": "Authentication required"},
                headers={"WWW-Authenticate": www_auth},
            )
    return await call_next(request)


@app.middleware("http")
async def attach_request_id(request: Request, call_next):
    req_id = request.headers.get("X-Request-Id") or f"req_{uuid.uuid4().hex[:8]}"
    request.state.request_id = req_id
    token = set_trace_id(req_id)
    try:
        resp = await call_next(request)
        resp.headers["X-Request-Id"] = req_id
        return resp
    finally:
        reset_trace_id(token)


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    req_id = getattr(request.state, "request_id", "") or f"req_{uuid.uuid4().hex[:8]}"
    logger.exception("Unhandled error method=%s path=%s request_id=%s", request.method, request.url.path, req_id)
    if request.url.path.startswith("/hermes/"):
        return JSONResponse(
            status_code=500,
            content={"ok": False, "error": f"服务内部错误（request_id={req_id}），请稍后重试"},
        )
    return JSONResponse(
        status_code=500,
        content={"error": {"code": "INTERNAL_ERROR", "message": "服务内部错误，请稍后重试", "requestId": req_id}},
    )


app.add_exception_handler(DomainError, domain_error_handler)
app.add_exception_handler(Exception, unhandled_exception_handler)
app.include_router(api_router)
app.include_router(hermes_router)
app.include_router(oauth_router)
app.include_router(ai_router)
# Mount at "/" with streamable_http_path="/mcp" to avoid Starlette's 307 redirect on POST /mcp -> /mcp/.
mcp_http_app = mcp_server.streamable_http_app(
    streamable_http_path="/mcp",
    stateless_http=True,
    json_response=True,
    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
)
app.mount("/", mcp_http_app)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=settings.is_local,
        reload_dirs=["app"] if settings.is_local else None,
        timeout_graceful_shutdown=3,
    )
