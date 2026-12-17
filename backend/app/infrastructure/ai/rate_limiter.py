"""AI 用量限流：每用户每分钟窗口（复用 mcp/rate_limit 模式）。"""
from __future__ import annotations

import time
from collections import defaultdict, deque


class _SlidingWindow:
    def __init__(self) -> None:
        self.hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, *, limit: int, window_sec: float = 60.0) -> bool:
        now = time.monotonic()
        q = self.hits[key]
        while q and q[0] <= now - window_sec:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True


ai_rate_limiter = _SlidingWindow()
