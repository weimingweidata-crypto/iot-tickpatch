"""AI 助手表迁移（幂等）：create_all + FTS5 虚表。"""
from __future__ import annotations

from app.infrastructure.ai.orm_models import FTS_STATEMENTS
from app.infrastructure.db import Base
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection


async def migrate_ai_tables(conn: AsyncConnection) -> None:
    """幂等建齐 AI 六表与 FTS 虚表（SQLite 才建 FTS）。"""
    ai_tables = [t for t in Base.metadata.sorted_tables if t.name.startswith("ai_")]
    await conn.run_sync(lambda sync_conn: Base.metadata.create_all(sync_conn, tables=ai_tables))
    if conn.dialect.name == "sqlite":
        for stmt in FTS_STATEMENTS:
            await conn.execute(text(stmt))
