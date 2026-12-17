from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from app.application.helpers import load_actor_context, model_to_project
from app.application.issue_svc import IssueService
from app.application.meta_config_notify_svc import ConfigService
from app.domain.common import Channel, DomainError, utc_now
from app.domain.workflow import is_done_status
from app.infrastructure.db import AsyncSessionLocal
from app.infrastructure.orm.models import IssueModel, ProjectModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger("tickpatch.autoclose_worker")


async def run_autoclose_once(session: AsyncSession) -> list[str]:
    cfg = await ConfigService.get_config(session)
    days = int(cfg.get("autoCloseDays", 3))
    cutoff = utc_now() - timedelta(days=days)

    stmt = select(IssueModel).where(
        IssueModel.status == "RESOLVED",
        IssueModel.resolved_at.is_not(None),
        IssueModel.resolved_at <= cutoff,
    )
    candidates = list((await session.execute(stmt)).scalars().all())
    if not candidates:
        return []

    projects = {p.id: model_to_project(p) for p in (await session.execute(select(ProjectModel))).scalars().all()}
    sys_actor = await load_actor_context(session, None, channel=Channel.SYSTEM, client_name="autoclose-worker")
    closed_keys: list[str] = []

    for m in candidates:
        proj = projects.get(m.project_id)
        if not proj or not proj.is_node_enabled("CLOSED"):
            continue
        kids = (await session.execute(select(IssueModel).where(IssueModel.parent_issue_id == m.id))).scalars().all()
        if any(not is_done_status(k.status, proj.workflow) for k in kids):
            continue
        try:
            await IssueService.transition_issue(
                session,
                m.key,
                sys_actor,
                m.row_version,
                target="CLOSED",
                note=f"已解决超过 {days} 天，系统自动关闭",
                is_auto=True,
            )
            closed_keys.append(m.key)
        except DomainError as exc:
            logger.info("Skip autoclose for %s: %s", m.key, exc.code)
    return closed_keys


async def autoclose_worker_loop(stop_event: asyncio.Event) -> None:
    while not stop_event.is_set():
        try:
            async with AsyncSessionLocal() as session:
                await run_autoclose_once(session)
        except Exception as exc:
            logger.warning("Autoclose worker error: %s", exc)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=3600.0)
        except asyncio.TimeoutError:
            pass
