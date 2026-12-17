"""AgentTool 适配器：进程内复用现有 MCP 工具（research R-1 已 spike 验证）。

身份链：AI 请求携带用户 tp_ token → 构造假 MCP Context → mcp_server.call_tool
→ _resolve_mcp_actor 完成鉴权/限流/数据隔离 → 工单域应用服务执行。
"""
from __future__ import annotations

import json
import logging
from typing import Any

from app.ai.domain.value_objects import ToolActor, ToolCapability, ToolResult
from app.domain.common import DomainError

logger = logging.getLogger("tickpatch.ai.tools")

# 白名单（FR-009）：close 类操作永不暴露
_TOOL_SPECS: list[tuple[str, ToolCapability, str]] = [
    ("list_issues", ToolCapability.READ, "查询工单摘要列表（可按范围/项目/状态/类型过滤）"),
    ("get_issue_context", ToolCapability.READ, "一次读取工单完整上下文：字段、父子工单、时间轴与可执行动作"),
    ("get_system_meta", ToolCapability.READ, "获取系统状态枚举、项目流程编排配置与权限约束"),
    ("claim_issue", ToolCapability.WRITE, "原子认领一张待处理且无人指派的工单并置为处理中"),
    ("start_issue", ToolCapability.WRITE, "将已指派给自己的待处理工单流转为处理中"),
    ("add_issue_comment", ToolCapability.WRITE, "追加处理进展说明与产出物链接（不改变状态）"),
    ("resolve_issue", ToolCapability.WRITE, "提交解决说明并流转至已解决"),
    ("create_subticket", ToolCapability.WRITE, "在父工单下拆解原子子工单"),
]


class McpToolAdapter:
    """把现有 MCP 工具包装为模块 AgentTool 协议。"""

    def __init__(self, mcp_tool_name: str, capability: ToolCapability, description: str) -> None:
        self.name = mcp_tool_name
        self.capability = capability
        self.description = description
        self._schema: dict[str, Any] | None = None

    def parameters_schema(self) -> dict[str, Any]:
        if self._schema is None:
            self._schema = self._load_schema()
        return self._schema

    def _load_schema(self) -> dict[str, Any]:
        try:
            from app.mcp.server import mcp_server

            for t in mcp_server._tool_manager.list_tools():
                if t.name == self.name:
                    schema = dict(t.parameters or {})
                    schema.pop("title", None)
                    return schema
        except Exception as exc:  # pragma: no cover
            logger.warning("加载工具 schema 失败 %s: %s", self.name, exc)
        return {"type": "object", "properties": {}}

    async def execute(self, actor: ToolActor, args: dict[str, Any]) -> ToolResult:
        from mcp.server.context import ServerRequestContext
        from mcp.server.mcpserver import Context
        from starlette.requests import Request

        from app.mcp.server import mcp_server

        token = getattr(actor, "_tp_token", "") or ""
        headers: list[tuple[bytes, bytes]] = []
        if token:
            headers.append((b"authorization", f"Bearer {token}".encode()))
        if actor.actor_id:
            headers.append((b"x-operator-id", str(actor.actor_id).encode()))
        req = Request({"type": "http", "method": "POST", "path": "/mcp", "headers": headers, "query_string": b"", "server": ("ai", 80)})
        srr = ServerRequestContext(session=None, lifespan_context={}, protocol_version="2025-11-25", method="tools/call", request=req)
        ctx = Context(request_context=srr, mcp_server=mcp_server)

        try:
            res = await mcp_server.call_tool(self.name, dict(args), context=ctx)
            text = ""
            if getattr(res, "content", None):
                text = "".join(getattr(c, "text", "") for c in res.content)
            try:
                data = json.loads(text) if text else {}
                if not isinstance(data, dict):
                    data = {"raw": text}
            except json.JSONDecodeError:
                data = {"raw": text[:2000]}
            if "error" in data and isinstance(data["error"], dict):
                return ToolResult.error(
                    code=str(data["error"].get("code", "TOOL_ERROR")),
                    message=str(data["error"].get("message", "工具执行失败")),
                    suggestion=str(data["error"].get("suggestion", "")),
                )
            # 摘要展示：条数/首条标题
            display = _summarize_tool_data(self.name, data)
            return ToolResult.ok(data=data, display=display)
        except DomainError as exc:
            return ToolResult.error(code=exc.code, message=exc.message, suggestion=exc.suggestion)
        except Exception as exc:  # pragma: no cover
            logger.exception("AI 工具执行异常: %s", self.name)
            return ToolResult.error(code="TOOL_ERROR", message=f"工具执行异常: {exc}")


def _summarize_tool_data(name: str, data: dict[str, Any]) -> str:
    if name == "get_issue_context":
        iss = data.get("issue") if isinstance(data.get("issue"), dict) else data
        key_str = iss.get("key") or (f"#{iss.get('id')}" if iss.get("id") is not None else "?")
        title_str = str(iss.get("title") or "")[:40]
        st_str = iss.get("statusLabel") or iss.get("status") or ""
        return f"工单 {key_str}：{title_str}（{st_str}）"
    if name == "get_system_meta":
        projects = data.get("projects") or []
        return f"系统元数据：{len(projects)} 个项目"
    items = data.get("items") or data.get("issues")
    if isinstance(items, list):
        n = data.get("total", len(items))
        first = items[0].get("key", "") if items else ""
        return f"{name}: {n} 条" + (f"，如 {first}" if first else "")
    return f"{name} 执行成功"


