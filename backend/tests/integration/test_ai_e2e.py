"""AI 端到端集成测试：测试库 + 假网关替身（不触真实 LLM 与开发库）。"""
from __future__ import annotations

import json
from datetime import timedelta

import pytest
import pytest_asyncio
from app.main import app
from httpx import ASGITransport, AsyncClient


@pytest_asyncio.fixture(scope="module")
async def auth_headers(seeded_db):
    """admin 登录 token（测试库 + seed 的 admin 账号）。"""
    from app.application.auth_svc import AuthService
    from app.infrastructure.db import AsyncSessionLocal
    from app.infrastructure.orm.models import EmployeeModel
    from sqlalchemy import select

    async with AsyncSessionLocal() as session:
        emp = await session.scalar(select(EmployeeModel).where(EmployeeModel.username == "admin"))
        token = await AuthService.issue_token_for_employee(emp, deterministic_seed="ai-e2e")
    return {"Authorization": f"Bearer {token}"}


@pytest_asyncio.fixture(scope="module")
async def seeded_db():
    """建齐表（含 AI 表与 FTS）并 seed，跑完恢复后台 worker 设置。"""
    from app.config import settings as app_settings
    from app.infrastructure.db import AsyncSessionLocal, Base, engine
    from app.infrastructure.ai.migrations import migrate_ai_tables
    from app.infrastructure.seed import seed_demo_data
    from sqlalchemy.ext.asyncio import AsyncConnection

    app_settings.enable_background_workers = False
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
        await migrate_ai_tables(conn)
    async with AsyncSessionLocal() as session:
        await seed_demo_data(session, force_reset=True)
    yield
    app_settings.enable_background_workers = True


@pytest.fixture()
def ai_with_fake_gateway(seeded_db):
    """用假网关重建 runtime（每测试独立脚本）。"""

    def _install(scripts, capability="READ_ONLY"):
        from app.application import ai_integration
        from app.ai.testing.fakes import FakeSettingsProvider, ScriptedLLMGateway
        from app.ai.domain.ports import AiSettings

        settings = AiSettings(enabled=True, capability=capability, retention_days=3)
        provider = FakeSettingsProvider(settings)
        gateway = ScriptedLLMGateway(scripts=scripts)
        ai_integration._runtime = None
        ai_integration._service = None
        rt = ai_integration.build_ai_runtime(llm_gateway=gateway, settings_provider=provider)
        return rt

    yield _install
    from app.application import ai_integration

    ai_integration._runtime = None
    ai_integration._service = None


async def _sse_events(client, url, payload, headers) -> list[tuple[str, dict]]:
    """POST 并读取完整 SSE 流，返回 (event, payload) 列表。"""
    events: list[tuple[str, dict]] = []
    buf = ""
    async with client.stream("POST", url, json=payload, headers=headers) as resp:
        assert resp.status_code == 200, f"SSE 状态码 {resp.status_code}"
        async for chunk in resp.aiter_text():
            buf += chunk
            while "\n\n" in buf:
                raw, buf = buf.split("\n\n", 1)
                ev, data = "", ""
                for line in raw.splitlines():
                    if line.startswith("event:"):
                        ev = line[6:].strip()
                    elif line.startswith("data:"):
                        data = line[5:].strip()
                if ev and data:
                    events.append((ev, json.loads(data)))
    return events


