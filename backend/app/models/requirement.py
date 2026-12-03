"""Phase 7 models — formal structured requirements.

Every requirement carries the full quality field-set from the spec so it can be
atomic, measurable, testable, unambiguous and traceable. Requirements are
grouped System / Hardware / Software.
"""
from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class ReqGroup(str, Enum):
    SYSTEM = "system"
    HARDWARE = "hardware"
    SOFTWARE = "software"


class ReqType(str, Enum):
    FUNCTIONAL = "functional"
    NONFUNCTIONAL = "nonfunctional"
    INTERFACE = "interface"
    PERFORMANCE = "performance"
    SAFETY = "safety"
    SECURITY = "security"
    DIAGNOSTIC = "diagnostic"
    COMMUNICATION = "communication"


class Priority(str, Enum):
    HIGH = "high"
    MEDIUM = "medium"
    LOW = "low"


class ApprovalStatus(str, Enum):
    DRAFT = "draft"
    APPROVED = "approved"
    REJECTED = "rejected"


class ChangeEntry(BaseModel):
    at: str = Field(default_factory=utcnow_iso)
    change: str
    by: Optional[str] = None


class Comment(BaseModel):
    at: str = Field(default_factory=utcnow_iso)
    text: str
    by: Optional[str] = None


class Requirement(BaseModel):
    id: str
    group: ReqGroup
    title: str
    statement: str
    type: ReqType = ReqType.FUNCTIONAL
    priority: Priority = Priority.MEDIUM
    rationale: str = ""
    source: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    safetyClass: str = "QM"
    securityRelevant: bool = False
    verificationMethod: str = "Test"
    acceptanceCriteria: str = ""
    parentId: Optional[str] = None
    childIds: list[str] = Field(default_factory=list)
    relatedArchId: Optional[str] = None
    changeHistory: list[ChangeEntry] = Field(default_factory=list)
    comments: list[Comment] = Field(default_factory=list)
    approvalStatus: ApprovalStatus = ApprovalStatus.DRAFT
    aiGenerated: bool = True  # AI additions shown separately from manual (Phase 8)
    edited: bool = False  # differs from the original generated statement
    # traceability back to the AI statement it came from
    sourceStatementId: Optional[str] = None


class RequirementPatch(BaseModel):
    title: Optional[str] = None
    statement: Optional[str] = None
    priority: Optional[Priority] = None
    rationale: Optional[str] = None
    acceptanceCriteria: Optional[str] = None
    safetyClass: Optional[str] = None


class ApproveRequest(BaseModel):
    ids: list[str] = Field(default_factory=list)  # empty => approve all
    by: Optional[str] = None


class CommentRequest(BaseModel):
    text: str
    by: Optional[str] = None
