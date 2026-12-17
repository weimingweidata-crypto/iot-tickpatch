from __future__ import annotations

import uuid

import pytest_asyncio
from app.application.issue_svc import IssueService
from app.domain.common import ActorContext, Channel
from app.infrastructure.db import AsyncSessionLocal, Base, engine, is_sqlite_engine
from app.infrastructure.migrations import (
    migrate_app_project_lead_to_weimingwei,
    migrate_employee_password_hash,
    migrate_employee_wecom_userid,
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
from app.infrastructure.orm.models import EmployeeModel, MemberProfileModel, TagModel
from app.infrastructure.redis_client import (
    cleanup_expired_kv_entries,
    clear_local_kv_caches,
    redis_delete,
    redis_get_json,
    redis_set_json,
)
from app.infrastructure.seed import seed_demo_data
from sqlalchemy import select, text


@pytest_asyncio.fixture(scope="module")
async def embedded_db():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as session:
        await seed_demo_data(session, force_reset=True)
    yield
    await engine.dispose()


async def test_sqlite_wal_foreign_keys_and_all_20_tables_integer_pk(embedded_db):
    assert is_sqlite_engine() is True
    async with AsyncSessionLocal() as session:
        journal_mode = (await session.execute(text("PRAGMA journal_mode"))).scalar()
        fk_enabled = (await session.execute(text("PRAGMA foreign_keys"))).scalar()
        tables = [
            r[0]
            for r in (
                await session.execute(
                    text("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
                )
            ).fetchall()
        ]
        assert len(tables) == 20
        for tbl in tables:
            cols = (await session.execute(text(f'PRAGMA table_info("{tbl}")'))).fetchall()
            pk_cols = [(c[1], str(c[2]).upper()) for c in cols if c[5] > 0]
            assert pk_cols == [("id", "INTEGER")], f"表 {tbl} 主键应为单列 INTEGER id，实际: {pk_cols}"
    assert str(journal_mode).lower() == "wal"
    assert int(fk_enabled) == 1


async def test_all_startup_migrations_idempotent_on_sqlite(embedded_db):
    async with engine.begin() as conn:
        for _ in range(2):
            await migrate_issue_detail_to_text(conn)
            await migrate_split_issue_detail(conn)
            await migrate_project_version_tag(conn)
            await migrate_project_parent_id(conn)
            await migrate_issue_workflow_mode(conn)
            await migrate_employee_password_hash(conn)
            await migrate_employee_wecom_userid(conn)
            await migrate_remove_demo_employees(conn)
            await migrate_app_project_lead_to_weimingwei(conn)
            await migrate_sync_state_etag(conn)
            await migrate_pk_associations(conn)
            await migrate_issue_list_indexes(conn)
            await sync_all_table_and_column_comments(conn)


async def test_embedded_kv_store_persists_across_cache_clear_and_expires(embedded_db):
    key = f"auth:token:{uuid.uuid4().hex}"
    payload = {"employeeId": 1, "username": "admin"}

    await redis_set_json(key, payload, ttl_seconds=60)
    clear_local_kv_caches()
    restored = await redis_get_json(key)
    assert restored == payload

    exp_key = f"auth:token:expired:{uuid.uuid4().hex}"
    await redis_set_json(exp_key, {"employeeId": 1}, ttl_seconds=-1)
    clear_local_kv_caches()
    assert await redis_get_json(exp_key) is None
    await cleanup_expired_kv_entries()

    await redis_delete(key)
    clear_local_kv_caches()
    assert await redis_get_json(key) is None


async def test_sqlite_tag_filter_and_issue_detail_json_helpers(embedded_db):
    async with AsyncSessionLocal() as session:
        admin = await session.scalar(select(EmployeeModel).where(EmployeeModel.external_id == "admin"))
        assert admin is not None and isinstance(admin.id, int)
        tag = await session.scalar(select(TagModel).where(TagModel.name == "蓝牙"))
        assert tag is not None and isinstance(tag.id, int)

        prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == admin.id))
        assert prof is not None
        prof.tag_ids = [tag.id]
        await session.commit()

        actor = ActorContext(
            employee_id=admin.id,
            employee_name="系统管理员",
            role="超级管理员",
            channel=Channel.WEB,
            client_name="pytest",
            is_super_admin=True,
        )
        res = await IssueService.list_issues(session, actor, tag_id=tag.id, limit=50)
        assert res["total"] >= 1

        det = await IssueService.get_issue_detail(session, "APP-101", actor, include_images=False)
        assert det["issue"]["key"] == "APP-101"
        assert isinstance(det["issue"]["projectId"], int)
        assert isinstance(det["issue"]["reporterId"], int)
