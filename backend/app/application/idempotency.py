from __future__ import annotations

import hashlib
import json
from datetime import timedelta
from typing import Any

from app.domain.common import DomainError, ensure_aware_dt, utc_now
from app.infrastructure.orm.models import IdempotencyRecordModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession


def compute_request_hash(payload: dict[str, Any]) -> str:
    canonical = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def check_idempotency(
    session: AsyncSession,
    actor_id: int | None,
    idempotency_key: str | None,
    payload: dict[str, Any],
) -> tuple[int, dict[str, Any]] | None:
    if not idempotency_key or actor_id is None:
        return None
    rec = await session.scalar(
        select(IdempotencyRecordModel).where(
            IdempotencyRecordModel.actor_id == actor_id,
            IdempotencyRecordModel.idempotency_key == idempotency_key,
        )
    )
    if not rec:
        return None
    expires_at = ensure_aware_dt(rec.expires_at)
    if expires_at is not None and expires_at < utc_now():
        await session.delete(rec)
        await session.flush()
        return None
    req_hash = compute_request_hash(payload)
    if rec.request_hash != req_hash:
        raise DomainError(
            "IDEMPOTENCY_KEY_REUSED",
            "相同的 Idempotency-Key 被用于不同参数的请求",
            status_code=409,
            suggestion="请更换新的 UUID 作为 Idempotency-Key 后重试",
        )
    return rec.status_code, rec.response_body


async def save_idempotency(
    session: AsyncSession,
    actor_id: int | None,
    idempotency_key: str | None,
    payload: dict[str, Any],
    status_code: int,
    response_body: dict[str, Any],
) -> None:
    if not idempotency_key or actor_id is None:
        return
    existing = await session.scalar(
        select(IdempotencyRecordModel).where(
            IdempotencyRecordModel.actor_id == actor_id,
            IdempotencyRecordModel.idempotency_key == idempotency_key,
        )
    )
    req_hash = compute_request_hash(payload)
    exp = utc_now() + timedelta(hours=24)
    if existing:
        existing.request_hash = req_hash
        existing.status_code = status_code
        existing.response_body = response_body
        existing.expires_at = exp
    else:
        session.add(
            IdempotencyRecordModel(
                actor_id=actor_id,
                idempotency_key=idempotency_key,
                request_hash=req_hash,
                status_code=status_code,
                response_body=response_body,
                expires_at=exp,
            )
        )
