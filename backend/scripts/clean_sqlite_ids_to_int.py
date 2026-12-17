from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[2]
DEFAULT_DB = ROOT_DIR / "data" / "tickpatch.db"

# 与 backend/app/infrastructure/orm/models.py 100% 一致的全部 20 张表自增 Integer 主键建表 DDL
SCHEMA_DDL = """
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA foreign_keys=OFF;

CREATE TABLE iot_employee (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id VARCHAR(64) NOT NULL UNIQUE,
    employee_no VARCHAR(32) NOT NULL DEFAULT '',
    wecom_userid VARCHAR(64) NOT NULL DEFAULT '',
    phone VARCHAR(32) NOT NULL DEFAULT '',
    name VARCHAR(64) NOT NULL,
    username VARCHAR(64) NOT NULL UNIQUE,
    department VARCHAR(128) NOT NULL DEFAULT '研发中心',
    title VARCHAR(64) NOT NULL DEFAULT '',
    avatar_bg VARCHAR(32) NOT NULL DEFAULT 'bg-indigo-600',
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    wecom_ready BOOLEAN NOT NULL DEFAULT 1,
    joined_at DATE,
    password_hash VARCHAR(255) NOT NULL DEFAULT '',
    synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_iot_employee_status ON iot_employee (status);
CREATE INDEX ix_iot_employee_wecom_userid ON iot_employee (wecom_userid);

CREATE TABLE iot_tag_group (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name VARCHAR(64) NOT NULL UNIQUE,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE iot_tag (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name VARCHAR(64) NOT NULL UNIQUE,
    group_id INTEGER NOT NULL REFERENCES iot_tag_group(id),
    color INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE iot_member_profile (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL UNIQUE REFERENCES iot_employee(id) ON DELETE CASCADE,
    role VARCHAR(64) NOT NULL DEFAULT '后端开发',
    tag_ids JSON NOT NULL DEFAULT '[]',
    mcp_enabled BOOLEAN NOT NULL DEFAULT 1,
    row_version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE iot_department (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    department VARCHAR(255) NOT NULL UNIQUE,
    parent_department VARCHAR(255) NOT NULL DEFAULT '',
    name VARCHAR(128) NOT NULL,
    member_count INTEGER NOT NULL DEFAULT 0,
    etag VARCHAR(64) NOT NULL DEFAULT '',
    synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE iot_org_node (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES iot_org_node(id) ON DELETE SET NULL,
    name VARCHAR(128) NOT NULL,
    full_path VARCHAR(255) NOT NULL UNIQUE,
    depth INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    member_count INTEGER NOT NULL DEFAULT 0,
    etag VARCHAR(64) NOT NULL DEFAULT '',
    synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_iot_org_node_parent ON iot_org_node (parent_id);

CREATE TABLE iot_project (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES iot_project(id) ON DELETE SET NULL,
    code VARCHAR(6) NOT NULL UNIQUE,
    name VARCHAR(64) NOT NULL,
    version_tag VARCHAR(64) NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    color VARCHAR(32) NOT NULL DEFAULT 'bg-indigo-500',
    issue_seq INTEGER NOT NULL DEFAULT 100,
    member_ids JSON NOT NULL DEFAULT '[]',
    interface_user_id INTEGER REFERENCES iot_employee(id) ON DELETE SET NULL,
    tag_ids JSON NOT NULL DEFAULT '[]',
    workflow JSON NOT NULL DEFAULT '[]',
    row_version INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_iot_project_parent_id ON iot_project (parent_id);

CREATE TABLE iot_issue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key VARCHAR(32) NOT NULL UNIQUE,
    project_id INTEGER NOT NULL REFERENCES iot_project(id),
    parent_issue_id INTEGER REFERENCES iot_issue(id),
    type VARCHAR(20) NOT NULL DEFAULT 'BUG',
    title VARCHAR(255) NOT NULL,
    status VARCHAR(64) NOT NULL DEFAULT 'OPEN',
    priority VARCHAR(8) NOT NULL DEFAULT 'P1',
    severity VARCHAR(16) NOT NULL DEFAULT 'NORMAL',
    env VARCHAR(16) NOT NULL DEFAULT 'TEST',
    version_tag VARCHAR(64) NOT NULL DEFAULT '',
    start_date DATE,
    due_date DATE,
    reporter_id INTEGER NOT NULL REFERENCES iot_employee(id),
    notify_enabled BOOLEAN NOT NULL DEFAULT 1,
    use_project_workflow BOOLEAN NOT NULL DEFAULT 1,
    resolved_at DATETIME,
    row_version INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_iot_issue_project_status ON iot_issue (project_id, status);
CREATE INDEX ix_iot_issue_project_created ON iot_issue (project_id, created_at DESC, id DESC);
CREATE INDEX ix_iot_issue_created_id ON iot_issue (created_at DESC, id DESC);
CREATE INDEX ix_iot_issue_parent ON iot_issue (parent_issue_id);
CREATE INDEX ix_iot_issue_due_date ON iot_issue (due_date);

CREATE TABLE iot_issue_detail (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL UNIQUE REFERENCES iot_issue(id) ON DELETE CASCADE,
    description TEXT NOT NULL DEFAULT '',
    resolution_note TEXT NOT NULL DEFAULT '',
    artifact_links TEXT NOT NULL DEFAULT '[]',
    images TEXT NOT NULL DEFAULT '[]',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE iot_assignment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL REFERENCES iot_issue(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES iot_employee(id),
    is_primary BOOLEAN NOT NULL DEFAULT 0,
    CONSTRAINT uq_iot_assignment_issue_emp UNIQUE (issue_id, employee_id)
);
CREATE INDEX ix_iot_assignment_emp ON iot_assignment (employee_id);
CREATE UNIQUE INDEX ix_iot_assignment_primary_unique ON iot_assignment (issue_id) WHERE is_primary = 1;

CREATE TABLE iot_ticket_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL REFERENCES iot_issue(id) ON DELETE CASCADE,
    event_type VARCHAR(32) NOT NULL,
    operator_id INTEGER REFERENCES iot_employee(id) ON DELETE SET NULL,
    source_channel VARCHAR(16) NOT NULL DEFAULT 'WEB',
    client_name VARCHAR(64) NOT NULL DEFAULT 'web',
    is_auto BOOLEAN NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    payload JSON NOT NULL DEFAULT '{}',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_iot_ticket_event_issue_created ON iot_ticket_event (issue_id, created_at);
CREATE INDEX ix_iot_ticket_event_channel_op ON iot_ticket_event (source_channel, operator_id, created_at);

CREATE TABLE iot_platform_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id INTEGER REFERENCES iot_employee(id) ON DELETE SET NULL,
    action VARCHAR(16) NOT NULL,
    module VARCHAR(16) NOT NULL,
    target_key VARCHAR(64) NOT NULL DEFAULT '-',
    target_name VARCHAR(255) NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    target_issue_id INTEGER REFERENCES iot_issue(id) ON DELETE SET NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_iot_audit_created ON iot_platform_audit_log (created_at);
CREATE INDEX ix_iot_audit_module_action ON iot_platform_audit_log (module, action, operator_id);

CREATE TABLE iot_notification (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES iot_ticket_event(id) ON DELETE CASCADE,
    issue_id INTEGER NOT NULL REFERENCES iot_issue(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES iot_employee(id),
    kind VARCHAR(32) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    idempotency_key VARCHAR(64) NOT NULL UNIQUE,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    external_request_id VARCHAR(128) NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_iot_notif_event_recipient UNIQUE (event_id, recipient_id)
);
CREATE INDEX ix_iot_notif_pending_retry ON iot_notification (next_retry_at) WHERE status IN ('PENDING', 'FAILED');

CREATE TABLE iot_mcp_session (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES iot_employee(id),
    client_name VARCHAR(64) NOT NULL DEFAULT 'mcp-client',
    refresh_token_hash VARCHAR(128) NOT NULL UNIQUE,
    expires_at DATETIME NOT NULL,
    revoked_at DATETIME,
    last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ix_iot_mcp_session_employee_id ON iot_mcp_session (employee_id);

CREATE TABLE iot_idempotency_record (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER NOT NULL REFERENCES iot_employee(id),
    idempotency_key VARCHAR(128) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    status_code INTEGER NOT NULL,
    response_body JSON NOT NULL,
    expires_at DATETIME NOT NULL,
    CONSTRAINT uq_iot_idempotency_actor_key UNIQUE (actor_id, idempotency_key)
);
CREATE INDEX ix_iot_idempotency_expires ON iot_idempotency_record (expires_at);

CREATE TABLE iot_command_action_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key VARCHAR(128) NOT NULL UNIQUE,
    actor INTEGER NOT NULL REFERENCES iot_employee(id),
    action VARCHAR(32) NOT NULL,
    target_id VARCHAR(64),
    target_issue_id INTEGER REFERENCES iot_issue(id) ON DELETE SET NULL,
    before_json JSON NOT NULL DEFAULT '{}',
    after_json JSON NOT NULL DEFAULT '{}',
    request_id VARCHAR(64) NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE iot_sync_state (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key VARCHAR(64) NOT NULL UNIQUE,
    cursor VARCHAR(255) NOT NULL DEFAULT '',
    etag VARCHAR(64) NOT NULL DEFAULT '',
    last_success_at DATETIME,
    last_error TEXT NOT NULL DEFAULT '',
    consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE iot_workflow_template (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_type VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(64) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    nodes JSON NOT NULL DEFAULT '[]',
    row_version INTEGER NOT NULL DEFAULT 1,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE iot_app_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key VARCHAR(64) NOT NULL UNIQUE,
    value_json JSON NOT NULL DEFAULT '{}'
);

CREATE TABLE iot_kv_store (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key VARCHAR(255) NOT NULL UNIQUE,
    value TEXT NOT NULL,
    expires_at REAL NOT NULL
);
CREATE INDEX ix_iot_kv_store_expires ON iot_kv_store (expires_at);
"""


