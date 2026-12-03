"""Phase 11 models — KStack integration run records."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class KStackStatus(str, Enum):
    PREPARED = "prepared"
    INVOKED = "invoked"
    INTEGRATED = "integrated"
    EXPORTED = "exported"   # tool absent — package produced instead
    ERROR = "error"


class KStackRun(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    status: KStackStatus = KStackStatus.PREPARED
    inputPath: str = ""
    outputDir: str = ""
    packagePath: str = ""     # exportable package when tool absent
    logs: list[str] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    generatedFiles: list[str] = Field(default_factory=list)
