"""Phase 21 models — roles, permissions and audit trail."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class Role(str, Enum):
    ADMINISTRATOR = "administrator"
    SYSTEM_ENGINEER = "system_engineer"
    HARDWARE_ENGINEER = "hardware_engineer"
    SOFTWARE_ARCHITECT = "software_architect"
    BSW_ENGINEER = "bsw_engineer"
    APPLICATION_DEVELOPER = "application_developer"
    SAFETY_ENGINEER = "safety_engineer"
    SECURITY_ENGINEER = "security_engineer"
    TEST_ENGINEER = "test_engineer"
    REVIEWER = "reviewer"
    APPROVER = "approver"
    READ_ONLY = "read_only"


class Permission(str, Enum):
    VIEW = "view"
    EDIT = "edit"
    APPROVE = "approve"
    GENERATE = "generate"
    ADMIN = "admin"


ROLE_PERMISSIONS: dict[Role, set[Permission]] = {
    Role.ADMINISTRATOR: {Permission.VIEW, Permission.EDIT, Permission.APPROVE, Permission.GENERATE, Permission.ADMIN},
    Role.SYSTEM_ENGINEER: {Permission.VIEW, Permission.EDIT, Permission.GENERATE},
    Role.HARDWARE_ENGINEER: {Permission.VIEW, Permission.EDIT, Permission.GENERATE},
    Role.SOFTWARE_ARCHITECT: {Permission.VIEW, Permission.EDIT, Permission.GENERATE},
    Role.BSW_ENGINEER: {Permission.VIEW, Permission.EDIT, Permission.GENERATE},
    Role.APPLICATION_DEVELOPER: {Permission.VIEW, Permission.EDIT, Permission.GENERATE},
    Role.SAFETY_ENGINEER: {Permission.VIEW, Permission.EDIT},
    Role.SECURITY_ENGINEER: {Permission.VIEW, Permission.EDIT},
    Role.TEST_ENGINEER: {Permission.VIEW, Permission.EDIT, Permission.GENERATE},
    Role.REVIEWER: {Permission.VIEW},
    Role.APPROVER: {Permission.VIEW, Permission.APPROVE},
    Role.READ_ONLY: {Permission.VIEW},
}


def has_permission(role: Role, permission: Permission) -> bool:
    return permission in ROLE_PERMISSIONS.get(role, set())


class AuditCategory(str, Enum):
    IMPORT = "file_import"
    REQUIREMENT = "requirement_change"
    AI = "ai_recommendation"
    DECISION = "user_decision"
    IGNORED_WARNING = "ignored_warning"
    APPROVAL = "approval"
    ARTIFACT = "generated_artifact"
    TOOL = "tool_execution"
    BUILD = "build"
    TEST = "test"
    EXPORT = "export"


class AuditEvent(BaseModel):
    at: str = Field(default_factory=utcnow_iso)
    actor: str = "system"
    role: str = "administrator"
    category: AuditCategory
    action: str
    detail: str = ""


class AiInteraction(BaseModel):
    at: str = Field(default_factory=utcnow_iso)
    provider: str
    operation: str
    inputChars: int = 0
    outputItems: int = 0
    injectionAttempts: int = 0
    request: str = ""    # what was sent to the model (never contains the key)
    response: str = ""   # what came back from the model
