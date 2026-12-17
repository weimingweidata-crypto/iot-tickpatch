-- ============================================================================
-- TickPatch V2 数据库规范化迁移脚本（幂等，可重复执行）
-- 1. 统一全库表间关联使用目标表主键 ID（含 iot_tag_group -> id / iot_tag.group_id）
-- 2. 统一为全部 16 张表及所有字段补充 PostgreSQL COMMENT 注释
-- ============================================================================

BEGIN;

-- 1. iot_tag_group 主键由 name 切换为 id，iot_tag 外键改为 group_id -> iot_tag_group(id)
DO $$
DECLARE
    rec RECORD;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'iot_tag_group' AND column_name = 'id'
    ) THEN
        FOR rec IN
            SELECT conname FROM pg_constraint
            WHERE conrelid = 'iot_tag'::regclass AND contype = 'f'
        LOOP
            EXECUTE format('ALTER TABLE iot_tag DROP CONSTRAINT IF EXISTS %I', rec.conname);
        END LOOP;

        ALTER TABLE iot_tag_group ADD COLUMN id VARCHAR(32);
        UPDATE iot_tag_group SET id = 'tg_' || substr(md5(name), 1, 10) WHERE id IS NULL;
        ALTER TABLE iot_tag_group ALTER COLUMN id SET NOT NULL;
        ALTER TABLE iot_tag_group DROP CONSTRAINT IF EXISTS iot_tag_group_pkey;
        ALTER TABLE iot_tag_group ADD PRIMARY KEY (id);
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_iot_tag_group_name') THEN
            ALTER TABLE iot_tag_group ADD CONSTRAINT uq_iot_tag_group_name UNIQUE (name);
        END IF;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'iot_tag' AND column_name = 'group_id'
    ) THEN
        ALTER TABLE iot_tag ADD COLUMN group_id VARCHAR(32);
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'iot_tag' AND column_name = 'group_name'
        ) THEN
            UPDATE iot_tag t SET group_id = g.id
            FROM iot_tag_group g
            WHERE t.group_name = g.name AND t.group_id IS NULL;
        END IF;
        UPDATE iot_tag
        SET group_id = (SELECT id FROM iot_tag_group ORDER BY sort ASC LIMIT 1)
        WHERE group_id IS NULL;
        ALTER TABLE iot_tag ALTER COLUMN group_id SET NOT NULL;
        ALTER TABLE iot_tag DROP COLUMN IF EXISTS group_name;
    END IF;
END $$;

-- 2. iot_command_action_log 补充 target_issue_id 主键关联列
ALTER TABLE iot_command_action_log ADD COLUMN IF NOT EXISTS target_issue_id BIGINT;

-- 3. 补齐所有指向主键 ID 的外键约束（NOT VALID 避免历史脏数据阻塞，对后续写入强校验）
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_project_interface_user_id') THEN
        ALTER TABLE iot_project ADD CONSTRAINT fk_iot_project_interface_user_id FOREIGN KEY (interface_user_id) REFERENCES iot_employee(id) ON DELETE SET NULL NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_issue_reporter_id') THEN
        ALTER TABLE iot_issue ADD CONSTRAINT fk_iot_issue_reporter_id FOREIGN KEY (reporter_id) REFERENCES iot_employee(id) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_assignment_employee_id') THEN
        ALTER TABLE iot_assignment ADD CONSTRAINT fk_iot_assignment_employee_id FOREIGN KEY (employee_id) REFERENCES iot_employee(id) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_tag_group_id') THEN
        ALTER TABLE iot_tag ADD CONSTRAINT fk_iot_tag_group_id FOREIGN KEY (group_id) REFERENCES iot_tag_group(id) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_audit_target_issue_id') THEN
        ALTER TABLE iot_platform_audit_log ADD CONSTRAINT fk_iot_audit_target_issue_id FOREIGN KEY (target_issue_id) REFERENCES iot_issue(id) ON DELETE SET NULL NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_notification_recipient_id') THEN
        ALTER TABLE iot_notification ADD CONSTRAINT fk_iot_notification_recipient_id FOREIGN KEY (recipient_id) REFERENCES iot_employee(id) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_iot_cmd_target_issue_id') THEN
        ALTER TABLE iot_command_action_log ADD CONSTRAINT fk_iot_cmd_target_issue_id FOREIGN KEY (target_issue_id) REFERENCES iot_issue(id) ON DELETE SET NULL NOT VALID;
    END IF;
END $$;

-- 4. 全库 16 张表及所有字段注释由应用启动时 sync_all_table_and_column_comments(conn)
--    自动从 SQLAlchemy ORM 元数据幂等同步至 PostgreSQL（确保与代码 100% 一致）。

COMMIT;
