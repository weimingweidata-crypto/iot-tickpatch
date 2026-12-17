-- TickPatch V2 数据库迁移脚本（2026-11-30）
-- 目标：
-- 1. 新增 iot_workflow_template 表（按工单类型配置状态节点编排）
-- 2. 为 iot_project 表新增 parent_id 列支持多级子项目组织树

BEGIN;

CREATE TABLE IF NOT EXISTS iot_workflow_template (
    issue_type VARCHAR(20) PRIMARY KEY,
    name VARCHAR(64) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    nodes JSONB NOT NULL DEFAULT '[]'::jsonb,
    row_version INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE iot_workflow_template IS '按工单类型配置的状态节点编排模板表';
COMMENT ON COLUMN iot_workflow_template.issue_type IS '工单类型：BUG/REQUIREMENT/TASK/SUGGESTION';
COMMENT ON COLUMN iot_workflow_template.name IS '工单类型展示名称';
COMMENT ON COLUMN iot_workflow_template.description IS '状态流转编排说明';
COMMENT ON COLUMN iot_workflow_template.nodes IS '状态节点编排JSON列表';
COMMENT ON COLUMN iot_workflow_template.row_version IS '乐观锁版本号';
COMMENT ON COLUMN iot_workflow_template.updated_at IS '最后更新时间';

ALTER TABLE iot_project ADD COLUMN IF NOT EXISTS parent_id VARCHAR(32);
CREATE INDEX IF NOT EXISTS ix_iot_project_parent_id ON iot_project(parent_id);

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_project_parent_id') THEN
        ALTER TABLE iot_project
        ADD CONSTRAINT fk_iot_project_parent_id FOREIGN KEY (parent_id) REFERENCES iot_project(id) ON DELETE SET NULL NOT VALID;
    END IF;
END $$;

COMMENT ON COLUMN iot_project.parent_id IS '上级项目ID（支持多级子项目树，顶级项目为空）';

COMMIT;
