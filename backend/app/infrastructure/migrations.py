from __future__ import annotations

import json

from app.infrastructure.db import Base
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

LARGE_COLS = ("description", "resolution_note", "artifact_links", "images")


def _is_sqlite(conn: AsyncConnection) -> bool:
    return conn.dialect.name == "sqlite"


async def _table_columns(conn: AsyncConnection, table_name: str) -> set[str]:
    if _is_sqlite(conn):
        rows = (await conn.execute(text(f'PRAGMA table_info("{table_name}")'))).fetchall()
        return {str(r[1]) for r in rows}
    rows = (
        await conn.execute(
            text("SELECT column_name FROM information_schema.columns WHERE table_name = :tbl"),
            {"tbl": table_name},
        )
    ).fetchall()
    return {str(r[0]) for r in rows}


async def _add_column_if_missing(conn: AsyncConnection, table_name: str, col_name: str, col_def: str) -> None:
    if _is_sqlite(conn):
        cols = await _table_columns(conn, table_name)
        if col_name not in cols:
            await conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {col_def}"))
    else:
        await conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN IF NOT EXISTS {col_name} {col_def}"))


async def migrate_split_issue_detail(conn: AsyncConnection) -> None:
    cols = await _table_columns(conn, "iot_issue")
    existing = cols.intersection(LARGE_COLS)
    if not existing:
        # SELECT 必须带 WHERE：否则 SQLite/PG 无法区分 ON 是 JOIN 还是冲突子句（SQLite 报 near "DO": syntax error）
        await conn.execute(
            text(
                """
                INSERT INTO iot_issue_detail (issue_id, description, resolution_note, artifact_links, images, updated_at)
                SELECT id, '', '', '[]', '[]', updated_at
                FROM iot_issue
                WHERE true
                ON CONFLICT (issue_id) DO NOTHING
                """
            )
        )


async def migrate_issue_detail_to_text(conn: AsyncConnection) -> None:
    if _is_sqlite(conn):
        return
    res = await conn.execute(
        text(
            """
            SELECT column_name, data_type
            FROM information_schema.columns
            WHERE table_name = 'iot_issue_detail'
              AND column_name IN ('artifact_links', 'images')
            """
        )
    )
    for col_name, data_type in res.fetchall():
        if data_type == "jsonb":
            await conn.execute(
                text(
                    f"ALTER TABLE iot_issue_detail "
                    f"ALTER COLUMN {col_name} TYPE TEXT USING COALESCE({col_name}::text, '[]'), "
                    f"ALTER COLUMN {col_name} SET DEFAULT '[]'"
                )
            )


async def migrate_project_version_tag(conn: AsyncConnection) -> None:
    await _add_column_if_missing(conn, "iot_project", "version_tag", "VARCHAR(64) NOT NULL DEFAULT ''")
    defaults = [("APP", "v2.4.0"), ("IOT", "v1.8.0"), ("ADM", "v2.5.0")]
    for code, ver in defaults:
        await conn.execute(
            text("UPDATE iot_project SET version_tag = :ver WHERE code = :code AND (version_tag IS NULL OR version_tag = '')"),
            {"ver": ver, "code": code},
        )


async def migrate_project_parent_id(conn: AsyncConnection) -> None:
    await _add_column_if_missing(conn, "iot_project", "parent_id", "INTEGER")
    await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_iot_project_parent_id ON iot_project(parent_id)"))


async def migrate_project_creator_id(conn: AsyncConnection) -> None:
    await _add_column_if_missing(conn, "iot_project", "creator_id", "INTEGER")
    # 优先从操作审计日志回填历史项目创建人，缺失时回退到项目主负责人 interface_user_id
    if _is_sqlite(conn):
        await conn.execute(
            text(
                """
                UPDATE iot_project
                SET creator_id = COALESCE(
                    (
                        SELECT operator_id
                        FROM iot_platform_audit_log
                        WHERE module = 'PROJECT'
                          AND action = 'CREATE'
                          AND operator_id IS NOT NULL
                          AND target_key = CAST(iot_project.id AS TEXT)
                        ORDER BY id ASC
                        LIMIT 1
                    ),
                    interface_user_id
                )
                WHERE creator_id IS NULL
                """
            )
        )
    else:
        await conn.execute(
            text(
                """
                UPDATE iot_project p
                SET creator_id = COALESCE(
                    (
                        SELECT l.operator_id
                        FROM iot_platform_audit_log l
                        WHERE l.module = 'PROJECT'
                          AND l.action = 'CREATE'
                          AND l.operator_id IS NOT NULL
                          AND l.target_key = CAST(p.id AS TEXT)
                        ORDER BY l.id ASC
                        LIMIT 1
                    ),
                    p.interface_user_id
                )
                WHERE p.creator_id IS NULL
                """
            )
        )


