from __future__ import annotations

import json
import logging
import uuid

import httpx
from app.config import settings

logger = logging.getLogger("tickpatch.hermes_pusher")


class HermesPusher:
    """Outbound client for Hermes WeCom task notification cards (/v1/notify)."""

    @staticmethod
    async def send_notification(
        *,
        to: str,
        title: str,
        desc: str,
        project: str,
        assignee: str,
        due: str,
        url: str,
        button_text: str = "查看详情",
        idempotency_key: str = "",
    ) -> tuple[int, str, str]:
        """Returns (status_code, external_request_id, error_msg)."""
        if not settings.hermes_api_url:
            req_id = f"mock-hermes-{uuid.uuid4().hex[:8]}"
            logger.info("HERMES_API_URL not configured; simulated delivery %s to %s", req_id, to)
            return 200, req_id, ""

        payload = {
            "to": to,
            "kind": "card",
            "template": "task",
            "data": {
                "title": title,
                "desc": desc,
                "project": project,
                "assignee": assignee,
                "due": due,
                "url": url,
                "button_text": button_text,
            },
        }
        headers = {
            "Authorization": f"Bearer {settings.hermes_api_token}",
            "X-Client-Id": settings.hermes_client_id or "jxproject",
            "Content-Type": "application/json",
        }
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key

        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.post(
                    f"{settings.hermes_api_url.rstrip('/')}/v1/notify",
                    headers=headers,
                    json=payload,
                )
                raw_text = (resp.text or "").strip()
                try:
                    data = resp.json() if raw_text else {}
                except Exception:
                    data = {}
                if not isinstance(data, dict):
                    data = {}
                req_id = str(data.get("request_id") or data.get("message_id") or data.get("id") or "")
                err_val = data.get("message") or data.get("detail") or data.get("error") or data.get("reason")
                if isinstance(err_val, (dict, list)):
                    err_msg = json.dumps(err_val, ensure_ascii=False)
                else:
                    err_msg = str(err_val or "")
                if resp.status_code >= 400:
                    if not err_msg:
                        err_msg = raw_text[:500] or f"HTTP {resp.status_code}"
                    logger.warning(
                        "Hermes notify failed (%s) to=%s payload=%s resp=%s",
                        resp.status_code,
                        to,
                        json.dumps(payload, ensure_ascii=False),
                        raw_text[:500],
                    )
                return resp.status_code, req_id, err_msg
        except Exception as exc:
            logger.warning("Hermes notify exception to=%s: %s", to, exc)
            return 503, "", str(exc)
