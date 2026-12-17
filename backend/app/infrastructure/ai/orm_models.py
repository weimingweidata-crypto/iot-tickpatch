"""AI 助手宿主持久化对象（PO）：六表 + FTS5 虚表 DDL。

仅 SQLite 方言建 FTS；PG 部署时消息检索走 ILIKE（保留钩子）。
"""
from __future__ import annotations

from datetime import date, datetime

from app.infrastructure.db import Base
from app.infrastructure.orm.models import JSON_TYPE
from sqlalchemy import (
    Boolean,
    CHAR,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

# ai_conversation.owner_id 引用 iot_employee.id（跨模块仅 ID 引用，不建 FK 约束以保持模块独立可迁移）
EMPLOYEE_TABLE = "iot_employee"


class AiConversationModel(Base):
    __tablename__ = "ai_conversation"
    __table_args__ = (
        Index("ix_ai_conv_owner_last", "owner_id", "last_message_at"),
        Index("ix_ai_conv_last_message", "last_message_at"),
        {"comment": "AI助手会话表（3天保留，聚合根）"},
    )

    id: Mapped[str] = mapped_column(CHAR(32), primary_key=True, comment="会话ID(UUID hex)")
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, comment="归属员工ID")
    title: Mapped[str] = mapped_column(String(200), nullable=False, comment="会话标题")
    channel: Mapped[str] = mapped_column(String(16), default="WEB", nullable=False, comment="渠道 WEB/WECOM_BOT")
    page_context_json: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False, comment="页面上下文快照")
    status: Mapped[str] = mapped_column(String(16), default="ACTIVE", nullable=False, comment="ACTIVE/AWAITING_CONFIRM")
    pinned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, comment="置顶(仅排序,不豁免过期)")
    message_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="消息计数")
    last_message_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, comment="最后消息时间(过期判定基准)")
    row_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False, comment="乐观锁版本号")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="更新时间")


class AiMessageModel(Base):
    __tablename__ = "ai_message"
    __table_args__ = (
        UniqueConstraint("conversation_id", "seq", name="uq_ai_message_conv_seq"),
        Index("ix_ai_message_conv_id", "conversation_id", "id"),
        {"comment": "AI助手消息表（含工具调用与供应商元数据）"},
    )

    id: Mapped[str] = mapped_column(CHAR(32), primary_key=True, comment="消息ID")
    conversation_id: Mapped[str] = mapped_column(CHAR(32), ForeignKey("ai_conversation.id", ondelete="CASCADE"), nullable=False, comment="所属会话ID")
    seq: Mapped[int] = mapped_column(Integer, nullable=False, comment="会话内序号(单调递增)")
    role: Mapped[str] = mapped_column(String(16), nullable=False, comment="SYSTEM/USER/ASSISTANT/TOOL")
    status: Mapped[str] = mapped_column(String(16), nullable=False, comment="PENDING/STREAMING/DONE/FAILED/CANCELLED")
    content: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="消息内容")
    tool_calls_json: Mapped[list] = mapped_column(JSON_TYPE, default=list, nullable=False, comment="工具调用列表JSON")
    tool_call_id: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="TOOL消息回指的调用ID")
    provider_metadata_json: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False, comment="供应商信封元数据")
    run_id: Mapped[str] = mapped_column(CHAR(32), default="", nullable=False, comment="一轮标识")
    tokens_in: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="输入Token")
    tokens_out: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="输出Token")
    error_code: Mapped[str] = mapped_column(String(64), default="", nullable=False, comment="失败错误码")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")


