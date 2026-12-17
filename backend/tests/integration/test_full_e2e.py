from __future__ import annotations

import asyncio
import base64
import hashlib
import uuid
from datetime import timedelta

import httpx
import pytest_asyncio
from app.config import settings
from app.domain.common import utc_now
from app.infrastructure.db import AsyncSessionLocal, Base, engine
from app.infrastructure.orm.models import (
    AssignmentModel,
    EmployeeModel,
    IssueModel,
    MemberProfileModel,
    NotificationModel,
    ProjectModel,
)
from app.infrastructure.seed import seed_demo_data
from app.infrastructure.workers.outbox_worker import process_outbox_batch
from app.main import app
from app.mcp.server import mcp_server
from sqlalchemy import select

# Disable background loops during deterministic integration tests
settings.enable_background_workers = False


@pytest_asyncio.fixture(scope="module")
async def client():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as session:
        await seed_demo_data(session, force_reset=True)
        # 生产 seed 已清理虚拟演示账号，集成测试夹具在独立测试库中补充 u1~u5 测试账号与测试工作流
        now = utc_now()
        test_users = [
            ("u1", "E1001", "张三", "zhangsan", "移动端研发部", "前端开发"),
            ("u2", "E1002", "李四", "lisi", "云平台研发部", "后端开发"),
            ("u3", "E1003", "王五", "wangwu", "车端嵌入式部", "嵌入式开发"),
            ("u4", "E1004", "赵六", "zhaoliu", "质量保障部", "测试工程师"),
            ("u5", "E1005", "陈七", "chenqi", "研发架构组", "技术负责人"),
        ]
        uid_map: dict[str, int] = {}
        admin_emp = await session.scalar(select(EmployeeModel).where(EmployeeModel.external_id == "admin"))
        if admin_emp:
            uid_map["admin"] = admin_emp.id
        for ext_id, eno, name, uname, dept, role in test_users:
            emp = await session.scalar(select(EmployeeModel).where(EmployeeModel.external_id == ext_id))
            if not emp:
                emp = EmployeeModel(
                    external_id=ext_id,
                    employee_no=eno,
                    wecom_userid=uname,
                    name=name,
                    username=uname,
                    department=dept,
                    title=role,
                    status="active",
                    wecom_ready=True,
                    synced_at=now,
                )
                session.add(emp)
                await session.flush()
            uid_map[ext_id] = emp.id
            prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp.id))
            if not prof:
                session.add(MemberProfileModel(employee_id=emp.id, role=role, tag_ids=[], mcp_enabled=True))
        await session.flush()

        all_member_ids = [uid_map[k] for k in ("admin", "u1", "u2", "u3", "u4", "u5") if k in uid_map]
        for code in ("APP", "IOT", "ADM"):
            proj = await session.scalar(select(ProjectModel).where(ProjectModel.code == code))
            if proj:
                proj.member_ids = all_member_ids
                proj.interface_user_id = uid_map["u5"]
                if code == "APP":
                    wf = list(proj.workflow or [])
                    for node in wf:
                        if node.get("status") == "RESOLVED":
                            node["userIds"] = [uid_map["u4"]]
                            node["primaryId"] = uid_map["u4"]
                    proj.workflow = wf

        # 绑定测试工单经办人（供 test_04 / test_05 / test_07 校验权限与流转）
        for key, ext_id in (("APP-101", "u1"), ("APP-102", "u1"), ("APP-107", "u3")):
            iss = await session.scalar(select(IssueModel).where(IssueModel.key == key))
            if iss:
                existing_a = (
                    await session.execute(select(AssignmentModel).where(AssignmentModel.issue_id == iss.id))
                ).scalars().all()
                for row in existing_a:
                    await session.delete(row)
                await session.flush()
                session.add(AssignmentModel(issue_id=iss.id, employee_id=uid_map[ext_id], is_primary=True))
        await session.commit()

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
        yield ac
    await engine.dispose()


async def test_01_health_meta_and_list_filters(client: httpx.AsyncClient):
    r = await client.get("/api/healthz")
    assert r.status_code == 200
    assert r.json()["db"] == "ok"

    meta = (await client.get("/api/meta")).json()
    assert meta["mcpRestrictions"]["closeAllowed"] is False
    assert "BUG" in meta["issueTypes"]

    # List all vs top-only vs unassigned vs overdue
    all_res = (await client.get("/api/issues?limit=100")).json()
    top_res = (await client.get("/api/issues?view=top&limit=100")).json()
    unassigned = (await client.get("/api/issues?scope=unassigned")).json()
    overdue = (await client.get("/api/issues?scope=overdue")).json()

    assert all_res["total"] >= 12
    assert top_res["total"] < all_res["total"]
    assert any(i["key"] == "APP-104" for i in unassigned["items"])
    assert any(i["key"] == "APP-101" for i in overdue["items"])


