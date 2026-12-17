from __future__ import annotations

import asyncio
import json
import os
import time
from typing import Any

from app.config import settings
from app.infrastructure.db import AsyncSessionLocal, is_sqlite_engine
from app.infrastructure.orm.models import KvStoreModel
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

import logging

logger = logging.getLogger("tickpatch.redis")

AUTH_TOKEN_TTL_SECONDS = 30 * 24 * 3600  # 30 天有效期 (2592000s)

# 进程内兜底缓存（表未初始化或外部 Redis 不可达时保证不阻塞登录）
_MEM_FALLBACK: dict[str, tuple[str, float]] = {}

# 热读取短时缓存（30s TTL），热请求 0 次磁盘/网络 IO
_HOT_READ_TTL_SECONDS = 30.0
_HOT_READ_CACHE: dict[str, tuple[dict[str, Any], float]] = {}

# 空闲 TCP 连接最大存活时长（避免复用隔夜已被服务端/防火墙断开的半开连接）
_IDLE_CONN_MAX_AGE_SEC = 180.0


def _use_external_redis() -> bool:
    return (settings.cache_backend or "redis").strip().lower() == "redis"


def _redis_config() -> tuple[str, int, str, float, int, int, float]:
    host = (os.getenv("REDIS_HOST") or settings.redis_host or "").strip()
    port = int(os.getenv("REDIS_PORT") or settings.redis_port or 6380)
    password = (os.getenv("REDIS_PASSWORD") or settings.redis_password or "").strip()
    timeout_sec = max(float(os.getenv("REDIS_TIMEOUT_MS") or settings.redis_timeout_ms or 3000) / 1000.0, 0.5)
    max_active = max(int(os.getenv("REDIS_POOL_MAX_ACTIVE") or settings.redis_pool_max_active or 50), 1)
    max_idle = max(int(os.getenv("REDIS_POOL_MAX_IDLE") or settings.redis_pool_max_idle or 50), 1)
    max_wait_sec = max(float(os.getenv("REDIS_POOL_MAX_WAIT_MS") or settings.redis_pool_max_wait_ms or 2000) / 1000.0, 0.1)
    return host, port, password, timeout_sec, max_active, max_idle, max_wait_sec


class _AsyncRedisPool:
    """轻量级异步 RESP 连接池（支持 max-active / max-idle / max-wait / timeout）。"""

    def __init__(self) -> None:
        self._idle: asyncio.LifoQueue[tuple[asyncio.StreamReader, asyncio.StreamWriter, float]] | None = None
        self._sem: asyncio.Semaphore | None = None
        self._loop_id: int | None = None
        self._sig: tuple[str, int, str, int, int] | None = None

    def _ensure_loop_state(self, host: str, port: int, password: str, max_active: int, max_idle: int) -> None:
        loop_id = id(asyncio.get_running_loop())
        sig = (host, port, password, max_active, max_idle)
        if self._loop_id != loop_id or self._sig != sig or self._idle is None or self._sem is None:
            self._idle = asyncio.LifoQueue(maxsize=max_idle)
            self._sem = asyncio.Semaphore(max_active)
            self._loop_id = loop_id
            self._sig = sig

    @staticmethod
    def _close_pair(writer: asyncio.StreamWriter | None) -> None:
        if writer is not None:
            try:
                writer.close()
            except Exception:
                pass

    async def acquire(
        self, host: str, port: int, password: str, timeout_sec: float, max_active: int, max_idle: int, max_wait_sec: float
    ) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        self._ensure_loop_state(host, port, password, max_active, max_idle)
        assert self._sem is not None and self._idle is not None
        await asyncio.wait_for(self._sem.acquire(), timeout=max_wait_sec)
        try:
            now_mono = time.monotonic()
            while not self._idle.empty():
                reader, writer, last_used = self._idle.get_nowait()
                if not writer.is_closing() and (now_mono - last_used) <= _IDLE_CONN_MAX_AGE_SEC:
                    return reader, writer
                self._close_pair(writer)
            reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout_sec)
            if password:
                writer.write(_encode_resp("AUTH", password))
                await asyncio.wait_for(writer.drain(), timeout=timeout_sec)
                await asyncio.wait_for(_read_resp(reader), timeout=timeout_sec)
            return reader, writer
        except Exception:
            self._sem.release()
            raise

    def release(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, *, broken: bool = False) -> None:
        try:
            if broken or writer.is_closing() or self._idle is None:
                self._close_pair(writer)
                return
            try:
                self._idle.put_nowait((reader, writer, time.monotonic()))
            except asyncio.QueueFull:
                self._close_pair(writer)
        finally:
            if self._sem is not None:
                self._sem.release()


