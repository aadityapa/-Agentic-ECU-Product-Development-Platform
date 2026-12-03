"""Phase 6 models — validation issues and their resolutions.

Issue IDs are deterministic (ruleId + target) so re-running validation preserves
the resolution the user already gave rather than duplicating the issue.
"""
from __future__ import annotations

import hashlib
from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field

from app.models.document import SourceRef
from app.models.project import utcnow_iso


class Severity(str, Enum):
    BLOCKER = "blocker"
    CRITICAL = "critical"
    MAJOR = "major"
    MINOR = "minor"
    INFO = "info"
    ASSUMPTION = "assumption"


SEVERITY_ORDER = {
    Severity.BLOCKER: 0,
    Severity.CRITICAL: 1,
    Severity.MAJOR: 2,
    Severity.MINOR: 3,
    Severity.ASSUMPTION: 4,
    Severity.INFO: 5,
}


class ResolutionAction(str, Enum):
    OPEN = "open"
    ACCEPTED_RECOMMENDATION = "accepted_recommendation"
    MODIFIED = "modified"
    DEFERRED = "deferred"
    IGNORED = "ignored"
    ACCEPTED_RISK = "accepted_risk"


class Resolution(BaseModel):
    action: ResolutionAction = ResolutionAction.OPEN
    justification: Optional[str] = None
    response: Optional[str] = None
    at: Optional[str] = None
    by: Optional[str] = None


class ValidationIssue(BaseModel):
    id: str
    ruleId: str
    severity: Severity
    description: str
    why: str
    recommendation: str
    options: list[str] = Field(default_factory=list)
    affectedStatementIds: list[str] = Field(default_factory=list)
    sourceRefs: list[SourceRef] = Field(default_factory=list)
    resolution: Resolution = Field(default_factory=Resolution)

    @property
    def resolved(self) -> bool:
        return self.resolution.action != ResolutionAction.OPEN


def make_issue_id(rule_id: str, target: str) -> str:
    h = hashlib.sha1(f"{rule_id}:{target}".encode()).hexdigest()[:8]
    return f"ISS-{h}"


class ResolveRequest(BaseModel):
    action: ResolutionAction
    justification: Optional[str] = None
    response: Optional[str] = None
    by: Optional[str] = None


def stamp(resolution: Resolution) -> Resolution:
    resolution.at = utcnow_iso()
    return resolution
