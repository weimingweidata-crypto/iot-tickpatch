"""一轮工具调用循环（应用层核心）。

设计依据 spec FR-003 / contracts §2 / research R-1、R-3、R-7：
- 预算三重约束（迭代 / Token / 墙钟）
- 写工具挂起：emit confirm.required，本轮以 ask_user 收口，会话进入 AWAITING_CONFIRM
- 模型纯文本未调 done：追加纠正提示重试一次
- 流式内容 500ms / 2KB 批量落库
- 终止协议：done → done；ask_user → ask_user；预算耗尽 → budget；断连/取消 → cancelled
"""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator
from typing import Any

from app.ai.application.history import load_history_window, to_wire_messages
from app.ai.application.tools_builtin import ASK_USER_TOOL_DEF, DONE_TOOL_DEF
from app.ai.domain.conversation import (
    ChatMessage,
    Conversation,
    MessageRole,
    MessageStatus,
    ToolCall,
    ToolCallRecord,
    ToolCallStatus,
)
from app.ai.domain.ports import (
    LLMContentDelta,
    LLMErrorEvent,
    LLMFinish,
    LLMToolCallDelta,
    LLMUsage,
)
from app.ai.domain.specifications import ToolPermissionSpecification
from app.ai.domain.value_objects import (
    CapabilityCeiling,
    ToolActor,
    ToolCapability,
    TurnBudget,
    TurnEvent,
    TurnEventName,
)

_FLUSH_INTERVAL_SEC = 0.5
_FLUSH_BYTES = 2048


class CancelledTurn(Exception):
    """宿主断连/用户取消时抛出，循环据此收口为 cancelled。"""