_REDIS_POOL = _AsyncRedisPool()


def _encode_resp(*args: str) -> bytes:
    parts = [f"*{len(args)}\r\n".encode("utf-8")]
    for arg in args:
        b = arg.encode("utf-8")
        parts.append(f"${len(b)}\r\n".encode("utf-8"))
        parts.append(b)
        parts.append(b"\r\n")
    return b"".join(parts)


async def _read_resp(reader: asyncio.StreamReader) -> Any:
    line = await reader.readline()
    if not line:
        raise ConnectionError("Redis closed connection")
    prefix = line[:1]
    body = line[1:].rstrip(b"\r\n")
    if prefix == b"+":
        return body.decode("utf-8", errors="replace")
    if prefix == b"-":
        raise RuntimeError(f"Redis error: {body.decode('utf-8', errors='replace')}")
    if prefix == b":":
        return int(body)
    if prefix == b"$":
        length = int(body)
        if length == -1:
            return None
        data = await reader.readexactly(length + 2)
        return data[:-2].decode("utf-8", errors="replace")
    if prefix == b"*":
        count = int(body)
        if count == -1:
            return None
        return [await _read_resp(reader) for _ in range(count)]
    raise RuntimeError(f"Unexpected RESP prefix: {prefix!r}")


async def _exec_redis_cmd(*args: str) -> tuple[bool, Any]:
    host, port, password, timeout_sec, max_active, max_idle, max_wait_sec = _redis_config()
    if not host:
        return False, None
    last_exc: Exception | None = None
    for attempt in range(2):
        reader: asyncio.StreamReader | None = None
        writer: asyncio.StreamWriter | None = None
        broken = False
        try:
            reader, writer = await _REDIS_POOL.acquire(host, port, password, timeout_sec, max_active, max_idle, max_wait_sec)
            writer.write(_encode_resp(*args))
            await asyncio.wait_for(writer.drain(), timeout=timeout_sec)
            result = await asyncio.wait_for(_read_resp(reader), timeout=timeout_sec)
            return True, result
        except Exception as exc:
            broken = True
            last_exc = exc
            if attempt == 0 and isinstance(exc, (ConnectionError, OSError, asyncio.IncompleteReadError, asyncio.TimeoutError)):
                continue
            break
        finally:
            if reader is not None and writer is not None:
                _REDIS_POOL.release(reader, writer, broken=broken)
    logger.warning("Redis command %s failed (%s:%s): %s; falling back to embedded KV", args[0], host, port, last_exc)
    return False, None


async def _kv_db_set(key: str, raw: str, expires_at: float) -> None:
    try:
        insert_fn = sqlite_insert if is_sqlite_engine() else pg_insert
        stmt = (
            insert_fn(KvStoreModel)
            .values(key=key, value=raw, expires_at=expires_at)
            .on_conflict_do_update(
                index_elements=[KvStoreModel.key],
                set_={"value": raw, "expires_at": expires_at},
            )
        )
        async with AsyncSessionLocal() as session:
            await session.execute(stmt)
            await session.commit()
    except Exception as exc:
        logger.warning("Embedded KV set failed for key=%s: %s", key, exc)


async def _kv_db_get(key: str, now: float) -> tuple[dict[str, Any], float] | None:
    try:
        from sqlalchemy import select

        async with AsyncSessionLocal() as session:
            row = await session.scalar(select(KvStoreModel).where(KvStoreModel.key == key))
            if not row:
                return None
            if row.expires_at <= now:
                await session.execute(delete(KvStoreModel).where(KvStoreModel.id == row.id))
                await session.commit()
                return None
            data = json.loads(row.value)
            if isinstance(data, dict):
                return data, float(row.expires_at)
            return None
    except Exception as exc:
        logger.warning("Embedded KV get failed for key=%s: %s", key, exc)
        return None


