from __future__ import annotations

from app.config import BaseAppSettings, ROOT_DIR, ROOT_ENV
from pydantic_settings import SettingsConfigDict

TEST_ENV_FILE = ROOT_DIR / ".env.test"
DEFAULT_TEST_SQLITE_PATH = ROOT_DIR / "data" / "tickpatch_test.db"


class TestSettings(BaseAppSettings):
    """测试环境配置（APP_ENV=test 或运行 pytest 时自动启用，优先加载 .env.test，其次回退 .env）。"""

    model_config = SettingsConfigDict(
        env_file=(str(ROOT_ENV), str(TEST_ENV_FILE)),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "test"
    # 默认使用安全本地占位；真实测试服务器配置通过 .env.test 注入（不提交至 Git）
    database_url: str = f"sqlite+aiosqlite:///{DEFAULT_TEST_SQLITE_PATH.as_posix()}"
    cache_backend: str = "sqlite"
    redis_host: str = "127.0.0.1"
    redis_port: int = 6379
    redis_password: str = ""
    frontend_base_url: str = "http://localhost:5173"
    mcp_issuer: str = "http://localhost:8000"
    employee_service_url: str = ""
    employee_client_id: str = ""
    employee_client_secret: str = ""
    plumelog_app_name: str = "iot-tickpatch"
    plumelog_env: str = "test"
    plumelog_kafka_host: str = ""
    plumelog_kafka_topic: str = "plume_log_list"
    enable_background_workers: bool = False
