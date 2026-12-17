from __future__ import annotations

from datetime import date, datetime

from app.infrastructure.db import Base
from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

# 跨方言类型：PostgreSQL 用 JSONB，SQLite 自动降级为 JSON；全部 20 张表统一使用自增 Integer 主键
JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class ProjectModel(Base):
    __tablename__ = "iot_project"
    __table_args__ = ({"comment": "项目配置与状态流转节点编排表"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="项目自增主键ID")
    parent_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_project.id", ondelete="SET NULL"), nullable=True, index=True, comment="上级项目ID（支持多级子项目树，顶级项目为空）")
    code: Mapped[str] = mapped_column(String(6), unique=True, nullable=False, comment="项目编号前缀（2-6位大写字母/数字，创建后不可修改）")
    name: Mapped[str] = mapped_column(String(64), nullable=False, comment="项目名称")
    version_tag: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="项目当前版本号（如 v2.4.0，创建工单时自动带出）")
    description: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="项目描述")
    color: Mapped[str] = mapped_column(String(32), default="bg-indigo-500", nullable=False, comment="项目标识颜色样式")
    issue_seq: Mapped[int] = mapped_column(Integer, default=100, nullable=False, comment="工单自增流水号")
    member_ids: Mapped[list] = mapped_column(JSON_TYPE, default=list, nullable=False, comment="关联项目成员ID列表（整型数组）")
    creator_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_employee.id", ondelete="SET NULL"), nullable=True, comment="项目创建人员工主键ID（关联iot_employee.id）")
    interface_user_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_employee.id", ondelete="SET NULL"), nullable=True, comment="项目负责人员工主键ID（关联iot_employee.id）")
    tag_ids: Mapped[list] = mapped_column(JSON_TYPE, default=list, nullable=False, comment="项目关联的全局标签ID列表（整型数组）")
    workflow: Mapped[list] = mapped_column(JSON_TYPE, default=list, nullable=False, comment="项目自定义状态节点编排JSON")
    row_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False, comment="乐观锁版本号")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")


class IssueModel(Base):
    __tablename__ = "iot_issue"
    __table_args__ = (
        Index("ix_iot_issue_project_status", "project_id", "status"),
        Index("ix_iot_issue_project_created", "project_id", "created_at", "id"),
        Index("ix_iot_issue_created_id", "created_at", "id"),
        Index("ix_iot_issue_parent", "parent_issue_id"),
        Index("ix_iot_issue_due_date", "due_date"),
        {"comment": "工单聚合根主表（支持缺陷/需求/任务/优化建议及≤3层父子组合）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="工单自增主键ID")
    key: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, comment="工单业务编号（如 APP-101）")
    project_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_project.id"), nullable=False, comment="所属项目ID")
    parent_issue_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_issue.id"), nullable=True, comment="父工单ID（可空，最大3层树）")
    type: Mapped[str] = mapped_column(String(20), default="BUG", nullable=False, comment="工单类型：BUG/REQUIREMENT/TASK/SUGGESTION")
    title: Mapped[str] = mapped_column(String(255), nullable=False, comment="工单标题")
    status: Mapped[str] = mapped_column(String(64), default="OPEN", nullable=False, comment="当前状态（内置或项目自定义节点Key）")
    priority: Mapped[str] = mapped_column(String(8), default="P1", nullable=False, comment="优先级：P0/P1/P2/P3")
    env: Mapped[str] = mapped_column(String(16), default="TEST", nullable=False, comment="环境：PROD/PRE/TEST/DEV")
    version_tag: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="关联版本号")
    start_date: Mapped[date | None] = mapped_column(Date, nullable=True, comment="计划开始日期")
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True, comment="计划截止日期")
    reporter_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_employee.id"), nullable=False, comment="报告人员工主键ID（关联iot_employee.id）")
    notify_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False, comment="是否发送企微消息通知")
    use_project_workflow: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False, comment="是否默认走项目状态编排（true=项目编排，false=按工单类型编排）")
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, comment="标记为已解决的时间")
    row_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False, comment="乐观锁版本号（If-Match校验）")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="最后更新时间")


class IssueDetailModel(Base):
    __tablename__ = "iot_issue_detail"
    __table_args__ = ({"comment": "工单大字段扩展子表（垂直分表：描述/解决说明/产出物与火山云附件远程地址字符串）"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="详情自增主键ID")
    issue_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_issue.id", ondelete="CASCADE"), unique=True, nullable=False, comment="关联工单主表ID")
    description: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="问题描述")
    resolution_note: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="解决说明（流转RESOLVED必填）")
    artifact_links: Mapped[str] = mapped_column(Text, default="[]", nullable=False, comment="产出物链接列表JSON字符串（MR/PR/日志）")
    images: Mapped[str] = mapped_column(Text, default="[]", nullable=False, comment="附件远程地址列表JSON字符串（火山云TOS URL，最多5个）")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="最后更新时间")


