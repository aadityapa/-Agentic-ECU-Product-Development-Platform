"""Phase 16 models — build and static-analysis results."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class BuildStatus(str, Enum):
    SUCCESS = "success"
    FAILED = "failed"
    SKIPPED = "skipped"   # toolchain absent


class Diagnostic(BaseModel):
    file: str = ""
    line: int | None = None
    severity: str = "error"  # error | warning
    message: str = ""


class BuildResult(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    status: BuildStatus = BuildStatus.SKIPPED
    compiler: str = ""
    compilerVersion: str = ""
    logs: list[str] = Field(default_factory=list)
    diagnostics: list[Diagnostic] = Field(default_factory=list)
    staticAnalysis: list[Diagnostic] = Field(default_factory=list)
    artifactPath: str = ""
    kind: str = "base"                 # base (pre-KStack) | full (post-KStack)
    kstackSourcesUsed: int = 0