async def run_turn(
    runtime: Any,
    owner_id: str,
    conversation: Conversation,
    content: str,
    page_context: Any,
    *,
    confirmed_tool_call_id: str | None = None,
    confirm_approve: bool | None = None,
    auth_token: str = "",
) -> AsyncIterator[TurnEvent]:
    """执行一轮对话。runtime 需提供 settings/tool_registry/llm_gateway/repositories/clock/id_gen/prompt_policy。"""
    settings = await runtime.load_settings()
    clock = runtime.clock
    id_gen = runtime.id_gen
    actor = ToolActor(actor_id=owner_id, channel=conversation.channel)
    if auth_token:
        object.__setattr__(actor, "_tp_token", auth_token)
    spec = ToolPermissionSpecification()

    if confirmed_tool_call_id is None:
        conversation.ensure_can_start_turn()
    run_id = id_gen.new_id()
    started = time.monotonic()
    budget = TurnBudget(
        max_iterations=settings.max_iterations,
        max_tokens=settings.per_user_daily_tokens * 100,  # 单轮上限独立于日预算，取宽松值
        max_seconds=settings.timeout_sec * 2,
    )

    # -- 1. 恢复挂起的写工具（confirm 流） --------------------------------
    if confirmed_tool_call_id is not None:
        async for ev in _resume_confirmed_tool(runtime, conversation, actor, confirmed_tool_call_id, approve=confirm_approve or False, run_id=run_id):
            yield ev
        if confirm_approve is False:
            return
        # 确认后继续一轮（把确认结果作为新输入交给模型）

    # -- 2. 落库用户消息 + 创建流式占位消息 ---------------------------------
    now = clock.now()
    user_msg = ChatMessage(
        id=id_gen.new_id(), conversation_id=conversation.id, seq=conversation.message_count + 1,
        role=MessageRole.USER, status=MessageStatus.DONE, run_id=run_id, content=content, created_at=now,
    )
    if confirmed_tool_call_id is None:
        await runtime.message_repo.append(user_msg)
        conversation.touch(message_at=now)
    ai_msg = ChatMessage(
        id=id_gen.new_id(), conversation_id=conversation.id, seq=conversation.message_count + 1,
        role=MessageRole.ASSISTANT, status=MessageStatus.PENDING, run_id=run_id, created_at=now,
    )
    await runtime.message_repo.append(ai_msg)
    conversation.touch(message_at=now)
    await runtime.conversation_repo.save(conversation)
    yield TurnEvent(TurnEventName.MESSAGE_START, {
        "conversationId": conversation.id, "messageId": ai_msg.id, "seq": ai_msg.seq,
    })

    # -- 3. 组装上下文 ------------------------------------------------------
    history = await runtime.message_repo.list_recent(conversation.id, limit=200)
    window = load_history_window(history, max_messages=settings.max_history_messages, char_budget=settings.history_char_budget)
    system_prompt = runtime.prompt_policy.build_system(page_context)
    wire = to_wire_messages(system_prompt, window)
    tools = runtime.tool_registry.schemas_for_ceiling(settings.ceiling)
    preset = dict(settings.presets.get("chat", {}))
    preset.setdefault("max_tokens", settings.max_tokens)
    preset.setdefault("temperature", settings.temperature)
    preset.setdefault("timeout_sec", settings.timeout_sec)

    total_tokens = 0
    corrected_once = False

    # -- 4. 循环 ------------------------------------------------------------
    for iteration in range(budget.max_iterations):
        if asyncio.current_task() and asyncio.current_task().cancelled():  # pragma: no cover
            break
        if budget.is_exhausted(iterations=iteration, tokens=total_tokens, elapsed=time.monotonic() - started):
            yield TurnEvent(TurnEventName.DONE, {"finishReason": "budget", "totalTokens": total_tokens})
            return

        ai_msg.status = MessageStatus.STREAMING if ai_msg.status is MessageStatus.PENDING else ai_msg.status
        if ai_msg.status is not MessageStatus.STREAMING:
            # 上一轮已是终态（confirm 恢复路径除外）——新建占位
            ai_msg = ChatMessage(
                id=id_gen.new_id(), conversation_id=conversation.id, seq=conversation.message_count + 1,
                role=MessageRole.ASSISTANT, status=MessageStatus.PENDING, run_id=run_id, created_at=clock.now(),
            )
            await runtime.message_repo.append(ai_msg)
            conversation.message_count = max(conversation.message_count + 1, ai_msg.seq)
            conversation.last_message_at = clock.now()
            conversation.updated_at = conversation.last_message_at
            await runtime.conversation_repo.save(conversation)
            yield TurnEvent(TurnEventName.MESSAGE_START, {"conversationId": conversation.id, "messageId": ai_msg.id, "seq": ai_msg.seq})
        ai_msg.start_streaming()

        tool_calls: dict[int, dict[str, str]] = {}
        finish_reason = ""
        last_error: LLMErrorEvent | None = None
        pending_flush = ""
        last_flush = time.monotonic()

        async def _flush(force: bool = False) -> None:
            nonlocal pending_flush, last_flush
            if pending_flush and (force or len(pending_flush) >= _FLUSH_BYTES or time.monotonic() - last_flush >= _FLUSH_INTERVAL_SEC):
                ai_msg.append_delta(pending_flush)
                await runtime.message_repo.update(ai_msg)
                pending_flush = ""
                last_flush = time.monotonic()

        try:
            async for ev in runtime.llm_gateway.stream_chat(wire, tools, preset=preset):
                if isinstance(ev, LLMContentDelta):
                    pending_flush += ev.text
                    yield TurnEvent(TurnEventName.CONTENT_DELTA, {"messageId": ai_msg.id, "text": ev.text})
                    await _flush()
                elif isinstance(ev, LLMToolCallDelta):
                    slot = tool_calls.setdefault(ev.index, {"id": "", "name": "", "args": ""})
                    if ev.id:
                        slot["id"] = ev.id
                    if ev.name:
                        slot["name"] = ev.name
                    slot["args"] += ev.arguments_fragment
                elif isinstance(ev, LLMUsage):
                    total_tokens += ev.tokens_in + ev.tokens_out
                    yield TurnEvent(TurnEventName.USAGE, {"tokensIn": ev.tokens_in, "tokensOut": ev.tokens_out, "iterations": iteration + 1})
                elif isinstance(ev, LLMFinish):
                    finish_reason = ev.finish_reason
                elif isinstance(ev, LLMErrorEvent):
                    last_error = ev
        except (asyncio.CancelledError, GeneratorExit):
            await _flush(force=True)
            ai_msg.cancel()
            await runtime.message_repo.update(ai_msg)
            yield TurnEvent(TurnEventName.DONE, {"finishReason": "cancelled", "totalTokens": total_tokens})
            return
        await _flush(force=True)

        if last_error is not None:
            if last_error.retryable and not corrected_once:
                corrected_once = True
                await asyncio.sleep(0.5)
                continue
            ai_msg.fail(code=last_error.code)
            ai_msg.provider_metadata["errorMessage"] = (last_error.message or "")[:1000]
            await runtime.message_repo.update(ai_msg)
            yield TurnEvent(TurnEventName.ERROR, {"code": last_error.code, "message": last_error.message, "suggestion": "请稍后重试或检查模型配置"})
            return

        # -- 4.1 无工具调用：模型已直接流式输出纯文本，直接收口以保持极速流畅 ----------
        if not tool_calls:
            if ai_msg.content.strip():
                ai_msg.complete()
                await runtime.message_repo.update(ai_msg)
                yield TurnEvent(TurnEventName.DONE, {"finishReason": "done", "totalTokens": total_tokens})
                return
            if not corrected_once:
                corrected_once = True
                continue  # 空内容仅重试一次
            yield TurnEvent(TurnEventName.DONE, {"finishReason": "done", "totalTokens": total_tokens})
            return

        # -- 4.2 有工具调用 -------------------------------------------------
        ai_msg.tool_calls = [
            ToolCall(id=slot["id"] or id_gen.new_id(), name=slot["name"], arguments=_parse_args(slot["args"]))
            for slot in (tool_calls[i] for i in sorted(tool_calls))
        ]
        ai_msg.complete(tokens_in=0, tokens_out=0)
        await runtime.message_repo.update(ai_msg)

        # 按 OpenAI 标准协议：先将包含 tool_calls 的 assistant 消息写入 wire，再逐条追加 tool 结果
        non_terminal_calls = [tc for tc in ai_msg.tool_calls if tc.name not in ("done", "ask_user")]
        if non_terminal_calls:
            wire.append(
                {
                    "role": "assistant",
                    "content": ai_msg.content or None,
                    "tool_calls": [
                        {
                            "id": tc.id,
                            "type": "function",
                            "function": {"name": tc.name, "arguments": _json_compact(tc.arguments)},
                        }
                        for tc in non_terminal_calls
                    ],
                }
            )

        turn_done = False
        for tc in ai_msg.tool_calls:
            # 内置终止工具 done / ask_user：将最终文本直接流式推送为正文并落库
            if tc.name in ("done", "ask_user"):
                final_text = str(tc.arguments.get("text") or tc.arguments.get("question") or "").strip()
                if final_text and not ai_msg.content.strip():
                    ai_msg.content = final_text
                    await runtime.message_repo.update(ai_msg)
                    yield TurnEvent(TurnEventName.CONTENT_DELTA, {"messageId": ai_msg.id, "text": final_text})
                finish_r = "done" if tc.name == "done" else "ask_user"
                yield TurnEvent(TurnEventName.DONE, {"finishReason": finish_r, "totalTokens": total_tokens})
                return

            tool = runtime.tool_registry.get(tc.name)
            if tool is None:
                tool_result_content = json.dumps({"error": {"code": "AI_TOOL_NOT_FOUND", "message": f"工具 {tc.name} 不存在", "suggestion": "请从可用工具列表中选择"}}, ensure_ascii=False)
                yield TurnEvent(TurnEventName.TOOL_RESULT, {"toolCallId": tc.id, "ok": False, "summary": "工具不存在", "truncated": False})
                wire.append({"role": "tool", "tool_call_id": tc.id, "content": tool_result_content})
                continue

            is_write = tool.capability is ToolCapability.WRITE

            if is_write and settings.ceiling is not CapabilityCeiling.FULL:
                # 能力上限拒绝（READ_ONLY）
                reason = spec.rejection_reason(tool, settings.ceiling)
                result_content = json.dumps({"error": {"code": "TOOL_FORBIDDEN", "message": reason}}, ensure_ascii=False)
                yield TurnEvent(TurnEventName.TOOL_RESULT, {"toolCallId": tc.id, "ok": False, "summary": reason, "truncated": False})
                wire.append({"role": "tool", "tool_call_id": tc.id, "content": result_content})
                continue

            if is_write:
                # 写工具挂起等确认
                record = ToolCallRecord(
                    id=tc.id, message_id=ai_msg.id, conversation_id=conversation.id, owner_id=owner_id,
                    tool_name=tc.name, args=tc.arguments, capability="WRITE",
                    status=ToolCallStatus.PENDING_CONFIRM, idempotency_key=f"aiw-{tc.id}",
                )
                await runtime.tool_call_repo.record(record)
                conversation.mark_awaiting_confirm()
                await runtime.conversation_repo.save(conversation)
                yield TurnEvent(TurnEventName.CONFIRM_REQUIRED, {"toolCallId": tc.id, "name": tc.name, "args": tc.arguments, "risk": "WRITE"})
                turn_done = True
                break

            # READ 工具直接执行
            tool_wire_box: list[str] = []
            async for ev in _execute_tool(runtime, conversation, actor, ai_msg, tc, tool, run_id, wire_out=tool_wire_box):
                yield ev
                if ev.name is TurnEventName.TOOL_RESULT:
                    tool_content = tool_wire_box[0] if tool_wire_box else _tool_wire_content(ev.payload)
                    wire.append({"role": "tool", "tool_call_id": tc.id, "content": tool_content})

        if turn_done:
            yield TurnEvent(TurnEventName.DONE, {"finishReason": "ask_user", "totalTokens": total_tokens})
            return
        continue

    if ai_msg.status not in (MessageStatus.DONE, MessageStatus.FAILED, MessageStatus.CANCELLED):
        ai_msg.fail(code="AI_LOOP_BUDGET_EXCEEDED")
        await runtime.message_repo.update(ai_msg)
    yield TurnEvent(TurnEventName.DONE, {"finishReason": "budget", "totalTokens": total_tokens})


