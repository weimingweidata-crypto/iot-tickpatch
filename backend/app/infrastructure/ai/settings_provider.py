"""AI 设置提供者：全局默认(key='ai') + 个人多模型配置(key='ai_user_{owner_id}') + Fernet 加解密。"""
from __future__ import annotations

import contextvars
import hashlib
import time
import uuid
from typing import Any

from app.ai.domain.ports import AiSettings
from app.config import settings as app_settings
from app.infrastructure.db import AsyncSessionLocal
from app.infrastructure.orm.models import AppConfigModel
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select

AI_CONFIG_KEY = "ai"
AI_USER_CONFIG_PREFIX = "ai_user_"

# 请求级上下文：(owner_id, model_profile_id)
_owner_model_ctx: contextvars.ContextVar[tuple[str | None, str | None]] = contextvars.ContextVar(
    "ai_owner_model_ctx", default=(None, None)
)


def set_owner_model_context(owner_id: str | None, profile_id: str | None = None) -> contextvars.Token:
    return _owner_model_ctx.set((owner_id, profile_id))


def reset_owner_model_context(token: contextvars.Token) -> None:
    _owner_model_ctx.reset(token)


_DEFAULTS: dict[str, Any] = {
    "enabled": False,
    "provider": "openai-compatible",
    "endpoint": "",
    "model": "",
    "maxTokens": 4096,
    "temperature": 0.2,
    "timeoutSec": 60,
    "maxIterations": 12,
    "maxHistoryMessages": 20,
    "historyCharBudget": 24000,
    "toolResultCharLimit": 8000,
    "capability": "READ_ONLY",
    "perUserPerMin": 20,
    "perUserDailyTokens": 20000,
    "globalDailyTokens": 200000,
    "retentionDays": 3,
}


