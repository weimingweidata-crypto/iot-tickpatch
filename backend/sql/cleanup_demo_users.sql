-- 清理演示员工 u1~u5 (张三/李四/王五/赵六/陈七) 产生的全部业务数据及员工档案
-- 可直接在 DBeaver / psql 中针对 iot_tickpatch 库执行（单事务原子提交）

BEGIN;

-- 1. 找出由 u1~u5 报告的工单（含其下属子工单）
CREATE TEMP TABLE _demo_issue_ids ON COMMIT DROP AS
WITH RECURSIVE demo_issues AS (
    SELECT id FROM iot_issue WHERE reporter_id IN ('u1', 'u2', 'u3', 'u4', 'u5')
    UNION
    SELECT c.id FROM iot_issue c INNER JOIN demo_issues d ON c.parent_issue_id = d.id
)
SELECT id FROM demo_issues;

-- 2. 清理通知台账、工单事件、经办人、审计日志、机器人命令、幂等记录、MCP会话
DELETE FROM iot_notification
WHERE recipient_id IN ('u1', 'u2', 'u3', 'u4', 'u5')
   OR issue_id IN (SELECT id FROM _demo_issue_ids);

DELETE FROM iot_ticket_event
WHERE operator_id IN ('u1', 'u2', 'u3', 'u4', 'u5')
   OR issue_id IN (SELECT id FROM _demo_issue_ids);

DELETE FROM iot_assignment
WHERE employee_id IN ('u1', 'u2', 'u3', 'u4', 'u5')
   OR issue_id IN (SELECT id FROM _demo_issue_ids);

DELETE FROM iot_platform_audit_log
WHERE operator_id IN ('u1', 'u2', 'u3', 'u4', 'u5')
   OR target_issue_id IN (SELECT id FROM _demo_issue_ids);

DELETE FROM iot_command_action_log
WHERE actor IN ('u1', 'u2', 'u3', 'u4', 'u5')
   OR target_issue_id IN (SELECT id FROM _demo_issue_ids);

DELETE FROM iot_idempotency_record
WHERE actor_id IN ('u1', 'u2', 'u3', 'u4', 'u5');

DELETE FROM iot_mcp_session
WHERE employee_id IN ('u1', 'u2', 'u3', 'u4', 'u5');

-- 3. 解除剩余工单对被删父工单的引用，再删除工单详情及工单主表
UPDATE iot_issue
SET parent_issue_id = NULL
WHERE parent_issue_id IN (SELECT id FROM _demo_issue_ids)
  AND id NOT IN (SELECT id FROM _demo_issue_ids);

DELETE FROM iot_issue_detail
WHERE issue_id IN (SELECT id FROM _demo_issue_ids);

DELETE FROM iot_issue
WHERE id IN (SELECT id FROM _demo_issue_ids);

-- 4. 清理项目表中的负责人、成员列表与状态编排节点挂人
UPDATE iot_project
SET interface_user_id = NULL
WHERE interface_user_id IN ('u1', 'u2', 'u3', 'u4', 'u5');

UPDATE iot_project
SET member_ids = COALESCE(
    (
        SELECT jsonb_agg(elem)
        FROM jsonb_array_elements_text(member_ids) AS elem
        WHERE elem NOT IN ('u1', 'u2', 'u3', 'u4', 'u5')
    ),
    '[]'::jsonb
);

UPDATE iot_project
SET workflow = COALESCE(
    (
        SELECT jsonb_agg(
            jsonb_set(
                jsonb_set(
                    node,
                    '{userIds}',
                    COALESCE(
                        (
                            SELECT jsonb_agg(u)
                            FROM jsonb_array_elements_text(COALESCE(node->'userIds', '[]'::jsonb)) AS u
                            WHERE u NOT IN ('u1', 'u2', 'u3', 'u4', 'u5')
                        ),
                        '[]'::jsonb
                    )
                ),
                '{primaryId}',
                CASE
                    WHEN (node->>'primaryId') IN ('u1', 'u2', 'u3', 'u4', 'u5') THEN 'null'::jsonb
                    ELSE COALESCE(node->'primaryId', 'null'::jsonb)
                END
            )
        )
        FROM jsonb_array_elements(workflow) AS node
    ),
    '[]'::jsonb
)
WHERE jsonb_typeof(workflow) = 'array';

-- 5. 清理按工单类型配置的状态编排模板中的挂人
UPDATE iot_workflow_template
SET nodes = COALESCE(
    (
        SELECT jsonb_agg(
            jsonb_set(
                jsonb_set(
                    node,
                    '{userIds}',
                    COALESCE(
                        (
                            SELECT jsonb_agg(u)
                            FROM jsonb_array_elements_text(COALESCE(node->'userIds', '[]'::jsonb)) AS u
                            WHERE u NOT IN ('u1', 'u2', 'u3', 'u4', 'u5')
                        ),
                        '[]'::jsonb
                    )
                ),
                '{primaryId}',
                CASE
                    WHEN (node->>'primaryId') IN ('u1', 'u2', 'u3', 'u4', 'u5') THEN 'null'::jsonb
                    ELSE COALESCE(node->'primaryId', 'null'::jsonb)
                END
            )
        )
        FROM jsonb_array_elements(nodes) AS node
    ),
    '[]'::jsonb
)
WHERE jsonb_typeof(nodes) = 'array';

-- 6. 删除成员扩展档案与员工主表记录
DELETE FROM iot_member_profile
WHERE employee_id IN ('u1', 'u2', 'u3', 'u4', 'u5');

DELETE FROM iot_employee
WHERE id IN ('u1', 'u2', 'u3', 'u4', 'u5');

COMMIT;
