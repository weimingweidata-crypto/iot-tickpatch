"""应用层编排：AiRuntime 组装 + AiChatService 用例（会话/确认/取消/历史/预算/保留）。"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.ai.application.agent_loop import run_turn
from app.ai.domain.conversation import ChatMessage, Conversation, ToolCallStatus
from app.ai.domain.value_objects import TurnEvent


@dataclass
class AiRuntime:
    """组装根：宿主把全部端口实现注入此处（跨项目复用的唯一接缝）。"""

    settings_provider: Any
    llm_gateway: Any
    tool_registry: Any
    prompt_policy: Any
    conversation_repo: Any
    message_repo: Any
    tool_call_repo: Any
    usage_repo: Any
    clock: Any
    id_gen: Any
    knowledge_retriever: Any | None = None
    event_sink: Any | None = None  # 可选：宿主订阅领域事件（审计等）
    settings: Any = field(default=None)

    async def load_settings(self) -> Any:
        """优先委托 settings_provider.load()（支持按用户与多模型动态解析）。"""
        if self.settings_provider is not None:
            self.settings = await self.settings_provider.load()
            return self.settings
        return self.settings

    async def reload_settings(self) -> None:
        self.settings = await self.settings_provider.load()


class AiChatService:
    """会话用例（薄编排；不变量在聚合内）。"""

    def __init__(self, runtime: AiRuntime) -> None:
        self.rt = runtime

    # -- 一轮对话 ----------------------------------------------------------

    async def send(self, owner_id: str, conversation_id: str | None, content: str, page_context_data: dict[str, Any], *, auth_token: str = ""):
        from app.ai.domain.value_objects import PageContext

        content = (content or "").strip()
        if not content:
            from app.ai.domain.value_objects import ToolResult

            yield _err_event("AI_INPUT_EMPTY", "消息内容不能为空")
            return
        if len(content) > 24000:
            yield _err_event("AI_INPUT_TOO_LONG", "消息及附件总长度不可超过 24000 字符")
            return

        settings = await self.rt.load_settings()
        if not settings.enabled:
            yield _err_event("AI_NOT_ENABLED", "AI 助手尚未配置模型，请点击右上角「AI 配置」添加 API Key")
            return

        # 不在本地拦截个人/全局 Token 预算，配额与限流完全由上游模型服务控制

        page_context = PageContext(data=page_context_data or {})
        if conversation_id:
            conv = await self.rt.conversation_repo.get(conversation_id)
            if conv is None or conv.owner_id != owner_id:
                yield _err_event("AI_CONVERSATION_NOT_FOUND", "会话不存在")
                return
            if conv.is_expired(now=self.rt.clock.now(), retention_days=settings.retention_days):
                yield _err_event("AI_CONVERSATION_EXPIRED", "该会话已超过保留期，已为你开启新会话")
                conv = None
        else:
            conv = None
        if conv is None:
            conv = Conversation(
                id=self.rt.id_gen.new_id(), owner_id=owner_id,
                title=content[:30], channel="WEB", page_context=page_context_data or {},
                created_at=self.rt.clock.now(), updated_at=self.rt.clock.now(),
            )
            await self.rt.conversation_repo.save(conv)

        tool_calls_count = 0
        total_tokens = 0
        async for ev in run_turn(self.rt, owner_id, conv, content, page_context, auth_token=auth_token):
            if ev.name.value == "tool.result":
                tool_calls_count += 1
            if ev.name.value == "usage":
                total_tokens += ev.payload.get("tokensIn", 0) + ev.payload.get("tokensOut", 0)
            yield ev
        await self.rt.usage_repo.add(owner_id, tokens_in=total_tokens // 2, tokens_out=total_tokens - total_tokens // 2, tool_calls=tool_calls_count)

    # -- 确认 / 取消 --------------------------------------------------------

    async def confirm(self, owner_id: str, conversation_id: str, tool_call_id: str, approve: bool, *, auth_token: str = ""):
        conv = await self.rt.conversation_repo.get(conversation_id)
        if conv is None or conv.owner_id != owner_id:
            yield _err_event("AI_CONVERSATION_NOT_FOUND", "会话不存在")
            return
        from app.ai.domain.value_objects import PageContext

        async for ev in run_turn(
            self.rt, owner_id, conv, "", PageContext(data={}),
            confirmed_tool_call_id=tool_call_id, confirm_approve=approve, auth_token=auth_token,
        ):
            yield ev
        if not approve:
            return
        # 确认后让模型继续总结结果（一轮精简续跑）
        async for ev in self.send(owner_id, conversation_id, "（用户已确认执行上述操作，请汇报执行结果并收尾）", conv.page_context, auth_token=auth_token):
            yield ev

    # -- 会话管理 ------------------------------------------------------------

    async def list_conversations(self, owner_id: str, *, keyword: str = "", page: int = 1, size: int = 20):
        offset = max(page - 1, 0) * size
        items, total = await self.rt.conversation_repo.list_for_owner(owner_id, keyword=keyword, limit=size, offset=offset)
        return [self._conv_dto(c) for c in items], total

    async def get_messages(self, owner_id: str, conversation_id: str, *, before_seq: int | None = None, limit: int = 100):
        conv = await self.rt.conversation_repo.get(conversation_id)
        if conv is None or conv.owner_id != owner_id:
            return []
        msgs = await self.rt.message_repo.list_recent(conversation_id, limit=limit)
        return [self._msg_dto(m) for m in msgs]

    async def rename(self, owner_id: str, conversation_id: str, title: str) -> bool:
        conv = await self.rt.conversation_repo.get(conversation_id)
        if conv is None or conv.owner_id != owner_id:
            return False
        conv.rename(title)
        await self.rt.conversation_repo.save(conv)
        return True

    async def set_pinned(self, owner_id: str, conversation_id: str, pinned: bool) -> bool:
        conv = await self.rt.conversation_repo.get(conversation_id)
        if conv is None or conv.owner_id != owner_id:
            return False
        conv.set_pinned(pinned)
        await self.rt.conversation_repo.save(conv)
        return True

    async def delete(self, owner_id: str, conversation_id: str) -> bool:
        conv = await self.rt.conversation_repo.get(conversation_id)
        if conv is None or conv.owner_id != owner_id:
            return False
        await self.rt.message_repo.delete_by_conversation(conversation_id)
        await self.rt.conversation_repo.delete(conversation_id)
        return True

    async def status(self, owner_id: str) -> dict:
        s = await self.rt.load_settings()
        used = await self.rt.usage_repo.today_for_owner(owner_id)
        return {
            "enabled": bool(s.enabled),
            "provider": s.provider,
            "model": s.model,
            "capability": s.capability,
            "tokensUsedToday": used.get("tokens_in", 0) + used.get("tokens_out", 0),
            "tokensBudgetToday": s.per_user_daily_tokens,
        }

    # -- 保留 ----------------------------------------------------------------

    async def purge_expired(self) -> dict[str, int]:
        now = self.rt.clock.now()
        days = (await self.rt.load_settings()).retention_days
        convs = await self.rt.conversation_repo.delete_expired(now, days)
        msgs = await self.rt.message_repo.delete_by_conversation  # 占位：按会话删除在 repo.delete_expired 内联动或扫描
        tool_calls = await self.rt.tool_call_repo.delete_older_than(now, days)
        usage = await self.rt.usage_repo.delete_older_than(now, days)
        return {"conversations": convs, "toolCalls": tool_calls, "usageRows": usage}

    # -- DTO ------------------------------------------------------------------

    @staticmethod
    def _conv_dto(c) -> dict:
        return {
            "id": c.id, "title": c.title, "status": c.status.value, "pinned": c.pinned,
            "messageCount": c.message_count,
            "lastMessageAt": c.last_message_at.isoformat() if c.last_message_at else None,
        }

    @staticmethod
    def _msg_dto(m) -> dict:
        meta = getattr(m, "provider_metadata", None) or {}
        return {
            "id": m.id, "seq": m.seq, "role": m.role.value, "status": m.status.value,
            "content": m.content, "runId": m.run_id,
            "toolCalls": [{"id": tc.id, "name": tc.name, "arguments": tc.arguments} for tc in m.tool_calls],
            "toolCallId": m.tool_call_id, "errorCode": m.error_code,
            "errorMessage": str(meta.get("errorMessage") or ""),
            "createdAt": m.created_at.isoformat() if m.created_at else None,
        }


def _err_event(code: str, message: str, suggestion: str = "") -> TurnEvent:
    from app.ai.domain.value_objects import TurnEventName

    return TurnEvent(TurnEventName.ERROR, {"code": code, "message": message, "suggestion": suggestion})