async def _execute_tool(runtime, conversation, actor, ai_msg, tc, tool, run_id, *, wire_out: list[str] | None = None) -> AsyncIterator[TurnEvent]:
    import time as _t

    started = _t.monotonic()
    yield TurnEvent(TurnEventName.TOOL_CALL, {"toolCallId": tc.id, "name": tc.name, "args": tc.arguments, "requiresConfirm": False})
    try:
        result = await tool.execute(actor, tc.arguments)
        duration = int((_t.monotonic() - started) * 1000)
        summary = _summarize(result, runtime.settings.tool_result_char_limit)
        if wire_out is not None:
            # 传给大模型的是完整 JSON 数据（受 tool_result_char_limit 保护），而不是仅给前端展示的一句话 display 摘要
            wire_out.append(summary["text"])
        record = ToolCallRecord(
            id=tc.id, message_id=ai_msg.id, conversation_id=conversation.id, owner_id=actor.actor_id,
            tool_name=tc.name, args=tc.arguments, capability="READ",
            status=ToolCallStatus.EXECUTED if result.ok else ToolCallStatus.FAILED,
            result_summary=summary["text"], truncated=summary["truncated"], duration_ms=duration,
            idempotency_key=f"air-{tc.id}",
        )
        await runtime.tool_call_repo.record(record)
        tool_msg = ChatMessage(
            id=runtime.id_gen.new_id(), conversation_id=conversation.id, seq=conversation.message_count + 1,
            role=MessageRole.TOOL, status=MessageStatus.DONE, run_id=run_id, created_at=runtime.clock.now(),
            content=summary["text"], tool_call_id=tc.id,
        )
        await runtime.message_repo.append(tool_msg)
        conversation.message_count = max(conversation.message_count + 1, tool_msg.seq)
        conversation.last_message_at = runtime.clock.now()
        conversation.updated_at = conversation.last_message_at
        await runtime.conversation_repo.save(conversation)
        sources = _extract_sources(tc.name, result.data)
        tr_payload: dict[str, Any] = {
            "toolCallId": tc.id,
            "ok": result.ok,
            "summary": (result.display or summary["text"])[:500],
            "truncated": summary["truncated"],
        }
        if sources:
            tr_payload["sources"] = sources
        yield TurnEvent(TurnEventName.TOOL_RESULT, tr_payload)
    except Exception as exc:  # 工具实现异常兜底（不中断循环）
        if wire_out is not None:
            wire_out.append(json.dumps({"error": {"code": "TOOL_ERROR", "message": str(exc)}}, ensure_ascii=False))
        yield TurnEvent(TurnEventName.TOOL_RESULT, {"toolCallId": tc.id, "ok": False, "summary": f"工具执行异常: {exc}", "truncated": False})


