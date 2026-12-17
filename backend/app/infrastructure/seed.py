from __future__ import annotations

from datetime import date, datetime, timedelta

from app.application.helpers import invalidate_actor_cache, invalidate_employees_cache, invalidate_projects_cache
from app.domain.common import TZ_SHANGHAI, utc_now
from app.domain.tag import DEFAULT_TAG_GROUPS
from app.infrastructure.orm.models import (
    AppConfigModel,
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
    SyncStateModel,
    TagGroupModel,
    TagModel,
    TicketEventModel,
)
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession


def _offset_date(days: int) -> date:
    return (utc_now() + timedelta(days=days)).date()


def _offset_dt(days: int, hour: int = 10, minute: int = 0) -> datetime:
    d = _offset_date(days)
    return datetime(d.year, d.month, d.day, hour, minute, tzinfo=TZ_SHANGHAI)


async def seed_demo_data(session: AsyncSession, *, force_reset: bool = False) -> bool:
    """Seed demo data using autoincrement integer PKs. Returns True if seeded."""
    if force_reset:
        for tbl in (
            NotificationModel,
            TicketEventModel,
            AssignmentModel,
            IssueDetailModel,
            IssueModel,
            PlatformAuditLogModel,
            CommandActionLogModel,
            IdempotencyRecordModel,
            McpSessionModel,
            ProjectModel,
            MemberProfileModel,
            EmployeeModel,
            TagModel,
            TagGroupModel,
            SyncStateModel,
            AppConfigModel,
        ):
            await session.execute(delete(tbl))
        await session.flush()

    existing = await session.scalar(select(ProjectModel.id).limit(1))
    if existing is not None and not force_reset:
        return False

    now = utc_now()

    # 1. Tag groups & tags (自增 Integer 主键)
    group_id_by_name: dict[str, int] = {}
    for idx, gname in enumerate(DEFAULT_TAG_GROUPS):
        grp = TagGroupModel(name=gname, sort=idx)
        session.add(grp)
        await session.flush()
        group_id_by_name[gname] = grp.id
    default_grp = TagGroupModel(name="通用分组", sort=99)
    session.add(default_grp)
    await session.flush()
    group_id_by_name["通用分组"] = default_grp.id

    tags_spec = [
        ("前端", "研发技能", 0),
        ("后端", "研发技能", 1),
        ("高并发", "研发技能", 2),
        ("嵌入式", "研发技能", 3),
        ("架构", "研发技能", 4),
        ("iOS", "端侧领域", 5),
        ("Android", "端侧领域", 6),
        ("蓝牙", "端侧领域", 7),
        ("OTA", "端侧领域", 0),
        ("测试", "质量保障", 1),
        ("自动化", "质量保障", 2),
        ("负责人", "角色管理", 3),
        ("移动端", "端侧领域", 4),
        ("平台", "通用分组", 5),
    ]
    tag_id_by_name: dict[str, int] = {}
    for idx, (name, group, color) in enumerate(tags_spec):
        tm = TagModel(name=name, group_id=group_id_by_name[group], color=color, sort=idx)
        session.add(tm)
        await session.flush()
        tag_id_by_name[name] = tm.id

    # 2. Employees & MemberProfiles（仅初始化内置 admin 超级管理员账号）
    admin_emp = EmployeeModel(
        external_id="admin",
        employee_no="ADMIN",
        name="系统管理员",
        username="admin",
        department="系统管理",
        title="超级管理员",
        avatar_bg="bg-slate-900",
        status="active",
        wecom_ready=False,
        password_hash="",
        synced_at=now,
    )
    session.add(admin_emp)
    await session.flush()
    admin_id = admin_emp.id
    session.add(MemberProfileModel(employee_id=admin_id, role="超级管理员", tag_ids=[], mcp_enabled=True))
    await session.flush()

    # 3. Projects (自增 Integer 主键)
    proj_app = ProjectModel(
        code="APP",
        name="车联网 App",
        version_tag="v2.4.0",
        color="bg-indigo-500",
        issue_seq=107,
        description="面向车主的移动端 App，覆盖蓝牙钥匙、远程控车与行程服务",
        member_ids=[admin_id],
        interface_user_id=admin_id,
        tag_ids=[tag_id_by_name["移动端"], tag_id_by_name["蓝牙"]],
        workflow=[
            {"status": "OPEN", "label": "待处理", "color": "slate", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "IN_PROGRESS", "label": "处理中", "color": "blue", "category": "IN_PROGRESS", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "RESOLVED", "label": "已解决", "color": "emerald", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "CLOSED", "label": "已关闭", "color": "zinc", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
        ],
        created_at=_offset_dt(-120),
    )
    proj_iot = ProjectModel(
        code="IOT",
        name="IoT 设备端",
        version_tag="v1.8.0",
        color="bg-emerald-500",
        issue_seq=104,
        description="T-Box 车载终端嵌入式软件，负责 MQTT 通信、OTA 升级与传感器采集",
        member_ids=[admin_id],
        interface_user_id=admin_id,
        tag_ids=[tag_id_by_name["嵌入式"], tag_id_by_name["OTA"]],
        workflow=[
            {"status": "OPEN", "label": "待处理", "color": "slate", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "IN_PROGRESS", "label": "处理中", "color": "blue", "category": "IN_PROGRESS", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "RESOLVED", "label": "已解决", "color": "emerald", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "CLOSED", "label": "已关闭", "color": "zinc", "category": "DONE", "isBuiltIn": True, "enabled": False, "userIds": [], "primaryId": None},
        ],
        created_at=_offset_dt(-95),
    )
    proj_adm = ProjectModel(
        code="ADM",
        name="运营后台",
        version_tag="v2.5.0",
        color="bg-amber-500",
        issue_seq=102,
        description="车队运营管理后台 Web 端，提供车辆管理、权限配置与报表导出",
        member_ids=[admin_id],
        interface_user_id=admin_id,
        tag_ids=[tag_id_by_name["平台"]],
        workflow=[
            {"status": "OPEN", "label": "待处理", "color": "slate", "category": "TODO", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "IN_PROGRESS", "label": "处理中", "color": "blue", "category": "IN_PROGRESS", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "RESOLVED", "label": "已解决", "color": "emerald", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
            {"status": "CLOSED", "label": "已关闭", "color": "zinc", "category": "DONE", "isBuiltIn": True, "enabled": True, "userIds": [], "primaryId": None},
        ],
        created_at=_offset_dt(-60),
    )
    session.add_all([proj_app, proj_iot, proj_adm])
    await session.flush()

    # 4. Issues + Assignments + Events
    async def add_issue(
        *,
        key: str,
        project_id: int,
        title: str,
        description: str,
        status: str,
        priority: str,
        issue_type: str = "BUG",
        env: str = "TEST",
        version_tag: str = "v2.4.0",
        reporter_id: int = admin_id,
        parent_id: int | None = None,
        start_off: int = -4,
        due_off: int = 2,
        created_off: int = -5,
        resolution_note: str = "",
        assignees: list[tuple[int, bool]] | None = None,
        events: list[tuple[str, int | None, str, str, int, bool]] | None = None,
    ) -> IssueModel:
        m = IssueModel(
            key=key,
            project_id=project_id,
            parent_issue_id=parent_id,
            type=issue_type,
            title=title,
            status=status,
            priority=priority,
            env=env,
            version_tag=version_tag,
            start_date=_offset_date(start_off),
            due_date=_offset_date(due_off),
            reporter_id=reporter_id,
            notify_enabled=True,
            resolved_at=_offset_dt(-1, 17, 5) if status in ("RESOLVED", "CLOSED") else None,
            created_at=_offset_dt(created_off, 10, 15),
            updated_at=_offset_dt(created_off, 10, 15),
        )
        session.add(m)
        await session.flush()
        session.add(
            IssueDetailModel(
                issue_id=m.id,
                description=description,
                resolution_note=resolution_note,
                artifact_links="[]",
                images="[]",
                updated_at=_offset_dt(created_off, 10, 15),
            )
        )
        for emp_id, is_prim in assignees or []:
            session.add(AssignmentModel(issue_id=m.id, employee_id=emp_id, is_primary=is_prim))
        for etype, op_id, summary, detail, off_d, is_auto in events or []:
            session.add(
                TicketEventModel(
                    issue_id=m.id,
                    event_type=etype,
                    operator_id=op_id,
                    source_channel="WEB",
                    client_name="web",
                    is_auto=is_auto,
                    summary=summary,
                    detail=detail,
                    created_at=_offset_dt(off_d, 14, 0),
                )
            )
        return m

    app101 = await add_issue(
        key="APP-101",
        project_id=proj_app.id,
        title="iOS 端蓝牙钥匙靠近解锁偶发无响应，需重启 App 恢复",
        description="【复现步骤】\n1. 手机锁屏状态离开车辆 20 米以上等待蓝牙断开\n2. 30 分钟后走近车门，拉动门把手\n\n【预期结果】\nApp 后台自动重连 BLE 并完成无感解锁\n\n【实际结果】\n约 30% 概率无响应，需手动杀进程重启 App",
        status="IN_PROGRESS",
        priority="P0",
        due_off=-2,
        created_off=-5,
        assignees=[(admin_id, True)],
        events=[
            ("CREATED", admin_id, "创建了工单 APP-101", "", -5, False),
            ("STATUS_CHANGED", admin_id, "将状态流转为「处理中」", "已复现，正在排查 BLE 广播心跳间隔", -3, False),
        ],
    )
    await add_issue(
        key="APP-102",
        project_id=proj_app.id,
        title="行程轨迹详情页加载超过 500 个 GPS 坐标点时地图卡顿",
        description="打开超过 2 小时的长途行程记录，缩放地图查看轨迹时掉帧明显。",
        status="OPEN",
        priority="P1",
        due_off=3,
        created_off=-3,
        assignees=[],
        events=[("CREATED", admin_id, "创建了工单 APP-102", "", -3, False)],
    )
    await add_issue(
        key="APP-103",
        project_id=proj_app.id,
        title="远程控车指令下发超时后，按钮未恢复可点击状态",
        description="弱网环境下点击“远程开空调”，接口返回 504 超时后，Loading 动画一直转圈。",
        status="RESOLVED",
        priority="P1",
        due_off=1,
        created_off=-6,
        resolution_note="前端在 finally 块统一重置 Loading 状态并提示重试；后端将指令查询超时调整为 15s（已合入 v2.4.1）。",
        assignees=[(admin_id, True)],
        events=[
            ("CREATED", admin_id, "创建了工单 APP-103", "", -6, False),
            ("STATUS_CHANGED", admin_id, "将状态流转为「已解决」", "已合入 v2.4.1", -1, False),
        ],
    )
    await add_issue(
        key="APP-104",
        project_id=proj_app.id,
        title="车主消息中心未读角标偶发清零延迟",
        description="点击全部已读后，角标约 5 秒后才刷新消失。",
        status="OPEN",
        priority="P2",
        due_off=5,
        created_off=-2,
        assignees=[],
        events=[("CREATED", admin_id, "创建了工单 APP-104（待认领）", "", -2, False)],
    )

    await add_issue(
        key="APP-105",
        project_id=proj_app.id,
        parent_id=app101.id,
        title="安卓端 BLE 重连状态机偶发死锁，需补充退避重试",
        description="复现：快速进出地库弱信号区 5 次；修复：重连退避上限调整为 8 次。",
        status="CLOSED",
        priority="P1",
        due_off=-1,
        created_off=-4,
        resolution_note="已随父单方案一并修复并回归通过。",
        assignees=[(admin_id, True)],
        events=[
            ("CREATED", admin_id, "创建了工单 APP-105（父单 APP-101）", "", -4, False),
            ("STATUS_CHANGED", admin_id, "将状态流转为「已关闭」", "已随父单方案一并修复并回归通过。", -2, True),
        ],
    )
    await add_issue(
        key="APP-106",
        project_id=proj_app.id,
        parent_id=app101.id,
        title="iOS 后台 BLE 任务被系统挂起导致心跳中断",
        description="后台任务改用 Background Task + 心跳补偿队列。",
        status="CLOSED",
        priority="P2",
        due_off=1,
        created_off=-4,
        resolution_note="已随父单方案一并修复并回归通过。",
        assignees=[(admin_id, True)],
        events=[
            ("CREATED", admin_id, "创建了工单 APP-106（父单 APP-101）", "", -4, False),
            ("STATUS_CHANGED", admin_id, "将状态流转为「已关闭」", "已随父单方案一并修复并回归通过。", -2, True),
        ],
    )
    await add_issue(
        key="APP-107",
        project_id=proj_app.id,
        parent_id=app101.id,
        title="车端 BLE 广播间隔与手机扫描窗口不匹配排查",
        description="与嵌入式联调中：调整广播间隔 40ms→80ms 对比功耗。",
        status="IN_PROGRESS",
        priority="P1",
        due_off=2,
        created_off=-4,
        assignees=[(admin_id, True)],
        events=[
            ("CREATED", admin_id, "创建了工单 APP-107（父单 APP-101）", "", -4, False),
            ("STATUS_CHANGED", admin_id, "将状态流转为「处理中」", "", -2, False),
        ],
    )

    iot101 = await add_issue(
        key="IOT-101",
        project_id=proj_iot.id,
        title="T-Box 休眠唤醒后 MQTT 心跳重连引发瞬时连接风暴",
        description="车辆地下车库恢复信号后，大量终端在同一秒内重连 Broker。",
        status="IN_PROGRESS",
        priority="P0",
        env="PROD",
        due_off=1,
        created_off=-5,
        assignees=[(admin_id, True)],
        events=[("CREATED", admin_id, "创建了工单 IOT-101", "", -5, False)],
    )
    await add_issue(
        key="IOT-102",
        project_id=proj_iot.id,
        title="OTA 差分包校验失败时未清理临时缓存分片",
        description="导致后续重试下载空间不足。",
        status="OPEN",
        priority="P1",
        due_off=4,
        created_off=-2,
        assignees=[],
        events=[("CREATED", admin_id, "创建了工单 IOT-102（待认领）", "", -2, False)],
    )
    await add_issue(
        key="IOT-104",
        project_id=proj_iot.id,
        parent_id=iot101.id,
        title="MQTT ClientID 重复上线保护：平台侧踢线策略确认",
        description="与服务端确认同 ClientID 二次 CONNECT 的处理策略。",
        status="OPEN",
        priority="P1",
        due_off=3,
        created_off=-4,
        assignees=[(admin_id, True)],
        events=[("CREATED", admin_id, "创建了工单 IOT-104（父单 IOT-101）", "", -4, False)],
    )

    await add_issue(
        key="ADM-101",
        project_id=proj_adm.id,
        issue_type="REQUIREMENT",
        title="车队运营报表支持按省市区下钻导出 Excel",
        description="运营团队需要按区域维度导出每日在线车辆数。",
        status="IN_PROGRESS",
        priority="P2",
        due_off=6,
        created_off=-3,
        assignees=[(admin_id, True)],
        events=[("CREATED", admin_id, "创建了需求 ADM-101", "", -3, False)],
    )
    await add_issue(
        key="ADM-102",
        project_id=proj_adm.id,
        issue_type="TASK",
        title="升级后台 RBAC 权限菜单缓存刷新机制",
        description="修改角色权限后 30 秒内生效。",
        status="CLOSED",
        priority="P2",
        due_off=-2,
        created_off=-8,
        resolution_note="已上线并验证通过。",
        assignees=[(admin_id, True)],
        events=[
            ("CREATED", admin_id, "创建了任务 ADM-102", "", -8, False),
            ("STATUS_CHANGED", admin_id, "将状态流转为「已关闭」", "已上线并验证通过", -3, False),
        ],
    )

    audit_seed = [
        (admin_id, "UPDATE", "PROJECT", "APP", "车联网 App", "更新了项目状态流转节点人员配置", None, -2),
        (admin_id, "UPDATE", "ISSUE", "APP-101", "iOS 端蓝牙钥匙靠近解锁偶发无响应", "将工单状态流转为「处理中」", app101.id, -3),
        (admin_id, "CREATE", "ISSUE", "APP-101", "iOS 端蓝牙钥匙靠近解锁偶发无响应", "创建了缺陷工单", app101.id, -4),
        (admin_id, "CREATE", "TAG", "TAG", "嵌入式", "在分组「研发技能」下初始化全局标签", None, -5),
    ]
    for op, act, mod, tkey, tname, summ, tid, off_d in audit_seed:
        session.add(
            PlatformAuditLogModel(
                operator_id=op,
                action=act,
                module=mod,
                target_key=tkey,
                target_name=tname,
                summary=summ,
                target_issue_id=tid,
                created_at=_offset_dt(off_d, 16, 40),
            )
        )

    session.add(AppConfigModel(key="global", value_json={"autoCloseDays": 3, "mcpRateLimitPerMin": 60, "mcpMaxBatchSize": 50}))
    session.add(SyncStateModel(key="employee_directory", cursor="", last_success_at=now, last_error="", consecutive_failures=0))

    await session.commit()
    invalidate_projects_cache()
    invalidate_employees_cache()
    invalidate_actor_cache()
    return True
