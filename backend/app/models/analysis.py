"""Phase 4 models — AI analysis output.

Everything the AI produces carries traceability (source refs) and, for the ECU
identification, an explicit confidence + evidence + alternatives so the UI can
show why (rules 8 & 9). The AI must not silently select an ECU on low confidence.
"""
from __future__ import annotations

from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, Field

from app.models.document import SourceRef
from app.models.project import utcnow_iso


class RequirementClass(str, Enum):
    STAKEHOLDER = "stakeholder"
    VEHICLE = "vehicle"
    SYSTEM = "system"
    HARDWARE = "hardware"
    SOFTWARE = "software"
    FUNCTIONAL = "functional"
    NONFUNCTIONAL = "nonfunctional"
    INTERFACE = "interface"
    COMMUNICATION = "communication"
    DIAGNOSTIC = "diagnostic"
    TIMING = "timing"
    PERFORMANCE = "performance"
    MEMORY = "memory"
    SAFETY = "safety"
    SECURITY = "security"
    ENVIRONMENTAL = "environmental"
    CALIBRATION = "calibration"
    REGULATORY = "regulatory"
    ASSUMPTION = "assumption"
    NOTE = "note"


class StatementFlag(str, Enum):
    DUPLICATE = "duplicate"
    CONFLICT = "conflict"
    INCOMPLETE = "incomplete"
    UNVERIFIABLE = "unverifiable"
    AMBIGUOUS = "ambiguous"
    MISSING_UNITS = "missing_units"


class Statement(BaseModel):
    id: str
    text: str
    docId: Optional[str] = None
    sourceRefs: list[SourceRef] = Field(default_factory=list)
    classification: RequirementClass = RequirementClass.FUNCTIONAL
    flags: list[StatementFlag] = Field(default_factory=list)
    # AI proposal for the "required data" a flagged (ambiguous/incomplete)
    # requirement is missing — a rewrite or the detail needed to resolve it.
    suggestion: Optional[str] = None


class Clarification(BaseModel):
    """An open question the AI raised, with the answer the AI itself suggests and
    an optional slot for the engineer's own answer (which overrides the AI)."""
    question: str
    suggestedAnswer: str = ""
    rationale: Optional[str] = None
    userAnswer: Optional[str] = None


class ParamSuggestion(BaseModel):
    """An AI-proposed value for a specific Clarifications form field, so the
    questionnaire can be prefilled by the model instead of by static defaults."""
    fieldId: str
    value: Any = None
    confidence: float = 0.5  # 0..1
    rationale: Optional[str] = None


class EcuIdentification(BaseModel):
    recommended: Optional[str] = None
    confidence: float = 0.0  # 0..1
    evidence: list[str] = Field(default_factory=list)
    alternatives: list[dict] = Field(default_factory=list)  # {type, confidence}
    questions: list[str] = Field(default_factory=list)
    lowConfidence: bool = True  # True => must not auto-select


class AnalysisResult(BaseModel):
    id: str
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    provider: str = "mock"
    model: Optional[str] = None
    ecuIdentification: EcuIdentification = Field(default_factory=EcuIdentification)
    statements: list[Statement] = Field(default_factory=list)
    # AI-answered clarifying questions (engineer can override each answer).
    clarifications: list[Clarification] = Field(default_factory=list)
    # AI-proposed values for Clarifications form fields.
    parameters: list[ParamSuggestion] = Field(default_factory=list)

    def classification_counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for s in self.statements:
            counts[s.classification.value] = counts.get(s.classification.value, 0) + 1
        return counts

    def flag_counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for s in self.statements:
            for f in s.flags:
                counts[f.value] = counts.get(f.value, 0) + 1
        return counts