class AssignmentModel(Base):
    __tablename__ = "iot_assignment"
    __table_args__ = (
        UniqueConstraint("issue_id", "employee_id", name="uq_iot_assignment_issue_emp"),
        Index("ix_iot_assignment_emp", "employee_id"),
        Index(
            "ix_iot_assignment_primary_unique",
            "issue_id",
            unique=True,
            postgresql_where=text("is_primary = true"),
            sqlite_where=text("is_primary = 1"),
        ),
        {"comment": "工单经办人关联表（主责唯一+多人协同）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="指派记录自增主键ID")
    issue_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_issue.id", ondelete="CASCADE"), nullable=False, comment="工单ID")
    employee_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_employee.id"), nullable=False, comment="经办人员工主键ID（关联iot_employee.id）")
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, comment="是否为主负责人（每张工单有且仅有一个）")


class TicketEventModel(Base):
    __tablename__ = "iot_ticket_event"
    __table_args__ = (
        Index("ix_iot_ticket_event_issue_created", "issue_id", "created_at"),
        Index("ix_iot_ticket_event_channel_op", "source_channel", "operator_id", "created_at"),
        {"comment": "工单变更历史时间轴表（含Web/MCP/企微机器人渠道审计）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="事件自增主键ID")
    issue_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_issue.id", ondelete="CASCADE"), nullable=False, comment="关联工单ID")
    event_type: Mapped[str] = mapped_column(String(32), nullable=False, comment="事件类型：CREATED/CLAIMED/ASSIGNED/STATUS_CHANGED/COMMENTED/ATTACHED/DETACHED/UPDATED")
    operator_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_employee.id", ondelete="SET NULL"), nullable=True, comment="操作人ID（系统自动为NULL）")
    source_channel: Mapped[str] = mapped_column(String(16), default="WEB", nullable=False, comment="来源渠道：WEB/WECOM_BOT/MCP/SYSTEM")
    client_name: Mapped[str] = mapped_column(String(64), default="web", nullable=False, comment="客户端名称（如 web/claude-code/jixing2）")
    is_auto: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, comment="是否系统自动触发")
    summary: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="事件摘要")
    detail: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="事件详情/备注")
    payload: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False, comment="扩展结构化载荷JSON")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="事件发生时间")


class EmployeeModel(Base):
    __tablename__ = "iot_employee"
    __table_args__ = (
        Index("ix_iot_employee_status", "status"),
        Index("ix_iot_employee_wecom_userid", "wecom_userid"),
        {"comment": "员工目录只读快照表（定时从外部员工服务同步）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="员工自增主键ID")
    external_id: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="外部员工服务唯一标识（如 emp-035 / admin）")
    employee_no: Mapped[str] = mapped_column(String(32), default="", nullable=False, comment="工号")
    wecom_userid: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="企业微信用户ID（如 J16260049 / huangbenhua）")
    phone: Mapped[str] = mapped_column(String(32), default="", nullable=False, comment="手机号（可选，兼容 actor 匹配）")
    name: Mapped[str] = mapped_column(String(64), nullable=False, comment="员工姓名")
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="登录名/企微账号")
    department: Mapped[str] = mapped_column(String(128), default="研发中心", nullable=False, comment="所属部门")
    title: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="岗位头衔")
    avatar_bg: Mapped[str] = mapped_column(String(32), default="bg-indigo-600", nullable=False, comment="头像背景色样式")
    status: Mapped[str] = mapped_column(String(16), default="active", nullable=False, comment="在职状态：active/inactive")
    wecom_ready: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False, comment="是否已开通企微通知接收")
    joined_at: Mapped[date | None] = mapped_column(Date, nullable=True, comment="入职日期")
    password_hash: Mapped[str] = mapped_column(String(255), default="", nullable=False, comment="登录密码哈希（PBKDF2-SHA256，空时默认密码123456）")
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="最后同步时间")


class MemberProfileModel(Base):
    __tablename__ = "iot_member_profile"
    __table_args__ = ({"comment": "本地成员扩展档案表（角色、标签与MCP开关）"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="成员档案自增主键ID")
    employee_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_employee.id", ondelete="CASCADE"), unique=True, nullable=False, comment="关联员工ID")
    role: Mapped[str] = mapped_column(String(64), default="后端开发", nullable=False, comment="成员业务角色（如技术负责人/项目经理）")
    tag_ids: Mapped[list] = mapped_column(JSON_TYPE, default=list, nullable=False, comment="成员关联的全局标签ID列表（整型数组，最多8个）")
    mcp_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False, comment="是否允许通过MCP接入")
    is_super_admin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, comment="是否拥有与内置 admin 相同的系统超级管理员权限")
    row_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False, comment="乐观锁版本号")


