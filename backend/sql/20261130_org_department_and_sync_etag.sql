-- TickPatch V2 数据库迁移脚本（2026-11-30）
-- 目标：
-- 1. 新增 iot_department 表（同步自 GET /v1/departments）
-- 2. 新增 iot_org_node 表（同步自 GET /v1/org/tree，支持父子自关联）
-- 3. 为 iot_sync_state 补充 etag 字段记录外部目录数据新鲜度

BEGIN;

CREATE TABLE IF NOT EXISTS iot_department (
    id VARCHAR(64) PRIMARY KEY,
    department VARCHAR(255) NOT NULL UNIQUE,
    parent_department VARCHAR(255) NOT NULL DEFAULT '',
    name VARCHAR(128) NOT NULL,
    member_count INTEGER NOT NULL DEFAULT 0,
    etag VARCHAR(64) NOT NULL DEFAULT '',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE iot_department IS '外部部门目录与人数统计快照表（同步自 /v1/departments）';
COMMENT ON COLUMN iot_department.id IS '部门主键ID';
COMMENT ON COLUMN iot_department.department IS '部门完整路径（如 云端软件研发部/云端开发组）';
COMMENT ON COLUMN iot_department.parent_department IS '上级部门完整路径（一级部门为空）';
COMMENT ON COLUMN iot_department.name IS '当前部门短名称';
COMMENT ON COLUMN iot_department.member_count IS '部门在职成员数';
COMMENT ON COLUMN iot_department.etag IS '最近同步的外部ETag版本号';
COMMENT ON COLUMN iot_department.synced_at IS '最后同步时间';

CREATE TABLE IF NOT EXISTS iot_org_node (
    id VARCHAR(64) PRIMARY KEY,
    parent_id VARCHAR(64) REFERENCES iot_org_node(id) ON DELETE SET NULL,
    name VARCHAR(128) NOT NULL,
    full_path VARCHAR(255) NOT NULL UNIQUE,
    depth INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    member_count INTEGER NOT NULL DEFAULT 0,
    etag VARCHAR(64) NOT NULL DEFAULT '',
    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_iot_org_node_parent ON iot_org_node(parent_id);

COMMENT ON TABLE iot_org_node IS '组织架构树节点快照表（同步自 /v1/org/tree，支持父子自关联）';
COMMENT ON COLUMN iot_org_node.id IS '组织节点主键ID';
COMMENT ON COLUMN iot_org_node.parent_id IS '父节点主键ID（根节点为空，关联iot_org_node.id）';
COMMENT ON COLUMN iot_org_node.name IS '组织节点名称';
COMMENT ON COLUMN iot_org_node.full_path IS '组织完整路径（如 EE开发部/仪表开发组）';
COMMENT ON COLUMN iot_org_node.depth IS '节点层级深度（0为一级部门）';
COMMENT ON COLUMN iot_org_node.sort IS '同级展示排序序号';
COMMENT ON COLUMN iot_org_node.member_count IS '本节点及下属累计人数';
COMMENT ON COLUMN iot_org_node.etag IS '最近同步的外部ETag版本号';
COMMENT ON COLUMN iot_org_node.synced_at IS '最后同步时间';

ALTER TABLE iot_sync_state ADD COLUMN IF NOT EXISTS etag VARCHAR(64) NOT NULL DEFAULT '';
COMMENT ON COLUMN iot_sync_state.etag IS '最近成功同步的外部ETag版本号';

COMMIT;
