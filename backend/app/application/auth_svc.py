from __future__ import annotations

import hashlib
import hmac
import secrets
from typing import Any

from app.application.helpers import coerce_int_id, record_platform_audit
from app.domain.common import ActorContext, DomainError
from app.domain.member import is_admin, is_super_admin_username
from app.infrastructure.orm.models import EmployeeModel, MemberProfileModel
from app.infrastructure.redis_client import AUTH_TOKEN_TTL_SECONDS, redis_delete, redis_get_json, redis_set_json
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

DEFAULT_INITIAL_PASSWORD = "123456"
TOKEN_KEY_PREFIX = "tickpatch:auth:token:"


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    raw = (stored_hash or "").strip()
    if not raw:
        return password == DEFAULT_INITIAL_PASSWORD
    parts = raw.split("$")
    if len(parts) != 3 or parts[0] != "pbkdf2_sha256":
        return False
    _, salt, expected_hex = parts
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return hmac.compare_digest(dk.hex(), expected_hex)


def _serialize_auth_user(emp: EmployeeModel, prof: MemberProfileModel | None) -> dict[str, Any]:
    role = prof.role if prof else (emp.title or "研发工程师")
    super_admin = (
        is_super_admin_username(emp.username)
        or is_super_admin_username(emp.external_id)
        or bool(getattr(prof, "is_super_admin", False))
    )
    return {
        "id": emp.id,
        "externalId": emp.external_id,
        "employeeNo": emp.employee_no,
        "name": emp.name,
        "username": emp.username,
        "loginName": emp.username,
        "department": emp.department,
        "title": emp.title,
        "role": role,
        "avatarBg": emp.avatar_bg,
        "status": emp.status,
        "isAdmin": super_admin or is_admin(role),
        "isSuperAdmin": super_admin,
        "mustChangePassword": not bool((getattr(emp, "password_hash", "") or "").strip()),
    }


async def _ensure_builtin_admin(session: AsyncSession) -> EmployeeModel:
    """自愈兜底：若库中意外缺失内置 admin 超级管理员账号，自动补建默认密码 123456 的 admin。"""
    emp = await session.scalar(
        select(EmployeeModel).where(
            or_(func.lower(EmployeeModel.username) == "admin", func.lower(EmployeeModel.external_id) == "admin")
        )
    )
    if not emp:
        emp = EmployeeModel(
            external_id="admin",
            employee_no="ADMIN",
            name="系统管理员",
            username="admin",
            department="系统管理",
            title="超级管理员",
            avatar_bg="bg-slate-900",
            status="active",
            wecom_ready=False,
            password_hash="",
        )
        session.add(emp)
        await session.flush()
    prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp.id))
    if not prof:
        session.add(MemberProfileModel(employee_id=emp.id, role="超级管理员", tag_ids=[], mcp_enabled=True))
    await session.commit()
    await session.refresh(emp)
    return emp


async def _find_employee_for_auth(session: AsyncSession, raw_username: str) -> EmployeeModel | None:
    uname = (raw_username or "").strip()
    if not uname:
        return None
    lowered = uname.lower()
    stmt = select(EmployeeModel).where(
        or_(
            func.lower(EmployeeModel.username) == lowered,
            func.lower(EmployeeModel.external_id) == lowered,
            func.lower(EmployeeModel.employee_no) == lowered,
            func.lower(EmployeeModel.wecom_userid) == lowered,
            EmployeeModel.name == uname,
        )
    )
    emp = await session.scalar(stmt)
    if not emp and lowered == "admin":
        emp = await _ensure_builtin_admin(session)
    return emp