async def test_02_create_issue_multiproject_idempotency_and_optimistic_lock(client: httpx.AsyncClient):
    idem = str(uuid.uuid4())
    payload = {
        "projectIds": ["APP", "ADM"],
        "title": "跨端登录态偶发失效",
        "description": "复现步骤...",
        "type": "BUG",
        "priority": "P0",
        "severity": "CRITICAL",
        "env": "PROD",
        "versionTag": "v2.5.0",
        "assignees": [{"id": "u1", "isPrimary": True}, {"id": "u2", "isPrimary": False}],
        "flowMode": "AUTO",
        "notifyEnabled": True,
    }
    r1 = await client.post("/api/issues", json=payload, headers={"X-Operator-Id": "u4", "Idempotency-Key": idem})
    assert r1.status_code == 201
    d1 = r1.json()
    assert len(d1["createdItems"]) == 2
    assert d1["status"] == "IN_PROGRESS"

    # Idempotency replay returns identical response
    r2 = await client.post("/api/issues", json=payload, headers={"X-Operator-Id": "u4", "Idempotency-Key": idem})
    assert r2.status_code == 201
    assert r2.json()["key"] == d1["key"]

    # Idempotency key reuse with different params -> 409
    r_bad = await client.post("/api/issues", json={**payload, "title": "篡改"}, headers={"X-Operator-Id": "u4", "Idempotency-Key": idem})
    assert r_bad.status_code == 409
    assert r_bad.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"

    # Optimistic locking check
    key = d1["key"]
    ver = d1["rowVersion"]
    ok_patch = await client.patch(f"/api/issues/{key}", json={"priority": "P1"}, headers={"If-Match": str(ver), "X-Operator-Id": "u4"})
    assert ok_patch.status_code == 200
    assert ok_patch.json()["rowVersion"] == ver + 1

    stale_patch = await client.patch(f"/api/issues/{key}", json={"priority": "P2"}, headers={"If-Match": str(ver), "X-Operator-Id": "u4"})
    assert stale_patch.status_code == 409
    assert stale_patch.json()["error"]["code"] == "CONFLICT"


async def test_03_atomic_claim_concurrent_race(client: httpx.AsyncClient):
    # APP-104 is in unassigned OPEN pool; u1 and u2 race to claim it
    async def do_claim(uid: str):
        return await client.post("/api/issues/APP-104/claim", json={"comment": f"{uid} 抢单"}, headers={"X-Operator-Id": uid})

    r1, r2 = await asyncio.gather(do_claim("u1"), do_claim("u2"))
    codes = sorted([r1.status_code, r2.status_code])
    assert codes == [200, 409]
    loser = r1 if r1.status_code == 409 else r2
    assert loser.json()["error"]["code"] == "ALREADY_CLAIMED"


