from __future__ import annotations

import hashlib
import hmac
import logging
import mimetypes
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

import httpx
from app.config import ROOT_DIR, settings
from app.domain.common import DomainError

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB
LOCAL_UPLOAD_DIR = ROOT_DIR / "data" / "uploads"

IMAGE_CONTENT_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/gif",
    "image/webp",
    "image/bmp",
    "image/svg+xml",
}


def _safe_filename(name: str) -> str:
    base = Path(name or "file").name
    cleaned = re.sub(r"[^a-zA-Z0-9._\-\u4e00-\u9fa5]+", "_", base).strip("._")
    return (cleaned or "attachment")[:80]


def _is_image_file(content_type: str, filename: str) -> bool:
    ct = (content_type or "").lower().split(";")[0].strip()
    if ct in IMAGE_CONTENT_TYPES or ct.startswith("image/"):
        return True
    guessed, _ = mimetypes.guess_type(filename or "")
    return bool(guessed and guessed.startswith("image/"))


def is_tos_configured() -> bool:
    return bool(
        settings.tos_access_key
        and settings.tos_secret_key
        and settings.tos_bucket
        and settings.tos_endpoint
    )


def _tos_host() -> str:
    endpoint = settings.tos_endpoint.replace("https://", "").replace("http://", "").strip("/")
    bucket = settings.tos_bucket.strip()
    return f"{bucket}.{endpoint}"


