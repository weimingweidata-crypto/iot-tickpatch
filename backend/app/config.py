from __future__ import annotations

import os
import sys
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]
ROOT_ENV = ROOT_DIR / ".env"
DEFAULT_SQLITE_PATH = ROOT_DIR / "data" / "tickpatch.db"

_HERMES_DEFAULTS = {
    "hermes_api_url": "",
    "hermes_api_token": "",
    "hermes_client_id": "",
    "frontend_base_url": "http://localhost:5173",
}


class BaseAppSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(ROOT_ENV), env_file_encoding="utf-8", extra="ignore")

    app_env: str = "dev"
    # 默认使用内嵌 SQLite；生产/测试环境通过 .env 中的 DATABASE_URL 覆盖为 PostgreSQL
    database_url: str = f"sqlite+aiosqlite:///{DEFAULT_SQLITE_PATH.as_posix()}"
    # 缓存后端：默认 sqlite（内嵌 iot_kv_store 表）；生产环境可配置为 redis
    cache_backend: str = "sqlite"

    # 外部 Redis 配置（对应 Spring Lettuce 连接池参数）
    redis_host: str = "127.0.0.1"
    redis_port: int = 6379
    redis_password: str = ""
    redis_timeout_ms: int = 3000
    redis_pool_max_active: int = 50
    redis_pool_max_idle: int = 50
    redis_pool_min_idle: int = 10
    redis_pool_max_wait_ms: int = 2000

    @property
    def is_sqlite(self) -> bool:
        return (self.database_url or "").strip().lower().startswith("sqlite")

    @field_validator("database_url")
    @classmethod
    def _anchor_relative_sqlite_path(cls, v: str) -> str:
        """把相对的 SQLite 连接串锚定到仓库根目录。

        否则 `./data/tickpatch.db` 会随启动目录变化：从仓库根启动与从 backend/ 启动
        会落到两个不同的 db 文件，导致迁移好的数据"看不见"、空库又被重新 seed。
        """
        url = (v or "").strip()
        prefix = "sqlite+aiosqlite:///"
        if not url.lower().startswith(prefix):
            return v
        rest = url[len(prefix) :]
        # 绝对路径（////app/data/...）、内存库与 file: URI 保持原样
        if not rest or rest.startswith("/") or rest.startswith(":memory:") or rest.startswith("file:"):
            return url
        return prefix + (ROOT_DIR / rest).resolve().as_posix()

    @property
    def is_local(self) -> bool:
        return self.app_env.strip().lower() in ("local", "dev", "development")

    @property
    def is_dev(self) -> bool:
        return self.is_local

    @property
    def is_test(self) -> bool:
        return self.app_env.strip().lower() in ("test", "testing")

    employee_service_url: str = ""
    employee_client_id: str = ""
    employee_client_secret: str = ""

    hermes_api_url: str = _HERMES_DEFAULTS["hermes_api_url"]
    hermes_api_token: str = _HERMES_DEFAULTS["hermes_api_token"]
    hermes_client_id: str = _HERMES_DEFAULTS["hermes_client_id"]
    frontend_base_url: str = _HERMES_DEFAULTS["frontend_base_url"]

    # Hermes 命令平台调用本系统的单令牌（规范 v1.1，2026-12-02）：覆盖全部 5 个 /hermes/v1 接口，不再区分读写。
    # 不设代码默认值：必须由 .env 的 HERMES_TOKEN 提供，未配置时所有 /hermes/v1 请求一律 401（见 _verify_access_token）。
    hermes_token: str = ""
    # 来源 IP 白名单（逗号分隔），为空不限制。单令牌模式下规范第 11 节要求用它控制影响面，如 "10.0.0.10,127.0.0.1"。
    # 取 request.client.host 判定，不读 X-Forwarded-For，避免被请求头伪造绕过。
    hermes_allowed_source_ips: str = ""

    @property
    def hermes_allowed_source_ip_set(self) -> frozenset[str]:
        return frozenset(ip.strip() for ip in self.hermes_allowed_source_ips.split(",") if ip.strip())

    # 「工种」标签分组名（供 scripts/seed_job_tags.py 建组与前端置顶展示；统计页按成员全部标签汇总，不按分组过滤）
    job_tag_group_name: str = "工种"

    jixing_doc_project: str = "jxproject"
    jixing_doc_token: str = ""
    jixing2_oauth_url: str = ""
    jixing2_oauth_client_id: str = ""
    jixing2_oauth_client_secret: str = ""

    mcp_jwt_signing_key: str = "change-me-in-production"
    mcp_issuer: str = "http://localhost:8000"

    # 火山云对象存储 TOS 配置（未配置时自动降级为本地静态 URL，不往数据库存 Base64）
    tos_endpoint: str = "tos-cn-beijing.volces.com"
    tos_region: str = "cn-beijing"
    tos_bucket: str = ""
    tos_access_key: str = ""
    tos_secret_key: str = ""
    tos_public_base_url: str = ""
    tos_key_prefix: str = "tickpatch/attachments"
    tos_image_thumb_style: str = "x-tos-process=image/resize,w_360,m_lfit/format,webp/quality,q_80"
    tos_presigned_url_expire_seconds: int = 3600
    tos_use_presigned_url: bool = True

    # Plumelog 日志追踪（通过 Kafka 异步推送，PLUMELOG_KAFKA_HOST 留空时不启用）
    plumelog_app_name: str = "iot-tickpatch"
    plumelog_env: str = ""
    plumelog_kafka_host: str = ""
    plumelog_kafka_topic: str = "plume_log_list"

    enable_background_workers: bool = True

    # AI 助手：Fernet 主密钥（加密存储模型 API Key）；为空时 AI 配置强制不可启用
    ai_secret_key: str = ""

    @field_validator("hermes_api_url", "hermes_api_token", "hermes_client_id", "frontend_base_url", mode="before")
    @classmethod
    def _fallback_blank_hermes_env(cls, v: object, info) -> str:
        text = str(v).strip() if v is not None else ""
        return text or _HERMES_DEFAULTS[info.field_name]


# 兼容旧引用
Settings = BaseAppSettings


def resolve_app_env() -> str:
    """解析当前运行环境：显式 APP_ENV 优先；运行 pytest 时自动走 test；其余本地默认走 dev。"""
    raw = (os.getenv("APP_ENV") or "").strip().lower()
    if raw:
        if raw in ("test", "testing"):
            return "test"
        if raw in ("dev", "local", "development"):
            return "dev"
        return raw
    if "PYTEST_CURRENT_TEST" in os.environ or "pytest" in sys.modules:
        return "test"
    return "dev"


def get_settings() -> BaseAppSettings:
    env = resolve_app_env()
    if env == "test":
        from app.config_test import TestSettings

        return TestSettings()
    from app.config_dev import DevSettings

    return DevSettings()


settings: BaseAppSettings = get_settings()