async def test_04_parent_child_tree_blocking_and_cycle_guards(client: httpx.AsyncClient):
    # APP-101 has open child APP-107 -> resolving APP-101 must fail with 409 PARENT_BLOCKED_BY_CHILDREN
    det = (await client.get("/api/issues/APP-101")).json()
    ver_101 = det["issue"]["rowVersion"]
    r_block = await client.post(
        "/api/issues/APP-101/transitions",
        json={"target": "RESOLVED", "note": "尝试直接解决"},
        headers={"If-Match": str(ver_101), "X-Operator-Id": "u1"},
    )
    assert r_block.status_code == 409
    assert r_block.json()["error"]["code"] == "PARENT_BLOCKED_BY_CHILDREN"
    assert "APP-107" in r_block.json()["error"]["detail"]["openChildrenKeys"]

    # Resolve child APP-107 first
    det_107 = (await client.get("/api/issues/APP-107")).json()
    r_107 = await client.post(
        "/api/issues/APP-107/transitions",
        json={"target": "RESOLVED", "note": "广播间隔已调优为 80ms"},
        headers={"If-Match": str(det_107["issue"]["rowVersion"]), "X-Operator-Id": "u3"},
    )
    assert r_107.status_code == 200

    # Now APP-101 can be resolved
    r_101 = await client.post(
        "/api/issues/APP-101/transitions",
        json={"target": "RESOLVED", "note": "所有子项已完成，蓝牙断链修复合入"},
        headers={"If-Match": str(ver_101), "X-Operator-Id": "u1"},
    )
    assert r_101.status_code == 200
    assert r_101.json()["status"] == "RESOLVED"
    # Auto-assigned to RESOLVED node primary (u4 / zhaoliu)
    assert isinstance(r_101.json()["assignees"][0]["id"], int)
    assert r_101.json()["assignees"][0]["username"] == "zhaoliu"

    # Test attach cycle & depth
    sub = (await client.post("/api/issues", json={"parentKey": "APP-102", "title": "子单L2"}, headers={"X-Operator-Id": "u4"})).json()
    sub3 = (await client.post("/api/issues", json={"parentKey": sub["key"], "title": "子单L3"}, headers={"X-Operator-Id": "u4"})).json()
    # Depth 4 should fail
    r_l4 = await client.post("/api/issues", json={"parentKey": sub3["key"], "title": "子单L4"}, headers={"X-Operator-Id": "u4"})
    assert r_l4.status_code == 400
    assert r_l4.json()["error"]["code"] == "DEPTH_EXCEEDED"

    # Cycle: attach APP-102 under sub3
    det_102 = (await client.get("/api/issues/APP-102")).json()
    r_cyc = await client.post(
        "/api/issues/APP-102/parent",
        json={"action": "ATTACH", "parentKey": sub3["key"]},
        headers={"If-Match": str(det_102["issue"]["rowVersion"]), "X-Operator-Id": "u4"},
    )
    assert r_cyc.status_code == 400
    assert r_cyc.json()["error"]["code"] == "CYCLE_DETECTED"


async def test_05_custom_workflow_node_and_batch_assign(client: httpx.AsyncClient):
    # Add custom node CUSTOM_QA to APP project
    projs = (await client.get("/api/projects")).json()["items"]
    app_proj = next(p for p in projs if p["code"] == "APP")
    assert isinstance(app_proj["id"], int)
    emps = (await client.get("/api/employees")).json()["items"]
    u4_id = next(e["id"] for e in emps if e["username"] == "zhaoliu")
    wf = list(app_proj["workflow"])
    wf.insert(2, {"status": "CUSTOM_QA", "label": "待验收", "color": "amber", "category": "IN_PROGRESS", "userIds": [u4_id], "primaryId": u4_id, "enabled": True})
    upd = await client.patch(f"/api/projects/{app_proj['id']}", json={"workflow": wf}, headers={"X-Operator-Id": "u5"})
    assert upd.status_code == 200

    # Custom jump APP-102 -> CUSTOM_QA
    det = (await client.get("/api/issues/APP-102")).json()
    tr = await client.post(
        "/api/issues/APP-102/transitions",
        json={"target": "CUSTOM_QA", "allowCustomJump": True, "note": "转测试验收"},
        headers={"If-Match": str(det["issue"]["rowVersion"]), "X-Operator-Id": "u1"},
    )
    assert tr.status_code == 200
    assert tr.json()["status"] == "CUSTOM_QA"
    assert tr.json()["autoAssignedByWorkflow"] is True

    # Batch assign
    b = await client.post(
        "/api/batch/assign",
        json={"issueKeys": ["IOT-102", "IOT-104"], "mode": "REPLACE", "assignees": [{"id": "u2", "isPrimary": True}], "autoStart": True},
        headers={"X-Operator-Id": "u5"},
    )
    assert b.status_code == 200
    assert all(r["ok"] for r in b.json()["results"])


async def test_06_gantt_stats_audit_tags_members_and_autoclose(client: httpx.AsyncClient):
    gantt = (await client.get("/api/gantt?groupBy=TREE")).json()
    assert gantt["total"] >= 10

    stats_all = (await client.get("/api/stats?rootOnly=false")).json()
    stats_root = (await client.get("/api/stats?rootOnly=true")).json()
    assert stats_all["kpi"]["total"] > stats_root["kpi"]["total"]
    assert len(stats_all["trend10d"]) == 10

    audits = (await client.get("/api/audit-logs")).json()["items"]
    assert len(audits) >= 4

    # Tags & Tag Groups
    tg = await client.post("/api/tag-groups", json={"name": "车端协议"}, headers={"X-Operator-Id": "u5"})
    assert tg.status_code == 201
    t = await client.post("/api/tags", json={"name": "CAN总线", "group": "车端协议", "color": 2}, headers={"X-Operator-Id": "u5"})
    assert t.status_code == 201
    tid = t.json()["id"]
    assert (await client.delete(f"/api/tags/{tid}", headers={"X-Operator-Id": "u5"})).status_code == 204

    # Autoclose worker test: backdate APP-103 resolved_at by 5 days
    async with AsyncSessionLocal() as session:
        m = await session.get(IssueModel, (await client.get("/api/issues/APP-103")).json()["issue"]["id"])
        m.resolved_at = utc_now() - timedelta(days=5)
        await session.commit()

    ac = await client.post("/api/autoclose/run", headers={"X-Operator-Id": "u5"})
    assert ac.status_code == 200
    assert "APP-103" in ac.json()["closedKeys"]