class AiToolCallLogModel(Base):
    __tablename__ = "ai_tool_call_log"
    __table_args__ = (
        Index("ix_ai_tool_call_owner", "owner_id", "created_at"),
        Index("ix_ai_tool_call_conv", "conversation_id"),
        {"comment": "AI工具调用审计表(含幂等键)"},
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, comment="调用ID")
    message_id: Mapped[str] = mapped_column(CHAR(32), nullable=False, comment="所属消息ID")
    conversation_id: Mapped[str] = mapped_column(CHAR(32), nullable=False, comment="所属会话ID")
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, comment="执行员工ID")
    tool_name: Mapped[str] = mapped_column(String(64), nullable=False, comment="工具名")
    args_json: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False, comment="调用参数JSON")
    result_summary: Mapped[str] = mapped_column(Text, default="", nullable=False, comment="结果摘要(截断至8000字)")
    truncated: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, comment="结果是否被截断")
    capability: Mapped[str] = mapped_column(String(8), default="READ", nullable=False, comment="READ/WRITE")
    status: Mapped[str] = mapped_column(String(16), default="EXECUTED", nullable=False, comment="EXECUTED/PENDING_CONFIRM/REJECTED/FAILED")
    confirmed_by: Mapped[int | None] = mapped_column(Integer, nullable=True, comment="确认人员工ID")
    duration_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="执行耗时毫秒")
    idempotency_key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, comment="幂等键")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")


class AiUsageDailyModel(Base):
    __tablename__ = "ai_usage_daily"
    __table_args__ = ({"comment": "AI用量日统计表(预算核算,3天保留)"},)

    owner_id: Mapped[int] = mapped_column(Integer, primary_key=True, comment="员工ID")
    day: Mapped[date] = mapped_column(Date, primary_key=True, comment="日期")
    requests: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="请求数")
    tokens_in: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="输入Token")
    tokens_out: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="输出Token")
    tool_calls: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="工具调用数")
    row_version: Mapped[int] = mapped_column(Integer, default=1, nullable=False, comment="乐观锁")


class AiKnowledgeDocModel(Base):
    __tablename__ = "ai_knowledge_doc"
    __table_args__ = ({"comment": "AI知识库文档表(索引增量依据)"},)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="文档ID")
    source_path: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, comment="源文件相对路径")
    title: Mapped[str] = mapped_column(String(200), nullable=False, comment="文档标题")
    mtime: Mapped[float] = mapped_column(Float, default=0.0, nullable=False, comment="源文件mtime")
    chunk_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="切块数")
    indexed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="索引时间")


class AiKnowledgeChunkModel(Base):
    __tablename__ = "ai_knowledge_chunk"
    __table_args__ = (
        Index("ix_ai_knowledge_doc", "doc_id"),
        {"comment": "AI知识库切块表"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="切块ID")
    doc_id: Mapped[int] = mapped_column(Integer, ForeignKey("ai_knowledge_doc.id", ondelete="CASCADE"), nullable=False, comment="文档ID")
    heading: Mapped[str] = mapped_column(String(200), default="", nullable=False, comment="标题")
    content: Mapped[str] = mapped_column(Text, nullable=False, comment="切块内容(500-1000字)")
    ordinal: Mapped[int] = mapped_column(Integer, default=0, nullable=False, comment="文档内序号")


class AiUserMemoryModel(Base):
    __tablename__ = "ai_user_memory"
    __table_args__ = (
        Index("ix_ai_user_memory_owner", "owner_id", "updated_at"),
        {"comment": "AI助手长期跨会话用户记忆表"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="记忆ID")
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, comment="归属员工ID")
    category: Mapped[str] = mapped_column(String(32), default="preference", nullable=False, comment="分类 preference/fact/project")
    content: Mapped[str] = mapped_column(Text, nullable=False, comment="记忆内容")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="创建时间")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="更新时间")


class AiMessageFeedbackModel(Base):
    __tablename__ = "ai_message_feedback"
    __table_args__ = (
        UniqueConstraint("message_id", "owner_id", name="uq_ai_feedback_msg_owner"),
        Index("ix_ai_feedback_owner", "owner_id"),
        {"comment": "AI助手消息点赞/点踩反馈表"},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True, comment="反馈ID")
    message_id: Mapped[str] = mapped_column(CHAR(32), nullable=False, comment="消息ID")
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, comment="反馈员工ID")
    rating: Mapped[str] = mapped_column(String(8), nullable=False, comment="up/down")
    comment: Mapped[str] = mapped_column(String(500), default="", nullable=False, comment="可选反馈说明")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False, comment="更新时间")


# FTS5 虚表（仅 SQLite；幂等 CREATE IF NOT EXISTS）
FTS_STATEMENTS = [
    "CREATE VIRTUAL TABLE IF NOT EXISTS ai_knowledge_chunk_fts USING fts5(title, heading, content, tokenize='trigram')",
]
