-- TickPatch V2 PostgreSQL 初始化建库与建表脚本
-- 说明：
--   1. 先连接 postgres 默认库执行建库：CREATE DATABASE iot_tickpatch;
--   2. 再切换到 iot_tickpatch 库执行以下建表与索引语句（若用后端脚本 init_pg_db.py 或直接启动 uvicorn，也会自动补齐迁移与种子数据）。

-- 1. 员工表
CREATE TABLE IF NOT EXISTS iot_employee (
    id SERIAL PRIMARY KEY,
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
    wecom_ready BOOLEAN NOT NULL DEFAULT TRUE,
    joined_at DATE,
    password_hash VARCHAR(255) NOT NULL DEFAULT '',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_iot_employee_status ON iot_employee (status);
CREATE INDEX IF NOT EXISTS ix_iot_employee_wecom_userid ON iot_employee (wecom_userid);

-- 2. 标签分组表
CREATE TABLE IF NOT EXISTS iot_tag_group (
    id SERIAL PRIMARY KEY,
    name VARCHAR(64) NOT NULL UNIQUE,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. 标签表
CREATE TABLE IF NOT EXISTS iot_tag (
    id SERIAL PRIMARY KEY,
    name VARCHAR(64) NOT NULL UNIQUE,
    group_id INTEGER NOT NULL REFERENCES iot_tag_group(id),
    color INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 4. 成员扩展配置表
CREATE TABLE IF NOT EXISTS iot_member_profile (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER NOT NULL UNIQUE REFERENCES iot_employee(id) ON DELETE CASCADE,
    role VARCHAR(64) NOT NULL DEFAULT '后端开发',
    tag_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    mcp_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    row_version INTEGER NOT NULL DEFAULT 1
);

-- 5. 部门表
CREATE TABLE IF NOT EXISTS iot_department (
    id SERIAL PRIMARY KEY,
    department VARCHAR(255) NOT NULL UNIQUE,
    parent_department VARCHAR(255) NOT NULL DEFAULT '',
    name VARCHAR(128) NOT NULL,
    member_count INTEGER NOT NULL DEFAULT 0,
    etag VARCHAR(64) NOT NULL DEFAULT '',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 6. 组织树节点表
CREATE TABLE IF NOT EXISTS iot_org_node (
    id SERIAL PRIMARY KEY,
    parent_id INTEGER REFERENCES iot_org_node(id) ON DELETE SET NULL,
    name VARCHAR(128) NOT NULL,
    full_path VARCHAR(255) NOT NULL UNIQUE,
    depth INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    member_count INTEGER NOT NULL DEFAULT 0,
    etag VARCHAR(64) NOT NULL DEFAULT '',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_iot_org_node_parent ON iot_org_node (parent_id);

-- 7. 项目表
CREATE TABLE IF NOT EXISTS iot_project (
    id SERIAL PRIMARY KEY,
    parent_id INTEGER REFERENCES iot_project(id) ON DELETE SET NULL,
    code VARCHAR(6) NOT NULL UNIQUE,
    name VARCHAR(64) NOT NULL,
    version_tag VARCHAR(64) NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    color VARCHAR(32) NOT NULL DEFAULT 'bg-indigo-500',
    issue_seq INTEGER NOT NULL DEFAULT 100,
    member_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    interface_user_id INTEGER REFERENCES iot_employee(id) ON DELETE SET NULL,
    tag_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    workflow JSONB NOT NULL DEFAULT '[]'::jsonb,
    row_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_iot_project_parent_id ON iot_project (parent_id);

-- 8. 工单主表
CREATE TABLE IF NOT EXISTS iot_issue (
    id SERIAL PRIMARY KEY,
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
    notify_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    use_project_workflow BOOLEAN NOT NULL DEFAULT TRUE,
    resolved_at TIMESTAMPTZ,
    row_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_iot_issue_project_status ON iot_issue (project_id, status);
CREATE INDEX IF NOT EXISTS ix_iot_issue_project_created ON iot_issue (project_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS ix_iot_issue_created_id ON iot_issue (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS ix_iot_issue_parent ON iot_issue (parent_issue_id);
CREATE INDEX IF NOT EXISTS ix_iot_issue_due_date ON iot_issue (due_date);

-- 9. 工单详情大字段表
CREATE TABLE IF NOT EXISTS iot_issue_detail (
    id SERIAL PRIMARY KEY,
    issue_id INTEGER NOT NULL UNIQUE REFERENCES iot_issue(id) ON DELETE CASCADE,
    description TEXT NOT NULL DEFAULT '',
    resolution_note TEXT NOT NULL DEFAULT '',
    artifact_links TEXT NOT NULL DEFAULT '[]',
    images TEXT NOT NULL DEFAULT '[]',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 10. 工单指派关系表
CREATE TABLE IF NOT EXISTS iot_assignment (
    id SERIAL PRIMARY KEY,
    issue_id INTEGER NOT NULL REFERENCES iot_issue(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES iot_employee(id),
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT uq_iot_assignment_issue_emp UNIQUE (issue_id, employee_id)
);
CREATE INDEX IF NOT EXISTS ix_iot_assignment_emp ON iot_assignment (employee_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_iot_assignment_primary_unique ON iot_assignment (issue_id) WHERE is_primary = TRUE;

-- 11. 工单时间线事件表
CREATE TABLE IF NOT EXISTS iot_ticket_event (
    id SERIAL PRIMARY KEY,
    issue_id INTEGER NOT NULL REFERENCES iot_issue(id) ON DELETE CASCADE,
    event_type VARCHAR(32) NOT NULL,
    operator_id INTEGER REFERENCES iot_employee(id) ON DELETE SET NULL,
    source_channel VARCHAR(16) NOT NULL DEFAULT 'WEB',
    client_name VARCHAR(64) NOT NULL DEFAULT 'web',
    is_auto BOOLEAN NOT NULL DEFAULT FALSE,
    summary TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_iot_ticket_event_issue_created ON iot_ticket_event (issue_id, created_at);
CREATE INDEX IF NOT EXISTS ix_iot_ticket_event_channel_op ON iot_ticket_event (source_channel, operator_id, created_at);

-- 12. 平台审计日志表
CREATE TABLE IF NOT EXISTS iot_platform_audit_log (
    id SERIAL PRIMARY KEY,
    operator_id INTEGER REFERENCES iot_employee(id) ON DELETE SET NULL,
    action VARCHAR(16) NOT NULL,
    module VARCHAR(16) NOT NULL,
    target_key VARCHAR(64) NOT NULL DEFAULT '-',
    target_name VARCHAR(255) NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    target_issue_id INTEGER REFERENCES iot_issue(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_iot_audit_created ON iot_platform_audit_log (created_at);
CREATE INDEX IF NOT EXISTS ix_iot_audit_module_action ON iot_platform_audit_log (module, action, operator_id);

-- 13. 通知出站队列表
CREATE TABLE IF NOT EXISTS iot_notification (
    id SERIAL PRIMARY KEY,
    event_id INTEGER NOT NULL REFERENCES iot_ticket_event(id) ON DELETE CASCADE,
    issue_id INTEGER NOT NULL REFERENCES iot_issue(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES iot_employee(id),
    kind VARCHAR(32) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    idempotency_key VARCHAR(64) NOT NULL UNIQUE,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    external_request_id VARCHAR(128) NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_iot_notif_event_recipient UNIQUE (event_id, recipient_id)
);
CREATE INDEX IF NOT EXISTS ix_iot_notif_pending_retry ON iot_notification (next_retry_at) WHERE status IN ('PENDING', 'FAILED');

-- 14. MCP 会话表
CREATE TABLE IF NOT EXISTS iot_mcp_session (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES iot_employee(id),
    client_name VARCHAR(64) NOT NULL DEFAULT 'mcp-client',
    refresh_token_hash VARCHAR(128) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_iot_mcp_session_employee_id ON iot_mcp_session (employee_id);

-- 15. 幂等记录表
CREATE TABLE IF NOT EXISTS iot_idempotency_record (
    id SERIAL PRIMARY KEY,
    actor_id INTEGER NOT NULL REFERENCES iot_employee(id),
    idempotency_key VARCHAR(128) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    status_code INTEGER NOT NULL,
    response_body JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT uq_iot_idempotency_actor_key UNIQUE (actor_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS ix_iot_idempotency_expires ON iot_idempotency_record (expires_at);

-- 16. Hermes 命令动作日志表
CREATE TABLE IF NOT EXISTS iot_command_action_log (
    id SERIAL PRIMARY KEY,
    idempotency_key VARCHAR(128) NOT NULL UNIQUE,
    actor INTEGER NOT NULL REFERENCES iot_employee(id),
    action VARCHAR(32) NOT NULL,
    target_id VARCHAR(64),
    target_issue_id INTEGER REFERENCES iot_issue(id) ON DELETE SET NULL,
    before_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    after_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    request_id VARCHAR(64) NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 17. 同步状态表
CREATE TABLE IF NOT EXISTS iot_sync_state (
    id SERIAL PRIMARY KEY,
    key VARCHAR(64) NOT NULL UNIQUE,
    cursor VARCHAR(255) NOT NULL DEFAULT '',
    etag VARCHAR(64) NOT NULL DEFAULT '',
    last_success_at TIMESTAMPTZ,
    last_error TEXT NOT NULL DEFAULT '',
    consecutive_failures INTEGER NOT NULL DEFAULT 0
);

-- 18. 工作流模板表
CREATE TABLE IF NOT EXISTS iot_workflow_template (
    id SERIAL PRIMARY KEY,
    issue_type VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(64) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    nodes JSONB NOT NULL DEFAULT '[]'::jsonb,
    row_version INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 19. 全局配置表
CREATE TABLE IF NOT EXISTS iot_app_config (
    id SERIAL PRIMARY KEY,
    key VARCHAR(64) NOT NULL UNIQUE,
    value_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 20. 兜底 KV 存储表（外部 Redis 不可用时降级使用）
CREATE TABLE IF NOT EXISTS iot_kv_store (
    id SERIAL PRIMARY KEY,
    key VARCHAR(255) NOT NULL UNIQUE,
    value TEXT NOT NULL,
    expires_at DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_iot_kv_store_expires ON iot_kv_store (expires_at);