async def test_07_outbox_notifications_and_hermes_bot(client: httpx.AsyncClient):
    async with AsyncSessionLocal() as session:
        processed = await process_outbox_batch(session, batch_size=50)
        assert processed >= 1

    notifs = (await client.get("/api/notifications")).json()["items"]
    assert any(n["status"] == "SENT" for n in notifs)

    # Hermes inbound: 规范 v1.1 单令牌，查询与动作共用 HERMES_TOKEN
    hq = await client.get(
        "/hermes/v1/query?topic=bug&scope=self&actor=u2",
        headers={"Authorization": f"Bearer {settings.hermes_token}"},
    )
    assert hq.status_code == 200

    # Create + claim via Hermes
    idem = str(uuid.uuid4())
    hc = await client.post(
        "/hermes/v1/action",
        json={"action": "create", "target_id": None, "actor": "u4", "params": {"projectId": "APP", "title": "企微建单测试"}, "request_id": "req-h1", "idempotency_key": idem},
        headers={"Authorization": f"Bearer {settings.hermes_token}"},
    )
    assert hc.status_code == 200
    new_key = hc.json()["item"]["id"]

    # Idempotent replay
    hc2 = await client.post(
        "/hermes/v1/action",
        json={"action": "create", "target_id": None, "actor": "u4", "params": {"projectId": "APP", "title": "企微建单测试"}, "request_id": "req-h1", "idempotency_key": idem},
        headers={"Authorization": f"Bearer {settings.hermes_token}"},
    )
    assert hc2.status_code == 200
    assert hc2.json()["item"]["id"] == new_key


async def test_08_mcp_oauth_pkce_tools_and_kill_switch(client: httpx.AsyncClient):
    async with mcp_server.session_manager.run():
        # 1. OAuth 2.1 + PKCE metadata & token exchange
        pr = await client.get("/.well-known/oauth-protected-resource")
        as_meta = await client.get("/.well-known/oauth-authorization-server")
        assert pr.status_code == 200 and as_meta.status_code == 200
        assert as_meta.json()["issuer"] == settings.mcp_issuer

        verifier = "tickpatch-pkce-verifier-1234567890"
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
        auth_r = await client.get(
            "/oauth/authorize",
            params={"client_id": "claude", "redirect_uri": "http://localhost:4321/cb", "code_challenge": challenge, "employee_id": "u2"},
        )
        code = auth_r.json()["code"]
        tok_r = await client.post("/oauth/token", data={"grant_type": "authorization_code", "code": code, "code_verifier": verifier})
        assert tok_r.status_code == 200
        access_token = tok_r.json()["access_token"]

        # 2. MCP Streamable HTTP tools/list -> verify 8 tools and NO close_issue
        mcp_headers = {
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
        }
        list_r = await client.post("/mcp/", headers=mcp_headers, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
        assert list_r.status_code == 200
        body_text = list_r.text
        assert "claim_issue" in body_text
        assert "resolve_issue" in body_text
        assert "close_issue" not in body_text

        # 3. Call get_issue_context via MCP
        call_r = await client.post(
            "/mcp/",
            headers=mcp_headers,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_issue_context", "arguments": {"key": "APP-101"}}},
        )
        assert call_r.status_code == 200
        assert "APP-101" in call_r.text

        # 4. Revoke u2 mcpEnabled -> immediate 403 MCP_ACCESS_REVOKED
        rev = await client.patch("/api/members/u2", json={"mcpEnabled": False}, headers={"X-Operator-Id": "u5"})
        assert rev.status_code == 200
        call_rev = await client.post(
            "/mcp/",
            headers=mcp_headers,
            json={"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_issues", "arguments": {}}},
        )
        assert "MCP_ACCESS_REVOKED" in call_rev.text

        # Re-enable u2
        await client.patch("/api/members/u2", json={"mcpEnabled": True}, headers={"X-Operator-Id": "u5"})
