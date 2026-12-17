"""Hermes jxproject 契约入参校验与无 DB 单元测试：零 DB、零网络、毫秒级。"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from app.adapters.inbound.hermes_command import _resolve_employee_id
from app.adapters.inbound.hermes_contract import (
    SUBJECT_MAX_LEN,
    assignee_lookup_error,
    normalize_subject,
)
from app.domain.common import DomainError


class _FakeAsyncSession:
    """不碰数据库的最小 AsyncSession 替身，用于验证 _resolve_employee_id 鉴权与状态码契约。"""

    def __init__(self, *, by_pk=None, by_query=None):
        self._by_pk = by_pk
        self._by_query = by_query
        self.last_stmt = None

    async def get(self, model, pk):
        return self._by_pk

    async def scalar(self, stmt):
        self.last_stmt = stmt
        return self._by_query


class TestNormalizeSubject:
    def test_strips_and_collapses_whitespace_including_newlines(self):
        assert normalize_subject("  登录\n\t超时   复现  ") == "登录 超时 复现"

    def test_plain_title_passes_through(self):
        assert normalize_subject("登录超时") == "登录超时"

    @pytest.mark.parametrize("raw", ["", "   ", None, "\n\t "])
    def test_blank_subject_rejected_as_invalid_request(self, raw):
        with pytest.raises(DomainError) as ei:
            normalize_subject(raw)
        assert ei.value.code == "INVALID_REQUEST"
        assert ei.value.status_code == 400

    def test_overlong_subject_rejected(self):
        with pytest.raises(DomainError) as ei:
            normalize_subject("标" * (SUBJECT_MAX_LEN + 1))
        assert ei.value.code == "INVALID_REQUEST"
        assert str(SUBJECT_MAX_LEN) in ei.value.message

    def test_exactly_max_len_allowed(self):
        assert len(normalize_subject("标" * SUBJECT_MAX_LEN)) == SUBJECT_MAX_LEN

    def test_custom_field_name_in_message(self):
        with pytest.raises(DomainError) as ei:
            normalize_subject("", field="title")
        assert "title" in ei.value.message


class TestAssigneeLookupError:
    @pytest.mark.parametrize("code,status", [("UNAUTHORIZED", 401), ("FORBIDDEN", 403)])
    def test_not_found_or_inactive_assignee_becomes_400(self, code, status):
        original = DomainError(code, "未找到员工账号: nobody", status_code=status)
        mapped = assignee_lookup_error("nobody", original)
        assert mapped.code == "INVALID_REQUEST"
        assert mapped.status_code == 400
        assert "nobody" in mapped.message

    def test_other_domain_errors_pass_through_untouched(self):
        original = DomainError("SOMETHING_ELSE", "x", status_code=409)
        assert assignee_lookup_error("nobody", original) is original


class TestResolveEmployeeId:
    def test_unknown_actor_returns_403_not_401(self):
        fake_db = _FakeAsyncSession(by_pk=None, by_query=None)
        with pytest.raises(DomainError) as ei:
            asyncio.run(_resolve_employee_id(fake_db, "J99999999"))
        assert ei.value.status_code == 403
        assert ei.value.code == "FORBIDDEN"

    def test_inactive_actor_returns_403(self):
        inactive_emp = SimpleNamespace(id=10, external_id="emp-001", status="inactive", wecom_userid="J16260049")
        fake_db = _FakeAsyncSession(by_pk=None, by_query=inactive_emp)
        with pytest.raises(DomainError) as ei:
            asyncio.run(_resolve_employee_id(fake_db, "J16260049"))
        assert ei.value.status_code == 403
        assert ei.value.code == "FORBIDDEN"

    def test_active_actor_matched_by_wecom_userid(self):
        active_emp = SimpleNamespace(id=35, external_id="emp-035", status="active", wecom_userid="J16260049")
        fake_db = _FakeAsyncSession(by_pk=None, by_query=active_emp)
        resolved = asyncio.run(_resolve_employee_id(fake_db, "J16260049"))
        assert resolved == 35
        compiled = str(fake_db.last_stmt)
        assert "wecom_userid" in compiled
        assert "phone" in compiled