class TagGroupModel(Base):
    __tablename__ = "iot_tag_group"
    __table_args__ = ({"comment": "全局标签分组表"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="标签分组自增主键ID")
    name: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="分组名称（全局唯一）")
    sort: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="排序序号")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")


class TagModel(Base):
    __tablename__ = "iot_tag"
    __table_args__ = ({"comment": "全局标签注册表（供人员与项目共用）"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="标签自增主键ID")
    name: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="标签名称（全局唯一）")
    group_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_tag_group.id"), nullable=False, comment="所属分组主键ID（关联iot_tag_group.id）")
    color: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="颜色样式索引")
    sort: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="排序序号")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")


class PlatformAuditLogModel(Base):
    __tablename__ = "iot_platform_audit_log"
    __table_args__ = (
        Index("ix_iot_audit_created", "created_at"),
        Index("ix_iot_audit_module_action", "module", "action", "operator_id"),
        {"comment": "全平台操作审计日志表（覆盖工单/项目/标签/配置的新增更新删除）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="审计日志自增主键ID")
    operator_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_employee.id", ondelete="SET NULL"), nullable=True, comment="操作人ID（系统自动为NULL）")
    action: Mapped[str] = mapped_column(String(16), nullable=False, comment="操作类型：CREATE/UPDATE/DELETE")
    module: Mapped[str] = mapped_column(String(16), nullable=False, comment="所属模块：ISSUE/PROJECT/TAG/CONFIG")
    target_key: Mapped[str] = mapped_column(String(64), default="-", nullable=False, comment="目标对象编号/标识")
    target_name: Mapped[str] = mapped_column(String(255), default="", nullable=False, comment="目标对象名称")
    summary: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="操作详情描述")
    target_issue_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_issue.id", ondelete="SET NULL"), nullable=True, comment="关联工单主键ID（关联iot_issue.id，可空）")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="操作时间")


class NotificationModel(Base):
    __tablename__ = "iot_notification"
    __table_args__ = (
        UniqueConstraint("event_id", "recipient_id", name="uq_iot_notif_event_recipient"),
        Index(
            "ix_iot_notif_pending_retry",
            "next_retry_at",
            postgresql_where=text("status IN ('PENDING', 'FAILED')"),
            sqlite_where=text("status IN ('PENDING', 'FAILED')"),
        ),
        {"comment": "Transactional Outbox 通知投递台账表"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="通知记录自增主键ID")
    event_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_ticket_event.id", ondelete="CASCADE"), nullable=False, comment="关联工单事件ID")
    issue_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_issue.id", ondelete="CASCADE"), nullable=False, comment="关联工单ID")
    recipient_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_employee.id"), nullable=False, comment="接收人员工主键ID（关联iot_employee.id）")
    kind: Mapped[str] = mapped_column(String(32), nullable=False, comment="通知类型（CREATED/ASSIGNED/CLAIMED/STATUS_CHANGED等）")
    status: Mapped[str] = mapped_column(String(16), default="PENDING", nullable=False, comment="投递状态：PENDING/SENT/FAILED/SKIPPED")
    idempotency_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="防重幂等键 sha256(event_id:recipient_id)")
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="已重试次数（上限5次）")
    next_retry_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="下次调度重试时间")
    external_request_id: Mapped[str] = mapped_column(String(128), default="", nullable=False, comment="Hermes返回外部请求ID")
    last_error: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="最近失败或跳过原因")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="入队时间")


class McpSessionModel(Base):
    __tablename__ = "iot_mcp_session"
    __table_args__ = ({"comment": "MCP OAuth 2.1 授权会话与刷新令牌表"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="MCP会话自增主键ID")
    employee_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_employee.id"), nullable=False, index=True, comment="授权员工ID")
    client_name: Mapped[str] = mapped_column(String(64), default="mcp-client", nullable=False, comment="客户端名称（如claude-code/codex）")
    refresh_token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, comment="刷新令牌SHA256摘要")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, comment="会话过期时间")
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, comment="吊销时间（可空）")
    last_used_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="最后使用时间")


class IdempotencyRecordModel(Base):
    __tablename__ = "iot_idempotency_record"
    __table_args__ = (
        UniqueConstraint("actor_id", "idempotency_key", name="uq_iot_idempotency_actor_key"),
        Index("ix_iot_idempotency_expires", "expires_at"),
        {"comment": "写操作幂等重放记录表（24小时TTL）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="幂等记录自增主键ID")
    actor_id: Mapped[int] = mapped_column(Integer, ForeignKey("iot_employee.id"), nullable=False, comment="操作人ID")
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False, comment="幂等键（Idempotency-Key）")
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False, comment="请求体SHA256哈希（校验参数一致性）")
    status_code: Mapped[int] = mapped_column(Integer, nullable=False, comment="首次响应HTTP状态码")
    response_body: Mapped[dict] = mapped_column(JSON_TYPE, nullable=False, comment="首次响应JSON体")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, comment="过期清理时间")


