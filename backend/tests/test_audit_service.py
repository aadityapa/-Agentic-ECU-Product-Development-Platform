"""Phase 20/21 — roles, permissions, audit + AI controls tests."""
from __future__ import annotations

import pytest

from app.models.audit import (
    AuditCategory,
    AuditEvent,
    Permission,
    Role,
    has_permission,
)
from app.services.audit_service import AuditService, RateLimitExceeded


def test_role_permissions():
    assert has_permission(Role.APPROVER, Permission.APPROVE)
    assert not has_permission(Role.READ_ONLY, Permission.EDIT)
    assert has_permission(Role.ADMINISTRATOR, Permission.ADMIN)


def test_audit_log_append_and_filter(tmp_path):
    svc = AuditService(data_dir=tmp_path)
    svc.log("p1", AuditEvent(category=AuditCategory.IMPORT, action="upload", detail="a.pdf"))
    svc.log("p1", AuditEvent(category=AuditCategory.APPROVAL, action="approve", detail="reqs"))
    assert len(svc.list("p1")) == 2
    assert len(svc.list("p1", category="approval")) == 1


def test_ai_log(tmp_path):
    from app.models.audit import AiInteraction

    svc = AuditService(data_dir=tmp_path)
    svc.log_ai("p1", AiInteraction(provider="mock", operation="analyze", inputChars=100, outputItems=5))
    log = svc.ai_log("p1")
    assert log[0].provider == "mock"
    assert log[0].outputItems == 5


def test_rate_limit_enforced(tmp_path):
    svc = AuditService(data_dir=tmp_path)
    for _ in range(3):
        svc.check_rate_limit("p1", max_calls=3, window_s=60)
    with pytest.raises(RateLimitExceeded):
        svc.check_rate_limit("p1", max_calls=3, window_s=60)