class AiSettingsProviderImpl:
    """宿主实现 domain.ports.AiSettingsProvider（支持全局默认 + 个人多模型动态切换）。"""

    def __init__(self) -> None:
        self._cache: AiSettings | None = None
        self._cached_at: float = 0.0

    async def load(self) -> AiSettings:
        owner_id, profile_id = _owner_model_ctx.get()
        base = await self._load_global()
        if not owner_id:
            return base
        return await self.load_for_owner(owner_id, profile_id=profile_id, base=base)

    async def _load_global(self) -> AiSettings:
        if self._cache and time.monotonic() - self._cached_at < 60:
            return self._cache
        raw = await self._load_raw(AI_CONFIG_KEY)
        self._cache = self._to_settings(raw)
        self._cached_at = time.monotonic()
        return self._cache

    async def load_for_owner(
        self,
        owner_id: str,
        *,
        profile_id: str | None = None,
        base: AiSettings | None = None,
    ) -> AiSettings:
        """完全按当前用户的个人模型配置解析有效 AiSettings（不回退系统默认模型）。"""
        global_s = base or await self._load_global()

        def _disabled() -> AiSettings:
            return AiSettings(
                enabled=False,
                provider="openai-compatible",
                endpoint="",
                model="",
                api_key="",
                max_tokens=global_s.max_tokens,
                temperature=global_s.temperature,
                timeout_sec=global_s.timeout_sec,
                max_iterations=global_s.max_iterations,
                max_history_messages=global_s.max_history_messages,
                history_char_budget=global_s.history_char_budget,
                tool_result_char_limit=global_s.tool_result_char_limit,
                capability=global_s.capability,
                per_user_per_min=global_s.per_user_per_min,
                per_user_daily_tokens=global_s.per_user_daily_tokens,
                global_daily_tokens=global_s.global_daily_tokens,
                retention_days=global_s.retention_days,
            )

        user_raw = await self._load_raw(self._user_key(owner_id))
        profiles = list(user_raw.get("profiles") or [])
        chosen: dict[str, Any] | None = None
        if profile_id:
            chosen = next((p for p in profiles if p.get("id") == profile_id), None)
        if chosen is None:
            active_id = user_raw.get("activeProfileId")
            if active_id:
                chosen = next((p for p in profiles if p.get("id") == active_id), None)
        if chosen is None and profiles:
            chosen = profiles[0]
        if chosen is None:
            return _disabled()

        key = self._safe_decrypt(chosen.get("apiKeyEncrypted"))
        if not (chosen.get("endpoint") and chosen.get("model") and key):
            return _disabled()

        return AiSettings(
            enabled=True,
            provider=str(chosen.get("provider") or "openai-compatible"),
            endpoint=str(chosen.get("endpoint") or ""),
            model=str(chosen.get("model") or ""),
            api_key=key,
            max_tokens=int(chosen.get("maxTokens", global_s.max_tokens)),
            temperature=float(chosen.get("temperature", global_s.temperature)),
            timeout_sec=float(chosen.get("timeoutSec", global_s.timeout_sec)),
            max_iterations=global_s.max_iterations,
            max_history_messages=global_s.max_history_messages,
            history_char_budget=global_s.history_char_budget,
            tool_result_char_limit=global_s.tool_result_char_limit,
            capability=global_s.capability,
            per_user_per_min=global_s.per_user_per_min,
            per_user_daily_tokens=global_s.per_user_daily_tokens,
            global_daily_tokens=global_s.global_daily_tokens,
            retention_days=global_s.retention_days,
        )

    # -- 个人多模型配置 CRUD（所有登录用户可用） --------------------------------

    async def list_user_profiles(self, owner_id: str) -> dict[str, Any]:
        """返回用户个人模型列表 + 当前激活 ID（永不返回明文/密文 Key）。"""
        user_raw = await self._load_raw(self._user_key(owner_id))
        profiles = [self._public_profile(p) for p in (user_raw.get("profiles") or [])]
        active_id = str(user_raw.get("activeProfileId") or "")
        if not any(p["id"] == active_id for p in profiles):
            active_id = profiles[0]["id"] if profiles else ""
        return {
            "activeProfileId": active_id,
            "profiles": profiles,
        }

    async def upsert_user_profile(self, owner_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """新增或更新个人模型配置；若为首个配置自动设为激活。"""
        user_raw = await self._load_raw(self._user_key(owner_id))
        profiles: list[dict[str, Any]] = list(user_raw.get("profiles") or [])
        pid = str(payload.get("id") or "").strip() or f"m_{uuid.uuid4().hex[:10]}"
        existing = next((p for p in profiles if p.get("id") == pid), None)

        provider = str(payload.get("provider") or (existing or {}).get("provider") or "openai-compatible").strip()
        endpoint = str(payload.get("endpoint") if payload.get("endpoint") is not None else (existing or {}).get("endpoint") or "").strip()
        model = str(payload.get("model") if payload.get("model") is not None else (existing or {}).get("model") or "").strip()
        name = str(payload.get("name") or "").strip() or model or "自定义模型"

        if not endpoint or not model:
            raise ValueError("请填写完整的 API 端点与模型名称")

        new_key = str(payload.get("apiKey") or "").strip()
        enc_key = (existing or {}).get("apiKeyEncrypted", "")
        fp = (existing or {}).get("apiKeyFingerprint", "")
        if new_key:
            enc_key = self._encrypt(new_key)
            fp = self._fingerprint(new_key)
        if not enc_key:
            raise ValueError("首次添加模型请填写 API Key")

        record = {
            "id": pid,
            "name": name[:60],
            "provider": provider,
            "endpoint": endpoint,
            "model": model,
            "apiKeyEncrypted": enc_key,
            "apiKeyFingerprint": fp,
            "maxTokens": int(payload.get("maxTokens") or (existing or {}).get("maxTokens") or 4096),
            "temperature": float(payload.get("temperature") if payload.get("temperature") is not None else (existing or {}).get("temperature", 0.2)),
            "timeoutSec": int(payload.get("timeoutSec") or (existing or {}).get("timeoutSec") or 60),
        }

        if existing is not None:
            profiles = [record if p.get("id") == pid else p for p in profiles]
        else:
            if len(profiles) >= 20:
                raise ValueError("个人最多保存 20 个模型配置")
            profiles.append(record)

        user_raw["profiles"] = profiles
        if payload.get("setActive") or not user_raw.get("activeProfileId"):
            user_raw["activeProfileId"] = pid

        await self._save_raw(self._user_key(owner_id), user_raw)
        return await self.list_user_profiles(owner_id)

    async def delete_user_profile(self, owner_id: str, profile_id: str) -> dict[str, Any]:
        user_raw = await self._load_raw(self._user_key(owner_id))
        profiles = [p for p in (user_raw.get("profiles") or []) if p.get("id") != profile_id]
        user_raw["profiles"] = profiles
        if user_raw.get("activeProfileId") == profile_id:
            user_raw["activeProfileId"] = profiles[0]["id"] if profiles else ""
        await self._save_raw(self._user_key(owner_id), user_raw)
        return await self.list_user_profiles(owner_id)

    async def set_active_user_profile(self, owner_id: str, profile_id: str) -> dict[str, Any]:
        user_raw = await self._load_raw(self._user_key(owner_id))
        profiles = list(user_raw.get("profiles") or [])
        if not any(p.get("id") == profile_id for p in profiles):
            raise ValueError("指定的模型配置不存在")
        user_raw["activeProfileId"] = profile_id
        await self._save_raw(self._user_key(owner_id), user_raw)
        return await self.list_user_profiles(owner_id)

    async def resolve_key_for_test(self, owner_id: str, profile_id: str | None) -> str:
        """测试连通性时若前端未重新输入 API Key，则按个人配置回填已存密钥。"""
        if profile_id:
            user_raw = await self._load_raw(self._user_key(owner_id))
            found = next((p for p in (user_raw.get("profiles") or []) if p.get("id") == profile_id), None)
            if found:
                return self._safe_decrypt(found.get("apiKeyEncrypted"))
        return ""

    # -- 全局管理员配置（仅 admin 可写） ----------------------------------------

    async def load_for_admin(self) -> dict[str, Any]:
        """管理端读取：永不返回 key 明文/密文，只给指纹与 is-set 标记。"""
        raw = await self._load_raw(AI_CONFIG_KEY)
        out = {k: raw.get(k, _DEFAULTS.get(k)) for k in _DEFAULTS}
        out["apiKeySet"] = bool(raw.get("apiKeyEncrypted"))
        out["apiKeyFingerprint"] = raw.get("apiKeyFingerprint", "")
        out.pop("apiKeyEncrypted", None)
        return out

    async def update_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        """管理端写入：apiKey 为空字符串 = 不修改；校验失败抛 ValueError。"""
        raw = await self._load_raw(AI_CONFIG_KEY)
        allowed = set(_DEFAULTS)
        for k, v in (payload or {}).items():
            if k in allowed and v is not None:
                raw[k] = v
        new_key = (payload or {}).get("apiKey")
        if new_key is not None and str(new_key).strip():
            raw["apiKeyEncrypted"] = self._encrypt(str(new_key).strip())
            raw["apiKeyFingerprint"] = self._fingerprint(str(new_key).strip())
        if raw.get("enabled"):
            if not (raw.get("endpoint") and raw.get("model") and raw.get("apiKeyEncrypted")):
                raise ValueError("启用 AI 需要填写端点、模型与 API Key")
            if not app_settings.ai_secret_key:
                raise ValueError("服务端未配置 AI_SECRET_KEY 主密钥，无法启用 AI 功能")
        await self._save_raw(AI_CONFIG_KEY, raw)
        self._cache = None
        return await self.load_for_admin()

    # -- 内部 -----------------------------------------------------------------

    @staticmethod
    def _user_key(owner_id: str) -> str:
        return f"{AI_USER_CONFIG_PREFIX}{owner_id}"

    @staticmethod
    def _public_profile(p: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": p.get("id", ""),
            "name": p.get("name", ""),
            "provider": p.get("provider", "openai-compatible"),
            "endpoint": p.get("endpoint", ""),
            "model": p.get("model", ""),
            "apiKeySet": bool(p.get("apiKeyEncrypted")),
            "apiKeyFingerprint": p.get("apiKeyFingerprint", ""),
            "maxTokens": int(p.get("maxTokens", 4096)),
            "temperature": float(p.get("temperature", 0.2)),
            "timeoutSec": int(p.get("timeoutSec", 60)),
        }

    @staticmethod
    async def _load_raw(key: str) -> dict[str, Any]:
        async with AsyncSessionLocal() as session:
            row = (await session.execute(select(AppConfigModel).where(AppConfigModel.key == key))).scalar_one_or_none()
            return dict(row.value_json or {}) if row else {}

    @staticmethod
    async def _save_raw(key: str, raw: dict[str, Any]) -> None:
        async with AsyncSessionLocal() as session:
            row = (await session.execute(select(AppConfigModel).where(AppConfigModel.key == key))).scalar_one_or_none()
            if row is None:
                session.add(AppConfigModel(key=key, value_json=raw))
            else:
                row.value_json = raw
            await session.commit()

    def _safe_decrypt(self, enc: Any) -> str:
        if not enc:
            return ""
        try:
            return self._decrypt(str(enc))
        except InvalidToken:
            return ""

    def _to_settings(self, raw: dict[str, Any]) -> AiSettings:
        key = self._safe_decrypt(raw.get("apiKeyEncrypted"))
        s = AiSettings(
            enabled=bool(raw.get("enabled", False)),
            provider=str(raw.get("provider", "openai-compatible")),
            endpoint=str(raw.get("endpoint", "")),
            model=str(raw.get("model", "")),
            api_key=key,
            max_tokens=int(raw.get("maxTokens", 4096)),
            temperature=float(raw.get("temperature", 0.2)),
            timeout_sec=float(raw.get("timeoutSec", 60)),
            max_iterations=int(raw.get("maxIterations", 12)),
            max_history_messages=int(raw.get("maxHistoryMessages", 20)),
            history_char_budget=int(raw.get("historyCharBudget", 24000)),
            tool_result_char_limit=int(raw.get("toolResultCharLimit", 8000)),
            capability=str(raw.get("capability", "READ_ONLY")),
            per_user_per_min=int(raw.get("perUserPerMin", 20)),
            per_user_daily_tokens=int(raw.get("perUserDailyTokens", 20000)),
            global_daily_tokens=int(raw.get("globalDailyTokens", 200000)),
            retention_days=int(raw.get("retentionDays", 3)),
        )
        if not (s.enabled and s.endpoint and s.model and s.api_key):
            s.enabled = False
        return s

    @staticmethod
    def _fernet() -> Fernet | None:
        if not app_settings.ai_secret_key:
            return None
        return Fernet(app_settings.ai_secret_key.encode())

    def _encrypt(self, plain: str) -> str:
        f = self._fernet()
        if f is None:
            raise ValueError("服务端未配置 AI_SECRET_KEY，无法保存 API Key")
        return f.encrypt(plain.encode()).decode()

    def _decrypt(self, token: str) -> str:
        f = self._fernet()
        if f is None:
            return ""
        return f.decrypt(token.encode()).decode()

    @staticmethod
    def _fingerprint(plain: str) -> str:
        return hashlib.sha256(plain.encode()).hexdigest()[:8]
