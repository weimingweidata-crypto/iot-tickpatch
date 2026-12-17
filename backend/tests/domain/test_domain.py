from __future__ import annotations

import pytest
from app.domain.common import ActorContext, Channel, DomainError
from app.domain.issue import Assignment, Issue
from app.domain.member import Employee
from app.domain.notification import NotificationPolicy, NotificationStatus
from app.domain.project import Project
from app.domain.tag import MAX_MEMBER_TAGS, sanitize_tag_name, validate_member_tag_count
from app.domain.workflow import WorkflowNode, normalize_workflow, resolve_default_assignees_for_creation


def _make_project() -> Project:
    return Project(
        id=1,
        code="APP",
        name="车联网 App",
        member_ids=[1, 2, 4, 5],
        workflow=[
            WorkflowNode.from_dict({"status": "OPEN", "enabled": True}),
            WorkflowNode.from_dict({"status": "IN_PROGRESS", "enabled": True, "userIds": [1, 2], "primaryId": 1}),
            WorkflowNode.from_dict({"status": "RESOLVED", "enabled": True, "userIds": [4], "primaryId": 4}),
            WorkflowNode.from_dict({"status": "CLOSED", "enabled": True}),
        ],
    )


def _actor(emp_id: int, role: str = "前端开发", channel: Channel = Channel.WEB) -> ActorContext:
    return ActorContext(employee_id=emp_id, employee_name=f"u{emp_id}", role=role, channel=channel)


def test_claim_atomic_and_not_member_guard():
    proj = _make_project()
    issue = Issue(id=1, key="APP-101", project_id=1, title="蓝牙断链", reporter_id=4)

    # Non-member cannot claim
    with pytest.raises(DomainError) as exc:
        issue.claim(_actor(99), proj)
    assert exc.value.code == "NOT_PROJECT_MEMBER"

    # Member claims -> becomes primary assignee and transitions to IN_PROGRESS
    ev = issue.claim(_actor(1), proj)
    assert ev.event_type == "CLAIMED"
    assert issue.status == "IN_PROGRESS"
    assert issue.assignees == [Assignment(1, is_primary=True)]

    # Second claim fails with ALREADY_CLAIMED (409)
    with pytest.raises(DomainError) as exc2:
        issue.claim(_actor(2), proj)
    assert exc2.value.code == "ALREADY_CLAIMED"
    assert exc2.value.status_code == 409


def test_transition_pipeline_parent_blocking_and_mcp_close_guard():
    proj = _make_project()
    issue = Issue(
        id=1,
        key="APP-101",
        project_id=1,
        title="父工单",
        reporter_id=4,
        status="IN_PROGRESS",
        assignees=[Assignment(1, is_primary=True)],
    )

    # Blocked by open child
    with pytest.raises(DomainError) as exc:
        issue.transition_to("RESOLVED", _actor(1), proj, open_children_keys=["APP-105"], note="done")
    assert exc.value.code == "PARENT_BLOCKED_BY_CHILDREN"
    assert exc.value.status_code == 409
    assert exc.value.detail["openChildrenKeys"] == ["APP-105"]

    # Missing resolution note
    with pytest.raises(DomainError) as exc2:
        issue.transition_to("RESOLVED", _actor(1), proj, open_children_keys=[], note="")
    assert exc2.value.code == "RESOLUTION_NOTE_REQUIRED"

    # Resolve succeeds and auto-assigns RESOLVED node handler (4)
    ev, auto_assigned = issue.transition_to(
        "RESOLVED",
        _actor(1, channel=Channel.MCP),
        proj,
        open_children_keys=[],
        note="已修复并合入 MR !412",
        artifact_links=[{"label": "MR !412", "url": "https://git.internal/mr/412"}],
    )
    assert issue.status == "RESOLVED"
    assert auto_assigned is True
    assert issue.primary_assignee_id() == 4
    assert ev.source_channel == Channel.MCP

    # MCP cannot close
    with pytest.raises(DomainError) as exc3:
        issue.transition_to("CLOSED", _actor(5, role="技术负责人", channel=Channel.MCP), proj, open_children_keys=[])
    assert exc3.value.code == "FORBIDDEN_MCP_CLOSE"
    assert exc3.value.status_code == 403

    # Reporter or admin can close on WEB
    issue.transition_to("CLOSED", _actor(4, role="测试工程师", channel=Channel.WEB), proj, open_children_keys=[])
    assert issue.status == "CLOSED"


