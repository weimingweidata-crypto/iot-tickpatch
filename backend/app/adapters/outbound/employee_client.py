from __future__ import annotations

import logging

import httpx
from app.config import settings

logger = logging.getLogger("tickpatch.employee_client")


class EmployeeDirectoryClient:
    """Outbound client for corporate employee directory, departments, and org tree sync."""

    @staticmethod
    def _auth() -> tuple[str, str] | None:
        return (settings.employee_client_id, settings.employee_client_secret) if settings.employee_client_id else None

    @staticmethod
    async def fetch_page(cursor: str | int | None = None, limit: int = 100) -> dict:
        if not settings.employee_service_url:
            logger.info("EMPLOYEE_SERVICE_URL not configured; returning local-sync noop")
            return {"items": [], "next_cursor": None, "mock": True}

        params: dict[str, str | int] = {"limit": limit}
        if cursor is not None and str(cursor) != "":
            params["cursor"] = str(cursor)

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{settings.employee_service_url.rstrip('/')}/v1/employees",
                params=params,
                auth=EmployeeDirectoryClient._auth(),
            )
            resp.raise_for_status()
            return resp.json()

    @staticmethod
    async def fetch_departments() -> dict:
        if not settings.employee_service_url:
            return {"items": [], "etag": "", "mock": True}

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{settings.employee_service_url.rstrip('/')}/v1/departments",
                auth=EmployeeDirectoryClient._auth(),
            )
            resp.raise_for_status()
            return resp.json()

    @staticmethod
    async def fetch_org_tree() -> dict:
        if not settings.employee_service_url:
            return {"items": [], "etag": "", "mock": True}

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{settings.employee_service_url.rstrip('/')}/v1/org/tree",
                auth=EmployeeDirectoryClient._auth(),
            )
            resp.raise_for_status()
            return resp.json()
