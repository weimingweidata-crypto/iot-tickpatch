"""SC-004 最小宿主组装示例：不含任何 tickpatch 业务，证明模块可跨项目复用。

运行：python app/ai/examples/minimal_host.py
预期输出一整轮事件序列：message.start → content.delta… → tool.call → tool.result → done
"""
from __future__ import annotations

import asyncio

from app.ai.application.agent_loop import run_turn
from app.ai.application.tools_builtin import ASK_USER_TOOL_DEF, DONE_TOOL_DEF, AskUserTool, DoneTool
from app.ai.domain.conversation import Conversation
from app.ai.domain.ports import ToolRegistry
from app.ai.testing.fakes import (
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


class _Runtime:
    def __init__(self) -> None:
        from app.ai.domain.ports import AiSettings

        self.settings = AiSettings(enabled=True, capability="FULL")
        self.settings_provider = FakeSettingsProvider(self.settings)
        self.llm_gateway = ScriptedLLMGateway(
            scripts=[
                [
                    ("delta", "让我查一下。"),
                    ("tool", "echo", "call_1", '{"text": "项目状态"}'),
                ],
                [
                    ("delta", "查询完成："),
                    ("tool", "done", "call_2", '{"text": "已回显项目状态，演示结束。"}'),
                ],
            ]
        )
        self.tool_registry = ToolRegistry([EchoTool(), DoneTool(), AskUserTool()])
        self.prompt_policy = FakePromptPolicy("你是示例宿主里的极简助手。")
        self.conversation_repo = InMemoryConversationRepo()
        self.message_repo = InMemoryChatMessageRepo()
        self.tool_call_repo = InMemoryToolCallRepo()
        self.usage_repo = InMemoryUsageRepo()
        self.clock = FakeClock()
        self.id_gen = SequentialIdGen(prefix="m")

    async def load_settings(self):
        return self.settings


async def main() -> None:
    rt = _Runtime()
    conv = Conversation(id="demo-1", owner_id="user-42", title="演示会话", channel="WEB", created_at=rt.clock.now(), updated_at=rt.clock.now())
    await rt.conversation_repo.save(conv)
    print("== 最小宿主：一轮带工具调用的对话 ==")
    async for ev in run_turn(rt, "user-42", conv, "帮我回显「项目状态」", rt.prompt_policy.build_system(None)):
        print(f"event: {ev.name.value:<17} data: {ev.payload}")


if __name__ == "__main__":
    asyncio.run(main())