class CommandActionLogModel(Base):
    __tablename__ = "iot_command_action_log"
    __table_args__ = ({"comment": "企微机器人极简2号命令执行审计与幂等表"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="命令日志自增主键ID")
    idempotency_key: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, comment="机器人命令幂等键")
    actor: Mapped[int] = mapped_column(Integer, ForeignKey("iot_employee.id"), nullable=False, comment="触发命令的员工ID")
    action: Mapped[str] = mapped_column(String(32), nullable=False, comment="白名单动作：start/fix/close/reopen/claim/create")
    target_id: Mapped[str | None] = mapped_column(String(64), nullable=True, comment="目标工单业务编号快照")
    target_issue_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_issue.id", ondelete="SET NULL"), nullable=True, comment="目标工单主键ID（关联iot_issue.id，可空）")
    before_json: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False, comment="操作前状态快照")
    after_json: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False, comment="操作后卡片快照")
    request_id: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="双向对账请求ID")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="执行时间")


class DepartmentModel(Base):
    __tablename__ = "iot_department"
    __table_args__ = ({"comment": "外部部门目录与人数统计快照表（同步自 /v1/departments）"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="部门自增主键ID")
    department: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, comment="部门完整路径（如 云端软件研发部/云端开发组）")
    parent_department: Mapped[str] = mapped_column(String(255), default="", nullable=False, comment="上级部门完整路径（一级部门为空）")
    name: Mapped[str] = mapped_column(String(128), nullable=False, comment="当前部门短名称")
    member_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="部门在职成员数")
    etag: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="最近同步的外部ETag版本号")
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="最后同步时间")


class OrgNodeModel(Base):
    __tablename__ = "iot_org_node"
    __table_args__ = (
        Index("ix_iot_org_node_parent", "parent_id"),
        {"comment": "组织架构树节点快照表（同步自 /v1/org/tree，支持父子自关联）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="组织节点自增主键ID")
    parent_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("iot_org_node.id", ondelete="SET NULL"), nullable=True, comment="父节点主键ID（根节点为空，关联iot_org_node.id）")
    name: Mapped[str] = mapped_column(String(128), nullable=False, comment="组织节点名称")
    full_path: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, comment="组织完整路径（如 EE开发部/仪表开发组）")
    depth: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="节点层级深度（0为一级部门）")
    sort: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="同级展示排序序号")
    member_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="本节点及下属累计人数")
    etag: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="最近同步的外部ETag版本号")
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="最后同步时间")


class SyncStateModel(Base):
    __tablename__ = "iot_sync_state"
    __table_args__ = ({"comment": "外部目录同步游标与健康状态表"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="同步状态自增主键ID")
    key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="同步任务标识")
    cursor: Mapped[str] = mapped_column(String(255), default="", nullable=False, comment="分页游标")
    etag: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="最近成功同步的外部ETag版本号")
    last_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, comment="最近成功同步时间")
    last_error: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="最近错误详情")
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="连续失败次数（>=3触发降级标识）")


class WorkflowTemplateModel(Base):
    __tablename__ = "iot_workflow_template"
    __table_args__ = ({"comment": "按工单类型配置的状态节点编排模板表"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="模板自增主键ID")
    issue_type: Mapped[str] = mapped_column(String(20), unique=True, nullable=False, comment="工单类型：BUG/REQUIREMENT/TASK/SUGGESTION")
    name: Mapped[str] = mapped_column(String(64), nullable=False, comment="工单类型展示名称")
    description: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="状态流转编排说明")
    nodes: Mapped[list] = mapped_column(JSON_TYPE, default=list, nullable=False, comment="状态节点编排JSON列表")
    row_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False, comment="乐观锁版本号")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="最后更新时间")


class AppConfigModel(Base):
    __tablename__ = "iot_app_config"
    __table_args__ = ({"comment": "系统全局热配置表（超时关闭天数/MCP限流与批量上限）"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="配置自增主键ID")
    key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="配置键（如global）")
    value_json: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False, comment="配置值JSON")


class KvStoreModel(Base):
    __tablename__ = "iot_kv_store"
    __table_args__ = (
        Index("ix_iot_kv_store_expires", "expires_at"),
        {"comment": "内嵌持久化KV缓存表（替代外部Redis保存登录态等TTL数据）"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="缓存记录自增主键ID")
    key: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, comment="缓存键")
    value: Mapped[str] = mapped_column(Text, nullable=False, comment="JSON字符串值")
    expires_at: Mapped[float] = mapped_column(Float, nullable=False, comment="Unix过期时间戳(秒)")
