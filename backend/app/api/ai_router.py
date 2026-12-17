"""AI 助手 HTTP/SSE 路由（协议层：鉴权提取、个人多模型配置、文件上传、记忆、反馈、TurnEvent→SSE 映射）。"""
from __future__ import annotations

import io
import json
import time
from typing import Any

from app.api.deps import extract_bearer_token, get_actor
from app.application.ai_integration import (
    ensure_runtime,
    get_ai_service,
    get_settings_provider,
    reset_ai_runtime,
)
from app.domain.common import DomainError
from app.infrastructure.ai.orm_models import AiMessageFeedbackModel, AiUserMemoryModel
from app.infrastructure.ai.settings_provider import (
    reset_owner_model_context,
    set_owner_model_context,
)
from app.infrastructure.db import AsyncSessionLocal
from fastapi import APIRouter, Depends, File, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sse_starlette.sse import EventSourceResponse

router = APIRouter(prefix="/api/ai", tags=["ai"])

MAX_UPLOAD_BYTES = 5 * 1024 * 1024  # 5MB
MAX_EXTRACTED_CHARS = 12000


def _require_admin(user) -> None:
    if not getattr(user, "is_super_admin", False):
        raise DomainError("FORBIDDEN", "仅超级管理员可修改全局系统配置", status_code=403)


