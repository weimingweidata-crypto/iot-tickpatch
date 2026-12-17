"""内置终止工具：done / ask_user（跨项目通用，随模块交付）。"""
from __future__ import annotations

from typing import Any

from app.ai.domain.value_objects import ToolActor, ToolCapability, ToolResult

DONE_TOOL_DEF = {
    "type": "function",
    "function": {
        "name": "done",
        "description": "回答完成后的必选终止工具。必须在给出完整回答后调用它结束本轮；纯文本回复而不调用 done 视为格式错误。",
        "parameters": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "给用户的最终回答（必填）"},
                "success": {"type": "boolean", "description": "任务是否成功完成（可选）"},
            },
            "required": ["text"],
        },
    },
}

ASK_USER_TOOL_DEF = {
    "type": "function",
    "function": {
        "name": "ask_user",
        "description": "向用户提问/请求确认并暂停本轮。kind=input 需要文本回答；kind=confirm 需要确认或拒绝；kind=choose 需要在 options 中选择。",
        "parameters": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["input", "confirm", "choose"]},
                "question": {"type": "string"},
                "options": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["kind", "question"],
        },
    },
}


class DoneTool:
    name = "done"
    description = DONE_TOOL_DEF["function"]["description"]
    capability = ToolCapability.READ

    def parameters_schema(self) -> dict[str, Any]:
        return DONE_TOOL_DEF["function"]["parameters"]

    async def execute(self, actor: ToolActor, args: dict[str, Any]) -> ToolResult:
        text = (args.get("text") or "").strip()
        if not text:
            return ToolResult.error("AI_TOOL_ARGS_INVALID", "done.text 不能为空")
        return ToolResult.ok(data={"text": text, "success": args.get("success", True)}, display=text)


class AskUserTool:
    name = "ask_user"
    description = ASK_USER_TOOL_DEF["function"]["description"]
    capability = ToolCapability.READ

    def parameters_schema(self) -> dict[str, Any]:
        return ASK_USER_TOOL_DEF["function"]["parameters"]

    async def execute(self, actor: ToolActor, args: dict[str, Any]) -> ToolResult:
        question = (args.get("question") or "").strip()
        if not question:
            return ToolResult.error("AI_TOOL_ARGS_INVALID", "ask_user.question 不能为空")
        kind = args.get("kind", "input")
        if kind not in ("input", "confirm", "choose"):
            return ToolResult.error("AI_TOOL_ARGS_INVALID", f"ask_user.kind 非法: {kind}")
        return ToolResult.ok(data={"kind": kind, "question": question, "options": args.get("options", [])}, display=question)
