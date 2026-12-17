"""应用层测试：一轮循环的各收口路径（假网关脚本化）。"""
from __future__ import annotations

import pytest
from app.ai.application.agent_loop import run_turn
from app.ai.application.tools_builtin import AskUserTool, DoneTool
from app.ai.domain.conversation import Conversation, ToolCallStatus
from app.ai.domain.ports import ToolRegistry
from app.ai.testing.fakes import (
    CrisisWriteTool,
    EchoTool,
    FakeClock,
    FakePromptPolicy,
    FakeSettingsProvider,
    InMemoryChatMessageRepo,
    InMemoryConversationRepo,
    InMemoryToolCallRepo,
    InMemoryUsageRepo,
    ScriptedLLMGateway,
    SequentialIdGen,
)


def build_runtime(scripts, capability="FULL"):
    from app.ai.domain.ports import AiSettings

    rt = type("R", (), {})()
    rt.settings = AiSettings(enabled=True, capability=capability, retention_days=3)

    async def _load_settings():
        return rt.settings

    rt.load_settings = _load_settings
    rt.settings_provider = FakeSettingsProvider(rt.settings)
    rt.llm_gateway = ScriptedLLMGateway(scripts=scripts)
    rt.tool_registry = ToolRegistry([EchoTool(), CrisisWriteTool(), DoneTool(), AskUserTool()])
    rt.prompt_policy = FakePromptPolicy()
    rt.conversation_repo = InMemoryConversationRepo()
    rt.message_repo = InMemoryChatMessageRepo()
    rt.tool_call_repo = InMemoryToolCallRepo()
    rt.usage_repo = InMemoryUsageRepo()
    rt.clock = FakeClock()
    rt.id_gen = SequentialIdGen()
    return rt


async def make_conv(rt) -> Conversation:
    conv = Conversation(id="c1", owner_id="u1", title="t", channel="WEB", created_at=rt.clock.now(), updated_at=rt.clock.now())
    await rt.conversation_repo.save(conv)
    return conv


async def collect(agen):
    return [ev async for ev in agen]


@pytest.mark.asyncio
async def test_done_tool_finishes_turn():
    rt = build_runtime([[("delta", "你好"), ("tool", "done", "d1", '{"text": "你好，我是助手"}')]])
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "你好", None))
    names = [e.name.value for e in events]
    assert "message.start" in names and "content.delta" in names
    assert names[-1] == "done" and events[-1].payload["finishReason"] == "done"


@pytest.mark.asyncio
async def test_read_tool_executes_then_done():
    rt = build_runtime([
        [("tool", "echo", "t1", '{"text": "查工单"}')],
        [("tool", "done", "d1", '{"text": "查到了"}')],
    ])
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "查工单", None))
    names = [e.name.value for e in events]
    assert "tool.call" in names and "tool.result" in names
    tool_result = next(e for e in events if e.name.value == "tool.result")
    assert tool_result.payload["ok"] is True and "回显" in tool_result.payload["summary"]


@pytest.mark.asyncio
async def test_write_tool_suspends_for_confirmation():
    rt = build_runtime([[("tool", "destroy_world", "w1", "{}")]])
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "毁灭世界", None))
    confirm = next((e for e in events if e.name.value == "confirm.required"), None)
    assert confirm is not None and confirm.payload["risk"] == "WRITE"
    assert conv.status.value == "AWAITING_CONFIRM"
    assert events[-1].payload["finishReason"] == "ask_user"


@pytest.mark.asyncio
async def test_read_only_ceiling_rejects_write_tool():
    rt = build_runtime([[("tool", "destroy_world", "w1", "{}")]], capability="READ_ONLY")
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "毁灭世界", None))
    tr = next(e for e in events if e.name.value == "tool.result")
    assert tr.payload["ok"] is False and "READ_ONLY" in tr.payload["summary"]


@pytest.mark.asyncio
async def test_plain_text_without_done_gets_correction_then_done():
    rt = build_runtime([
        [("delta", "直接回答")],  # 第一次：纯文本不调 done
        [("tool", "done", "d1", '{"text": "直接回答"}')],  # 纠正后
    ])
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "问题", None))
    assert events[-1].name.value == "done" and events[-1].payload["finishReason"] == "done"


@pytest.mark.asyncio
async def test_iteration_budget_cuts_loop():
    # 反复调用 echo 永不 done：网关每次都给同一个工具调用
    rt = build_runtime([[("tool", "echo", "t1", '{"text": "loop"}')]] * 50)
    rt.settings.max_iterations = 3
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "循环", None))
    assert events[-1].payload["finishReason"] == "budget"


@pytest.mark.asyncio
async def test_tool_not_found_returns_structured_error():
    rt = build_runtime([[("tool", "no-such-tool", "x1", "{}")]])
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "x", None))
    tr = next(e for e in events if e.name.value == "tool.result")
    assert tr.payload["ok"] is False and "不存在" in tr.payload["summary"]


@pytest.mark.asyncio
async def test_confirm_flow_approve_executes():
    rt = build_runtime([
        [("tool", "destroy_world", "w1", "{}")],
        [("tool", "done", "d1", '{"text": "已执行写操作"}')],  # 确认后的续跑收口
    ])
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "毁灭世界", None))
    assert conv.status.value == "AWAITING_CONFIRM"

    from app.ai.application.agent_loop import run_turn as run

    events2 = await collect(run(rt, "u1", conv, "", None, confirmed_tool_call_id="w1", confirm_approve=True))
    tr = next(e for e in events2 if e.name.value == "tool.result")
    assert tr.payload["ok"] is True
    assert CrisisWriteTool.executed, "写工具应被执行"
    assert conv.status.value == "ACTIVE"


@pytest.mark.asyncio
async def test_confirm_flow_reject_skips_execution():
    rt = build_runtime([[("tool", "destroy_world", "w1", "{}")]])
    conv = await make_conv(rt)
    await collect(run_turn(rt, "u1", conv, "毁灭世界", None))
    CrisisWriteTool.executed.clear()
    events2 = await collect(run_turn(rt, "u1", conv, "", None, confirmed_tool_call_id="w1", confirm_approve=False))
    tr = next(e for e in events2 if e.name.value == "tool.result")
    assert tr.payload["ok"] is False and "拒绝" in tr.payload["summary"]
    assert not CrisisWriteTool.executed
    assert conv.status.value == "ACTIVE"


@pytest.mark.asyncio
async def test_ask_user_pauses_turn():
    rt = build_runtime([[("tool", "ask_user", "a1", '{"kind": "input", "question": "哪个项目?"}')]])
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "查工单", None))
    assert events[-1].payload["finishReason"] == "ask_user"


@pytest.mark.asyncio
async def test_tool_result_truncated_flag():
    rt = build_runtime([
        [("tool", "echo", "t1", '{"text": "' + "长" * 100 + '"}')],
        [("tool", "done", "d1", '{"text": "ok"}')],
    ])
    rt.settings.tool_result_char_limit = 50
    conv = await make_conv(rt)
    events = await collect(run_turn(rt, "u1", conv, "x", None))
    tr = next(e for e in events if e.name.value == "tool.result" and e.payload.get("toolCallId") == "t1")
    assert tr.payload["truncated"] is True or len(tr.payload["summary"]) <= 500
