from __future__ import annotations

import asyncio
import hashlib
import logging
from datetime import date, datetime
from typing import Any

from app.adapters.outbound.employee_client import EmployeeDirectoryClient
from app.application.helpers import invalidate_actor_cache, invalidate_employees_cache
from app.domain.common import utc_now
from app.infrastructure.db import AsyncSessionLocal, is_sqlite_engine
from app.infrastructure.orm.models import (
    AssignmentModel,
    DepartmentModel,
    EmployeeModel,
    IssueModel,
    McpSessionModel,
    MemberProfileModel,
    NotificationModel,
    OrgNodeModel,
    SyncStateModel,
)
from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger("tickpatch.employee_sync")
ADVISORY_LOCK_ID = 9001001
_LOCAL_SYNC_LOCK = asyncio.Lock()


def _dialect_insert(model):
    return sqlite_insert(model) if is_sqlite_engine() else pg_insert(model)


AVATAR_PALETTE = [
    "bg-indigo-600",
    "bg-blue-600",
    "bg-emerald-600",
    "bg-violet-600",
    "bg-amber-600",
    "bg-rose-600",
    "bg-sky-600",
    "bg-teal-600",
]


def _pick_avatar_bg(emp_key: str) -> str:
    idx = int(hashlib.md5(emp_key.encode("utf-8")).hexdigest()[:8], 16) % len(AVATAR_PALETTE)
    return AVATAR_PALETTE[idx]


def _parse_date(raw: str | None) -> date | None:
    if not raw:
        return None
    try:
        return date.fromisoformat(str(raw)[:10])
    except ValueError:
        return None


async def _upsert_sync_state(
    session: AsyncSession,
    *,
    key: str,
    now: datetime,
    etag: str = "",
    cursor: str = "",
    error: str = "",
) -> SyncStateModel:
    state = await session.scalar(select(SyncStateModel).where(SyncStateModel.key == key))
    if not state:
        state = SyncStateModel(key=key)
        session.add(state)
    state.cursor = cursor
    if error:
        state.last_error = error
        state.consecutive_failures = (state.consecutive_failures or 0) + 1
    else:
        state.last_success_at = now
        state.etag = etag or state.etag or ""
        state.last_error = ""
        state.consecutive_failures = 0
    return state