async def migrate_employee_password_hash(conn: AsyncConnection) -> None:
    await _add_column_if_missing(conn, "iot_employee", "password_hash", "VARCHAR(255) NOT NULL DEFAULT ''")
    row = (
        await conn.execute(text("SELECT id FROM iot_employee WHERE lower(username) = 'admin' OR lower(external_id) = 'admin' LIMIT 1"))
    ).first()
    if not row:
        wecom_val = "0" if _is_sqlite(conn) else "false"
        await conn.execute(
            text(
                f"""
                INSERT INTO iot_employee (external_id, employee_no, wecom_userid, phone, name, username, department, title, avatar_bg, status, wecom_ready, password_hash)
                VALUES ('admin', 'ADMIN', '', '', '系统管理员', 'admin', '系统管理', '超级管理员', 'bg-slate-900', 'active', {wecom_val}, '')
                ON CONFLICT (external_id) DO NOTHING
                """
            )
        )
        row = (await conn.execute(text("SELECT id FROM iot_employee WHERE external_id = 'admin' LIMIT 1"))).first()
    if row:
        admin_id = row[0]
        if _is_sqlite(conn):
            await conn.execute(
                text(
                    """
                    INSERT INTO iot_member_profile (employee_id, role, tag_ids, mcp_enabled, row_version)
                    VALUES (:eid, '超级管理员', '[]', 1, 1)
                    ON CONFLICT (employee_id) DO UPDATE SET role = '超级管理员'
                    """
                ),
                {"eid": admin_id},
            )
        else:
            await conn.execute(
                text(
                    """
                    INSERT INTO iot_member_profile (employee_id, role, tag_ids, mcp_enabled, row_version)
                    VALUES (:eid, '超级管理员', '[]'::jsonb, true, 1)
                    ON CONFLICT (employee_id) DO UPDATE SET role = '超级管理员'
                    """
                ),
                {"eid": admin_id},
            )


async def migrate_member_profile_super_admin(conn: AsyncConnection) -> None:
    """幂等为 iot_member_profile 增加 is_super_admin 字段，并确保内置 admin 账号为 true。"""
    default_val = "0" if _is_sqlite(conn) else "FALSE"
    await _add_column_if_missing(conn, "iot_member_profile", "is_super_admin", f"BOOLEAN NOT NULL DEFAULT {default_val}")
    true_val = "1" if _is_sqlite(conn) else "TRUE"
    await conn.execute(
        text(
            f"""
            UPDATE iot_member_profile
            SET is_super_admin = {true_val}
            WHERE employee_id IN (
                SELECT id FROM iot_employee
                WHERE lower(username) = 'admin' OR lower(external_id) = 'admin'
            )
            """
        )
    )


async def migrate_app_project_lead_to_weimingwei(conn: AsyncConnection) -> None:
    emp_row = (
        await conn.execute(text("SELECT id FROM iot_employee WHERE lower(username) = 'weimingwei' LIMIT 1"))
    ).first()
    if not emp_row:
        return
    emp_id = int(emp_row[0])
    proj_row = (
        await conn.execute(text("SELECT id, interface_user_id, member_ids FROM iot_project WHERE code = 'APP' LIMIT 1"))
    ).first()
    if not proj_row:
        return
    pid, cur_lead, raw_members = proj_row[0], proj_row[1], proj_row[2]
    if cur_lead is not None:
        return
    try:
        members = json.loads(raw_members) if isinstance(raw_members, str) else list(raw_members or [])
    except Exception:
        members = []
    if emp_id not in members:
        members.append(emp_id)
    await conn.execute(
        text("UPDATE iot_project SET interface_user_id = :eid, member_ids = :mids WHERE id = :pid"),
        {"eid": emp_id, "mids": json.dumps(members, ensure_ascii=False), "pid": pid},
    )


