"""Phase 12 models — generated artifacts and their validation results."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class ArtifactKind(str, Enum):
    ARXML = "arxml"
    XML = "xml"
    JSON = "json"
    XLSX = "xlsx"


class ArtifactValidation(BaseModel):
    valid: bool = True
    issues: list[str] = Field(default_factory=list)


class Artifact(BaseModel):
    name: str
    kind: ArtifactKind
    description: str = ""
    path: str
    sizeBytes: int = 0
    validation: ArtifactValidation = Field(default_factory=ArtifactValidation)


class ArtifactSet(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    artifacts: list[Artifact] = Field(default_factory=list)

    @property
    def all_valid(self) -> bool:
        return all(a.validation.valid for a in self.artifacts)