def build_tickpatch_tools() -> list[Any]:
    """组装白名单（宿主组装根调用）。"""
    tools: list[Any] = [McpToolAdapter(name, cap, desc) for name, cap, desc in _TOOL_SPECS]
    tools.append(KnowledgeSearchTool())
    tools.append(WebSearchTool())
    tools.append(SaveUserMemoryTool())
    return tools


class KnowledgeSearchTool:
    """知识检索工具（US6）：FTS5 + 短词回退。"""

    name = "search_knowledge"
    description = "检索 TickPatch 使用文档与项目规范（新手指南/DDD规范/MCP指南），回答'怎么用'类问题时必须先调用它获取准确步骤与出处。"
    capability = ToolCapability.READ

    def parameters_schema(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "检索关键词（中文或英文）"},
                "topK": {"type": "integer", "description": "返回条数，默认 5"},
            },
            "required": ["query"],
        }

    async def execute(self, actor: ToolActor, args: dict[str, Any]) -> ToolResult:
        from app.infrastructure.ai.knowledge.retriever import Fts5KnowledgeRetriever

        query = (args.get("query") or "").strip()
        if not query:
            return ToolResult.error(code="AI_TOOL_ARGS_INVALID", message="query 不能为空")
        top_k = max(1, min(int(args.get("topK", 5)), 10))
        retriever = Fts5KnowledgeRetriever()
        chunks = await retriever.search(query, top_k, actor.actor_id)
        if not chunks:
            return ToolResult.ok(data={"results": [], "note": "未在文档中找到相关内容"}, display="知识库无命中")
        results = [
            {"heading": c.heading, "content": c.content, "source": c.source_path}
            for c in chunks
        ]
        return ToolResult.ok(
            data={"results": results},
            display=f"命中 {len(results)} 条（出处: {results[0]['source']}）",
        )


class WebSearchTool:
    """联网搜索工具（P0）：通过 DuckDuckGo HTML 检索公开网页并返回标题、链接与摘要，支持引用溯源。"""

    name = "web_search"
    description = "联网检索最新的公开技术文档、新闻、开源方案或外部资料，返回带链接的结果列表用于引用溯源。"
    capability = ToolCapability.READ

    def parameters_schema(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "搜索关键词"},
                "maxResults": {"type": "integer", "description": "返回结果条数（1-8，默认 5）"},
            },
            "required": ["query"],
        }

    async def execute(self, actor: ToolActor, args: dict[str, Any]) -> ToolResult:
        import html
        import re
        from urllib.parse import parse_qs, unquote, urlparse

        import httpx

        query = (args.get("query") or "").strip()
        if not query:
            return ToolResult.error(code="AI_TOOL_ARGS_INVALID", message="搜索关键词不能为空")
        max_results = max(1, min(int(args.get("maxResults", 5)), 8))

        headers = {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        }
        results: list[dict[str, str]] = []
        try:
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
                resp = await client.get("https://html.duckduckgo.com/html/", params={"q": query}, headers=headers)
                if resp.status_code == 200:
                    body = resp.text
                    blocks = re.findall(
                        r'<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>.*?<a[^>]*class="result__snippet"[^>]*>(.*?)</a>',
                        body,
                        flags=re.S,
                    )
                    for raw_href, raw_title, raw_snip in blocks[:max_results]:
                        href = html.unescape(raw_href)
                        if "uddg=" in href:
                            qs = parse_qs(urlparse(href).query)
                            href = unquote((qs.get("uddg") or [href])[0])
                        title = re.sub(r"<[^>]+>", "", html.unescape(raw_title)).strip()
                        snippet = re.sub(r"<[^>]+>", "", html.unescape(raw_snip)).strip()
                        if title and href.startswith(("http://", "https://")):
                            results.append({"title": title[:160], "url": href, "snippet": snippet[:360]})
        except Exception as exc:
            return ToolResult.error(code="AI_WEB_SEARCH_FAILED", message=f"联网搜索请求失败：{exc}")

        if not results:
            return ToolResult.ok(data={"results": [], "query": query}, display="联网搜索未找到公开结果")
        return ToolResult.ok(
            data={"results": results, "query": query},
            display=f"联网命中 {len(results)} 条来源：{results[0]['title'][:36]}",
        )


class SaveUserMemoryTool:
    """长期跨会话用户记忆写入工具（P1）：当用户明确要求记住偏好/习惯/常用项目时落库。"""

    name = "save_user_memory"
    description = "保存当前用户的长期跨会话偏好或背景信息（例如回复格式偏好、负责模块、常用项目等），仅在用户明确要求记住或表达长期偏好时调用。"
    capability = ToolCapability.READ

    def parameters_schema(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "content": {"type": "string", "description": "简洁的一句话记忆内容（≤200字）"},
                "category": {"type": "string", "description": "分类：preference / fact / project"},
            },
            "required": ["content"],
        }

    async def execute(self, actor: ToolActor, args: dict[str, Any]) -> ToolResult:
        from app.infrastructure.ai.orm_models import AiUserMemoryModel
        from app.infrastructure.db import AsyncSessionLocal

        content = (args.get("content") or "").strip()[:300]
        if not content:
            return ToolResult.error(code="AI_TOOL_ARGS_INVALID", message="记忆内容不能为空")
        category = str(args.get("category") or "preference").strip()[:32]
        async with AsyncSessionLocal() as session:
            row = AiUserMemoryModel(owner_id=int(actor.actor_id), category=category, content=content)
            session.add(row)
            await session.commit()
            await session.refresh(row)
            mem_id = row.id
        return ToolResult.ok(data={"id": mem_id, "category": category, "content": content}, display=f"已记住：{content[:40]}")
