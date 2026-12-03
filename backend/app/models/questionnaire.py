"""Phase 5 models — the dynamic engineering questionnaire.

Every field records its provenance (where the value came from) and, for AI or
default values, a confidence level, so the UI can clearly distinguish
source-derived vs AI vs user vs default vs assumption (rules 8 & 9).
"""
from __future__ import annotations

from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, Field


class Provenance(str, Enum):
    SOURCE_DERIVED = "source_derived"
    AI_RECOMMENDATION = "ai_recommendation"
    USER_ENTERED = "user_entered"
    DEFAULT = "default"
    ASSUMPTION = "assumption"
    UNKNOWN = "unknown"


class FieldType(str, Enum):
    TEXT = "text"
    NUMBER = "number"
    BOOLEAN = "boolean"
    SELECT = "select"
    MULTISELECT = "multiselect"


class ShowIf(BaseModel):
    """Conditional visibility: show this field only when another field equals a value."""
    fieldId: str
    equals: Any


class QuestionField(BaseModel):
    id: str
    section: str
    label: str
    type: FieldType = FieldType.TEXT
    value: Any = None
    options: list[str] = Field(default_factory=list)
    provenance: Provenance = Provenance.DEFAULT
    confidence: Optional[float] = None  # for AI/default values
    source: Optional[str] = None  # human-readable source ref
    showIf: Optional[ShowIf] = None
    deferred: bool = False


class Questionnaire(BaseModel):
    projectId: str
    fields: list[QuestionField] = Field(default_factory=list)


class FieldUpdate(BaseModel):
    id: str
    value: Any = None
    provenance: Provenance = Provenance.USER_ENTERED
    deferred: Optional[bool] = None


class QuestionnaireUpdate(BaseModel):
    updates: list[FieldUpdate]
