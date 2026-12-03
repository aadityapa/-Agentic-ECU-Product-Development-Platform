"""Phase 19 models — traceability chain and impact analysis."""
from __future__ import annotations

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class TraceLink(BaseModel):
    requirementId: str
    group: str
    approval: str
    sourceStatementId: str | None = None
    sourceRefs: list[str] = Field(default_factory=list)
    swcs: list[str] = Field(default_factory=list)
    codeFiles: list[str] = Field(default_factory=list)
    testCases: list[str] = Field(default_factory=list)
    testStatus: str = "not_run"


class TraceMatrix(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    links: list[TraceLink] = Field(default_factory=list)

    @property
    def orphan_requirements(self) -> list[str]:
        return [l.requirementId for l in self.links if not l.testCases]


class ImpactReport(BaseModel):
    projectId: str
    requirementId: str
    affectedSwcs: list[str] = Field(default_factory=list)
    affectedCodeFiles: list[str] = Field(default_factory=list)
    affectedTests: list[str] = Field(default_factory=list)
    note: str = ""
