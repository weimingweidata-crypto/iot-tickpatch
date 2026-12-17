"""「按标签分布」纯函数 accumulate_tag_load 的单元测试（不依赖数据库）。"""
from __future__ import annotations

from types import SimpleNamespace as NS

from app.application.analytics_svc import accumulate_tag_load


def _run(assign_map, profs, tags, done=frozenset(), issues=None):
    ids = issues if issues is not None else set(assign_map)
    return accumulate_tag_load(ids, done, assign_map, profs, tags)


def test_all_member_tags_counted_across_groups():
    assign = {1: [NS(employee_id="e1")]}
    profs = {"e1": NS(tag_ids=["job_fe", "skill_redis"])}
    tags = {"job_fe": "前端开发", "skill_redis": "高并发"}
    total, open_ = _run(assign, profs, tags)
    assert total == {"前端开发": 1, "高并发": 1} and open_ == {"前端开发": 1, "高并发": 1}


def test_same_tag_deduped_within_one_issue():
    assign = {1: [NS(employee_id="e1"), NS(employee_id="e2")]}
    profs = {"e1": NS(tag_ids=["job_fe"]), "e2": NS(tag_ids=["job_fe"])}
    total, _ = _run(assign, profs, {"job_fe": "前端开发"})
    assert total == {"前端开发": 1}


def test_two_issues_same_tag_summed():
    assign = {1: [NS(employee_id="e1")], 2: [NS(employee_id="e1")]}
    profs = {"e1": NS(tag_ids=["job_be"])}
    total, _ = _run(assign, profs, {"job_be": "后端开发"})
    assert total == {"后端开发": 2}


def test_done_issue_counts_in_total_not_open():
    assign = {1: [NS(employee_id="e1")]}
    profs = {"e1": NS(tag_ids=["job_be"])}
    total, open_ = _run(assign, profs, {"job_be": "后端开发"}, done={1})
    assert total == {"后端开发": 1} and open_ == {}


def test_member_without_tags_counted_nowhere():
    assign = {1: [NS(employee_id="e1")]}
    assert _run(assign, {"e1": NS(tag_ids=[])}, {"job_be": "后端开发"}) == ({}, {})


def test_unknown_tag_id_skipped_not_leaked():
    assign = {1: [NS(employee_id="e1")]}
    profs = {"e1": NS(tag_ids=["ghost"])}
    assert _run(assign, profs, {}) == ({}, {})
