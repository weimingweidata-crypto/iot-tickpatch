"""AI 保留清理 worker：每小时执行 purge_expired（stop_event 循环模式）。"""
from __future__ import annotations

import asyncio
import logging

from app.ai.application.retention import purge_expired

logger = logging.getLogger("tickpatch.ai.retention")


async def ai_retention_worker_loop(stop_event: asyncio.Event) -> None:
    from app.application.ai_integration import ensure_runtime

    rt = await ensure_runtime()
    while not stop_event.is_set():
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=3600.0)
        except asyncio.TimeoutError:
            try:
                stats = await purge_expired(rt)
                if any(stats.values()):
                    logger.info("AI 保留清理: %s", stats)
            except Exception:  # pragma: no cover
                logger.exception("AI 保留清理失败")
