"""Phase 18 models — functional safety (ISO 26262) and cybersecurity (ISO/SAE
21434) governance. Assist-only: the tool must not certify (rule enforced in the
service by always setting certified=False and adding a disclaimer)."""
from __future__ import annotations

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class SafetyGoal(BaseModel):
    id: str
    text: str
    asil: str = "QM"


class SafetyGovernance(BaseModel):
    itemDefinition: str = ""
    hazards: list[str] = Field(default_factory=list)
    asil: str = "QM"
    safetyGoals: list[SafetyGoal] = Field(default_factory=list)
    functionalSafetyRequirements: list[str] = Field(default_factory=list)
    technicalSafetyRequirements: list[str] = Field(default_factory=list)
    safetyMechanisms: list[str] = Field(default_factory=list)
    freedomFromInterference: str = ""
    verificationStatus: str = "open"


class ThreatEntry(BaseModel):
    id: str
    asset: str
    threat: str
    stride: str = ""


class SecurityGovernance(BaseModel):
    assets: list[str] = Field(default_factory=list)
    threats: list[ThreatEntry] = Field(default_factory=list)
    attackSurfaces: list[str] = Field(default_factory=list)
    securityRequirements: list[str] = Field(default_factory=list)
    secureBoot: bool = False
    secureFlashing: bool = False
    keyManagement: str = ""
    debugProtection: bool = False


class Governance(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    safety: SafetyGovernance = Field(default_factory=SafetyGovernance)
    security: SecurityGovernance = Field(default_factory=SecurityGovernance)
    certified: bool = False
    disclaimer: str = (
        "This tool assists with ISO 26262 and ISO/SAE 21434 activities but does "
        "not certify functional safety or cybersecurity."
    )