async def _sync_employees_pipeline(session: AsyncSession, now: datetime) -> tuple[int, int, int, str]:
    """
    流水线 1：GET /v1/employees 分页拉取 -> 校验 -> 按 external_id Upsert & 离职物理删除 -> 级联自动建档。
    返回 (处理在职员工总数, 新建档案数, 物理删除离职人数, etag)。
    """
    total = 0
    new_profiles = 0
    deleted_inactive = 0
    latest_etag = ""
    inactive_ext_ids: set[str] = set()
    cursor: str | int | None = None
    seen_cursors: set[str] = set()

    while True:
        page = await EmployeeDirectoryClient.fetch_page(cursor=cursor, limit=100)
        if page.get("etag"):
            latest_etag = str(page["etag"]).strip()
        items = page.get("items") or []
        if not items:
            break

        for item in items:
            if not isinstance(item, dict) or not item.get("id"):
                logger.warning("Skipping invalid employee item without id: %r", item)
                continue

            ext_id = str(item["id"]).strip()
            status = (item.get("status") or "active").strip().lower()

            if status != "active":
                inactive_ext_ids.add(ext_id)
                continue

            name = (item.get("name") or ext_id).strip()
            username = (item.get("username") or ext_id).strip()
            emp_no = (item.get("employeeNo") or item.get("employee_no") or ext_id.upper()).strip()
            wecom_userid = str(item.get("wecom_userid") or item.get("wecomUserId") or "").strip()
            phone = str(item.get("phone") or item.get("mobile") or "").strip()
            department = (item.get("department") or "研发中心").strip() or "研发中心"
            title = (item.get("title") or "").strip()
            if "wecomReady" in item:
                wecom_ready = bool(item.get("wecomReady"))
            else:
                wecom_ready = bool((wecom_userid or item.get("wecom_open_userid")) and not item.get("wecom_disabled"))
            joined_at = _parse_date(item.get("onboard_date") or item.get("joinedAt"))
            avatar_bg = _pick_avatar_bg(ext_id)

            stmt = (
                _dialect_insert(EmployeeModel)
                .values(
                    external_id=ext_id,
                    employee_no=emp_no,
                    wecom_userid=wecom_userid,
                    phone=phone,
                    name=name,
                    username=username,
                    department=department,
                    title=title,
                    avatar_bg=avatar_bg,
                    status=status,
                    wecom_ready=wecom_ready,
                    joined_at=joined_at,
                    synced_at=now,
                )
                .on_conflict_do_update(
                    index_elements=[EmployeeModel.external_id],
                    set_={
                        "employee_no": emp_no,
                        "wecom_userid": wecom_userid,
                        "phone": phone,
                        "name": name,
                        "department": department,
                        "title": title,
                        "status": status,
                        "wecom_ready": wecom_ready,
                        "joined_at": joined_at,
                        "synced_at": now,
                    },
                )
            )
            await session.execute(stmt)
            emp_id = await session.scalar(select(EmployeeModel.id).where(EmployeeModel.external_id == ext_id))
            if emp_id is not None:
                prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp_id))
                if not prof:
                    session.add(
                        MemberProfileModel(
                            employee_id=emp_id,
                            role=title or "研发工程师",
                            tag_ids=[],
                            mcp_enabled=True,
                        )
                    )
                    new_profiles += 1
            total += 1

        next_cursor = page.get("next_cursor")
        if next_cursor is None or str(next_cursor) == "" or str(next_cursor) in seen_cursors:
            break
        seen_cursors.add(str(next_cursor))
        cursor = next_cursor

    inactive_ids: set[int] = set()
    if inactive_ext_ids:
        rows = (
            await session.execute(select(EmployeeModel.id).where(EmployeeModel.external_id.in_(list(inactive_ext_ids))))
        ).scalars().all()
        inactive_ids.update(rows)

    existing_inactive = (
        await session.execute(select(EmployeeModel.id).where(EmployeeModel.status != "active"))
    ).scalars().all()
    inactive_ids.update(existing_inactive)

    admin_id = await session.scalar(select(EmployeeModel.id).where(EmployeeModel.external_id == "admin"))
    if admin_id is not None:
        inactive_ids.discard(admin_id)

    if inactive_ids:
        protected_reporters = set(
            (
                await session.execute(
                    select(IssueModel.reporter_id).where(IssueModel.reporter_id.in_(list(inactive_ids)))
                )
            ).scalars().all()
        )
        if protected_reporters:
            logger.warning(
                "Skipped physical deletion for inactive employees still referenced as issue reporters: %s",
                sorted(protected_reporters),
            )
        deletable_ids = list(inactive_ids - protected_reporters)
        if deletable_ids:
            await session.execute(delete(MemberProfileModel).where(MemberProfileModel.employee_id.in_(deletable_ids)))
            await session.execute(delete(McpSessionModel).where(McpSessionModel.employee_id.in_(deletable_ids)))
            await session.execute(delete(AssignmentModel).where(AssignmentModel.employee_id.in_(deletable_ids)))
            await session.execute(delete(NotificationModel).where(NotificationModel.recipient_id.in_(deletable_ids)))
            res = await session.execute(delete(EmployeeModel).where(EmployeeModel.id.in_(deletable_ids)))
            deleted_inactive = int(res.rowcount or 0)

    return total, new_profiles, deleted_inactive, latest_etag


async def _sync_departments_pipeline(session: AsyncSession, now: datetime) -> tuple[int, str]:
    """流水线 2：GET /v1/departments 拉取 -> 校验 -> 按 department 唯一键 Upsert 至 iot_department。"""
    resp = await EmployeeDirectoryClient.fetch_departments()
    if resp.get("mock"):
        return 0, ""
    etag = str(resp.get("etag") or "").strip()
    items = resp.get("items") or []
    active_paths: list[str] = []

    for item in items:
        if not isinstance(item, dict) or not item.get("department"):
            continue
        full_dept = str(item["department"]).strip()
        parts = [p.strip() for p in full_dept.split("/") if p.strip()]
        short_name = parts[-1] if parts else full_dept
        parent_dept = "/".join(parts[:-1]) if len(parts) > 1 else ""
        member_count = int(item.get("count") or 0)
        active_paths.append(full_dept)

        stmt = (
            _dialect_insert(DepartmentModel)
            .values(
                department=full_dept,
                parent_department=parent_dept,
                name=short_name,
                member_count=member_count,
                etag=etag,
                synced_at=now,
            )
            .on_conflict_do_update(
                index_elements=[DepartmentModel.department],
                set_={
                    "parent_department": parent_dept,
                    "name": short_name,
                    "member_count": member_count,
                    "etag": etag,
                    "synced_at": now,
                },
            )
        )
        await session.execute(stmt)

    if active_paths:
        await session.execute(delete(DepartmentModel).where(DepartmentModel.department.notin_(active_paths)))
    return len(active_paths), etag


