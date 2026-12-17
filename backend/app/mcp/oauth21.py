from __future__ import annotations

import base64
import hashlib
import html
import secrets
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import jwt
from app.application.auth_svc import verify_password
from app.config import settings
from app.domain.common import DomainError, ensure_aware_dt, utc_now
from app.infrastructure.db import get_db
from app.infrastructure.orm.models import EmployeeModel, McpSessionModel, MemberProfileModel
from fastapi import APIRouter, Depends, Form, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

oauth_router = APIRouter()

_FRONTEND_LOGIN_BG = Path(__file__).resolve().parents[3] / "frontend" / "public" / "login-bg.svg"

MCP_ACCESS_TOKEN_TTL_SECONDS = 30 * 24 * 3600  # 30 天有效期 (2592000s)

# Short-lived in-memory auth codes for OAuth 2.1 + PKCE handshake (5 min TTL)
_AUTH_CODES: dict[str, dict[str, Any]] = {}


def _hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def resolve_request_issuer(request: Request) -> str:
    """动态解析当前请求的对外 Origin 作为 OAuth Issuer，避免本机 IP / 域名访问时触发 issuer mismatch。"""
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
    if host:
        return f"{proto}://{host}".rstrip("/")
    return (settings.mcp_issuer or "http://localhost:8000").rstrip("/")


def issue_access_token(
    employee_id: int | str,
    session_id: int | str,
    client_name: str,
    *,
    issuer: str | None = None,
    resource: str | None = None,
    ttl_seconds: int = MCP_ACCESS_TOKEN_TTL_SECONDS,
) -> str:
    now = utc_now()
    iss = (issuer or settings.mcp_issuer or "http://localhost:8000").rstrip("/")
    aud = (resource or f"{iss}/mcp").rstrip("/")
    payload = {
        "sub": str(employee_id),
        "sid": session_id,
        "client": client_name,
        "iss": iss,
        "aud": aud,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=ttl_seconds)).timestamp()),
    }
    return jwt.encode(payload, settings.mcp_jwt_signing_key, algorithm="HS256")


def verify_access_token(token: str, *, expected_issuer: str | None = None) -> dict[str, Any]:
    try:
        claims = jwt.decode(
            token,
            settings.mcp_jwt_signing_key,
            algorithms=["HS256"],
            options={"verify_aud": False, "verify_iss": False},
        )
        aud = str(claims.get("aud") or "").rstrip("/")
        if aud and not (aud.endswith("/mcp") or aud == (expected_issuer or "").rstrip("/")):
            raise DomainError("UNAUTHORIZED", "MCP Access Token 受众不匹配", status_code=401)
        return claims
    except DomainError:
        raise
    except jwt.PyJWTError as exc:
        raise DomainError("UNAUTHORIZED", f"MCP Access Token 无效或已过期: {exc}", status_code=401) from exc


