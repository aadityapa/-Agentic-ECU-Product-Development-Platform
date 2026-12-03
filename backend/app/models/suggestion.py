"""Per-field AI suggestion (P9)."""
from __future__ import annotations

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class FieldSuggestion(BaseModel):
    field: str
    value: str = ""
    rationale: str = ""
    confidence: float = 0.5          # 0..1
    alternatives: list[str] = Field(default_factory=list)
    provider: str = "mock"
    createdAt: str = Field(default_factory=utcnow_iso)
