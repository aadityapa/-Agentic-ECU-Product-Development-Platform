"""Phase 15 models — simulation (CANoe or equivalent) project."""
from __future__ import annotations

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class SimTestCase(BaseModel):
    id: str
    name: str
    requirementIds: list[str] = Field(default_factory=list)
    stimulus: str = ""
    expected: str = ""


class SimulationProject(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    tool: str = "CANoe"
    toolPresent: bool = False
    nodes: list[str] = Field(default_factory=list)
    files: list[str] = Field(default_factory=list)
    testCases: list[SimTestCase] = Field(default_factory=list)
    packagePath: str = ""