class AttachmentPayload(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    content: str = Field(default="", max_length=16000)


class ChatRequest(BaseModel):
    conversationId: str | None = None
    content: str = Field(min_length=1, max_length=4000)
    context: dict[str, Any] = Field(default_factory=dict)
    modelProfileId: str | None = None
    webSearch: bool = False
    attachments: list[AttachmentPayload] = Field(default_factory=list)


class ConfirmRequest(BaseModel):
    toolCallId: str
    approve: bool
    modelProfileId: str | None = None


class SettingsUpdate(BaseModel):
    enabled: bool | None = None
    provider: str | None = None
    endpoint: str | None = None
    model: str | None = None
    apiKey: str | None = None
    maxTokens: int | None = None
    temperature: float | None = None
    timeoutSec: int | None = None
    capability: str | None = None
    perUserPerMin: int | None = None
    perUserDailyTokens: int | None = None
    globalDailyTokens: int | None = None
    retentionDays: int | None = None


class UserModelUpsertRequest(BaseModel):
    id: str | None = None
    name: str | None = None
    provider: str = "openai-compatible"
    endpoint: str
    model: str
    apiKey: str | None = None
    maxTokens: int = 4096
    temperature: float = 0.2
    timeoutSec: int = 60
    setActive: bool = True


class ActiveModelRequest(BaseModel):
    profileId: str


class SettingsTestRequest(BaseModel):
    profileId: str | None = None
    provider: str | None = None
    endpoint: str | None = None
    model: str | None = None
    apiKey: str | None = None
    timeoutSec: int | None = None


class MemoryCreateRequest(BaseModel):
    content: str = Field(min_length=1, max_length=500)
    category: str = Field(default="preference", max_length=32)


class FeedbackRequest(BaseModel):
    rating: str | None = None  # "up" | "down" | None(取消)
    comment: str = Field(default="", max_length=500)


async def _load_user_memories(owner_id: str) -> list[dict[str, Any]]:
    try:
        uid = int(owner_id)
    except ValueError:
        return []
    async with AsyncSessionLocal() as session:
        rows = (
            await session.execute(
                select(AiUserMemoryModel)
                .where(AiUserMemoryModel.owner_id == uid)
                .order_by(AiUserMemoryModel.updated_at.desc(), AiUserMemoryModel.id.desc())
                .limit(20)
            )
        ).scalars().all()
        return [
            {
                "id": r.id,
                "category": r.category,
                "content": r.content,
                "createdAt": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ]


def _compose_content_with_attachments(content: str, attachments: list[AttachmentPayload]) -> str:
    if not attachments:
        return content
    parts = [content.strip()]
    for att in attachments[:5]:
        snippet = (att.content or "").strip()[:MAX_EXTRACTED_CHARS]
        if not snippet:
            continue
        parts.append(f"\n\n---\n【附件：{att.filename}】\n```\n{snippet}\n```")
    return "".join(parts)[:23500]


@router.post("/chat")
async def chat(body: ChatRequest, request: Request, user=Depends(get_actor)):
    await ensure_runtime()
    owner_id = str(user.employee_id)
    tok = set_owner_model_context(owner_id, body.modelProfileId)
    try:
        effective = await get_settings_provider().load()
    finally:
        reset_owner_model_context(tok)

    if not effective.enabled:
        return JSONResponse(
            {"error": {"code": "AI_NOT_ENABLED", "message": "尚未配置可用模型，请点击右上角「AI 配置」添加个人 API Key", "suggestion": ""}},
            status_code=503,
        )

    service = get_ai_service()
    auth_token = extract_bearer_token(request.headers.get("authorization")) or ""
    memories = await _load_user_memories(owner_id)
    enriched_context = dict(body.context or {})
    if memories:
        enriched_context["userMemories"] = memories
    if body.webSearch:
        enriched_context["webSearch"] = True
    full_content = _compose_content_with_attachments(body.content, body.attachments)

    async def event_gen():
        ctx_tok = set_owner_model_context(owner_id, body.modelProfileId)
        try:
            async for ev in service.send(owner_id, body.conversationId, full_content, enriched_context, auth_token=auth_token):
                yield {"event": ev.name.value, "data": json.dumps(ev.payload, ensure_ascii=False, separators=(",", ":"))}
        except Exception as exc:
            yield {"event": "error", "data": json.dumps({"code": "AI_INTERNAL_ERROR", "message": str(exc), "suggestion": "请稍后重试"}, ensure_ascii=False)}
        finally:
            reset_owner_model_context(ctx_tok)

    return EventSourceResponse(event_gen(), ping=15)


@router.post("/conversations/{conversation_id}/confirm")
async def confirm(conversation_id: str, body: ConfirmRequest, request: Request, user=Depends(get_actor)):
    await ensure_runtime()
    service = get_ai_service()
    owner_id = str(user.employee_id)
    auth_token = extract_bearer_token(request.headers.get("authorization")) or ""

    async def event_gen():
        ctx_tok = set_owner_model_context(owner_id, body.modelProfileId)
        try:
            async for ev in service.confirm(owner_id, conversation_id, body.toolCallId, body.approve, auth_token=auth_token):
                yield {"event": ev.name.value, "data": json.dumps(ev.payload, ensure_ascii=False, separators=(",", ":"))}
        except Exception as exc:
            yield {"event": "error", "data": json.dumps({"code": "AI_INTERNAL_ERROR", "message": str(exc), "suggestion": "请稍后重试"}, ensure_ascii=False)}
        finally:
            reset_owner_model_context(ctx_tok)

    return EventSourceResponse(event_gen(), ping=15)


@router.get("/conversations")
async def list_conversations(user=Depends(get_actor), keyword: str = "", page: int = 1, size: int = 20):
    await ensure_runtime()
    items, total = await get_ai_service().list_conversations(str(user.employee_id), keyword=keyword, page=page, size=min(size, 50))
    return {"items": items, "total": total}


@router.get("/conversations/{conversation_id}/messages")
async def get_messages(conversation_id: str, user=Depends(get_actor), limit: int = 100):
    await ensure_runtime()
    owner_id = str(user.employee_id)
    items = await get_ai_service().get_messages(owner_id, conversation_id, limit=min(limit, 100))
    msg_ids = [m["id"] for m in items if m.get("id")]
    if msg_ids:
        async with AsyncSessionLocal() as session:
            fb_rows = (
                await session.execute(
                    select(AiMessageFeedbackModel).where(
                        AiMessageFeedbackModel.owner_id == int(owner_id),
                        AiMessageFeedbackModel.message_id.in_(msg_ids),
                    )
                )
            ).scalars().all()
            fb_map = {r.message_id: r.rating for r in fb_rows}
        for m in items:
            m["feedback"] = fb_map.get(m["id"])
    return {"items": items}


@router.patch("/conversations/{conversation_id}")
async def update_conversation(conversation_id: str, body: dict, user=Depends(get_actor)):
    await ensure_runtime()
    service = get_ai_service()
    if "title" in body:
        ok = await service.rename(str(user.employee_id), conversation_id, str(body["title"]))
    elif "pinned" in body:
        ok = await service.set_pinned(str(user.employee_id), conversation_id, bool(body["pinned"]))
    else:
        return JSONResponse({"error": {"code": "BAD_REQUEST", "message": "缺少 title 或 pinned"}}, status_code=400)
    return {"ok": ok}


@router.delete("/conversations/{conversation_id}")
async def delete_conversation(conversation_id: str, user=Depends(get_actor)):
    await ensure_runtime()
    ok = await get_ai_service().delete(str(user.employee_id), conversation_id)
    return {"ok": ok}


@router.get("/status")
async def status(user=Depends(get_actor)):
    await ensure_runtime()
    owner_id = str(user.employee_id)
    tok = set_owner_model_context(owner_id, None)
    try:
        st = await get_ai_service().status(owner_id)
    finally:
        reset_owner_model_context(tok)
    user_models = await get_settings_provider().list_user_profiles(owner_id)
    st["activeProfileId"] = user_models["activeProfileId"]
    st["profiles"] = user_models["profiles"]
    return st


# -- 个人多模型配置（所有登录成员可用） --------------------------------------


@router.get("/user-models")
async def list_user_models(user=Depends(get_actor)):
    return await get_settings_provider().list_user_profiles(str(user.employee_id))


@router.post("/user-models")
async def upsert_user_model(body: UserModelUpsertRequest, user=Depends(get_actor)):
    try:
        return await get_settings_provider().upsert_user_profile(str(user.employee_id), body.model_dump())
    except ValueError as exc:
        return JSONResponse({"error": {"code": "AI_CONFIG_INVALID", "message": str(exc)}}, status_code=400)


@router.put("/user-models/active")
async def set_active_user_model(body: ActiveModelRequest, user=Depends(get_actor)):
    try:
        return await get_settings_provider().set_active_user_profile(str(user.employee_id), body.profileId)
    except ValueError as exc:
        return JSONResponse({"error": {"code": "AI_CONFIG_INVALID", "message": str(exc)}}, status_code=400)


@router.delete("/user-models/{profile_id}")
async def delete_user_model(profile_id: str, user=Depends(get_actor)):
    return await get_settings_provider().delete_user_profile(str(user.employee_id), profile_id)


# -- 文件上传解析（P0 文件上传问答） -----------------------------------------


@router.post("/upload")
async def upload_file(file: UploadFile = File(...), user=Depends(get_actor)):
    filename = (file.filename or "untitled.txt").strip()[:255]
    raw = await file.read()
    if len(raw) > MAX_UPLOAD_BYTES:
        return JSONResponse({"error": {"code": "FILE_TOO_LARGE", "message": "单个文件不能超过 5MB"}}, status_code=400)

    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    text = ""
    if ext == "pdf":
        try:
            from pypdf import PdfReader  # type: ignore[import-not-found]

            reader = PdfReader(io.BytesIO(raw))
            text = "\n".join((page.extract_text() or "") for page in reader.pages)
        except Exception:
            return JSONResponse(
                {"error": {"code": "PDF_UNSUPPORTED", "message": "当前环境未安装 PDF 解析依赖，请上传 TXT / MD / CSV / JSON / 代码等文本文件"}},
                status_code=400,
            )
    else:
        for enc in ("utf-8", "utf-8-sig", "gb18030", "latin-1"):
            try:
                text = raw.decode(enc)
                break
            except UnicodeDecodeError:
                continue

    text = text.replace("\x00", "").strip()
    if not text:
        return JSONResponse({"error": {"code": "FILE_EMPTY", "message": "未能从文件中提取到文本内容"}}, status_code=400)

    truncated = len(text) > MAX_EXTRACTED_CHARS
    extracted = text[:MAX_EXTRACTED_CHARS]
    return {
        "filename": filename,
        "size": len(raw),
        "charCount": len(extracted),
        "truncated": truncated,
        "content": extracted,
    }


# -- 长期跨会话记忆 CRUD（P1 User Memory） ----------------------------------


@router.get("/memories")
async def list_memories(user=Depends(get_actor)):
    items = await _load_user_memories(str(user.employee_id))
    return {"items": items}


@router.post("/memories")
async def create_memory(body: MemoryCreateRequest, user=Depends(get_actor)):
    async with AsyncSessionLocal() as session:
        row = AiUserMemoryModel(
            owner_id=int(user.employee_id),
            category=body.category.strip() or "preference",
            content=body.content.strip(),
        )
        session.add(row)
        await session.commit()
        await session.refresh(row)
        return {
            "id": row.id,
            "category": row.category,
            "content": row.content,
            "createdAt": row.created_at.isoformat() if row.created_at else None,
        }


@router.delete("/memories/{memory_id}")
async def delete_memory(memory_id: int, user=Depends(get_actor)):
    async with AsyncSessionLocal() as session:
        await session.execute(
            delete(AiUserMemoryModel).where(
                AiUserMemoryModel.id == memory_id,
                AiUserMemoryModel.owner_id == int(user.employee_id),
            )
        )
        await session.commit()
    return {"ok": True}


# -- 点赞 / 点踩反馈（P0 Feedback） -----------------------------------------


@router.post("/messages/{message_id}/feedback")
async def submit_feedback(message_id: str, body: FeedbackRequest, user=Depends(get_actor)):
    owner_id = int(user.employee_id)
    if body.rating not in (None, "up", "down"):
        return JSONResponse({"error": {"code": "BAD_REQUEST", "message": "rating 仅支持 up / down / null"}}, status_code=400)
    async with AsyncSessionLocal() as session:
        existing = (
            await session.execute(
                select(AiMessageFeedbackModel).where(
                    AiMessageFeedbackModel.message_id == message_id,
                    AiMessageFeedbackModel.owner_id == owner_id,
                )
            )
        ).scalar_one_or_none()
        if body.rating is None:
            if existing is not None:
                await session.delete(existing)
        elif existing is None:
            session.add(
                AiMessageFeedbackModel(
                    message_id=message_id,
                    owner_id=owner_id,
                    rating=body.rating,
                    comment=body.comment.strip(),
                )
            )
        else:
            existing.rating = body.rating
            existing.comment = body.comment.strip()
        await session.commit()
    return {"ok": True, "messageId": message_id, "rating": body.rating}


# -- 全局系统配置（仅 admin 可读写） & 连通性测试（全员可用） ----------------


@router.get("/settings")
async def get_settings(user=Depends(get_actor)):
    _require_admin(user)
    return await get_settings_provider().load_for_admin()


@router.put("/settings")
async def put_settings(body: SettingsUpdate, user=Depends(get_actor)):
    _require_admin(user)
    payload = {k: v for k, v in body.model_dump().items() if v is not None}
    try:
        result = await get_settings_provider().update_config(payload)
    except ValueError as exc:
        return JSONResponse({"error": {"code": "AI_CONFIG_INVALID", "message": str(exc)}}, status_code=400)
    await reset_ai_runtime()
    return result


@router.post("/settings/test")
async def test_connection(body: SettingsTestRequest | None = None, user=Depends(get_actor)):
    from dataclasses import replace

    from app.ai.adapters.llm.gateway import MultiProviderGateway
    from app.ai.domain.ports import LLMContentDelta, LLMErrorEvent, LLMFinish

    await ensure_runtime()
    owner_id = str(user.employee_id)
    rt = get_ai_service().rt
    tok = set_owner_model_context(owner_id, body.profileId if body else None)
    try:
        base_settings = await get_settings_provider().load()
    finally:
        reset_owner_model_context(tok)

    test_settings = base_settings
    if body and any(v is not None for v in (body.provider, body.endpoint, body.model, body.apiKey, body.timeoutSec)):
        resolved_key = (
            body.apiKey.strip()
            if body.apiKey and body.apiKey.strip()
            else await get_settings_provider().resolve_key_for_test(owner_id, body.profileId)
        )
        test_settings = replace(
            base_settings,
            enabled=True,
            provider=(body.provider or base_settings.provider).strip(),
            endpoint=(body.endpoint if body.endpoint is not None else base_settings.endpoint).strip(),
            model=(body.model if body.model is not None else base_settings.model).strip(),
            api_key=resolved_key,
            timeout_sec=float(body.timeoutSec or base_settings.timeout_sec),
        )
    if not (test_settings.endpoint and test_settings.model and test_settings.api_key):
        return JSONResponse({"error": {"code": "AI_NOT_ENABLED", "message": "请先填写完整的 API 端点、模型名称与 API Key"}}, status_code=400)

    class _StaticSettingsProvider:
        async def load(self):
            return test_settings

    gateway = MultiProviderGateway(_StaticSettingsProvider())
    started = time.monotonic()
    preset = dict(rt.settings.presets.get("compact", {}))
    preset.setdefault("max_tokens", 32)
    try:
        reply = ""
        async for ev in gateway.stream_chat(
            [{"role": "user", "content": "请只回复两个字：连接成功"}], [], preset=preset
        ):
            if isinstance(ev, LLMErrorEvent):
                return JSONResponse({"error": {"code": ev.code, "message": ev.message}}, status_code=502)
            if isinstance(ev, LLMContentDelta):
                reply += ev.text
            elif isinstance(ev, LLMFinish):
                break
        return {"ok": True, "latencyMs": int((time.monotonic() - started) * 1000), "modelReply": reply[:50]}
    except Exception as exc:
        return JSONResponse({"error": {"code": "AI_PROVIDER_ERROR", "message": str(exc)}}, status_code=502)


@router.post("/knowledge/reindex")
async def reindex(user=Depends(get_actor)):
    _require_admin(user)
    from app.infrastructure.ai.knowledge.indexer import rebuild_knowledge_index

    return await rebuild_knowledge_index(force=True)
