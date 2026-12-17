"""AI 模块仓储实现（SQLAlchemy + SQLite 适配，DO↔PO 转换）。

换数据库 = 重写本文件 + orm_models；应用层与领域层零改动（FR-005）。
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from app.ai.domain.conversation import (
    ChatMessage,
    Conversation,
    MessageRole,
    MessageStatus,
    ToolCall,
    ToolCallRecord,
    ToolCallStatus,
)
from app.infrastructure.ai.orm_models import (
    AiConversationModel,
    AiMessageModel,
    AiToolCallLogModel,
    AiUsageDailyModel,
)
from app.infrastructure.db import AsyncSessionLocal
from sqlalchemy import delete, func, select, update


def _ensure_aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        from app.domain.common import TZ_SHANGHAI

        return dt.replace(tzinfo=TZ_SHANGHAI)
    return dt


class ConversationRepositoryImpl:
    async def get(self, conversation_id: str) -> Conversation | None:
        async with AsyncSessionLocal() as session:
            row = await session.get(AiConversationModel, conversation_id)
            return self._to_do(row) if row else None

    async def list_for_owner(self, owner_id: str, *, keyword: str = "", limit: int = 50, offset: int = 0):
        async with AsyncSessionLocal() as session:
            base = select(AiConversationModel).where(AiConversationModel.owner_id == int(owner_id))
            if keyword:
                base = base.where(AiConversationModel.title.contains(keyword))
            total = (await session.execute(select(func.count()).select_from(base.subquery()))).scalar() or 0
            rows = (
                await session.execute(
                    base.order_by(
                        AiConversationModel.pinned.desc(),
                        func.coalesce(AiConversationModel.last_message_at, AiConversationModel.updated_at).desc(),
                    )
                    .limit(limit)
                    .offset(offset)
                )
            ).scalars().all()
            return [self._to_do(r) for r in rows], int(total)

    async def save(self, conversation: Conversation) -> None:
        from app.domain.common import utc_now

        async with AsyncSessionLocal() as session:
            row = await session.get(AiConversationModel, conversation.id)
            if row is None:
                row = AiConversationModel(id=conversation.id)
                session.add(row)
            row.owner_id = int(conversation.owner_id)
            row.title = conversation.title
            row.channel = conversation.channel
            row.page_context_json = conversation.page_context
            row.status = conversation.status.value
            row.pinned = conversation.pinned
            row.message_count = conversation.message_count
            row.last_message_at = conversation.last_message_at
            row.row_version = conversation.row_version
            row.updated_at = conversation.updated_at or utc_now()
            await session.commit()

    async def delete(self, conversation_id: str) -> None:
        async with AsyncSessionLocal() as session:
            await session.execute(delete(AiMessageModel).where(AiMessageModel.conversation_id == conversation_id))
            await session.execute(delete(AiToolCallLogModel).where(AiToolCallLogModel.conversation_id == conversation_id))
            await session.execute(delete(AiConversationModel).where(AiConversationModel.id == conversation_id))
            await session.commit()

    async def delete_expired(self, now: datetime, retention_days: int) -> int:
        cutoff = now - timedelta(days=retention_days)
        async with AsyncSessionLocal() as session:
            rows = (
                await session.execute(
                    select(AiConversationModel.id).where(
                        AiConversationModel.last_message_at != None,  # noqa: E711
                        AiConversationModel.last_message_at < cutoff,
                    )
                )
            ).scalars().all()
            for cid in rows:
                await session.execute(delete(AiMessageModel).where(AiMessageModel.conversation_id == cid))
                await session.execute(delete(AiToolCallLogModel).where(AiToolCallLogModel.conversation_id == cid))
            if rows:
                await session.execute(delete(AiConversationModel).where(AiConversationModel.id.in_(rows)))
            await session.commit()
            return len(rows)

    @staticmethod
    def _to_do(row: AiConversationModel) -> Conversation:
        from app.ai.domain.conversation import ConversationStatus

        return Conversation(
            id=row.id,
            owner_id=str(row.owner_id),
            title=row.title,
            channel=row.channel,
            page_context=row.page_context_json or {},
            status=ConversationStatus(row.status),
            pinned=bool(row.pinned),
            message_count=row.message_count,
            last_message_at=_ensure_aware(row.last_message_at),
            row_version=row.row_version,
            created_at=_ensure_aware(row.created_at),
            updated_at=_ensure_aware(row.updated_at),
        )


class ChatMessageRepositoryImpl:
    async def append(self, message: ChatMessage) -> None:
        async with AsyncSessionLocal() as session:
            # 防御性取库内真实最大 seq，避免历史轮次重试/工具消息未回写 message_count 导致 uq_ai_message_conv_seq 冲突
            max_seq = (
                await session.execute(
                    select(func.coalesce(func.max(AiMessageModel.seq), 0)).where(
                        AiMessageModel.conversation_id == message.conversation_id
                    )
                )
            ).scalar() or 0
            if message.seq <= int(max_seq):
                message.seq = int(max_seq) + 1
            session.add(self._to_po(message))
            await session.commit()

    async def update(self, message: ChatMessage) -> None:
        async with AsyncSessionLocal() as session:
            await session.execute(
                update(AiMessageModel)
                .where(AiMessageModel.id == message.id)
                .values(
                    content=message.content,
                    status=message.status.value,
                    tool_calls_json=[
                        {"id": tc.id, "name": tc.name, "arguments": tc.arguments, "pending_confirm": tc.pending_confirm}
                        for tc in message.tool_calls
                    ],
                    tokens_in=message.tokens_in,
                    tokens_out=message.tokens_out,
                    error_code=message.error_code,
                    provider_metadata_json=message.provider_metadata,
                )
            )
            await session.commit()

    async def list_recent(self, conversation_id: str, *, limit: int = 100) -> list[ChatMessage]:
        async with AsyncSessionLocal() as session:
            rows = (
                await session.execute(
                    select(AiMessageModel)
                    .where(AiMessageModel.conversation_id == conversation_id)
                    .order_by(AiMessageModel.seq.desc())
                    .limit(limit)
                )
            ).scalars().all()
            return [self._to_do(r) for r in reversed(rows)]

    async def delete_by_conversation(self, conversation_id: str) -> int:
        async with AsyncSessionLocal() as session:
            res = await session.execute(delete(AiMessageModel).where(AiMessageModel.conversation_id == conversation_id))
            await session.commit()
            return int(res.rowcount or 0)

    @staticmethod
    def _to_po(m: ChatMessage) -> AiMessageModel:
        return AiMessageModel(
            id=m.id, conversation_id=m.conversation_id, seq=m.seq, role=m.role.value, status=m.status.value,
            content=m.content,
            tool_calls_json=[{"id": tc.id, "name": tc.name, "arguments": tc.arguments, "pending_confirm": tc.pending_confirm} for tc in m.tool_calls],
            tool_call_id=m.tool_call_id, provider_metadata_json=m.provider_metadata, run_id=m.run_id,
            tokens_in=m.tokens_in, tokens_out=m.tokens_out, error_code=m.error_code,
            created_at=m.created_at or _ensure_aware(datetime.utcnow()),
        )

    @staticmethod
    def _to_do(row: AiMessageModel) -> ChatMessage:
        return ChatMessage(
            id=row.id, conversation_id=row.conversation_id, seq=row.seq,
            role=MessageRole(row.role), status=MessageStatus(row.status), run_id=row.run_id,
            content=row.content or "",
            tool_calls=[ToolCall(id=tc["id"], name=tc["name"], arguments=tc.get("arguments", {}), pending_confirm=tc.get("pending_confirm", False)) for tc in (row.tool_calls_json or [])],
            tool_call_id=row.tool_call_id or "", provider_metadata=row.provider_metadata_json or {},
            tokens_in=row.tokens_in, tokens_out=row.tokens_out, error_code=row.error_code or "",
            created_at=_ensure_aware(row.created_at),
        )


class ToolCallRepositoryImpl:
    async def record(self, tool_call: ToolCallRecord) -> None:
        async with AsyncSessionLocal() as session:
            exists = await session.get(AiToolCallLogModel, tool_call.id)
            if exists:
                return  # 幂等：同 id 不重复写
            session.add(
                AiToolCallLogModel(
                    id=tool_call.id, message_id=tool_call.message_id, conversation_id=tool_call.conversation_id,
                    owner_id=int(tool_call.owner_id), tool_name=tool_call.tool_name, args_json=tool_call.args,
                    result_summary=tool_call.result_summary, truncated=tool_call.truncated,
                    capability=tool_call.capability, status=tool_call.status.value,
                    confirmed_by=int(tool_call.confirmed_by) if tool_call.confirmed_by else None,
                    duration_ms=tool_call.duration_ms, idempotency_key=tool_call.idempotency_key,
                )
            )
            await session.commit()

    async def mark_status(self, tool_call_id: str, *, status: str, result_summary: str = "", truncated: bool = False, confirmed_by: str | None = None) -> None:
        async with AsyncSessionLocal() as session:
            values: dict[str, Any] = {"status": status, "truncated": truncated}
            if result_summary:
                values["result_summary"] = result_summary[:8000]
            if confirmed_by:
                values["confirmed_by"] = int(confirmed_by)
            await session.execute(update(AiToolCallLogModel).where(AiToolCallLogModel.id == tool_call_id).values(**values))
            await session.commit()

    async def get_pending(self, conversation_id: str) -> list[ToolCallRecord]:
        async with AsyncSessionLocal() as session:
            rows = (
                await session.execute(
                    select(AiToolCallLogModel).where(
                        AiToolCallLogModel.conversation_id == conversation_id,
                        AiToolCallLogModel.status == ToolCallStatus.PENDING_CONFIRM.value,
                    )
                )
            ).scalars().all()
            return [self._to_do(r) for r in rows]

    async def delete_older_than(self, now: datetime, days: int) -> int:
        cutoff = now - timedelta(days=days)
        async with AsyncSessionLocal() as session:
            res = await session.execute(delete(AiToolCallLogModel).where(AiToolCallLogModel.created_at < cutoff))
            await session.commit()
            return int(res.rowcount or 0)

    @staticmethod
    def _to_do(row: AiToolCallLogModel) -> ToolCallRecord:
        return ToolCallRecord(
            id=row.id, message_id=row.message_id, conversation_id=row.conversation_id, owner_id=str(row.owner_id),
            tool_name=row.tool_name, args=row.args_json or {}, capability=row.capability,
            status=ToolCallStatus(row.status), result_summary=row.result_summary or "", truncated=bool(row.truncated),
            confirmed_by=str(row.confirmed_by) if row.confirmed_by else None, duration_ms=row.duration_ms,
            idempotency_key=row.idempotency_key,
        )


class UsageRepositoryImpl:
    async def add(self, owner_id: str, *, tokens_in: int, tokens_out: int, tool_calls: int) -> None:
        from app.domain.common import today_ymd

        day = today_ymd()
        async with AsyncSessionLocal() as session:
            row = await session.get(AiUsageDailyModel, (int(owner_id), day))
            if row is None:
                session.add(AiUsageDailyModel(owner_id=int(owner_id), day=day, requests=1, tokens_in=tokens_in, tokens_out=tokens_out, tool_calls=tool_calls))
            else:
                row.requests += 1
                row.tokens_in += tokens_in
                row.tokens_out += tokens_out
                row.tool_calls += tool_calls
                row.row_version += 1
            await session.commit()

    async def today_for_owner(self, owner_id: str) -> dict[str, int]:
        from app.domain.common import today_ymd

        async with AsyncSessionLocal() as session:
            row = await session.get(AiUsageDailyModel, (int(owner_id), today_ymd()))
            return {"tokens_in": row.tokens_in, "tokens_out": row.tokens_out, "requests": row.requests, "tool_calls": row.tool_calls} if row else {"tokens_in": 0, "tokens_out": 0, "requests": 0, "tool_calls": 0}

    async def today_global(self) -> dict[str, int]:
        from app.domain.common import today_ymd

        async with AsyncSessionLocal() as session:
            row = (
                await session.execute(
                    select(
                        func.coalesce(func.sum(AiUsageDailyModel.tokens_in), 0),
                        func.coalesce(func.sum(AiUsageDailyModel.tokens_out), 0),
                    ).where(AiUsageDailyModel.day == today_ymd())
                )
            ).one()
            return {"tokens_in": int(row[0]), "tokens_out": int(row[1]), "requests": 0, "tool_calls": 0}

    async def delete_older_than(self, now: datetime, days: int) -> int:
        cutoff = (now - timedelta(days=days)).date()
        async with AsyncSessionLocal() as session:
            res = await session.execute(delete(AiUsageDailyModel).where(AiUsageDailyModel.day < cutoff))
            await session.commit()
            return int(res.rowcount or 0)
