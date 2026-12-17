from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import asyncpg
from sqlalchemy.engine import make_url

ROOT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT_DIR / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings
from app.infrastructure.db import Base, engine
from app.infrastructure.migrations import (
    migrate_app_project_lead_to_weimingwei,
    migrate_employee_password_hash,
    migrate_employee_wecom_userid,
    migrate_ensure_public_project,
    migrate_issue_detail_to_text,
    migrate_issue_list_indexes,
    migrate_issue_workflow_mode,
    migrate_pk_associations,
    migrate_project_parent_id,
    migrate_project_version_tag,
    migrate_remove_demo_employees,
    migrate_split_issue_detail,
    migrate_sync_state_etag,
    sync_all_table_and_column_comments,
)
from app.infrastructure.orm import models  # noqa: F401


async def ensure_database_exists() -> str:
    url = make_url(settings.database_url)
    if not url.drivername.startswith("postgresql"):
        raise RuntimeError(f"当前 DATABASE_URL 不是 PostgreSQL：{settings.database_url}")
    db_name = url.database or "iot_tickpatch"
    conn = await asyncpg.connect(
        host=url.host,
        port=url.port or 5432,
        user=url.username,
        password=url.password,
        database="postgres",
        timeout=10,
        ssl=False,
    )
    try:
        exists = await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", db_name)
        if not exists:
            await conn.execute(f'CREATE DATABASE "{db_name}"')
            print(f"已创建 PostgreSQL 数据库: {db_name}")
        else:
            print(f"PostgreSQL 数据库已存在: {db_name}")
    finally:
        await conn.close()
    return db_name


async def init_schema_and_seed() -> None:
    await ensure_database_exists()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await migrate_issue_detail_to_text(conn)
        await migrate_split_issue_detail(conn)
        await migrate_project_version_tag(conn)
        await migrate_project_parent_id(conn)
        await migrate_issue_workflow_mode(conn)
        await migrate_employee_password_hash(conn)
        await migrate_employee_wecom_userid(conn)
        await migrate_remove_demo_employees(conn)
        await migrate_app_project_lead_to_weimingwei(conn)
        await migrate_ensure_public_project(conn)
        await migrate_sync_state_etag(conn)
        await migrate_pk_associations(conn)
        await migrate_issue_list_indexes(conn)
        await sync_all_table_and_column_comments(conn)
    print("表结构与迁移完成（仅初始化 admin 账号与 PUB 公共项目，未写入 Demo 数据）")
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(init_schema_and_seed())
