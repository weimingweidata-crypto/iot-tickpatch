"""保留清理用例：3 天级联物理删除（FR-012）。"""
from __future__ import annotations

from typing import Any


async def purge_expired(runtime: Any) -> dict[str, int]:
    """删除过期会话（含消息）与超期工具日志/用量行。置顶不豁免。"""
    now = runtime.clock.now()
    days = runtime.settings.retention_days
    conversations = await runtime.conversation_repo.delete_expired(now, days)
    tool_calls = await runtime.tool_call_repo.delete_older_than(now, days)
    usage_rows = await runtime.usage_repo.delete_older_than(now, days)
    return {"conversations": conversations, "toolCalls": tool_calls, "usageRows": usage_rows}