def test_custom_workflow_node_and_custom_jump():
    wf = normalize_workflow([
        {"status": "IN_PROGRESS", "label": "处理中", "enabled": True},
        {"status": "CUSTOM_QA", "label": "待验收", "color": "amber", "category": "IN_PROGRESS", "userIds": [4], "primaryId": 4},
        {"status": "OPEN", "enabled": False},  # OPEN forced first and enabled
    ])
    assert wf[0].status == "OPEN"
    assert wf[0].enabled is True
    assert wf[2].status == "CUSTOM_QA"

    proj = Project(id=1, code="APP", name="App", member_ids=[1, 4], workflow=wf)
    issue = Issue(id=1, key="APP-102", project_id=1, title="测试自定义节点", reporter_id=4, status="OPEN", assignees=[Assignment(1, True)])

    # Custom jump to CUSTOM_QA
    _, auto_assigned = issue.transition_to("CUSTOM_QA", _actor(1), proj, open_children_keys=[], allow_custom_jump=True)
    assert issue.status == "CUSTOM_QA"
    assert auto_assigned is True
    assert issue.primary_assignee_id() == 4


def test_tree_attach_cycle_depth_and_project_mismatch():
    parent = Issue(id=1, key="APP-101", project_id=1, title="P", reporter_id=4, status="OPEN")
    child = Issue(id=2, key="APP-102", project_id=1, title="C", reporter_id=4, status="OPEN")
    other_proj = Issue(id=3, key="IOT-101", project_id=2, title="O", reporter_id=4, status="OPEN")

    # Cycle
    with pytest.raises(DomainError) as exc_cycle:
        child.attach_to(parent, _actor(4), descendant_ids={1}, parent_depth=1, self_subtree_height=1)
    assert exc_cycle.value.code == "CYCLE_DETECTED"

    # Depth > 3
    with pytest.raises(DomainError) as exc_depth:
        child.attach_to(parent, _actor(4), descendant_ids=set(), parent_depth=2, self_subtree_height=2)
    assert exc_depth.value.code == "DEPTH_EXCEEDED"

    # Project mismatch
    with pytest.raises(DomainError) as exc_proj:
        other_proj.attach_to(parent, _actor(4), descendant_ids=set(), parent_depth=1, self_subtree_height=1)
    assert exc_proj.value.code == "PROJECT_MISMATCH"


def test_notification_policy_and_tag_rules():
    issue = Issue(id=1, key="APP-101", project_id=1, title="T", reporter_id=4, notify_enabled=True)
    emps = {
        1: Employee(id=1, employee_no="E1001", name="张三", username="zhangsan", department="App", status="active", wecom_ready=True),
        2: Employee(id=2, employee_no="E1002", name="李四", username="lisi", department="Cloud", status="inactive", wecom_ready=True),
        3: Employee(id=3, employee_no="E1003", name="王五", username="wangwu", department="IoT", status="active", wecom_ready=False),
    }
    recs = NotificationPolicy.build_records(
        event_id=10,
        issue=issue,
        kind="COMMENTED",
        operator_id=4,
        recipient_ids=[1, 2, 3, 4],  # 4 is operator -> skipped/excluded
        employees_by_id=emps,
    )
    by_r = {r.recipient_id: r for r in recs}
    assert 4 not in by_r
    assert by_r[1].status == NotificationStatus.PENDING.value
    assert by_r[2].status == NotificationStatus.SKIPPED.value
    assert by_r[3].status == NotificationStatus.SKIPPED.value

    assert sanitize_tag_name("  前端   开发  ") == "前端 开发"
    with pytest.raises(DomainError):
        validate_member_tag_count(list(range(1, MAX_MEMBER_TAGS + 2)))


def test_workflow_legacy_color_sanitization_and_default_assignee_policy():
    node = WorkflowNode.from_dict({"status": "IN_PROGRESS", "label": "晴空蓝", "color": "blue"})
    assert node.label == "处理中"

    wf = normalize_workflow([
        {"status": "OPEN", "enabled": True, "userIds": [], "primaryId": None},
        {"status": "IN_PROGRESS", "enabled": True, "userIds": [1, 2], "primaryId": 2},
    ])
    assigned = resolve_default_assignees_for_creation(wf, creator_id=5, active_user_ids={1, 2, 5})
    assert assigned == [(1, False), (2, True)]

    empty_wf = normalize_workflow([{"status": "OPEN", "enabled": True}])
    fallback = resolve_default_assignees_for_creation(empty_wf, creator_id=5, active_user_ids={5})
    assert fallback == [(5, True)]


def test_issue_duplicate_from_and_dynamic_available_actions():
    proj = _make_project()
    src = Issue(
        id=1,
        key="APP-101",
        project_id=1,
        title="蓝牙断链",
        description="详细描述",
        status="RESOLVED",
        priority="P0",
        severity="BLOCKER",
        reporter_id=4,
        assignees=[Assignment(1, True)],
        resolution_note="已修复",
    )
    dup, ev = Issue.duplicate_from(src, "APP-109", _actor(5, role="技术负责人"))
    assert dup.key == "APP-109"
    assert dup.title == "蓝牙断链 (副本)"
    assert dup.status == "OPEN"
    assert dup.resolution_note == ""
    assert dup.reporter_id == 5
    assert ev.event_type == "CREATED"

    actions = dup.available_actions(_actor(1), proj, open_children_keys=[])
    action_names = [a.action for a in actions]
    assert "IN_PROGRESS" in action_names
