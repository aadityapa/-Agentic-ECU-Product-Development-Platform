"""Phase 9 models — ECU architecture, SWCs, BSW and MCAL.

The architecture proposal is generated only after requirements are approved
(Phase 8 gate). SWC decomposition is AI-assisted; BSW/MCAL selection is
deterministic (rule 5). Every element carries rationale so the approval screen
can show recommendations, alternatives, trade-offs and risks (rule 9).
"""
from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class ApprovalStatus(str, Enum):
    DRAFT = "draft"
    APPROVED = "approved"


class Runnable(BaseModel):
    name: str
    trigger: str = "periodic"
    period_ms: Optional[float] = None


class Swc(BaseModel):
    id: str
    name: str
    purpose: str = ""
    responsibilities: list[str] = Field(default_factory=list)
    providedInterfaces: list[str] = Field(default_factory=list)
    requiredInterfaces: list[str] = Field(default_factory=list)
    ports: list[str] = Field(default_factory=list)
    dataElements: list[str] = Field(default_factory=list)
    runnables: list[Runnable] = Field(default_factory=list)
    events: list[str] = Field(default_factory=list)
    timing: str = ""
    dependencies: list[str] = Field(default_factory=list)
    diagnostics: str = ""
    safetyClass: str = "QM"
    resourceEstimate: str = ""
    testRequirements: list[str] = Field(default_factory=list)
    requirementIds: list[str] = Field(default_factory=list)  # traceability


class Module(BaseModel):
    name: str
    category: str
    rationale: str
    recommended: bool = True


class ArchDecision(BaseModel):
    topic: str
    recommendation: str
    alternatives: list[str] = Field(default_factory=list)
    tradeoff: str = ""
    risk: str = ""
    open: bool = True


class Architecture(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    systemContext: str = ""
    swBoundary: str = ""
    communicationArch: str = ""
    diagnosticArch: str = ""
    memoryArch: str = ""
    modeArch: str = ""
    safetyArch: str = ""
    securityArch: str = ""
    bootArch: str = ""
    deploymentArch: str = ""
    swcs: list[Swc] = Field(default_factory=list)
    bsw: list[Module] = Field(default_factory=list)
    mcal: list[Module] = Field(default_factory=list)
    decisions: list[ArchDecision] = Field(default_factory=list)
    risks: list[str] = Field(default_factory=list)
    approvalStatus: ApprovalStatus = ApprovalStatus.DRAFT