async def _resume_confirmed_tool(runtime, conversation, actor, tool_call_id: str, *, approve: bool, run_id: str) -> AsyncIterator[TurnEvent]:
    pending = await runtime.tool_call_repo.get_pending(conversation.id)
    target = next((p for p in pending if p.id == tool_call_id), None)
    if target is None:
        yield TurnEvent(TurnEventName.ERROR, {"code": "AI_TOOL_CALL_NOT_PENDING", "message": "该工具调用不存在或已处理", "suggestion": "刷新后重试"})
        return
    conversation.resume_active()
    await runtime.conversation_repo.save(conversation)
    if not approve:
        await runtime.tool_call_repo.mark_status(tool_call_id, status="REJECTED", confirmed_by=actor.actor_id)
        yield TurnEvent(TurnEventName.TOOL_RESULT, {"toolCallId": tool_call_id, "ok": False, "summary": "用户已拒绝该操作", "truncated": False})
        return
    tool = runtime.tool_registry.get(target.tool_name)
    if tool is None:
        await runtime.tool_call_repo.mark_status(tool_call_id, status="FAILED", confirmed_by=actor.actor_id)
        yield TurnEvent(TurnEventName.TOOL_RESULT, {"toolCallId": tool_call_id, "ok": False, "summary": "工具不存在", "truncated": False})
        return
    yield TurnEvent(TurnEventName.TOOL_CALL, {"toolCallId": tool_call_id, "name": target.tool_name, "args": target.args, "requiresConfirm": False})
    import time as _t

    started = _t.monotonic()
    result = await tool.execute(actor, target.args)
    duration = int((_t.monotonic() - started) * 1000)
    summary = _summarize(result, runtime.settings.tool_result_char_limit)
    await runtime.tool_call_repo.mark_status(tool_call_id, status="EXECUTED" if result.ok else "FAILED", result_summary=summary["text"], truncated=summary["truncated"], confirmed_by=actor.actor_id)
    yield TurnEvent(TurnEventName.TOOL_RESULT, {"toolCallId": tool_call_id, "ok": result.ok, "summary": (result.display or summary["text"])[:500], "truncated": summary["truncated"]})


