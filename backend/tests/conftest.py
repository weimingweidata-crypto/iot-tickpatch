from __future__ import annotations

import os
from pathlib import Path

# 运行 pytest 时强制走独立内嵌 SQLite 测试库与内嵌 KV 缓存，绝不触碰外部 PG/Redis 或开发库
ROOT_DIR = Path(__file__).resolve().parents[2]
TEST_DB_PATH = ROOT_DIR / "data" / "tickpatch_test.db"

os.environ["APP_ENV"] = "test"
os.environ.setdefault("DATABASE_URL", f"sqlite+aiosqlite:///{TEST_DB_PATH.as_posix()}")
os.environ.setdefault("CACHE_BACKEND", "sqlite")
os.environ.setdefault("HERMES_TOKEN", "test-hermes-token")
os.environ.setdefault("HERMES_ALLOWED_SOURCE_IPS", "")
os.environ.setdefault("PLUMELOG_KAFKA_HOST", "")
