"""AI 模块值对象与枚举（纯标准库，零宿主依赖）。

对应 data-model.md「值对象」一节。不可变、构造即自校验。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any


class ToolCapability(str, Enum):
    READ = "READ"
    WRITE = "WRITE"


class CapabilityCeiling(str, Enum):
    READ_ONLY = "READ_ONLY"
    FULL = "FULL"


class TurnEventName(str, Enum):
    """一轮对话向宿主输出的事件名（SSE 协议的事件一一对应，见 contracts §2）。"""

    MESSAGE_START = "message.start"
    CONTENT_DELTA = "content.delta"
    TOOL_CALL = "tool.call"
    TOOL_RESULT = "tool.result"
    CONFIRM_REQUIRED = "confirm.required"
    USAGE = "usage"
    DONE = "done"
    ERROR = "error"


@dataclass(frozen=True)
class TurnEvent:
    """应用层输出流的不可变事件载体。"""

    name: TurnEventName
    payload: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class TurnBudget:
    """一轮对话的三重预算：迭代数 / Token 数 / 墙钟秒数。任一达到上限即视为耗尽。"""

    max_iterations: int
    max_tokens: int
    max_seconds: float

    def __post_init__(self) -> None:
        if self.max_iterations < 1 or self.max_tokens < 1 or self.max_seconds <= 0:
            raise ValueError("TurnBudget 上限必须为正")

    def is_exhausted(self, *, iterations: int, tokens: int, elapsed: float) -> bool:
        return iterations >= self.max_iterations or tokens >= self.max_tokens or elapsed >= self.max_seconds


@dataclass(frozen=True)
class ToolActor:
    """工具执行主体（对模块是不透明身份；宿主从登录态映射）。"""

    actor_id: str
    display_name: str = ""
    channel: str = "WEB"


@dataclass(frozen=True)
class ToolCallError:
    code: str
    message: str
    suggestion: str = ""


@dataclass(frozen=True)
class ToolResult:
    """工具执行结果。data 为完整结构化数据；display 为面向用户的短摘要。"""

    ok: bool
    data: dict[str, Any] | None = None
    error: dict[str, Any] | None = None
    display: str = ""

    @staticmethod
    def ok(data: dict[str, Any] | None = None, display: str = "") -> "ToolResult":
        return ToolResult(ok=True, data=data, display=display)

    @staticmethod
    def error(code: str, message: str, suggestion: str = "") -> "ToolResult":
        return ToolResult(ok=False, error={"code": code, "message": message, "suggestion": suggestion})


@dataclass(frozen=True)
class PageContext:
    """前端随请求携带的页面上下文（模块不解释字段语义，仅拼装提示词）。"""

    data: dict[str, Any] = field(default_factory=dict)

    _LABELS = {"view": "当前页面", "issueKey": "当前工单", "projectId": "当前项目ID", "keyword": "当前筛选"}

    def describe(self) -> str:
        parts: list[str] = []
        for key, label in self._LABELS.items():
            v = self.data.get(key)
            if v:
                parts.append(f"{label}: {v}")
        return "；".join(parts)
