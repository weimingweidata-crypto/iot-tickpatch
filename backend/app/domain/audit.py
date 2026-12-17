from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum

from app.domain.common import utc_now


class AuditAction(str, Enum):
    CREATE = "CREATE"
    UPDATE = "UPDATE"
    DELETE = "DELETE"


class AuditModule(str, Enum):
    ISSUE = "ISSUE"
    PROJECT = "PROJECT"
    TAG = "TAG"
    CONFIG = "CONFIG"


@dataclass
class PlatformAuditLog:
    id: str
    operator_id: str
    action: str
    module: str
    target_key: str
    target_name: str
    summary: str
    target_issue_id: int | None = None
    created_at: datetime = field(default_factory=utc_now)
