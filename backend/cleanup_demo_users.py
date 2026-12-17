#!/usr/bin/env python3
"""
一键清理演示员工 u1~u5（张三/李四/王五/赵六/陈七）产生的全部业务数据及员工记录。
用法：
  cd /Users/weimingwei/PycharmProjects/iot-tickpatch/backend
  .venv/bin/python cleanup_demo_users.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from app.infrastructure.db import AsyncSessionLocal
from app.infrastructure.orm.models import (
    AssignmentModel,
    CommandActionLogModel,
    EmployeeModel,
    IdempotencyRecordModel,
    IssueDetailModel,
    IssueModel,
    McpSessionModel,
    MemberProfileModel,
    NotificationModel,
    PlatformAuditLogModel,
    ProjectModel,
    TicketEventModel,
    WorkflowTemplateModel,
)
from sqlalchemy import delete, or_, select, update

TARGET_IDS = ("u1", "u2", "u3", "u4", "u5")
TARGET_SET = set(TARGET_IDS)


def _clean_workflow_nodes(nodes: list | None) -> tuple[list, bool]:
    if not isinstance(nodes, list):
        return [], False
    changed = False
    out = []
    for node in nodes:
        if not isinstance(node, dict):
            out.append(node)
            continue
        n = dict(node)
        raw_uids = list(n.get("userIds") or [])
        new_uids = [u for u in raw_uids if u not in TARGET_SET]
        if new_uids != raw_uids:
            n["userIds"] = new_uids
            changed = True
        if n.get("primaryId") in TARGET_SET:
            n["primaryId"] = new_uids[0] if new_uids else None
            changed = True
        out.append(n)
    return out, changed


async def main() -> None:
    async with AsyncSessionLocal() as session:
        # 1. 递归收集由 u1~u5 报告的工单及其所有子工单 ID
        all_issues = list((await session.execute(select(IssueModel.id, IssueModel.parent_issue_id, IssueModel.reporter_id))).all())
        children_by_parent: dict[int, list[int]] = {}
        demo_issue_ids: set[int] = set()
        for iid, pid, rep in all_issues:
            if pid is not None:
                children_by_parent.setdefault(pid, []).append(iid)
            if rep in TARGET_SET:
                demo_issue_ids.add(iid)

        queue = list(demo_issue_ids)
        while queue:
            cur = queue.pop()
            for child_id in children_by_parent.get(cur, []):
                if child_id not in demo_issue_ids:
                    demo_issue_ids.add(child_id)
                    queue.append(child_id)

        demo_issue_list = sorted(demo_issue_ids)
        print(f"待清理演示员工: {', '.join(TARGET_IDS)}")
        print(f"匹配待删除工单数: {len(demo_issue_list)}")

        # 2. 清理关联业务表
        notif_cond = NotificationModel.recipient_id.in_(TARGET_IDS)
        if demo_issue_list:
            notif_cond = or_(notif_cond, NotificationModel.issue_id.in_(demo_issue_list))
        r_notif = await session.execute(delete(NotificationModel).where(notif_cond))

        ev_cond = TicketEventModel.operator_id.in_(TARGET_IDS)
        if demo_issue_list:
            ev_cond = or_(ev_cond, TicketEventModel.issue_id.in_(demo_issue_list))
        r_ev = await session.execute(delete(TicketEventModel).where(ev_cond))

        asg_cond = AssignmentModel.employee_id.in_(TARGET_IDS)
        if demo_issue_list:
            asg_cond = or_(asg_cond, AssignmentModel.issue_id.in_(demo_issue_list))
        r_asg = await session.execute(delete(AssignmentModel).where(asg_cond))

        aud_cond = PlatformAuditLogModel.operator_id.in_(TARGET_IDS)
        if demo_issue_list:
            aud_cond = or_(aud_cond, PlatformAuditLogModel.target_issue_id.in_(demo_issue_list))
        r_aud = await session.execute(delete(PlatformAuditLogModel).where(aud_cond))

        cmd_cond = CommandActionLogModel.actor.in_(TARGET_IDS)
        if demo_issue_list:
            cmd_cond = or_(cmd_cond, CommandActionLogModel.target_issue_id.in_(demo_issue_list))
        r_cmd = await session.execute(delete(CommandActionLogModel).where(cmd_cond))

        r_idem = await session.execute(delete(IdempotencyRecordModel).where(IdempotencyRecordModel.actor_id.in_(TARGET_IDS)))
        r_mcp = await session.execute(delete(McpSessionModel).where(McpSessionModel.employee_id.in_(TARGET_IDS)))

        # 3. 删除工单详情与工单主表
        r_detail_cnt = 0
        r_issue_cnt = 0
        if demo_issue_list:
            await session.execute(
                update(IssueModel)
                .where(IssueModel.parent_issue_id.in_(demo_issue_list), ~IssueModel.id.in_(demo_issue_list))
                .values(parent_issue_id=None)
            )
            r_det = await session.execute(delete(IssueDetailModel).where(IssueDetailModel.issue_id.in_(demo_issue_list)))
            r_iss = await session.execute(delete(IssueModel).where(IssueModel.id.in_(demo_issue_list)))
            r_detail_cnt = r_det.rowcount or 0
            r_issue_cnt = r_iss.rowcount or 0

        # 4. 清理项目表中的负责人、成员列表与状态节点挂人
        projects = list((await session.execute(select(ProjectModel))).scalars().all())
        updated_projects = 0
        for p in projects:
            dirty = False
            if p.interface_user_id in TARGET_SET:
                p.interface_user_id = None
                dirty = True
            old_members = list(p.member_ids or [])
            new_members = [m for m in old_members if m not in TARGET_SET]
            if new_members != old_members:
                p.member_ids = new_members
                dirty = True
            new_wf, wf_changed = _clean_workflow_nodes(p.workflow)
            if wf_changed:
                p.workflow = new_wf
                dirty = True
            if dirty:
                updated_projects += 1

        # 5. 清理按工单类型状态编排模板中的挂人
        templates = list((await session.execute(select(WorkflowTemplateModel))).scalars().all())
        updated_templates = 0
        for tpl in templates:
            new_nodes, changed = _clean_workflow_nodes(tpl.nodes)
            if changed:
                tpl.nodes = new_nodes
                updated_templates += 1

        # 6. 删除成员扩展档案与员工主表记录
        r_prof = await session.execute(delete(MemberProfileModel).where(MemberProfileModel.employee_id.in_(TARGET_IDS)))
        r_emp = await session.execute(delete(EmployeeModel).where(EmployeeModel.id.in_(TARGET_IDS)))

        await session.commit()

        print("=== 清理完成 ===")
        print(f"删除工单主表 (iot_issue): {r_issue_cnt}")
        print(f"删除工单详情 (iot_issue_detail): {r_detail_cnt}")
        print(f"删除经办人关联 (iot_assignment): {r_asg.rowcount or 0}")
        print(f"删除工单时间轴事件 (iot_ticket_event): {r_ev.rowcount or 0}")
        print(f"删除通知台账 (iot_notification): {r_notif.rowcount or 0}")
        print(f"删除审计日志 (iot_platform_audit_log): {r_aud.rowcount or 0}")
        print(f"删除机器人命令日志 (iot_command_action_log): {r_cmd.rowcount or 0}")
        print(f"删除幂等记录 (iot_idempotency_record): {r_idem.rowcount or 0}")
        print(f"删除 MCP 会话 (iot_mcp_session): {r_mcp.rowcount or 0}")
        print(f"清理项目成员/负责人/流程挂人 (iot_project): {updated_projects} 个项目")
        print(f"清理类型编排模板挂人 (iot_workflow_template): {updated_templates} 个模板")
        print(f"删除成员档案 (iot_member_profile): {r_prof.rowcount or 0}")
        print(f"删除员工记录 (iot_employee): {r_emp.rowcount or 0}")


if __name__ == "__main__":
    asyncio.run(main())
