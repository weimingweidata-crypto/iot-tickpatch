"""Hermes jxproject 契约的纯函数校验工具（零框架 / 零 DB 依赖，便于单测）。"""
from __future__ import annotations

import re

from app.domain.common import DomainError

# 规范第 9 节：卡片标题 ≤ 40 字展示、超长由 Hermes 截断；入库上限取 200，杜绝整段正文塞进标题
SUBJECT_MAX_LEN = 200

_WS_RE = re.compile(r"\s+")


def normalize_subject(raw: object, *, field: str = "subject") -> str:
    """把标题归一为单行：折叠所有空白（含换行）为单个空格、去首尾；空或超长按 invalid_request 拒绝。"""
    text = _WS_RE.sub(" ", str(raw or "")).strip()
    if not text:
        raise DomainError("INVALID_REQUEST", f"Bug 标题 {field} 不能为空", status_code=400)
    if len(text) > SUBJECT_MAX_LEN:
        raise DomainError(
            "INVALID_REQUEST",
            f"Bug 标题 {field} 不能超过 {SUBJECT_MAX_LEN} 字（当前 {len(text)} 字）",
            status_code=400,
        )
    return text


def assignee_lookup_error(raw_assignee: str, exc: DomainError) -> DomainError:
    """把指派人解析失败统一映射为 400：指派人是提交方的输入错误，不是鉴权问题。"""
    if exc.code in ("UNAUTHORIZED", "FORBIDDEN"):
        return DomainError(
            "INVALID_REQUEST",
            f"指派人 {raw_assignee} 不存在或已离职，请重新选择",
            status_code=400,
        )
    return exc
