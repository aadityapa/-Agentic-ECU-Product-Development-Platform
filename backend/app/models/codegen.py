"""Phase 13 models — generated source files."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class FileKind(str, Enum):
    HEADER = "header"
    SOURCE = "source"
    TEST = "test"
    BUILD = "build"
    DOC = "doc"


class GeneratedFile(BaseModel):
    path: str            # relative to the code root
    kind: FileKind
    requirementIds: list[str] = Field(default_factory=list)
    protectedRegions: int = 0
    preserved: bool = False   # user code was preserved on regeneration
    sizeBytes: int = 0


class CodeGenResult(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    codeRoot: str = ""
    files: list[GeneratedFile] = Field(default_factory=list)
    preservedFiles: int = 0
    productionReady: bool = False   # never claimed true on generation alone