def _extract_sources(tool_name: str, data: Any) -> list[dict[str, str]]:
    """从工具返回数据中提取结构化引用溯源列表（知识库 / 联网搜索 / 工单）。"""
    if not isinstance(data, dict):
        return []
    out: list[dict[str, str]] = []
    if tool_name == "web_search":
        for item in (data.get("results") or [])[:6]:
            if isinstance(item, dict) and item.get("url"):
                out.append({"type": "web", "title": str(item.get("title") or item["url"])[:120], "url": str(item["url"])})
    elif tool_name == "search_knowledge":
        seen: set[str] = set()
        for item in (data.get("results") or [])[:6]:
            if isinstance(item, dict) and item.get("source"):
                key = f"{item.get('source')}|{item.get('heading', '')}"
                if key in seen:
                    continue
                seen.add(key)
                out.append({
                    "type": "knowledge",
                    "title": str(item.get("heading") or item["source"])[:100],
                    "ref": str(item["source"]),
                })
    elif tool_name in ("list_issues", "get_issue_context"):
        items = data.get("items") if isinstance(data.get("items"), list) else ([data] if data.get("key") else [])
        for it in items[:6]:
            if isinstance(it, dict) and it.get("key"):
                out.append({
                    "type": "issue",
                    "title": f"{it['key']} {str(it.get('title') or '')[:48]}".strip(),
                    "ref": str(it["key"]),
                })
    return out


def _parse_args(raw: str) -> dict[str, Any]:
    try:
        obj = json.loads(raw or "{}")
        return obj if isinstance(obj, dict) else {}
    except json.JSONDecodeError:
        return {}


def _json_compact(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def _summarize(result, char_limit: int) -> dict[str, Any]:
    import json as _json

    body = _json.dumps((result.data if result.ok else result.error) or {}, ensure_ascii=False)
    display = result.display or ""
    text = (display + ("\n" + body if body != "{}" else "")) or body
    return {"text": text[:char_limit], "truncated": len(text) > char_limit}


def _tool_wire_content(payload: dict[str, Any]) -> str:
    return json.dumps(
        {"ok": payload.get("ok", False), "summary": payload.get("summary", ""), "truncated": payload.get("truncated", False)},
        ensure_ascii=False,
    )
