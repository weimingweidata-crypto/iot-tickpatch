from __future__ import annotations

import asyncio
import logging
import re
import socket
from urllib.parse import urlencode, urlparse

from app.adapters.outbound.hermes_pusher import HermesPusher
from app.application.auth_svc import AuthService
from app.config import settings
from app.domain.common import utc_now
from app.domain.notification import MAX_NOTIFICATION_ATTEMPTS, NotificationPolicy, NotificationStatus
from app.infrastructure.db import AsyncSessionLocal, is_sqlite_engine
from app.infrastructure.orm.models import (
    AssignmentModel,
    EmployeeModel,
    IssueDetailModel,
    IssueModel,
    NotificationModel,
    ProjectModel,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger("tickpatch.outbox_worker")


def _is_usable_lan_ip(ip: str) -> bool:
    # 排除回环地址与 Clash/VPN TUN 虚拟网卡网段 (198.18.0.0/15)
    if not ip or ip.startswith("127.") or ip.startswith("169.254."):
        return False
    if ip.startswith("198.18.") or ip.startswith("198.19."):
        return False
    return True


def _detect_lan_ip() -> str:
    # 优先按 Hermes 所在内网网段探测出口网卡 IP，避免命中代理虚拟网卡
    probe_targets: list[tuple[str, int]] = []
    for raw_url in (settings.hermes_api_url, settings.employee_service_url):
        host = urlparse(raw_url or "").hostname
        if host and host not in ("localhost", "127.0.0.1"):
            probe_targets.append((host, 80))
    probe_targets.append(("223.5.5.5", 80))

    for host, port in probe_targets:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect((host, port))
                ip = s.getsockname()[0]
                if _is_usable_lan_ip(ip):
                    return ip
        except Exception:
            continue
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if _is_usable_lan_ip(ip):
            return ip
    except Exception:
        pass
    return "localhost"


def _resolve_card_base_url() -> str:
    base_url = (settings.frontend_base_url or "").strip().rstrip("/")
    if not base_url or "localhost" in base_url or "127.0.0.1" in base_url:
        return f"http://{_detect_lan_ip()}:5173"
    return base_url


def _strip_markdown(raw: str) -> str:
    """将 Markdown 描述清洗为纯文本摘要，避免企微卡片出现 ### / ** / ![](url) 符号。"""
    text = raw or ""
    # 图片 ![alt](url) -> [图片]
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "[图片]", text)
    # 链接 [label](url) -> label
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    # 代码块围栏 ```lang
    text = re.sub(r"```[a-zA-Z0-9_-]*", " ", text)
    # 行内代码 / 强调 / 删除线符号
    text = re.sub(r"[`*_~]+", "", text)
    # 行首标题 / 引用 / 待办 / 列表符号
    text = re.sub(r"(?m)^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)", "", text)
    # 表格分隔线与管道符
    text = re.sub(r"(?m)^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$", " ", text)
    text = text.replace("|", " ")
    return " ".join(text.split())


def _truncate_desc(raw: str | None, fallback: str, limit: int = 50) -> str:
    text = _strip_markdown(raw or "")
    if not text:
        text = fallback
    if len(text) > limit:
        return f"{text[:limit]}..."
    return text


async def process_outbox_batch(session: AsyncSession, batch_size: int = 20) -> int:
    now = utc_now()
    stmt = (
        select(NotificationModel)
        .where(
            NotificationModel.status == NotificationStatus.PENDING.value,
            NotificationModel.next_retry_at <= now,
            NotificationModel.attempts < MAX_NOTIFICATION_ATTEMPTS,
        )
        .order_by(NotificationModel.next_retry_at.asc())
        .limit(batch_size)
    )
    if not is_sqlite_engine():
        stmt = stmt.with_for_update(skip_locked=True)
    rows = list((await session.execute(stmt)).scalars().all())
    if not rows:
        return 0

    base_url = _resolve_card_base_url()

    for idx, n in enumerate(rows):
        if idx > 0:
            # 同一批次给多位节点成员连续推送时做轻微节流，避免触发企微 AI 机器人限频 (errcode 846607)
            await asyncio.sleep(1.5)
        issue = await session.get(IssueModel, n.issue_id)
        detail = await session.scalar(select(IssueDetailModel).where(IssueDetailModel.issue_id == n.issue_id)) if issue else None
        project = await session.get(ProjectModel, issue.project_id) if issue else None
        recipient = await session.get(EmployeeModel, n.recipient_id)

        # 卡片「负责人/处理人」优先显示当前消息接收人姓名（发给谁就显示谁，如发给 zhouyang 显示 周杨）
        assignee_name = (recipient.name if recipient and recipient.name else str(n.recipient_id))

        # to 优先传企业微信 wecom_userid（与 Hermes actor 双向同一标识），兜底登录名 / 外部员工 ID / 姓名
        to_target = (recipient.wecom_userid or recipient.username or recipient.external_id or recipient.name) if recipient else str(n.recipient_id)
        title = f"工单：{issue.title}" if issue else f"工单：#{n.issue_id}"
        desc = _truncate_desc(
            detail.description if detail else "",
            fallback=f"工单 {issue.key} 需要您处理" if issue else f"状态/动作：{n.kind}",
            limit=50,
        )
        project_label = (project.name or project.code) if project else (str(issue.project_id) if issue else "")
        due_str = issue.due_date.isoformat() if (issue and issue.due_date) else ""
        detail_url = f"{base_url}/issues/{issue.key}" if issue else base_url
        if recipient and recipient.status == "active":
            card_token = await AuthService.issue_token_for_employee(recipient, deterministic_seed=n.idempotency_key)
            detail_url = f"{detail_url}?{urlencode({'token': card_token})}"

        code, ext_id, err = await HermesPusher.send_notification(
            to=to_target,
            title=title,
            desc=desc,
            project=project_label,
            assignee=assignee_name,
            due=due_str,
            url=detail_url,
            button_text="查看详情",
            idempotency_key=n.idempotency_key,
        )
        # 每次仅发送一次，不再自动重试
        n.attempts = MAX_NOTIFICATION_ATTEMPTS
        if code in (200, 409):
            n.status = NotificationStatus.SENT.value
            n.external_request_id = ext_id
            n.last_error = ""
        elif code in (400, 404):
            n.status = NotificationStatus.SKIPPED.value
            n.last_error = err or f"HTTP {code}"
        else:
            n.status = NotificationStatus.FAILED.value
            n.last_error = err or f"HTTP {code}"

    await session.commit()
    return len(rows)


async def outbox_worker_loop(stop_event: asyncio.Event) -> None:
    while not stop_event.is_set():
        try:
            async with AsyncSessionLocal() as session:
                await process_outbox_batch(session)
        except Exception as exc:
            logger.warning("Outbox worker error: %s", exc)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=2.0)
        except asyncio.TimeoutError:
            pass
