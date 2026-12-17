from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from typing import Any

TZ_SHANGHAI = timezone(timedelta(hours=8))


def utc_now() -> datetime:
    """Return current timezone-aware datetime in UTC+8 (matching business spec)."""
    return datetime.now(TZ_SHANGHAI)


def ensure_aware_dt(dt: datetime | None) -> datetime | None:
    """Normalize offset-naive datetimes (e.g. from SQLite) to UTC+8 timezone-aware datetimes."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=TZ_SHANGHAI)
    return dt.astimezone(TZ_SHANGHAI)


def today_ymd(ref: datetime | None = None) -> date:
    """Return current date in UTC+8."""
    dt = ensure_aware_dt(ref) or utc_now()
    return dt.astimezone(TZ_SHANGHAI).date()


def format_shanghai_iso(dt: datetime | None) -> str | None:
    """Serialize datetime to UTC+8 ISO-8601 string (converts PostgreSQL UTC TIMESTAMPTZ to Beijing time)."""
    aware = ensure_aware_dt(dt)
    return aware.isoformat() if aware else None


class Channel(str, Enum):
    WEB = "WEB"
    WECOM_BOT = "WECOM_BOT"
    MCP = "MCP"
    SYSTEM = "SYSTEM"


@dataclass(frozen=True)
class ActorContext:
    """Unified caller identity and channel context across Web, MCP, and WeCom Bot."""

    employee_id: int | None
    employee_name: str = ""
    role: str = ""
    channel: Channel = Channel.WEB
    client_name: str = "web"
    request_id: str = ""
    mcp_enabled: bool = True
    is_active: bool = True
    is_super_admin: bool = False


class DomainError(Exception):
    """Actionable domain exception mapped uniformly to HTTP/MCP/Hermes error payloads."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int = 400,
        detail: dict[str, Any] | None = None,
        suggestion: str = "",
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.detail = detail or {}
        self.suggestion = suggestion