class TestAiE2E:
    @pytest.mark.asyncio
    async def test_chat_stream_and_history(self, auth_headers, ai_with_fake_gateway):
        ai_with_fake_gateway([[
            ("delta", "你好，我是"),
            ("delta", "TickPatch 助手。"),
            ("tool", "done", "d1", '{"text": "你好，我是 TickPatch 助手。"}'),
        ]])
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            events = await _sse_events(client, "/api/ai/chat", {"content": "你好", "context": {"view": "list"}}, auth_headers)
            names = [e for e, _ in events]
            assert "message.start" in names and "content.delta" in names
            done = next(p for e, p in events if e == "done")
            assert done["finishReason"] == "done"
            conv_id = next(p for e, p in events if e == "message.start")["conversationId"]

            # 历史列表与消息
            resp2 = await client.get("/api/ai/conversations", headers=auth_headers)
            assert resp2.status_code == 200
            assert any(c["id"] == conv_id for c in resp2.json()["items"])
            resp3 = await client.get(f"/api/ai/conversations/{conv_id}/messages", headers=auth_headers)
            roles = [m["role"] for m in resp3.json()["items"]]
            assert "USER" in roles and "ASSISTANT" in roles

    @pytest.mark.asyncio
    async def test_read_tool_call_flow(self, auth_headers, ai_with_fake_gateway):
        ai_with_fake_gateway([
            [("tool", "list_issues", "t1", '{"scope": "assigned_to_me", "limit": 5}')],
            [("tool", "done", "d1", '{"text": "查询完成"}')],
        ])
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            events = await _sse_events(client, "/api/ai/chat", {"content": "我名下有哪些工单"}, auth_headers)
            tool_calls = [p for e, p in events if e == "tool.call"]
            assert any(tc["name"] == "list_issues" for tc in tool_calls)
            tool_results = [p for e, p in events if e == "tool.result"]
            assert any(tr["ok"] for tr in tool_results)
            assert events[-1][0] == "done"

    @pytest.mark.asyncio
    async def test_disabled_returns_structured_error(self, auth_headers, monkeypatch):
        from app.application import ai_integration
        from app.ai.testing.fakes import FakeSettingsProvider
        from app.ai.domain.ports import AiSettings

        ai_integration._runtime = None
        ai_integration._service = None
        ai_integration.build_ai_runtime(settings_provider=FakeSettingsProvider(AiSettings(enabled=False)))
        try:
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                resp = await client.post("/api/ai/chat", json={"content": "你好"}, headers=auth_headers)
                assert resp.status_code == 503
                assert resp.json()["error"]["code"] == "AI_NOT_ENABLED"
        finally:
            ai_integration._runtime = None
            ai_integration._service = None

    @pytest.mark.asyncio
    async def test_settings_admin_only_and_write_only_key(self, auth_headers, ai_with_fake_gateway):
        ai_with_fake_gateway([[]])
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/api/ai/settings", headers=auth_headers)
            assert resp.status_code == 200
            body = resp.json()
            assert "apiKey" not in json.dumps(body) and "apiKeyEncrypted" not in json.dumps(body)

    @pytest.mark.asyncio
    async def test_rename_pin_delete_idempotent(self, auth_headers, ai_with_fake_gateway):
        ai_with_fake_gateway([[
            ("tool", "done", "d1", '{"text": "ok"}'),
        ]])
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            events = await _sse_events(client, "/api/ai/chat", {"content": "建会话"}, auth_headers)
            conv_id = next(p for e, p in events if e == "message.start")["conversationId"]

            assert (await client.patch(f"/api/ai/conversations/{conv_id}", json={"title": "改名了"}, headers=auth_headers)).json()["ok"] is True
            assert (await client.patch(f"/api/ai/conversations/{conv_id}", json={"pinned": True}, headers=auth_headers)).json()["ok"] is True
            listed = (await client.get("/api/ai/conversations", headers=auth_headers)).json()["items"]
            target = next(c for c in listed if c["id"] == conv_id)
            assert target["title"] == "改名了" and target["pinned"] is True
            assert (await client.delete(f"/api/ai/conversations/{conv_id}", headers=auth_headers)).json()["ok"] is True
            assert (await client.delete(f"/api/ai/conversations/{conv_id}", headers=auth_headers)).json()["ok"] is True  # 幂等
            assert all(c["id"] != conv_id for c in (await client.get("/api/ai/conversations", headers=auth_headers)).json()["items"])

    @pytest.mark.asyncio
    async def test_retention_purges_expired_conversation(self, auth_headers, ai_with_fake_gateway):
        from app.infrastructure.db import AsyncSessionLocal
        from app.infrastructure.ai.orm_models import AiConversationModel, AiMessageModel
        from sqlalchemy import select, update
        from app.ai.application.retention import purge_expired

        ai_with_fake_gateway([[("tool", "done", "d1", '{"text": "ok"}')]])
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            events = await _sse_events(client, "/api/ai/chat", {"content": "建过期会话"}, auth_headers)
            conv_id = next(p for e, p in events if e == "message.start")["conversationId"]

        # 把会话时间拨回 4 天前
        from app.domain.common import utc_now

        old = utc_now() - timedelta(days=4)
        async with AsyncSessionLocal() as session:
            await session.execute(update(AiConversationModel).where(AiConversationModel.id == conv_id).values(last_message_at=old, created_at=old, updated_at=old))
            await session.commit()

        rt = ai_with_fake_gateway.__self__ if hasattr(ai_with_fake_gateway, "__self__") else None
        from app.application.ai_integration import get_ai_service

        stats = await purge_expired(get_ai_service().rt)
        assert stats["conversations"] >= 1
        async with AsyncSessionLocal() as session:
            assert await session.get(AiConversationModel, conv_id) is None
            rows = (await session.execute(select(AiMessageModel).where(AiMessageModel.conversation_id == conv_id))).scalars().all()
            assert rows == []
        # 工单表零影响
        from app.infrastructure.orm.models import IssueModel

        async with AsyncSessionLocal() as session:
            issues = (await session.execute(select(IssueModel))).scalars().all()
            assert len(issues) > 0, "工单数据不受 AI 保留策略影响"
