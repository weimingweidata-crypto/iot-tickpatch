-- 工单大字段垂直分表迁移脚本（PostgreSQL 幂等可执行）
-- 将 iot_issue 中的 description / resolution_note / artifact_links / images 拆分到 1:1 子表 iot_issue_detail

BEGIN;

CREATE TABLE IF NOT EXISTS iot_issue_detail (
    issue_id        BIGINT PRIMARY KEY REFERENCES iot_issue(id) ON DELETE CASCADE,
    description     TEXT NOT NULL DEFAULT '',
    resolution_note TEXT NOT NULL DEFAULT '',
    artifact_links  JSONB NOT NULL DEFAULT '[]'::jsonb,
    images          JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE iot_issue_detail IS '工单大字段扩展子表（垂直分表：描述/解决说明/产出物/图片附件）';
COMMENT ON COLUMN iot_issue_detail.issue_id IS '关联工单主表ID';
COMMENT ON COLUMN iot_issue_detail.description IS '问题描述';
COMMENT ON COLUMN iot_issue_detail.resolution_note IS '解决说明（流转RESOLVED必填）';
COMMENT ON COLUMN iot_issue_detail.artifact_links IS '产出物链接列表（MR/PR/日志）';
COMMENT ON COLUMN iot_issue_detail.images IS '图片附件列表（最多5张）';
COMMENT ON COLUMN iot_issue_detail.updated_at IS '最后更新时间';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'iot_issue' AND column_name = 'description'
    ) THEN
        INSERT INTO iot_issue_detail (issue_id, description, resolution_note, artifact_links, images, updated_at)
        SELECT
            id,
            COALESCE(description, ''),
            COALESCE(resolution_note, ''),
            COALESCE(artifact_links, '[]'::jsonb),
            COALESCE(images, '[]'::jsonb),
            updated_at
        FROM iot_issue
        ON CONFLICT (issue_id) DO UPDATE SET
            description = EXCLUDED.description,
            resolution_note = EXCLUDED.resolution_note,
            artifact_links = EXCLUDED.artifact_links,
            images = EXCLUDED.images,
            updated_at = EXCLUDED.updated_at;

        ALTER TABLE iot_issue
            DROP COLUMN IF EXISTS description,
            DROP COLUMN IF EXISTS resolution_note,
            DROP COLUMN IF EXISTS artifact_links,
            DROP COLUMN IF EXISTS images;
    END IF;
END $$;

COMMIT;
