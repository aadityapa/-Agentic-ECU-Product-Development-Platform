"""Phase 17 models — tests, results and coverage."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class TestStatus(str, Enum):
    NOT_RUN = "not_run"
    PASS = "pass"
    FAIL = "fail"
    BLOCKED = "blocked"


class TestKind(str, Enum):
    REQUIREMENT = "requirement"
    UNIT = "unit"
    INTEGRATION = "integration"
    COMMUNICATION = "communication"
    DIAGNOSTIC = "diagnostic"
    TIMING = "timing"
    SAFETY = "safety"
    SECURITY = "security"


class TestCase(BaseModel):
    id: str
    kind: TestKind = TestKind.REQUIREMENT
    title: str
    relatedRequirementIds: list[str] = Field(default_factory=list)
    preconditions: str = ""
    inputs: str = ""
    steps: list[str] = Field(default_factory=list)
    expected: str = ""
    actual: str = ""
    status: TestStatus = TestStatus.NOT_RUN
    evidence: str = ""
    environment: str = ""
    toolVersion: str = ""


class Coverage(BaseModel):
    requirements: float = 0.0
    functions: float = 0.0
    swcs: float = 0.0
    interfaces: float = 0.0


class TestSuite(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    cases: list[TestCase] = Field(default_factory=list)
    coverage: Coverage = Field(default_factory=Coverage)


class RecordResultRequest(BaseModel):
    status: TestStatus
    actual: str = ""
    evidence: str = ""
    environment: str = ""
