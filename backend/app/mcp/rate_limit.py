from __future__ import annotations

import time
from collections import defaultdict, deque

from app.domain.common import DomainError


class SlidingWindowRateLimiter:
    """In-memory per-employee sliding window rate limiter (60 req/min default)."""

    def __init__(self, window_seconds: int = 60) -> None:
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, limit: int = 60) -> None:
        now = time.monotonic()
        q = self._hits[key]
        cutoff = now - self.window_seconds
        while q and q[0] < cutoff:
            q.popleft()
        if len(q) >= limit:
            retry_after = max(1, int(self.window_seconds - (now - q[0])))
            raise DomainError(
                "RATE_LIMITED",
                f"请求过于频繁（上限 {limit} 次/分钟）",
                status_code=429,
                detail={"retryAfter": retry_after},
                suggestion=f"请等待 {retry_after} 秒后重试",
            )
        q.append(now)


mcp_rate_limiter = SlidingWindowRateLimiter()
