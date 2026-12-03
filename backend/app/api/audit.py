"""Phase 20/21 — roles, permissions, audit trail and AI log endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.audit import (
    AiInteraction,
    AuditEvent,
    Permission,
    Role,
    ROLE_PERMISSIONS,
    has_permission,
)
from app.services.audit_service import AuditService

router = APIRouter(prefix="/api", tags=["governance-roles"])


def get_audit_service() -> AuditService:
    return AuditService()


@router.get("/roles")
def roles():
    return {
        r.value: sorted(p.value for p in ROLE_PERMISSIONS.get(r, set()))
        for r in Role
    }


@router.get("/roles/{role}/can/{permission}")
def can(role: Role, permission: Permission):
    return {"role": role.value, "permission": permission.value,
            "allowed": has_permission(role, permission)}


@router.get("/projects/{project_id}/audit", response_model=list[AuditEvent])
def audit_trail(
    project_id: str, category: str | None = None, svc: AuditService = Depends(get_audit_service)
):
    return svc.list(project_id, category)


@router.get("/projects/{project_id}/ai-log", response_model=list[AiInteraction])
def ai_log(project_id: str, svc: AuditService = Depends(get_audit_service)):
    return svc.ai_log(project_id)