async def _kv_db_delete(key: str) -> None:
    try:
        async with AsyncSessionLocal() as session:
            await session.execute(delete(KvStoreModel).where(KvStoreModel.key == key))
            await session.commit()
    except Exception as exc:
        logger.warning("Embedded KV delete failed for key=%s: %s", key, exc)


async def cleanup_expired_kv_entries() -> int:
    """清理 iot_kv_store 中已过期的缓存键，服务启动和定时后台任务调用。"""
    now = time.time()
    for k, (_, exp) in list(_HOT_READ_CACHE.items()):
        if exp <= now:
            _HOT_READ_CACHE.pop(k, None)
    for k, (_, exp) in list(_MEM_FALLBACK.items()):
        if exp <= now:
            _MEM_FALLBACK.pop(k, None)
    try:
        async with AsyncSessionLocal() as session:
            res = await session.execute(delete(KvStoreModel).where(KvStoreModel.expires_at <= now))
            await session.commit()
            return int(res.rowcount or 0)
    except Exception as exc:
        logger.warning("Embedded KV cleanup failed: %s", exc)
        return 0


def clear_local_kv_caches() -> None:
    """清空进程内热缓存与兜底缓存（用于测试重启后持久化验证）。"""
    _HOT_READ_CACHE.clear()
    _MEM_FALLBACK.clear()


async def redis_set_json(key: str, value: dict[str, Any], ttl_seconds: int = AUTH_TOKEN_TTL_SECONDS) -> None:
    raw = json.dumps(value, ensure_ascii=False)
    now = time.time()
    expires_at = now + ttl_seconds
    _MEM_FALLBACK[key] = (raw, expires_at)
    _HOT_READ_CACHE[key] = (value, now + min(float(ttl_seconds), _HOT_READ_TTL_SECONDS))
    if _use_external_redis():
        await _exec_redis_cmd("SET", key, raw, "EX", str(ttl_seconds))
    # 无论是否启用外部 Redis，均落盘 iot_kv_store 作为持久化兜底（防 Redis 重启/断连丢会话）
    await _kv_db_set(key, raw, expires_at)


async def redis_get_json(key: str) -> dict[str, Any] | None:
    now = time.time()
    hot = _HOT_READ_CACHE.get(key)
    if hot:
        val, exp = hot
        if exp > now:
            return val
        _HOT_READ_CACHE.pop(key, None)

    if _use_external_redis():
        ok, raw = await _exec_redis_cmd("GET", key)
        if ok and raw:
            try:
                data = json.loads(raw)
                if isinstance(data, dict):
                    _HOT_READ_CACHE[key] = (data, now + _HOT_READ_TTL_SECONDS)
                    return data
            except Exception:
                pass

    # 兜底读取持久化 iot_kv_store（Redis 重启/清空/抖动时无缝恢复并回填 Redis）
    kv_hit = await _kv_db_get(key, now)
    if kv_hit is not None:
        data, expires_at = kv_hit
        _HOT_READ_CACHE[key] = (data, now + _HOT_READ_TTL_SECONDS)
        if _use_external_redis():
            remain = max(int(expires_at - now), 1)
            await _exec_redis_cmd("SET", key, json.dumps(data, ensure_ascii=False), "EX", str(remain))
        return data

    entry = _MEM_FALLBACK.get(key)
    if not entry:
        return None
    val, exp = entry
    if exp <= now:
        _MEM_FALLBACK.pop(key, None)
        return None
    try:
        data = json.loads(val)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


async def redis_delete(key: str) -> None:
    _HOT_READ_CACHE.pop(key, None)
    _MEM_FALLBACK.pop(key, None)
    if _use_external_redis():
        await _exec_redis_cmd("DEL", key)
    await _kv_db_delete(key)
