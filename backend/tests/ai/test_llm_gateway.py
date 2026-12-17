"""多厂商 LLM 网关（OpenAI 兼容 + Anthropic 原生协议）单元测试。"""
from __future__ import annotations

import pytest
from app.ai.adapters.llm.anthropic_compat import _convert_messages, _convert_tools, _iter_anthropic_sse
from app.ai.adapters.llm.gateway import MultiProviderGateway
from app.ai.domain.ports import AiSettings, LLMContentDelta, LLMFinish


def test_anthropic_convert_messages_and_tools():
    messages = [
        {"role": "system", "content": "你是工单助手"},
        {"role": "user", "content": "查一下工单"},
        {
            "role": "assistant",
            "content": "好的，我来查一下",
            "tool_calls": [
                {"id": "call_1", "type": "function", "function": {"name": "list_issues", "arguments": '{"limit": 5}'}}
            ],
        },
        {"role": "tool", "tool_call_id": "call_1", "content": '{"items": []}'},
    ]
    sys_prompt, out = _convert_messages(messages)
    assert sys_prompt == "你是工单助手"
    assert len(out) == 3
    assert out[0] == {"role": "user", "content": [{"type": "text", "text": "查一下工单"}]}
    assert out[1]["role"] == "assistant"
    assert out[1]["content"][1] == {"type": "tool_use", "id": "call_1", "name": "list_issues", "input": {"limit": 5}}
    assert out[2] == {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "call_1", "content": '{"items": []}'}]}

    tools = _convert_tools(
        [
            {
                "type": "function",
                "function": {
                    "name": "list_issues",
                    "description": "查询工单",
                    "parameters": {"type": "object", "properties": {"limit": {"type": "integer"}}},
                },
            }
        ]
    )
    assert tools == [
        {
            "name": "list_issues",
            "description": "查询工单",
            "input_schema": {"type": "object", "properties": {"limit": {"type": "integer"}}},
        }
    ]


@pytest.mark.asyncio
async def test_anthropic_sse_parser():
    lines = [
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"连接成功"}}',
        "",
        "event: message_stop",
        'data: {"type":"message_stop"}',
    ]

    async def gen():
        for line in lines:
            yield line

    events = [ev async for ev in _iter_anthropic_sse(gen())]
    assert events[0][0] == "content_block_delta"
    assert events[0][1]["delta"]["text"] == "连接成功"
    assert events[1][0] == "message_stop"


@pytest.mark.asyncio
async def test_multi_provider_gateway_dispatches_by_provider():
    class _StubProvider:
        def __init__(self, provider: str):
            self.provider = provider

        async def load(self) -> AiSettings:
            return AiSettings(enabled=True, provider=self.provider, endpoint="https://example.com/v1", model="m1", api_key="k")

    seen: list[str] = []

    class _FakeSubGateway:
        def __init__(self, label: str):
            self.label = label

        async def stream_chat(self, messages, tools, *, preset):
            seen.append(self.label)
            yield LLMContentDelta(text=self.label)
            yield LLMFinish(finish_reason="stop")

    gw_anth = MultiProviderGateway(_StubProvider("anthropic"))
    gw_anth._anthropic = _FakeSubGateway("anthropic")  # type: ignore[assignment]
    gw_anth._openai = _FakeSubGateway("openai")  # type: ignore[assignment]
    evs = [e async for e in gw_anth.stream_chat([], [], preset={})]
    assert seen == ["anthropic"]
    assert isinstance(evs[0], LLMContentDelta) and evs[0].text == "anthropic"

    gw_oai = MultiProviderGateway(_StubProvider("openai-compatible"))
    gw_oai._anthropic = _FakeSubGateway("anthropic")  # type: ignore[assignment]
    gw_oai._openai = _FakeSubGateway("openai")  # type: ignore[assignment]
    evs2 = [e async for e in gw_oai.stream_chat([], [], preset={})]
    assert seen == ["anthropic", "openai"]
    assert isinstance(evs2[0], LLMContentDelta) and evs2[0].text == "openai"