async def _sync_org_tree_pipeline(session: AsyncSession, now: datetime) -> tuple[int, str]:
    """流水线 3：GET /v1/org/tree 拉取 -> 递归展平校验 -> 按 full_path 父到子顺序 Upsert 至 iot_org_node。"""
    resp = await EmployeeDirectoryClient.fetch_org_tree()
    if resp.get("mock"):
        return 0, ""
    etag = str(resp.get("etag") or "").strip()
    roots = resp.get("items") or []

    flattened: list[dict[str, Any]] = []

    def _walk(nodes: list[dict[str, Any]], parent_path: str, depth: int) -> None:
        for idx, node in enumerate(nodes):
            if not isinstance(node, dict) or not node.get("name"):
                continue
            name = str(node["name"]).strip()
            full_path = f"{parent_path}/{name}" if parent_path else name
            flattened.append(
                {
                    "parent_path": parent_path,
                    "name": name,
                    "full_path": full_path,
                    "depth": depth,
                    "sort": idx,
                    "member_count": int(node.get("count") or 0),
                }
            )
            children = node.get("children") or []
            if isinstance(children, list) and children:
                _walk(children, full_path, depth + 1)

    _walk(roots, "", 0)

    active_paths: list[str] = []
    id_by_path: dict[str, int] = {}
    for rec in flattened:
        active_paths.append(rec["full_path"])
        parent_id = id_by_path.get(rec["parent_path"]) if rec["parent_path"] else None
        stmt = (
            _dialect_insert(OrgNodeModel)
            .values(
                parent_id=parent_id,
                name=rec["name"],
                full_path=rec["full_path"],
                depth=rec["depth"],
                sort=rec["sort"],
                member_count=rec["member_count"],
                etag=etag,
                synced_at=now,
            )
            .on_conflict_do_update(
                index_elements=[OrgNodeModel.full_path],
                set_={
                    "parent_id": parent_id,
                    "name": rec["name"],
                    "depth": rec["depth"],
                    "sort": rec["sort"],
                    "member_count": rec["member_count"],
                    "etag": etag,
                    "synced_at": now,
                },
            )
        )
        await session.execute(stmt)
        nid = await session.scalar(select(OrgNodeModel.id).where(OrgNodeModel.full_path == rec["full_path"]))
        if nid is not None:
            id_by_path[rec["full_path"]] = nid

    if active_paths:
        await session.execute(delete(OrgNodeModel).where(OrgNodeModel.full_path.notin_(active_paths)))
    return len(active_paths), etag


async def run_employee_sync_once(session: AsyncSession) -> dict:
    use_sqlite = is_sqlite_engine()
    if use_sqlite:
        if _LOCAL_SYNC_LOCK.locked():
            return {"skipped": True, "reason": "lock_held"}
        await _LOCAL_SYNC_LOCK.acquire()
    else:
        locked = await session.scalar(text("SELECT pg_try_advisory_lock(:id)"), {"id": ADVISORY_LOCK_ID})
        if not locked:
            return {"skipped": True, "reason": "lock_held"}

    now = utc_now()
    emp_total = 0
    new_profiles = 0
    deleted_inactive = 0
    dept_total = 0
    org_total = 0
    latest_etag = ""

    try:
        emp_total, new_profiles, deleted_inactive, emp_etag = await _sync_employees_pipeline(session, now)
        dept_total, dept_etag = await _sync_departments_pipeline(session, now)
        org_total, org_etag = await _sync_org_tree_pipeline(session, now)

        latest_etag = emp_etag or dept_etag or org_etag
        await _upsert_sync_state(session, key="employee_directory", now=now, etag=emp_etag or latest_etag)
        await _upsert_sync_state(session, key="departments", now=now, etag=dept_etag or latest_etag)
        await _upsert_sync_state(session, key="org_tree", now=now, etag=org_etag or latest_etag)

        await session.commit()
        invalidate_employees_cache()
        invalidate_actor_cache()
        return {
            "syncedAt": now.isoformat(),
            "etag": latest_etag,
            "total": emp_total,
            "newProfiles": new_profiles,
            "deletedInactive": deleted_inactive,
            "departments": dept_total,
            "orgNodes": org_total,
            "stale": False,
        }
    except Exception as exc:
        logger.exception("Employee/Org directory sync failed")
        state = await _upsert_sync_state(session, key="employee_directory", now=now, error=str(exc))
        await session.commit()
        return {
            "syncedAt": None,
            "etag": state.etag or "",
            "total": emp_total,
            "deletedInactive": deleted_inactive,
            "departments": dept_total,
            "orgNodes": org_total,
            "stale": state.consecutive_failures >= 3,
            "error": str(exc),
        }
    finally:
        if use_sqlite:
            if _LOCAL_SYNC_LOCK.locked():
                _LOCAL_SYNC_LOCK.release()
        else:
            await session.execute(text("SELECT pg_advisory_unlock(:id)"), {"id": ADVISORY_LOCK_ID})


async def employee_sync_loop(stop_event: asyncio.Event) -> None:
    while not stop_event.is_set():
        try:
            async with AsyncSessionLocal() as session:
                await run_employee_sync_once(session)
        except Exception as exc:
            logger.warning("Employee sync error: %s", exc)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=600.0)
        except asyncio.TimeoutError:
            pass
