from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import Enum

from app.domain.common import utc_now
from app.domain.issue import Issue
from app.domain.member import Employee


class NotificationStatus(str, Enum):
    PENDING = "PENDING"
    SENT = "SENT"
    FAILED = "FAILED"
    SKIPPED = "SKIPPED"


# 每条通知仅自动发送一次，不进行自动重试（发送成功后亦禁止重试）
MAX_NOTIFICATION_ATTEMPTS = 1
RETRY_BACKOFF_SECONDS: tuple[int, ...] = ()
RATE_LIMIT_BACKOFF_SECONDS: tuple[int, ...] = ()


@dataclass
class NotificationRecord:
    event_id: int
    issue_id: int
    recipient_id: int
    kind: str
    status: str
    idempotency_key: str
    attempts: int = 0
    next_retry_at: datetime = field(default_factory=utc_now)
    external_request_id: str = ""
    last_error: str = ""

    @staticmethod
    def build_idempotency_key(event_id: int, recipient_id: int) -> str:
        raw = f"{event_id}:{recipient_id}".encode("utf-8")
        return hashlib.sha256(raw).hexdigest()


class NotificationPolicy:
    """Computes outbox notification records inside the same DB transaction."""

    @staticmethod
    def build_records(
        *,
        event_id: int,
        issue: Issue,
        kind: str,
        operator_id: int | None,
        recipient_ids: list[int],
        employees_by_id: dict[int, Employee],
        now: datetime | None = None,
    ) -> list[NotificationRecord]:
        ts = now or utc_now()
        records: list[NotificationRecord] = []
        seen: set[int] = set()
        for rid in recipient_ids:
            if not rid or rid in seen:
                continue
            if operator_id is not None and rid == operator_id and kind in ("COMMENTED", "CLAIMED"):
                continue
            seen.add(rid)
            emp = employees_by_id.get(rid)
            if not issue.notify_enabled:
                status = NotificationStatus.SKIPPED.value
                reason = "工单已关闭消息通知开关"
            elif emp is None or emp.status != "active":
                status = NotificationStatus.SKIPPED.value
                reason = "员工不存在或已离职"
            elif not emp.wecom_ready:
                status = NotificationStatus.SKIPPED.value
                reason = "员工未绑定企微接收通道"
            else:
                status = NotificationStatus.PENDING.value
                reason = ""

            records.append(
                NotificationRecord(
                    event_id=event_id,
                    issue_id=issue.id or 0,
                    recipient_id=rid,
                    kind=kind,
                    status=status,
                    idempotency_key=NotificationRecord.build_idempotency_key(event_id, rid),
                    next_retry_at=ts,
                    last_error=reason,
                )
            )
        return records

    @staticmethod
    def next_retry_time(attempts: int, now: datetime | None = None, *, rate_limited: bool = False) -> datetime | None:
        schedule = RATE_LIMIT_BACKOFF_SECONDS if rate_limited else RETRY_BACKOFF_SECONDS
        if attempts >= len(schedule):
            return None
        ts = now or utc_now()
        return ts + timedelta(seconds=schedule[attempts])