async def migrate_ensure_public_project(conn: AsyncConnection) -> None:
    """幂等确保公共兜底项目（PUB / 公共项目（待分派））存在，供未关联业务项目的员工在极简2号建单。"""
    row = (await conn.execute(text("SELECT id FROM iot_project WHERE code = 'PUB' LIMIT 1"))).first()
    if row:
        return
    default_wf = json.dumps(
        [
            {"status": "OPEN", "label": "待处理", "color": "slate", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "IN_PROGRESS", "label": "处理中", "color": "blue", "category": "IN_PROGRESS", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "RESOLVED", "label": "已解决", "color": "emerald", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "CLOSED", "label": "已关闭", "color": "zinc", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
        ],
        ensure_ascii=False,
    )
    if _is_sqlite(conn):
        await conn.execute(
            text(
                """
                INSERT INTO iot_project (code, name, version_tag, description, color, issue_seq, member_ids, interface_user_id, tag_ids, workflow, row_version)
                VALUES ('PUB', '公共项目（待分派）', '', '未关联具体业务项目的成员默认建单入口，待管理员分派至对应业务项目', 'bg-slate-500', 100, '[]', NULL, '[]', :wf, 1)
                ON CONFLICT (code) DO NOTHING
                """
            ),
            {"wf": default_wf},
        )
    else:
        await conn.execute(
            text(
                """
                INSERT INTO iot_project (code, name, version_tag, description, color, issue_seq, member_ids, interface_user_id, tag_ids, workflow, row_version)
                VALUES ('PUB', '公共项目（待分派）', '', '未关联具体业务项目的成员默认建单入口，待管理员分派至对应业务项目', 'bg-slate-500', 100, '[]'::jsonb, NULL, '[]'::jsonb, CAST(:wf AS jsonb), 1)
                ON CONFLICT (code) DO NOTHING
                """
            ),
            {"wf": default_wf},
        )


async def migrate_issue_workflow_mode(conn: AsyncConnection) -> None:
    default_val = "1" if _is_sqlite(conn) else "TRUE"
    await _add_column_if_missing(conn, "iot_issue", "use_project_workflow", f"BOOLEAN NOT NULL DEFAULT {default_val}")


async def migrate_sync_state_etag(conn: AsyncConnection) -> None:
    await _add_column_if_missing(conn, "iot_sync_state", "etag", "VARCHAR(64) NOT NULL DEFAULT ''")


async def migrate_pk_associations(conn: AsyncConnection) -> None:
    await _add_column_if_missing(conn, "iot_command_action_log", "target_issue_id", "INTEGER")


async def migrate_issue_list_indexes(conn: AsyncConnection) -> None:
    await conn.execute(
        text("CREATE INDEX IF NOT EXISTS ix_iot_issue_project_created ON iot_issue(project_id, created_at DESC, id DESC)")
    )
    await conn.execute(
        text("CREATE INDEX IF NOT EXISTS ix_iot_issue_created_id ON iot_issue(created_at DESC, id DESC)")
    )


async def migrate_employee_wecom_userid(conn: AsyncConnection) -> None:
    await _add_column_if_missing(conn, "iot_employee", "wecom_userid", "VARCHAR(64) NOT NULL DEFAULT ''")
    await _add_column_if_missing(conn, "iot_employee", "phone", "VARCHAR(32) NOT NULL DEFAULT ''")
    await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_iot_employee_wecom_userid ON iot_employee(wecom_userid)"))


async def migrate_remove_demo_employees(conn: AsyncConnection) -> None:
    """幂等清理历史演示假员工（external_id 为 u1~u5），保留真实同步员工与内置 admin。"""
    demo_exts = ("u1", "u2", "u3", "u4", "u5")
    in_clause = "('u1', 'u2', 'u3', 'u4', 'u5')"
    rows = (await conn.execute(text(f"SELECT id FROM iot_employee WHERE external_id IN {in_clause}"))).fetchall()
    if not rows:
        return
    demo_ids = [int(r[0]) for r in rows]
    id_list_sql = "(" + ", ".join(str(x) for x in demo_ids) + ")"
    admin_row = (await conn.execute(text("SELECT id FROM iot_employee WHERE external_id = 'admin' LIMIT 1"))).first()
    admin_id = int(admin_row[0]) if admin_row else None
    if admin_id is not None:
        await conn.execute(
            text(f"UPDATE iot_issue SET reporter_id = :aid WHERE reporter_id IN {id_list_sql}"),
            {"aid": admin_id},
        )
    await conn.execute(text(f"UPDATE iot_project SET interface_user_id = NULL WHERE interface_user_id IN {id_list_sql}"))
    proj_rows = (await conn.execute(text("SELECT id, member_ids FROM iot_project"))).fetchall()
    demo_set = set(demo_ids)
    for pid, raw_members in proj_rows:
        try:
            members = json.loads(raw_members) if isinstance(raw_members, str) else list(raw_members or [])
        except Exception:
            continue
        cleaned = [m for m in members if m not in demo_set]
        if len(cleaned) != len(members):
            await conn.execute(
                text("UPDATE iot_project SET member_ids = :mids WHERE id = :pid"),
                {"mids": json.dumps(cleaned, ensure_ascii=False), "pid": pid},
            )
    await conn.execute(text(f"DELETE FROM iot_assignment WHERE employee_id IN {id_list_sql}"))
    await conn.execute(text(f"DELETE FROM iot_notification WHERE recipient_id IN {id_list_sql}"))
    await conn.execute(text(f"DELETE FROM iot_mcp_session WHERE employee_id IN {id_list_sql}"))
    await conn.execute(text(f"DELETE FROM iot_member_profile WHERE employee_id IN {id_list_sql}"))
    await conn.execute(text(f"DELETE FROM iot_employee WHERE id IN {id_list_sql}"))


async def sync_all_table_and_column_comments(conn: AsyncConnection) -> None:
    if _is_sqlite(conn):
        return
    for table in Base.metadata.tables.values():
        if table.comment:
            safe_t = table.comment.replace("'", "''")
            await conn.execute(text(f'COMMENT ON TABLE "{table.name}" IS \'{safe_t}\''))
        for col in table.columns:
            if col.comment:
                safe_c = col.comment.replace("'", "''")
                await conn.execute(text(f'COMMENT ON COLUMN "{table.name}"."{col.name}" IS \'{safe_c}\''))