def _hmac_sha256(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _sign_tos_v4_put(
    *,
    host: str,
    object_key: str,
    content_type: str,
    payload: bytes,
    region: str,
    access_key: str,
    secret_key: str,
) -> dict[str, str]:
    """火山云 TOS 标准 V4 PUT 签名（TOS4-HMAC-SHA256）。"""
    now = datetime.now(timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(payload).hexdigest()

    canonical_uri = "/" + "/".join(quote(seg, safe="-_.~") for seg in object_key.lstrip("/").split("/"))
    canonical_headers = (
        f"content-type:{content_type}\n"
        f"host:{host}\n"
        f"x-tos-content-sha256:{payload_hash}\n"
        f"x-tos-date:{amz_date}\n"
    )
    signed_headers = "content-type;host;x-tos-content-sha256;x-tos-date"
    canonical_request = "\n".join(
        [
            "PUT",
            canonical_uri,
            "",
            canonical_headers,
            signed_headers,
            payload_hash,
        ]
    )

    credential_scope = f"{date_stamp}/{region}/tos/request"
    string_to_sign = "\n".join(
        [
            "TOS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )

    k_date = _hmac_sha256(secret_key.encode("utf-8"), date_stamp)
    k_region = _hmac_sha256(k_date, region)
    k_service = _hmac_sha256(k_region, "tos")
    k_signing = _hmac_sha256(k_service, "request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    authorization = (
        f"TOS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return {
        "Host": host,
        "Content-Type": content_type,
        "x-tos-date": amz_date,
        "x-tos-content-sha256": payload_hash,
        "Authorization": authorization,
    }


def sign_tos_v4_presigned_get(
    object_key: str,
    *,
    process_style: str = "",
    expires: int | None = None,
) -> str:
    """
    为火山云 TOS 私有桶对象生成带有效期的 V4 预签名 GET URL（默认 3600 秒），
    支持同时签入 x-tos-process 图片缩略图处理参数。
    """
    host = _tos_host()
    region = settings.tos_region or "cn-beijing"
    access_key = settings.tos_access_key
    secret_key = settings.tos_secret_key
    exp_sec = expires if expires is not None else (settings.tos_presigned_url_expire_seconds or 3600)

    now = datetime.now(timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    credential_scope = f"{date_stamp}/{region}/tos/request"

    canonical_uri = "/" + "/".join(quote(seg, safe="-_.~") for seg in object_key.lstrip("/").split("/"))
    query_params: list[tuple[str, str]] = [
        ("X-Tos-Algorithm", "TOS4-HMAC-SHA256"),
        ("X-Tos-Credential", f"{access_key}/{credential_scope}"),
        ("X-Tos-Date", amz_date),
        ("X-Tos-Expires", str(exp_sec)),
        ("X-Tos-SignedHeaders", "host"),
    ]
    if process_style:
        if "=" in process_style:
            pk, pv = process_style.split("=", 1)
            query_params.append((pk.strip(), pv.strip()))
        else:
            query_params.append(("x-tos-process", process_style.strip()))

    query_params.sort(key=lambda kv: (kv[0], kv[1]))
    canonical_query = "&".join(f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}" for k, v in query_params)
    canonical_headers = f"host:{host}\n"
    signed_headers = "host"
    canonical_request = "\n".join(
        [
            "GET",
            canonical_uri,
            canonical_query,
            canonical_headers,
            signed_headers,
            "UNSIGNED-PAYLOAD",
        ]
    )
    string_to_sign = "\n".join(
        [
            "TOS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )

    k_date = _hmac_sha256(secret_key.encode("utf-8"), date_stamp)
    k_region = _hmac_sha256(k_date, region)
    k_service = _hmac_sha256(k_region, "tos")
    k_signing = _hmac_sha256(k_service, "request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    public_base = (settings.tos_public_base_url or f"https://{host}").rstrip("/")
    return f"{public_base}{canonical_uri}?{canonical_query}&X-Tos-Signature={signature}"


def extract_tos_object_key(url: str) -> str | None:
    """从火山云 TOS 远程地址中提取 object key（去掉签名查询参数）。"""
    if not url or not is_tos_configured():
        return None
    parsed = urlparse(url)
    host = _tos_host()
    pub_host = urlparse(settings.tos_public_base_url).netloc if settings.tos_public_base_url else ""
    if parsed.netloc not in {host, pub_host}:
        return None
    key = parsed.path.lstrip("/")
    return key or None


def strip_url_query(url: str) -> str:
    """入库前剥离临时预签名参数，仅保留干净永久的火山云远程地址。"""
    if not url or url.startswith("data:"):
        return url
    if "X-Tos-Signature=" in url or "x-tos-process=" in url:
        return url.split("?", 1)[0]
    return url


def build_tos_thumb_url(url: str, *, is_image: bool = True) -> str:
    """为火山云 TOS 图片拼装服务端实时缩略图 URL（私有桶自动带 3600s 预签名）。"""
    if not url or not is_image or url.startswith("/api/attachments/local/") or url.startswith("data:"):
        return url
    style = (settings.tos_image_thumb_style or "").strip()
    if is_tos_configured() and settings.tos_use_presigned_url:
        obj_key = extract_tos_object_key(url)
        if obj_key:
            return sign_tos_v4_presigned_get(obj_key, process_style=style)
    if not style:
        return url
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}{style}"


def resolve_tos_display_urls(url: str, *, key: str = "", is_image: bool = True) -> tuple[str, str]:
    """
    将数据库中存储的永久火山云远程地址（或仅传入 object key）转换为前端可直接展示的原图 URL 与缩略图 URL。
    若开启预签名（私有桶模式），每次读取动态签发 3600s 预签名 URL，确保图片永不过期且不报 403。
    """
    clean_url = strip_url_query(url)
    if clean_url.startswith("data:") or clean_url.startswith("/api/attachments/local/"):
        return clean_url, clean_url
    if not clean_url and not key:
        return "", ""

    if is_tos_configured() and settings.tos_use_presigned_url:
        obj_key = key or extract_tos_object_key(clean_url)
        if obj_key:
            signed_full = sign_tos_v4_presigned_get(obj_key)
            style = (settings.tos_image_thumb_style or "").strip() if is_image else ""
            signed_thumb = sign_tos_v4_presigned_get(obj_key, process_style=style) if style else signed_full
            return signed_full, signed_thumb

    if not clean_url and key and is_tos_configured():
        host = _tos_host()
        public_base = (settings.tos_public_base_url or f"https://{host}").rstrip("/")
        encoded_path = "/".join(quote(seg, safe="-_.~") for seg in key.lstrip("/").split("/"))
        clean_url = f"{public_base}/{encoded_path}"

    return clean_url, build_tos_thumb_url(clean_url, is_image=is_image)


async def upload_attachment_bytes(
    *,
    filename: str,
    content_type: str,
    data: bytes,
) -> dict[str, Any]:
    """
    上传工单附件至火山云 TOS，返回可直接预览的原图/缩略图 URL（私有桶自动签发 3600s 预签名），
    入库时仅保存干净的永久远程地址与 object key。
    """
    if not data:
        raise DomainError("EMPTY_FILE", "上传文件内容不能为空", status_code=400)
    if len(data) > MAX_UPLOAD_BYTES:
        raise DomainError("FILE_TOO_LARGE", "单个附件不能超过 10MB", status_code=413)

    safe_name = _safe_filename(filename)
    ct = (content_type or "").strip() or mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
    is_img = _is_image_file(ct, safe_name)

    date_dir = datetime.now(timezone.utc).strftime("%Y/%m/%d")
    uid = uuid.uuid4().hex[:12]
    prefix = (settings.tos_key_prefix or "tickpatch/attachments").strip("/")
    object_key = f"{prefix}/{date_dir}/{uid}_{safe_name}"

    if is_tos_configured():
        host = _tos_host()
        encoded_path = "/".join(quote(seg, safe="-_.~") for seg in object_key.split("/"))
        put_url = f"https://{host}/{encoded_path}"

        headers = _sign_tos_v4_put(
            host=host,
            object_key=object_key,
            content_type=ct,
            payload=data,
            region=settings.tos_region or "cn-beijing",
            access_key=settings.tos_access_key,
            secret_key=settings.tos_secret_key,
        )
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.put(put_url, content=data, headers=headers)
            if resp.status_code not in (200, 201, 204):
                logger.error("Volcengine TOS upload failed: status=%s body=%s", resp.status_code, resp.text[:300])
                raise DomainError(
                    "TOS_UPLOAD_FAILED",
                    f"火山云 TOS 上传失败（HTTP {resp.status_code}）",
                    status_code=502,
                )
        except DomainError:
            raise
        except Exception as exc:
            logger.exception("Volcengine TOS upload error")
            raise DomainError("TOS_UPLOAD_ERROR", f"火山云 TOS 网络异常：{exc}", status_code=502) from exc

        public_base = (settings.tos_public_base_url or f"https://{host}").rstrip("/")
        canonical_url = f"{public_base}/{encoded_path}"
        display_url, thumb_url = resolve_tos_display_urls(canonical_url, key=object_key, is_image=is_img)
        return {
            "name": filename or safe_name,
            "url": display_url,
            "canonicalUrl": canonical_url,
            "thumbUrl": thumb_url,
            "size": len(data),
            "contentType": ct,
            "storage": "volcengine_tos",
            "key": object_key,
        }

    # 安全降级：未配置火山云凭据时存本地 uploads 目录并返回相对 HTTP URL
    rel_path = f"{date_dir}/{uid}_{safe_name}"
    target_path = LOCAL_UPLOAD_DIR / rel_path
    target_path.parent.mkdir(parents=True, exist_ok=True)
    target_path.write_bytes(data)
    logger.warning("TOS 未配置，附件已降级保存至本地：%s", rel_path)

    remote_url = f"/api/attachments/local/{quote(rel_path, safe='/')}"
    return {
        "name": filename or safe_name,
        "url": remote_url,
        "thumbUrl": remote_url,
        "size": len(data),
        "contentType": ct,
        "storage": "local_fallback",
        "key": rel_path,
    }
