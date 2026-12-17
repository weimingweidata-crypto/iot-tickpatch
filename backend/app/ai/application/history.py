"""历史窗口裁剪与 OpenAI 协议消息组装（应用层，纯函数）。"""
from __future__ import annotations

import json

from app.ai.domain.conversation import MessageRole, MessageStatus


def load_history_window(
    messages: list,
    *,
    max_messages: int = 20,
    char_budget: int = 24000,
) -> list:
    """取最近 N 条且总字符 ≤ 预算；剔除未完成占位/失败的助手消息；保证首条是 USER。

    对应 FR-011 与业界通用对话协议：
    - 剔除 PENDING / STREAMING / FAILED / CANCELLED 的助手消息，避免发给模型空 assistant 占位；
    - 丢弃开头孤立的 TOOL/ASSISTANT 历史项，保证首条为 USER。
    """
    usable = [
        m
        for m in messages
        if not (
            m.role is MessageRole.ASSISTANT
            and m.status in (MessageStatus.PENDING, MessageStatus.STREAMING, MessageStatus.FAILED, MessageStatus.CANCELLED)
        )
    ]
    total = 0
    picked: list = []
    for m in reversed(usable):
        if len(picked) >= max_messages:
            break
        cost = max(len(m.content or ""), 1)
        if total + cost > char_budget and picked:
            break
        picked.append(m)
        total += cost
    picked.reverse()
    # 保证首条 USER（丢弃开头孤立的 TOOL/ASSISTANT 历史项）
    while picked and picked[0].role is not MessageRole.USER:
        picked.pop(0)
    return picked


def to_wire_messages(system_prompt: str, window: list) -> list[dict]:
    """领域消息 → 标准 OpenAI 风格 wire 消息（严格校验 tool_calls 与 tool 结果配对）。"""
    out: list[dict] = [{"role": "system", "content": system_prompt}]
    # 预收集窗口内实际存在的 tool_call_id，防止历史截断导致孤立 tool_calls 或孤立 tool 消息触发模型 400
    available_tool_result_ids = {
        m.tool_call_id for m in window if m.role is MessageRole.TOOL and getattr(m, "tool_call_id", None)
    }
    emitted_tool_call_ids: set[str] = set()

    for m in window:
        if m.role is MessageRole.USER:
            out.append({"role": "user", "content": m.content or ""})
        elif m.role is MessageRole.ASSISTANT:
            # 过滤掉内部终止工具与缺少对应 tool 结果的孤立 tool_calls
            valid_calls = [
                tc
                for tc in (m.tool_calls or [])
                if tc.name not in ("done", "ask_user") and tc.id in available_tool_result_ids
            ]
            if valid_calls:
                for tc in valid_calls:
                    emitted_tool_call_ids.add(tc.id)
                out.append(
                    {
                        "role": "assistant",
                        "content": m.content or None,
                        "tool_calls": [
                            {
                                "id": tc.id,
                                "type": "function",
                                "function": {"name": tc.name, "arguments": _json_compact(tc.arguments)},
                            }
                            for tc in valid_calls
                        ],
                    }
                )
            elif (m.content or "").strip():
                out.append({"role": "assistant", "content": m.content})
        elif m.role is MessageRole.TOOL:
            if m.tool_call_id and m.tool_call_id in emitted_tool_call_ids:
                out.append({"role": "tool", "tool_call_id": m.tool_call_id, "content": m.content or ""})
    return out


def _json_compact(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