def _loads_json(raw: Any, default: Any) -> Any:
    if raw is None:
        return default
    if isinstance(raw, (list, dict)):
        return raw
    try:
        return json.loads(raw)
    except Exception:
        return default


def _remap_workflow_nodes(raw_nodes: Any, emp_map: dict[str, int]) -> str:
    nodes = _loads_json(raw_nodes, [])
    out = []
    for n in nodes:
        if not isinstance(n, dict):
            continue
        nc = dict(n)
        uids = []
        for u in nc.get("userIds") or nc.get("user_ids") or []:
            mapped = emp_map.get(str(u))
            if mapped is not None and mapped not in uids:
                uids.append(mapped)
        pid_raw = nc.get("primaryId") if "primaryId" in nc else nc.get("primary_id")
        pid = emp_map.get(str(pid_raw)) if pid_raw is not None else None
        if pid not in uids:
            pid = uids[0] if uids else None
        nc["userIds"] = uids
        nc["primaryId"] = pid
        out.append(nc)
    return json.dumps(out, ensure_ascii=False)


def clean_sqlite_db(db_path: Path) -> Path:
    db_path = db_path.expanduser().resolve()
    if not db_path.is_file():
        raise FileNotFoundError(f"未找到数据库文件：{db_path}")

    # 1. 使用 SQLite 在线备份 API 安全备份原库（自动合并 WAL）
    backup_dir = db_path.parent / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_path = backup_dir / f"{db_path.stem}_before_int_pk_{ts}.db"

    src = sqlite3.connect(str(db_path))
    src.row_factory = sqlite3.Row
    bkp = sqlite3.connect(str(backup_path))
    try:
        src.backup(bkp)
    finally:
        bkp.close()

    # 检查是否已经完成过 Integer 主键迁移（iot_employee 已有 external_id 列且 id 为 INTEGER）
    emp_cols = {r[1]: r[2].upper() for r in src.execute("PRAGMA table_info(iot_employee)").fetchall()}
    if "external_id" in emp_cols and emp_cols.get("id", "").startswith("INT"):
        src.close()
        print(f"数据库 {db_path} 已是全整型主键结构，无需重复清洗（备份已留存：{backup_path}）。")
        return backup_path

    tmp_path = db_path.with_suffix(".db.int_migrating")
    for sfx in ("", "-wal", "-shm"):
        p = Path(f"{tmp_path}{sfx}")
        if p.exists():
            p.unlink()

    dst = sqlite3.connect(str(tmp_path))
    dst.executescript(SCHEMA_DDL)

    # 2. 按外键拓扑序清洗全部 20 张表
    emp_map: dict[str, int] = {}
    tg_map: dict[str, int] = {}
    tag_map: dict[str, int] = {}
    org_map: dict[str, int] = {}
    proj_map: dict[str, int] = {}

    # 2.1 iot_employee (admin 排第一获得 id=1)
    emps = src.execute("SELECT * FROM iot_employee ORDER BY CASE WHEN lower(id)='admin' THEN 0 ELSE 1 END, id ASC").fetchall()
    for r in emps:
        old_id = str(r["id"])
        cur = dst.execute(
            """
            INSERT INTO iot_employee (external_id, employee_no, wecom_userid, phone, name, username, department, title, avatar_bg, status, wecom_ready, joined_at, password_hash, synced_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                old_id,
                r["employee_no"],
                r["wecom_userid"] if "wecom_userid" in r.keys() else "",
                r["phone"] if "phone" in r.keys() else "",
                r["name"],
                r["username"],
                r["department"],
                r["title"],
                r["avatar_bg"],
                r["status"],
                r["wecom_ready"],
                r["joined_at"],
                r["password_hash"],
                r["synced_at"],
            ),
        )
        emp_map[old_id] = int(cur.lastrowid)

    admin_new_id = emp_map.get("admin") or next(iter(emp_map.values()), 1)

    # 2.2 iot_tag_group
    for r in src.execute("SELECT * FROM iot_tag_group ORDER BY sort ASC, id ASC").fetchall():
        cur = dst.execute(
            "INSERT INTO iot_tag_group (name, sort, created_at) VALUES (?, ?, ?)",
            (r["name"], r["sort"], r["created_at"]),
        )
        tg_map[str(r["id"])] = int(cur.lastrowid)

    # 2.3 iot_tag
    for r in src.execute("SELECT * FROM iot_tag ORDER BY sort ASC, id ASC").fetchall():
        new_gid = tg_map.get(str(r["group_id"])) or next(iter(tg_map.values()))
        cur = dst.execute(
            "INSERT INTO iot_tag (name, group_id, color, sort, created_at) VALUES (?, ?, ?, ?, ?)",
            (r["name"], new_gid, r["color"], r["sort"], r["created_at"]),
        )
        tag_map[str(r["id"])] = int(cur.lastrowid)

    # 2.4 iot_member_profile
    for r in src.execute("SELECT * FROM iot_member_profile ORDER BY employee_id ASC").fetchall():
        new_eid = emp_map.get(str(r["employee_id"]))
        if new_eid is None:
            continue
        old_tids = _loads_json(r["tag_ids"], [])
        new_tids = [tag_map[str(t)] for t in old_tids if str(t) in tag_map]
        dst.execute(
            "INSERT INTO iot_member_profile (employee_id, role, tag_ids, mcp_enabled, row_version) VALUES (?, ?, ?, ?, ?)",
            (new_eid, r["role"], json.dumps(new_tids, ensure_ascii=False), r["mcp_enabled"], r["row_version"]),
        )

    # 2.5 iot_department
    for r in src.execute("SELECT * FROM iot_department ORDER BY department ASC").fetchall():
        dst.execute(
            "INSERT INTO iot_department (department, parent_department, name, member_count, etag, synced_at) VALUES (?, ?, ?, ?, ?, ?)",
            (r["department"], r["parent_department"], r["name"], r["member_count"], r["etag"], r["synced_at"]),
        )

    # 2.6 iot_org_node (两阶段回填 parent_id)
    org_rows = src.execute("SELECT * FROM iot_org_node ORDER BY depth ASC, sort ASC, id ASC").fetchall()
    for r in org_rows:
        cur = dst.execute(
            "INSERT INTO iot_org_node (parent_id, name, full_path, depth, sort, member_count, etag, synced_at) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)",
            (r["name"], r["full_path"], r["depth"], r["sort"], r["member_count"], r["etag"], r["synced_at"]),
        )
        org_map[str(r["id"])] = int(cur.lastrowid)
    for r in org_rows:
        if r["parent_id"] and str(r["parent_id"]) in org_map:
            dst.execute(
                "UPDATE iot_org_node SET parent_id = ? WHERE id = ?",
                (org_map[str(r["parent_id"])], org_map[str(r["id"])]),
            )

    # 2.7 iot_project (两阶段回填 parent_id + 清洗 member_ids / tag_ids / workflow)
    proj_rows = src.execute("SELECT * FROM iot_project ORDER BY created_at ASC, id ASC").fetchall()
    for r in proj_rows:
        old_mids = _loads_json(r["member_ids"], [])
        new_mids = [emp_map[str(u)] for u in old_mids if str(u) in emp_map]
        old_tids = _loads_json(r["tag_ids"], [])
        new_tids = [tag_map[str(t)] for t in old_tids if str(t) in tag_map]
        new_lead = emp_map.get(str(r["interface_user_id"])) if r["interface_user_id"] else None
        new_wf = _remap_workflow_nodes(r["workflow"], emp_map)
        cur = dst.execute(
            """
            INSERT INTO iot_project (parent_id, code, name, version_tag, description, color, issue_seq, member_ids, interface_user_id, tag_ids, workflow, row_version, created_at)
            VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                r["code"],
                r["name"],
                r["version_tag"],
                r["description"],
                r["color"],
                r["issue_seq"],
                json.dumps(new_mids, ensure_ascii=False),
                new_lead,
                json.dumps(new_tids, ensure_ascii=False),
                new_wf,
                r["row_version"],
                r["created_at"],
            ),
        )
        proj_map[str(r["id"])] = int(cur.lastrowid)
    for r in proj_rows:
        if r["parent_id"] and str(r["parent_id"]) in proj_map:
            dst.execute(
                "UPDATE iot_project SET parent_id = ? WHERE id = ?",
                (proj_map[str(r["parent_id"])], proj_map[str(r["id"])]),
            )

    # 2.8 iot_issue (保留原有递增数字 id)
    for r in src.execute("SELECT * FROM iot_issue ORDER BY id ASC").fetchall():
        new_pid = proj_map[str(r["project_id"])]
        new_rep = emp_map.get(str(r["reporter_id"]), admin_new_id)
        dst.execute(
            """
            INSERT INTO iot_issue (id, key, project_id, parent_issue_id, type, title, status, priority, severity, env, version_tag, start_date, due_date, reporter_id, notify_enabled, use_project_workflow, resolved_at, row_version, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                r["id"],
                r["key"],
                new_pid,
                r["parent_issue_id"],
                r["type"],
                r["title"],
                r["status"],
                r["priority"],
                r["severity"],
                r["env"],
                r["version_tag"],
                r["start_date"],
                r["due_date"],
                new_rep,
                r["notify_enabled"],
                r["use_project_workflow"],
                r["resolved_at"],
                r["row_version"],
                r["created_at"],
                r["updated_at"],
            ),
        )

    # 2.9 iot_issue_detail
    for r in src.execute("SELECT * FROM iot_issue_detail ORDER BY issue_id ASC").fetchall():
        dst.execute(
            "INSERT INTO iot_issue_detail (issue_id, description, resolution_note, artifact_links, images, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (r["issue_id"], r["description"], r["resolution_note"], r["artifact_links"], r["images"], r["updated_at"]),
        )

    # 2.10 iot_assignment
    for r in src.execute("SELECT * FROM iot_assignment ORDER BY issue_id ASC, employee_id ASC").fetchall():
        new_eid = emp_map.get(str(r["employee_id"]))
        if new_eid is None:
            continue
        dst.execute(
            "INSERT INTO iot_assignment (issue_id, employee_id, is_primary) VALUES (?, ?, ?)",
            (r["issue_id"], new_eid, r["is_primary"]),
        )

    # 2.11 iot_ticket_event
    for r in src.execute("SELECT * FROM iot_ticket_event ORDER BY id ASC").fetchall():
        raw_op = str(r["operator_id"] or "")
        new_op = None if (not raw_op or raw_op.upper() == "SYSTEM") else emp_map.get(raw_op)
        dst.execute(
            """
            INSERT INTO iot_ticket_event (id, issue_id, event_type, operator_id, source_channel, client_name, is_auto, summary, detail, payload, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                r["id"],
                r["issue_id"],
                r["event_type"],
                new_op,
                r["source_channel"],
                r["client_name"],
                r["is_auto"],
                r["summary"],
                r["detail"],
                r["payload"],
                r["created_at"],
            ),
        )

    # 2.12 iot_platform_audit_log
    for r in src.execute("SELECT * FROM iot_platform_audit_log ORDER BY created_at ASC, id ASC").fetchall():
        raw_op = str(r["operator_id"] or "")
        new_op = None if (not raw_op or raw_op.upper() == "SYSTEM") else emp_map.get(raw_op)
        dst.execute(
            """
            INSERT INTO iot_platform_audit_log (operator_id, action, module, target_key, target_name, summary, target_issue_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (new_op, r["action"], r["module"], r["target_key"], r["target_name"], r["summary"], r["target_issue_id"], r["created_at"]),
        )

    # 2.13 iot_notification
    for r in src.execute("SELECT * FROM iot_notification ORDER BY id ASC").fetchall():
        new_rec = emp_map.get(str(r["recipient_id"]))
        if new_rec is None:
            continue
        dst.execute(
            """
            INSERT INTO iot_notification (id, event_id, issue_id, recipient_id, kind, status, idempotency_key, attempts, next_retry_at, external_request_id, last_error, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                r["id"],
                r["event_id"],
                r["issue_id"],
                new_rec,
                r["kind"],
                r["status"],
                r["idempotency_key"],
                r["attempts"],
                r["next_retry_at"],
                r["external_request_id"],
                r["last_error"],
                r["created_at"],
            ),
        )

    # 2.14 iot_mcp_session
    for r in src.execute("SELECT * FROM iot_mcp_session ORDER BY id ASC").fetchall():
        new_eid = emp_map.get(str(r["employee_id"]))
        if new_eid is None:
            continue
        dst.execute(
            """
            INSERT INTO iot_mcp_session (employee_id, client_name, refresh_token_hash, expires_at, revoked_at, last_used_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (new_eid, r["client_name"], r["refresh_token_hash"], r["expires_at"], r["revoked_at"], r["last_used_at"]),
        )

    # 2.15 iot_idempotency_record
    for r in src.execute("SELECT * FROM iot_idempotency_record").fetchall():
        new_aid = emp_map.get(str(r["actor_id"]))
        if new_aid is None:
            continue
        dst.execute(
            """
            INSERT INTO iot_idempotency_record (actor_id, idempotency_key, request_hash, status_code, response_body, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (new_aid, r["idempotency_key"], r["request_hash"], r["status_code"], r["response_body"], r["expires_at"]),
        )

    # 2.16 iot_command_action_log
    for r in src.execute("SELECT * FROM iot_command_action_log ORDER BY created_at ASC").fetchall():
        new_actor = emp_map.get(str(r["actor"]), admin_new_id)
        dst.execute(
            """
            INSERT INTO iot_command_action_log (idempotency_key, actor, action, target_id, target_issue_id, before_json, after_json, request_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                r["idempotency_key"],
                new_actor,
                r["action"],
                r["target_id"],
                r["target_issue_id"],
                r["before_json"],
                r["after_json"],
                r["request_id"],
                r["created_at"],
            ),
        )

    # 2.17 iot_sync_state
    for r in src.execute("SELECT * FROM iot_sync_state ORDER BY key ASC").fetchall():
        dst.execute(
            "INSERT INTO iot_sync_state (key, cursor, etag, last_success_at, last_error, consecutive_failures) VALUES (?, ?, ?, ?, ?, ?)",
            (r["key"], r["cursor"], r["etag"], r["last_success_at"], r["last_error"], r["consecutive_failures"]),
        )

    # 2.18 iot_workflow_template
    for r in src.execute("SELECT * FROM iot_workflow_template ORDER BY issue_type ASC").fetchall():
        dst.execute(
            "INSERT INTO iot_workflow_template (issue_type, name, description, nodes, row_version, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (r["issue_type"], r["name"], r["description"], _remap_workflow_nodes(r["nodes"], emp_map), r["row_version"], r["updated_at"]),
        )

    # 2.19 iot_app_config
    for r in src.execute("SELECT * FROM iot_app_config ORDER BY key ASC").fetchall():
        dst.execute("INSERT INTO iot_app_config (key, value_json) VALUES (?, ?)", (r["key"], r["value_json"]))

    # 2.20 iot_kv_store (顺手把缓存中的 employeeId 映射为新整型 ID，保留已有登录态！)
    for r in src.execute("SELECT * FROM iot_kv_store ORDER BY key ASC").fetchall():
        val_obj = _loads_json(r["value"], None)
        if isinstance(val_obj, dict) and "employeeId" in val_obj and str(val_obj["employeeId"]) in emp_map:
            val_obj["employeeId"] = emp_map[str(val_obj["employeeId"])]
            new_val = json.dumps(val_obj, ensure_ascii=False)
        else:
            new_val = r["value"]
        dst.execute("INSERT INTO iot_kv_store (key, value, expires_at) VALUES (?, ?, ?)", (r["key"], new_val, r["expires_at"]))

    dst.commit()

    # 3. 校验外键完整性和全部 20 张表行数
    dst.execute("PRAGMA foreign_keys=ON")
    fk_issues = dst.execute("PRAGMA foreign_key_check").fetchall()
    if fk_issues:
        dst.close()
        src.close()
        raise RuntimeError(f"清洗后检测到外键冲突：{fk_issues[:5]}")

    tables = [
        r[0]
        for r in dst.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").fetchall()
    ]
    print(f"\n{'表名':<28} {'原库行数':>8} {'新库行数':>8} {'主键列':>10}")
    print("-" * 60)
    for t in tables:
        old_n = src.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
        new_n = dst.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
        pk_cols = [c[1] + ":" + c[2] for c in dst.execute(f'PRAGMA table_info("{t}")').fetchall() if c[5] > 0]
        print(f"{t:<28} {old_n:>8} {new_n:>8} {','.join(pk_cols):>14}")

    dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    dst.close()
    src.close()

    # 4. 原子替换目标库文件并清理旧 WAL/SHM
    for sfx in ("-wal", "-shm"):
        p = Path(f"{db_path}{sfx}")
        if p.exists():
            p.unlink()
    tmp_path.replace(db_path)
    for sfx in ("-wal", "-shm"):
        p = Path(f"{tmp_path}{sfx}")
        if p.exists():
            p.unlink()

    print(f"\n✅ 历史数据清洗完成！原库已自动备份至：{backup_path}")
    print(f"映射样例：employees={len(emp_map)} 人（admin→{emp_map.get('admin')}）, projects={proj_map}, tags={len(tag_map)} 个")
    return backup_path


def main() -> None:
    parser = argparse.ArgumentParser(description="清洗本地 SQLite 历史数据，将全部 20 张表主键升级为自增 Integer")
    parser.add_argument("--db-path", default=str(DEFAULT_DB), help="目标 SQLite 数据库路径")
    args = parser.parse_args()
    clean_sqlite_db(Path(args.db_path))


if __name__ == "__main__":
    main()
