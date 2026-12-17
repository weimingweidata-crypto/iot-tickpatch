-- TickPatch V2 数据库迁移脚本（2026-11-29）
-- 目标：
-- 1. 将 iot_issue_detail 的 artifact_links、images 字段由 JSONB 改为普通 TEXT 字符串
-- 2. 附件文件改由火山云 TOS 对象存储托管，iot_issue_detail.images 仅保留远程 URL 字符串列表
-- 3. 同步更新表注释与字段注释

BEGIN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'iot_issue_detail'
          AND column_name = 'artifact_links'
          AND data_type = 'jsonb'
    ) THEN
        ALTER TABLE iot_issue_detail
            ALTER COLUMN artifact_links TYPE TEXT USING COALESCE(artifact_links::text, '[]'),
            ALTER COLUMN artifact_links SET DEFAULT '[]';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'iot_issue_detail'
          AND column_name = 'images'
          AND data_type = 'jsonb'
    ) THEN
        ALTER TABLE iot_issue_detail
            ALTER COLUMN images TYPE TEXT USING COALESCE(images::text, '[]'),
            ALTER COLUMN images SET DEFAULT '[]';
    END IF;
END $$;

COMMENT ON TABLE iot_issue_detail IS '工单大字段扩展子表（垂直分表：描述/解决说明/产出物与火山云附件远程地址字符串）';
COMMENT ON COLUMN iot_issue_detail.artifact_links IS '产出物链接列表JSON字符串（MR/PR/日志）';
COMMENT ON COLUMN iot_issue_detail.images IS '附件远程地址列表JSON字符串（火山云TOS URL，最多5个）';

COMMIT;
