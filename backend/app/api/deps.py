from __future__ import annotations

import uuid

from app.application.auth_svc import AuthService
from app.application.helpers import load_actor_context
from app.domain.common import ActorContext, Channel, DomainError
from app.infrastructure.db import get_db
from fastapi import Depends, Header, Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession


def get_request_id(request: Request) -> str:
    return getattr(request.state, "request_id", None) or request.headers.get("X-Request-Id") or f"req_{uuid.uuid4().hex[:8]}"


def extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip() or None
    return None


async def get_actor(
    request: Request,
    authorization: str | None = Header(default=None, alias="Authorization"),
    x_operator_id: str | None = Header(default=None, alias="X-Operator-Id"),
    db: AsyncSession = Depends(get_db),
) -> ActorContext:
    token = extract_bearer_token(authorization)
    if token:
        emp_id = await AuthService.resolve_token_employee_id(token)
        if not emp_id:
            raise DomainError("UNAUTHORIZED", "登录状态已过期，请重新登录", status_code=401)
        return await load_actor_context(
            db,
            emp_id,
            channel=Channel.WEB,
            client_name="web",
            request_id=get_request_id(request),
        )
    fallback_id = (x_operator_id or "").strip() or "admin"
    return await load_actor_context(
        db,
        fallback_id,
        channel=Channel.WEB,
        client_name="web",
        request_id=get_request_id(request),
    )


def parse_if_match(if_match: str | None) -> int:
    if not if_match:
        raise DomainError("IF_MATCH_REQUIRED", "写操作必须携带 If-Match 请求头（rowVersion）", status_code=428, suggestion="请携带当前工单的 rowVersion 重试")
    clean = if_match.strip().strip('"').removeprefix("W/").strip('"')
    try:
        return int(clean)
    except ValueError as exc:
        raise DomainError("INVALID_IF_MATCH", "If-Match 必须为整数版本号", status_code=400) from exc


def domain_error_handler(request: Request, exc: DomainError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": {
                "code": exc.code,
                "message": exc.message,
                "detail": exc.detail,
                "suggestion": exc.suggestion,
                "requestId": get_request_id(request),
            }
        },
    )
