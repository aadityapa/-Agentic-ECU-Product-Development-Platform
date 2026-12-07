"""Pydantic models mirroring shared/schemas/project.schema.json.

These are the canonical server-side types for the Project contract. The frontend
mirror lives in shared/types/project.ts. Keep all three in sync.
"""
from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


def utcnow_iso() -> str:
    """ISO-8601 UTC timestamp with 'Z' suffix."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class ProjectStatus(str, Enum):
    DRAFT = "draft"
    ANALYZING = "analyzing"
    IN_PROGRESS = "in_progress"
    VALIDATED = "validated"
    ERROR = "error"


class WorkflowStageState(str, Enum):
    PENDING = "pending"
    ACTIVE = "active"
    DONE = "done"
    BLOCKED = "blocked"


class HistoryEventKind(str, Enum):
    CREATED = "created"
    OPENED = "opened"
    SAVED = "saved"
    RENAMED = "renamed"
    STATUS_CHANGED = "status_changed"
    STAGE_CHANGED = "stage_changed"
    CLOSED = "closed"


class DevelopmentStandard(str, Enum):
    AUTOSAR_CLASSIC = "autosar_classic"
    AUTOSAR_ADAPTIVE = "autosar_adaptive"
    NON_AUTOSAR = "non_autosar"
    UNKNOWN = "unknown"


class Confidentiality(str, Enum):
    PUBLIC = "public"
    INTERNAL = "internal"
    CONFIDENTIAL = "confidential"
    RESTRICTED = "restricted"


class ProjectSetup(BaseModel):
    """Phase 2.1 setup form. Every field optional except the project name,
    which lives on Project itself."""
    customer: Optional[str] = None
    vehiclePlatform: Optional[str] = None
    ecuName: Optional[str] = None
    ecuType: Optional[str] = None
    description: Optional[str] = None
    vehicleSegment: Optional[str] = None
    developmentStandard: DevelopmentStandard = DevelopmentStandard.UNKNOWN
    targetOS: Optional[str] = None
    microcontroller: Optional[str] = None
    compiler: Optional[str] = None
    ide: Optional[str] = None
    kstackLocation: Optional[str] = None
    outputDir: Optional[str] = None
    sourceDir: Optional[str] = None
    simulationTool: Optional[str] = None
    vcsRepo: Optional[str] = None
    confidentiality: Confidentiality = Confidentiality.INTERNAL


class ProjectSnapshot(BaseModel):
    """Phase 2.2 derived snapshot — computed, never authored directly."""
    importedFiles: int = 0
    analysisStatus: str = "not_started"
    identifiedEcu: Optional[str] = None
    requirementCount: int = 0
    openQuestions: int = 0
    validationStatus: str = "not_run"
    architectureStatus: str = "not_started"
    generationStatus: str = "not_started"
    buildStatus: str = "not_started"
    testStatus: str = "not_started"
    latestActivity: Optional[str] = None
    # what has really been done, per area (app/services/progress.py), as in the project list
    progress: dict = Field(default_factory=dict)


class WorkflowStage(BaseModel):
    id: str
    label: str
    state: WorkflowStageState = WorkflowStageState.PENDING


class HistoryEvent(BaseModel):
    at: str = Field(default_factory=utcnow_iso)
    kind: HistoryEventKind
    message: str


class Project(BaseModel):
    id: str
    name: str = Field(min_length=1, max_length=120)
    status: ProjectStatus = ProjectStatus.DRAFT
    ecuType: Optional[str] = None
    createdAt: str = Field(default_factory=utcnow_iso)
    updatedAt: str = Field(default_factory=utcnow_iso)
    setup: ProjectSetup = Field(default_factory=ProjectSetup)
    workflow: list[WorkflowStage] = Field(default_factory=list)
    tabAvailability: dict[str, bool] = Field(default_factory=dict)
    history: list[HistoryEvent] = Field(default_factory=list)


class ProjectSummary(BaseModel):
    id: str
    name: str
    status: ProjectStatus
    ecuType: Optional[str] = None
    updatedAt: str
    # where the work stands: the first workflow stage not done yet ("" when all are done)
    stage: str = ""
    stagesDone: int = 0
    stagesTotal: int = 0
    # every workflow stage with its state: the home page shows progress per phase from them
    workflow: list[WorkflowStage] = Field(default_factory=list)
    # from the project's set-up, when known
    customer: Optional[str] = None
    mcu: Optional[str] = None
    # the project's phase from its project information (RFI, RFQ, Nominated, Development, SOP, EOL; "" = not set)
    projectStatus: str = ""
    # the account that made the project; filled in for the administrator, who sees everyone's
    owner: Optional[str] = None
    ownerName: Optional[str] = None
    # what has really been done, per area (app/services/progress.py): the page turns it into percentages
    progress: dict = Field(default_factory=dict)


class CreateProjectRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class RenameProjectRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
