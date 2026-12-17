from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path
from typing import Any

from sqlalchemy import event, select, text
from sqlalchemy.ext.asyncio import create_async_engine

# 确保可从仓库根目录或 backend 目录直接运行
BACKEND_DIR = Path(__file__).resolve().parents[1]
ROOT_DIR = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.infrastructure.db import Base  # noqa: E402
from app.infrastructure.orm import models  # noqa: E401, E402

# 按外键拓扑顺序迁移，确保目标 SQLite 外键完整一致
TABLES_IN_ORDER: list[str] = [
    "iot_tag_group",
    "iot_tag",
    "iot_employee",
    "iot_member_profile",
    "iot_department",
    "iot_org_node",
    "iot_project",
    "iot_issue",
    "iot_issue_detail",
    "iot_assignment",
    "iot_ticket_event",
    "iot_platform_audit_log",
    "iot_notification",
    "iot_mcp_session",
    "iot_idempotency_record",
    "iot_command_action_log",
    "iot_sync_state",
    "iot_workflow_template",
    "iot_app_config",
    "iot_kv_store",
]


def _default_pg_url() -> str:
    env_pg = (os.getenv("PG_DATABASE_URL") or "").strip()
    if env_pg:
        return env_pg
    env_file = ROOT_DIR / ".env"
    if env_file.is_file():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if s.startswith("DATABASE_URL=") and "postgresql" in s:
                return s.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


async def migrate_pg_to_sqlite(pg_url: str, sqlite_path: Path, *, overwrite: bool = False) -> None:
    if not pg_url or not pg_url.startswith("postgresql"):
        raise ValueError("请通过 --pg-url 或环境变量 PG_DATABASE_URL 提供合法的 postgresql+asyncpg:// 连接串")

    sqlite_path = sqlite_path.expanduser().resolve()
    sqlite_path.parent.mkdir(parents=True, exist_ok=True)
    if sqlite_path.exists():
        if not overwrite:
            raise FileExistsError(f"目标 SQLite 文件已存在：{sqlite_path}（如需覆盖请加 --overwrite）")
        for suffix in ("", "-wal", "-shm"):
            p = Path(f"{sqlite_path}{suffix}")
            if p.exists():
                p.unlink()

    sqlite_url = f"sqlite+aiosqlite:///{sqlite_path.as_posix()}"
    pg_engine = create_async_engine(pg_url, echo=False)
    sq_engine = create_async_engine(sqlite_url, echo=False, connect_args={"timeout": 30})

    @event.listens_for(sq_engine.sync_engine, "connect")
    def _on_connect(dbapi_conn, _rec) -> None:
        cur = dbapi_conn.cursor()
        try:
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA synchronous=NORMAL")
            cur.execute("PRAGMA foreign_keys=OFF")
            cur.execute("PRAGMA busy_timeout=5000")
        finally:
            cur.close()

    try:
        # 1. 在目标 SQLite 中初始化全部最新表结构
        async with sq_engine.begin() as sq_conn:
            await sq_conn.run_sync(Base.metadata.create_all)

        # 2. 逐表迁移数据
        summary: list[tuple[str, int, int]] = []
        async with pg_engine.connect() as pg_conn, sq_engine.begin() as sq_conn:
            pg_tables = {
                r[0]
                for r in (
                    await pg_conn.execute(
                        text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
                    )
                ).fetchall()
            }

            for tbl_name in TABLES_IN_ORDER:
                table = Base.metadata.tables.get(tbl_name)
                if table is None or tbl_name not in pg_tables:
                    summary.append((tbl_name, 0, 0))
                    continue

                pg_cols = {
                    r[0]
                    for r in (
                        await pg_conn.execute(
                            text("SELECT column_name FROM information_schema.columns WHERE table_name = :t"),
                            {"t": tbl_name},
                        )
                    ).fetchall()
                }
                common_cols = [c for c in table.columns if c.name in pg_cols]
                if not common_cols:
                    summary.append((tbl_name, 0, 0))
                    continue

                rows = (await pg_conn.execute(select(*common_cols))).mappings().all()
                src_count = len(rows)
                if rows:
                    payload: list[dict[str, Any]] = [dict(r) for r in rows]
                    batch_size = 500
                    for i in range(0, len(payload), batch_size):
                        await sq_conn.execute(table.insert(), payload[i : i + batch_size])

                dst_count = int((await sq_conn.execute(text(f'SELECT COUNT(*) FROM "{tbl_name}"'))).scalar() or 0)
                summary.append((tbl_name, src_count, dst_count))

            # 3. 校验外键完整性
            await sq_conn.execute(text("PRAGMA foreign_keys=ON"))
            fk_issues = (await sq_conn.execute(text("PRAGMA foreign_key_check"))).fetchall()

        print(f"\n迁移完成：{sqlite_path}\n")
        print(f"{'表名':<28} {'PG行数':>8} {'SQLite行数':>10} {'状态':>8}")
        print("-" * 60)
        all_ok = True
        for tbl_name, src_n, dst_n in summary:
            ok = src_n == dst_n
            if not ok:
                all_ok = False
            print(f"{tbl_name:<28} {src_n:>8} {dst_n:>10} {'OK' if ok else 'MISMATCH':>8}")
        if fk_issues:
            print(f"\n⚠️ 检测到 {len(fk_issues)} 条外键异常（通常是源库历史脏数据）:", fk_issues[:5])
        else:
            print("\n✅ PRAGMA foreign_key_check 通过，无外键冲突。")
        if not all_ok:
            raise RuntimeError("存在表行数不一致，请检查上方输出")
    finally:
        await pg_engine.dispose()
        await sq_engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description="将 TickPatch PostgreSQL 存量数据一次性迁移至内嵌 SQLite (WAL)")
    parser.add_argument("--pg-url", default=_default_pg_url(), help="源 PostgreSQL 连接串（postgresql+asyncpg://...）")
    parser.add_argument(
        "--sqlite-path",
        default=str(ROOT_DIR / "data" / "tickpatch.db"),
        help="目标 SQLite 文件路径（默认 <repo>/data/tickpatch.db）",
    )
    parser.add_argument("--overwrite", action="store_true", help="若目标 SQLite 文件已存在则覆盖重建")
    args = parser.parse_args()
    asyncio.run(migrate_pg_to_sqlite(args.pg_url, Path(args.sqlite_path), overwrite=args.overwrite))


if __name__ == "__main__":
    main()