class AuthService:
    @staticmethod
    async def login(session: AsyncSession, username: str, password: str) -> dict[str, Any]:
        uname = (username or "").strip()
        pwd = password or ""
        if not uname or not pwd:
            raise DomainError("INVALID_CREDENTIALS", "请输入用户名和密码", status_code=400)

        emp = await _find_employee_for_auth(session, uname)
        if not emp:
            raise DomainError("INVALID_CREDENTIALS", "用户名或密码错误", status_code=401)
        if emp.status != "active":
            raise DomainError("EMPLOYEE_INACTIVE", "该员工账号已离职，无法登录", status_code=403)
        if not verify_password(pwd, getattr(emp, "password_hash", "")):
            raise DomainError("INVALID_CREDENTIALS", "用户名或密码错误", status_code=401)

        prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp.id))
        token = await AuthService.issue_token_for_employee(emp)
        return {
            "token": token,
            "expiresIn": AUTH_TOKEN_TTL_SECONDS,
            "user": _serialize_auth_user(emp, prof),
        }

    @staticmethod
    async def issue_token_for_employee(
        emp: EmployeeModel,
        *,
        ttl_seconds: int = AUTH_TOKEN_TTL_SECONDS,
        deterministic_seed: str | None = None,
    ) -> str:
        if deterministic_seed:
            from app.config import settings

            digest = hmac.new(
                (settings.mcp_jwt_signing_key or "tickpatch-card-secret").encode("utf-8"),
                f"{emp.id}:{deterministic_seed}".encode("utf-8"),
                hashlib.sha256,
            ).hexdigest()[:48]
            token = f"tp_{digest}"
        else:
            token = f"tp_{secrets.token_urlsafe(36)}"
        await redis_set_json(
            f"{TOKEN_KEY_PREFIX}{token}",
            {"employeeId": emp.id, "username": emp.username, "name": emp.name},
            ttl_seconds=ttl_seconds,
        )
        return token

    @staticmethod
    async def resolve_token_employee_id(token: str) -> int | None:
        clean = (token or "").strip()
        if not clean:
            return None
        data = await redis_get_json(f"{TOKEN_KEY_PREFIX}{clean}")
        if not data or data.get("employeeId") is None:
            return None
        return coerce_int_id(data["employeeId"])

    @staticmethod
    async def get_me(session: AsyncSession, employee_id: int) -> dict[str, Any]:
        emp = await session.get(EmployeeModel, employee_id)
        if not emp or emp.status != "active":
            raise DomainError("UNAUTHORIZED", "登录状态已失效，请重新登录", status_code=401)
        prof = await session.scalar(select(MemberProfileModel).where(MemberProfileModel.employee_id == emp.id))
        return {"user": _serialize_auth_user(emp, prof)}

    @staticmethod
    async def change_password(
        session: AsyncSession,
        actor: ActorContext,
        old_password: str,
        new_password: str,
    ) -> dict[str, Any]:
        emp = await session.get(EmployeeModel, actor.employee_id) if actor.employee_id is not None else None
        if not emp or emp.status != "active":
            raise DomainError("UNAUTHORIZED", "当前账号不可用", status_code=401)
        if not verify_password(old_password or "", getattr(emp, "password_hash", "")):
            raise DomainError("INVALID_OLD_PASSWORD", "原密码不正确", status_code=400)
        new_pwd = (new_password or "").strip()
        if len(new_pwd) < 6:
            raise DomainError("WEAK_PASSWORD", "新密码长度至少为 6 位", status_code=400)
        if new_pwd == (old_password or ""):
            raise DomainError("SAME_PASSWORD", "新密码不能与原密码相同", status_code=400)

        emp.password_hash = hash_password(new_pwd)
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="CONFIG",
            target_key=emp.username,
            target_name=emp.name,
            summary="修改了个人登录密码",
        )
        await session.commit()
        return {"ok": True}

    @staticmethod
    async def reset_password(
        session: AsyncSession,
        actor: ActorContext,
    ) -> dict[str, Any]:
        """将当前登录用户的密码重置为初始密码 123456。"""
        emp = await session.get(EmployeeModel, actor.employee_id) if actor.employee_id is not None else None
        if not emp or emp.status != "active":
            raise DomainError("UNAUTHORIZED", "当前账号不可用", status_code=401)
        emp.password_hash = hash_password(DEFAULT_INITIAL_PASSWORD)
        await record_platform_audit(
            session,
            operator_id=actor.employee_id,
            action="UPDATE",
            module="CONFIG",
            target_key=emp.username,
            target_name=emp.name,
            summary="重置个人登录密码为初始密码 123456",
        )
        await session.commit()
        return {"ok": True}

    @staticmethod
    async def change_password_by_credentials(
        session: AsyncSession,
        username: str,
        old_password: str,
        new_password: str,
    ) -> dict[str, Any]:
        """登录页免登录修改密码：校验用户名/工号 + 当前密码后更新为新密码。"""
        uname = (username or "").strip()
        if not uname:
            raise DomainError("INVALID_REQUEST", "请输入用户名或工号", status_code=400)
        emp = await _find_employee_for_auth(session, uname)
        if not emp:
            raise DomainError("INVALID_CREDENTIALS", "账号不存在或当前密码不正确", status_code=400)
        if emp.status != "active":
            raise DomainError("EMPLOYEE_INACTIVE", "该员工账号已离职，无法修改密码", status_code=403)
        if not verify_password(old_password or "", getattr(emp, "password_hash", "")):
            raise DomainError("INVALID_OLD_PASSWORD", "当前密码不正确", status_code=400)
        new_pwd = (new_password or "").strip()
        if len(new_pwd) < 6:
            raise DomainError("WEAK_PASSWORD", "新密码长度至少为 6 位", status_code=400)
        if new_pwd == (old_password or ""):
            raise DomainError("SAME_PASSWORD", "新密码不能与原密码相同", status_code=400)

        emp.password_hash = hash_password(new_pwd)
        await record_platform_audit(
            session,
            operator_id=emp.id,
            action="UPDATE",
            module="CONFIG",
            target_key=emp.username,
            target_name=emp.name,
            summary="通过登录页修改了个人登录密码",
        )
        await session.commit()
        return {"ok": True, "username": emp.username}

    @staticmethod
    async def logout(token: str | None) -> dict[str, Any]:
        clean = (token or "").strip()
        if clean:
            await redis_delete(f"{TOKEN_KEY_PREFIX}{clean}")
        return {"ok": True}
