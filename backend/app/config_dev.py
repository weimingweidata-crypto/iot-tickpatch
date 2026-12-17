from __future__ import annotations

from app.config import BaseAppSettings, ROOT_DIR, ROOT_ENV
from pydantic_settings import SettingsConfigDict

DEV_ENV_FILE = ROOT_DIR / ".env.dev"


class DevSettings(BaseAppSettings):
    """本地开发环境配置（默认启用，优先加载 .env.dev，其次回退 .env）。"""

    model_config = SettingsConfigDict(
        env_file=(str(ROOT_ENV), str(DEV_ENV_FILE)),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "dev"
    frontend_base_url: str = "http://localhost:5173"
    mcp_issuer: str = "http://localhost:8000"
    enable_background_workers: bool = True