@oauth_router.get("/oauth/login-bg.svg")
async def oauth_login_background():
    if _FRONTEND_LOGIN_BG.is_file():
        return FileResponse(str(_FRONTEND_LOGIN_BG), media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=300"})
    return Response(status_code=404)


def _render_authorize_page(
    *,
    client_id: str,
    redirect_uri: str,
    code_challenge: str,
    code_challenge_method: str,
    client_name: str,
    state: str,
    error_msg: str = "",
    username_val: str = "",
) -> str:
    err_html = (
        f'<div class="err">{html.escape(error_msg)}</div>'
        if error_msg
        else ""
    )
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TickPatch · MCP 登录授权</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      position: relative;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow-x: hidden;
      background: #05091a;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: #0f172a;
    }}
    .bg-img {{
      position: fixed;
      inset: 0;
      background: url('/oauth/login-bg.svg') center / cover no-repeat;
      transform: scale(1.01);
      z-index: 0;
    }}
    .bg-overlay {{
      position: fixed;
      inset: 0;
      background: linear-gradient(90deg, rgba(2, 6, 23, 0.35) 0%, rgba(2, 6, 23, 0.15) 50%, rgba(2, 6, 23, 0.6) 100%);
      pointer-events: none;
      z-index: 1;
    }}
    .orb {{
      position: fixed;
      border-radius: 9999px;
      filter: blur(110px);
      pointer-events: none;
      z-index: 1;
      animation: orbDrift 9s ease-in-out infinite;
    }}
    .orb-1 {{ top: -96px; left: 18%; width: 460px; height: 460px; background: rgba(99, 102, 241, 0.22); }}
    .orb-2 {{ bottom: -10%; left: 28%; width: 520px; height: 360px; background: rgba(251, 191, 36, 0.18); }}
    @keyframes orbDrift {{
      0%, 100% {{ transform: translate3d(0, 0, 0) scale(1); opacity: 0.55; }}
      50% {{ transform: translate3d(24px, -14px, 0) scale(1.08); opacity: 0.85; }}
    }}
    @keyframes textFlow {{
      0% {{ background-position: 0% 50%; }}
      50% {{ background-position: 100% 50%; }}
      100% {{ background-position: 0% 50%; }}
    }}
    @keyframes borderSpin {{
      0% {{ transform: rotate(0deg); }}
      100% {{ transform: rotate(360deg); }}
    }}
    .shell {{
      position: relative;
      z-index: 2;
      width: 100%;
      max-width: 1152px;
      margin: 0 auto;
      padding: 40px 24px;
      display: grid;
      grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
      gap: 48px;
      align-items: center;
    }}
    .hero {{
      color: #ffffff;
      display: flex;
      flex-direction: column;
      gap: 28px;
    }}
    .eyebrow {{
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 6px 14px;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.1);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.16);
      width: fit-content;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.08em;
      color: rgba(254, 243, 199, 0.95);
    }}
    .eyebrow-dot {{
      width: 8px;
      height: 8px;
      border-radius: 9999px;
      background: #fcd34d;
      box-shadow: 0 0 10px rgba(252, 211, 77, 0.9);
    }}
    .hero-title {{
      font-size: clamp(36px, 4.2vw, 56px);
      font-weight: 900;
      letter-spacing: -0.02em;
      line-height: 1.15;
      background: linear-gradient(110deg, #ffffff 0%, #fef3c7 38%, #fde68a 65%, #ffffff 100%);
      background-size: 220% auto;
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
      animation: textFlow 7s ease-in-out infinite;
      filter: drop-shadow(0 6px 28px rgba(245, 158, 11, 0.28));
    }}
    .cloud-pill {{
      position: relative;
      display: inline-flex;
      border-radius: 9999px;
      padding: 1.5px;
      overflow: hidden;
      width: fit-content;
      box-shadow: 0 4px 20px -4px rgba(99, 102, 241, 0.36);
    }}
    .cloud-pill-border {{
      position: absolute;
      inset: -140%;
      background: conic-gradient(from 0deg, #6366f1, #38bdf8, #a855f7, #ec4899, #f59e0b, #38bdf8, #6366f1);
      animation: borderSpin 4.8s linear infinite;
    }}
    .cloud-pill-inner {{
      position: relative;
      z-index: 1;
      display: inline-flex;
      align-items: center;
      gap: 9px;
      padding: 6px 18px 6px 13px;
      border-radius: 9999px;
      background: linear-gradient(125deg, #0b1026 0%, #151c44 48%, #1e1348 100%);
      font-size: 13.5px;
      font-weight: 800;
      letter-spacing: 0.04em;
    }}
    .cloud-pill-text {{
      background: linear-gradient(95deg, #e0e7ff 0%, #7dd3fc 25%, #ffffff 45%, #f9a8d4 65%, #fde68a 85%, #e0e7ff 100%);
      background-size: 240% auto;
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
      animation: textFlow 5.5s ease-in-out infinite;
    }}
    .hero-desc {{
      font-size: 15px;
      color: rgba(226, 232, 240, 0.88);
      max-width: 520px;
      line-height: 1.7;
    }}
    .pillars {{
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      max-width: 540px;
    }}
    .pillar {{
      padding: 12px 14px;
      border-radius: 16px;
      background: rgba(2, 6, 23, 0.36);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.14);
    }}
    .pillar-t {{ font-size: 12px; font-weight: 700; color: rgba(253, 230, 138, 0.95); }}
    .pillar-d {{ font-size: 11px; color: rgba(203, 213, 225, 0.82); margin-top: 3px; }}
    .card-wrap {{ display: flex; justify-content: flex-end; }}
    .card {{
      width: 100%;
      max-width: 440px;
      background: rgba(255, 255, 255, 0.93);
      backdrop-filter: blur(20px);
      border: 1px solid rgba(255, 255, 255, 0.42);
      border-radius: 24px;
      overflow: hidden;
      box-shadow: 0 24px 70px -16px rgba(2, 6, 23, 0.75);
    }}
    .card-head {{
      padding: 26px 28px 20px;
      background: linear-gradient(90deg, rgba(238, 242, 255, 0.85) 0%, rgba(255, 255, 255, 0.95) 55%, rgba(255, 251, 235, 0.55) 100%);
      border-bottom: 1px solid #f1f5f9;
      display: flex;
      align-items: center;
      gap: 12px;
    }}
    .logo {{
      width: 44px;
      height: 44px;
      border-radius: 14px;
      background: linear-gradient(135deg, #6366f1, #8b5cf6, #d946ef);
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 20px -6px rgba(99, 102, 241, 0.5);
      flex-shrink: 0;
    }}
    .card-head h1 {{ font-size: 18px; font-weight: 800; color: #0f172a; }}
    .sub {{ font-size: 12px; color: #64748b; margin-top: 2px; }}
    .card-body {{ padding: 24px 28px 26px; }}
    .scope-box {{
      background: rgba(248, 250, 252, 0.9);
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 12px 14px;
      margin-bottom: 18px;
      font-size: 12.5px;
      color: #475569;
      line-height: 1.6;
    }}
    .scope-box b {{ color: #1e293b; }}
    .badge {{
      display: inline-block;
      background: #fff1f2;
      color: #be123c;
      border: 1px solid #fecdd3;
      border-radius: 999px;
      padding: 2px 9px;
      font-size: 11px;
      font-weight: 700;
      margin-top: 6px;
    }}
    .err {{
      background: #fff1f2;
      border: 1px solid #fecdd3;
      color: #be123c;
      border-radius: 12px;
      padding: 10px 12px;
      font-size: 12.5px;
      margin-bottom: 14px;
    }}
    label {{ display: block; font-size: 12px; font-weight: 600; color: #334155; margin-bottom: 6px; }}
    input[type="text"], input[type="password"] {{
      width: 100%;
      padding: 10px 14px;
      border: 1px solid #e2e8f0;
      background: rgba(248, 250, 252, 0.85);
      border-radius: 12px;
      font-size: 14px;
      margin-bottom: 14px;
      outline: none;
      transition: border-color .15s, box-shadow .15s, background .15s;
    }}
    input:focus {{ background: #fff; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,.14); }}
    button {{
      width: 100%;
      padding: 11px;
      border: 0;
      border-radius: 12px;
      background: linear-gradient(90deg, #4f46e5, #7c3aed, #4f46e5);
      color: #fff;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 10px 24px -8px rgba(79, 70, 229, 0.55);
      transition: filter .15s, transform .1s;
    }}
    button:hover {{ filter: brightness(1.06); }}
    button:active {{ transform: scale(0.99); }}
    .foot {{ margin-top: 14px; font-size: 11.5px; color: #64748b; text-align: center; }}
    @media (max-width: 960px) {{
      .shell {{ grid-template-columns: 1fr; gap: 28px; }}
      .card-wrap {{ justify-content: center; }}
      .pillars {{ display: none; }}
    }}
  </style>
</head>
<body>
  <div class="bg-img" aria-hidden="true"></div>
  <div class="orb orb-1" aria-hidden="true"></div>
  <div class="orb orb-2" aria-hidden="true"></div>
  <div class="bg-overlay" aria-hidden="true"></div>
  <div class="shell">
    <section class="hero">
      <div class="eyebrow">
        <span class="eyebrow-dot"></span>
        <span>CLOUD · TICKPATCH ENTERPRISE</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:18px;">
        <h2 class="hero-title">前路有光，身后有我</h2>
        <div class="cloud-pill">
          <span class="cloud-pill-border" aria-hidden="true"></span>
          <div class="cloud-pill-inner">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="#fcd34d"><path d="M12 1.5l2.2 7.3L21.5 11l-7.3 2.2L12 20.5l-2.2-7.3L2.5 11l7.3-2.2L12 1.5z"/></svg>
            <span class="cloud-pill-text">不是每一个产品都叫极简TickPatch</span>
          </div>
        </div>
        <p class="hero-desc">照亮每一次研发交付的前行之路，做你身后始终可靠、全链路可追溯的团队协同护盾。</p>
      </div>
      <div class="pillars">
        <div class="pillar"><div class="pillar-t">全链路闭环</div><div class="pillar-d">父子拆解 · 流程编排</div></div>
        <div class="pillar"><div class="pillar-t">AI 原生协同</div><div class="pillar-d">Claude Code MCP 直连</div></div>
        <div class="pillar"><div class="pillar-t">实时护航</div><div class="pillar-d">企微极简2号精准触达</div></div>
      </div>
    </section>
    <div class="card-wrap">
      <div class="card">
        <div class="card-head">
          <div class="logo">
            <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
            </svg>
          </div>
          <div>
            <h1>授权 AI 客户端接入 TickPatch</h1>
            <div class="sub">客户端：{html.escape(client_name)} · OAuth 2.1 + PKCE</div>
          </div>
        </div>
        <div class="card-body">
          <div class="scope-box">
            授权后，<b>{html.escape(client_name)}</b> 将以<b>你的员工身份</b>访问你有权限的工单（查询、认领、追加进展、标记已解决、拆解子单）。<br />
            <span class="badge">安全保护：MCP 渠道禁止直接关闭工单</span>
          </div>
          {err_html}
          <form method="post" action="/oauth/authorize" autocomplete="on">
            <input type="hidden" name="client_id" value="{html.escape(client_id)}" />
            <input type="hidden" name="redirect_uri" value="{html.escape(redirect_uri)}" />
            <input type="hidden" name="code_challenge" value="{html.escape(code_challenge)}" />
            <input type="hidden" name="code_challenge_method" value="{html.escape(code_challenge_method)}" />
            <input type="hidden" name="client_name" value="{html.escape(client_name)}" />
            <input type="hidden" name="state" value="{html.escape(state)}" />
            <label for="username">TickPatch 登录账号（用户名 / 工号 / 姓名）</label>
            <input id="username" name="username" type="text" autocomplete="username" required autofocus placeholder="例如：weimingwei" value="{html.escape(username_val)}" />
            <label for="password">登录密码（默认初始密码 123456）</label>
            <input id="password" name="password" type="password" autocomplete="current-password" required placeholder="请输入密码" />
            <button type="submit">登录并同意授权</button>
          </form>
          <div class="foot">授权令牌由本地客户端自动托管并续期，无需手工保存密钥</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>"""


@oauth_router.get("/.well-known/oauth-protected-resource")
@oauth_router.get("/.well-known/oauth-protected-resource/mcp")
async def protected_resource_metadata(request: Request):
    issuer = resolve_request_issuer(request)
    return {
        "resource": f"{issuer}/mcp",
        "authorization_servers": [issuer],
        "scopes_supported": ["tickets:read", "tickets:write"],
        "bearer_methods_supported": ["header"],
    }


@oauth_router.get("/.well-known/oauth-authorization-server")
async def authorization_server_metadata(request: Request):
    issuer = resolve_request_issuer(request)
    return {
        "issuer": issuer,
        "authorization_endpoint": f"{issuer}/oauth/authorize",
        "token_endpoint": f"{issuer}/oauth/token",
        "registration_endpoint": f"{issuer}/oauth/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": ["tickets:read", "tickets:write"],
    }


@oauth_router.post("/oauth/register", status_code=201)
async def dynamic_client_register(payload: dict[str, Any]):
    client_id = f"mcp-{uuid.uuid4().hex[:10]}"
    return {
        "client_id": client_id,
        "client_id_issued_at": int(utc_now().timestamp()),
        "client_name": payload.get("client_name", "claude-code"),
        "redirect_uris": payload.get("redirect_uris", []),
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    }


@oauth_router.get("/oauth/authorize")
async def oauth_authorize_page(
    request: Request,
    client_id: str = Query(...),
    redirect_uri: str = Query(...),
    code_challenge: str = Query(...),
    code_challenge_method: str = Query("S256"),
    client_name: str = Query("claude-code"),
    state: str = Query(""),
    response_type: str = Query("code"),
):
    """浏览器 OAuth 2.1 授权登录页（Claude Code / Codex 首次连接自动拉起）。"""
    page = _render_authorize_page(
        client_id=client_id,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        code_challenge_method=code_challenge_method,
        client_name=client_name,
        state=state,
    )
    return HTMLResponse(content=page, status_code=200)


@oauth_router.post("/oauth/authorize")
async def oauth_authorize_submit(
    request: Request,
    username: str = Form(...),
    password: str = Form(...),
    client_id: str = Form(...),
    redirect_uri: str = Form(...),
    code_challenge: str = Form(...),
    code_challenge_method: str = Form("S256"),
    client_name: str = Form("claude-code"),
    state: str = Form(""),
    db: AsyncSession = Depends(get_db),
):
    uname = (username or "").strip()
    stmt = select(EmployeeModel).where(
        or_(
            func.lower(EmployeeModel.username) == uname.lower(),
            func.lower(EmployeeModel.employee_no) == uname.lower(),
            EmployeeModel.name == uname,
        )
    )
    emp = await db.scalar(stmt)
    if not emp or not verify_password(password or "", getattr(emp, "password_hash", "")):
        return HTMLResponse(
            content=_render_authorize_page(
                client_id=client_id,
                redirect_uri=redirect_uri,
                code_challenge=code_challenge,
                code_challenge_method=code_challenge_method,
                client_name=client_name,
                state=state,
                username_val=uname,
                error_msg="用户名或密码错误，请重试",
            ),
            status_code=401,
        )
    if emp.status != "active":
        return HTMLResponse(
            content=_render_authorize_page(
                client_id=client_id,
                redirect_uri=redirect_uri,
                code_challenge=code_challenge,
                code_challenge_method=code_challenge_method,
                client_name=client_name,
                state=state,
                username_val=uname,
                error_msg="该员工账号已离职，无法授权 MCP 访问",
            ),
            status_code=403,
        )
    prof = await db.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp.id))
    if prof and not prof.mcp_enabled:
        return HTMLResponse(
            content=_render_authorize_page(
                client_id=client_id,
                redirect_uri=redirect_uri,
                code_challenge=code_challenge,
                code_challenge_method=code_challenge_method,
                client_name=client_name,
                state=state,
                username_val=uname,
                error_msg="管理员已停用您的 MCP 访问权限，请联系技术负责人开通",
            ),
            status_code=403,
        )

    code = secrets.token_urlsafe(24)
    _AUTH_CODES[code] = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "code_challenge": code_challenge,
        "code_challenge_method": code_challenge_method,
        "employee_id": emp.id,
        "client_name": client_name,
        "issuer": resolve_request_issuer(request),
        "expires_at": utc_now() + timedelta(minutes=5),
    }
    sep = "&" if "?" in redirect_uri else "?"
    params = {"code": code}
    if state:
        params["state"] = state
    return RedirectResponse(url=f"{redirect_uri}{sep}{urlencode(params)}", status_code=302)


@oauth_router.post("/oauth/token")
async def oauth_token(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    content_type = (request.headers.get("content-type") or "").lower()
    if "application/json" in content_type:
        body = await request.json()
        grant_type = str(body.get("grant_type") or "")
        code = body.get("code")
        code_verifier = body.get("code_verifier")
        refresh_token = body.get("refresh_token")
    else:
        form = await request.form()
        grant_type = str(form.get("grant_type") or "")
        code = str(form.get("code")) if form.get("code") is not None else None
        code_verifier = str(form.get("code_verifier")) if form.get("code_verifier") is not None else None
        refresh_token = str(form.get("refresh_token")) if form.get("refresh_token") is not None else None

    req_issuer = resolve_request_issuer(request)
    if grant_type == "authorization_code":
        entry = _AUTH_CODES.pop(code or "", None)
        if not entry or entry["expires_at"] < utc_now():
            return JSONResponse(status_code=400, content={"error": "invalid_grant"})
        digest = hashlib.sha256((code_verifier or "").encode("ascii")).digest()
        computed = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
        if computed != entry["code_challenge"]:
            return JSONResponse(status_code=400, content={"error": "invalid_grant", "error_description": "PKCE verification failed"})

        emp_id = entry["employee_id"]
        emp = await db.get(EmployeeModel, emp_id)
        prof = await db.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp_id))
        if not emp or emp.status != "active" or (prof and not prof.mcp_enabled):
            return JSONResponse(status_code=403, content={"error": "MCP_ACCESS_REVOKED"})

        raw_refresh = secrets.token_urlsafe(32)
        sess_row = McpSessionModel(
            employee_id=emp_id,
            client_name=entry["client_name"],
            refresh_token_hash=_hash_token(raw_refresh),
            expires_at=utc_now() + timedelta(days=30),
        )
        db.add(sess_row)
        await db.flush()
        sid = sess_row.id
        await db.commit()
        iss = entry.get("issuer") or req_issuer
        return JSONResponse(
            content={
                "access_token": issue_access_token(emp_id, sid, entry["client_name"], issuer=iss),
                "refresh_token": raw_refresh,
                "token_type": "Bearer",
                "expires_in": MCP_ACCESS_TOKEN_TTL_SECONDS,
                "scope": "tickets:read tickets:write",
            },
            headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
        )

    if grant_type == "refresh_token":
        h = _hash_token(refresh_token or "")
        sess = await db.scalar(select(McpSessionModel).where(McpSessionModel.refresh_token_hash == h))
        sess_exp = ensure_aware_dt(sess.expires_at) if sess else None
        if not sess or sess.revoked_at is not None or (sess_exp is not None and sess_exp < utc_now()):
            return JSONResponse(status_code=400, content={"error": "invalid_grant"})
        emp = await db.get(EmployeeModel, sess.employee_id)
        prof = await db.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == sess.employee_id))
        if not emp or emp.status != "active" or (prof and not prof.mcp_enabled):
            return JSONResponse(status_code=403, content={"error": "MCP_ACCESS_REVOKED"})

        new_refresh = secrets.token_urlsafe(32)
        sess.refresh_token_hash = _hash_token(new_refresh)
        sess.expires_at = utc_now() + timedelta(days=30)
        sess.last_used_at = utc_now()
        await db.commit()
        return JSONResponse(
            content={
                "access_token": issue_access_token(sess.employee_id, sess.id, sess.client_name, issuer=req_issuer),
                "refresh_token": new_refresh,
                "token_type": "Bearer",
                "expires_in": MCP_ACCESS_TOKEN_TTL_SECONDS,
                "scope": "tickets:read tickets:write",
            },
            headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
        )

    return JSONResponse(status_code=400, content={"error": "unsupported_grant_type"})
