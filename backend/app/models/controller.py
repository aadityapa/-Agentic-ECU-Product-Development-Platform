"""Phase 10 models — controller / processor / SoC recommendation."""
from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class ControllerRecommendation(BaseModel):
    manufacturer: str
    family: str
    part: str
    score: float
    features: list[str] = Field(default_factory=list)
    reason: str = ""
    limitations: list[str] = Field(default_factory=list)
    alternatives: list[str] = Field(default_factory=list)
    compiler: str = ""
    debugger: str = ""
    kstackCompatible: bool = True


class ControllerCriteria(BaseModel):
    ecuType: Optional[str] = None
    asil: str = "QM"
    needCan: bool = False
    needLin: bool = False
    needEth: bool = False
    security: bool = False
    flashKb: Optional[int] = None
    ramKb: Optional[int] = None


class ControllerResult(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    criteria: ControllerCriteria
    recommendations: list[ControllerRecommendation] = Field(default_factory=list)
    approvedPart: Optional[str] = None
