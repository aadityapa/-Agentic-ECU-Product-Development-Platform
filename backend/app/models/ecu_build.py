"""ECU build-out models across the guided dashboard flow.

Stage 2 — expand a confirmed ECU into its internal elements (sensors, actuators,
switches, communication, algorithms, outputs, features, diagnostics, safety,
security). Stage 3 — refine only the SELECTED elements into concrete per-segment
parameters. Stage 4 — recommend controller + toolchain and generate L1
requirements. Everything is generic across the automotive ECU domain and is
produced by the model, not a hard-coded catalogue.
"""
from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


# --------------------------- Stage 2: build-out ---------------------------
class EcuItem(BaseModel):
    id: str
    name: str
    quantity: Optional[int] = None       # recommended count (editable); None = N/A
    detail: Optional[str] = None         # free text, e.g. "500 kbit/s", "front axle"
    recommended: bool = True             # AI pre-selects recommended items
    selected: bool = True                # engineer's choice (defaults to recommended)
    rationale: Optional[str] = None


class EcuCategory(BaseModel):
    id: str
    label: str
    multiSelect: bool = True
    items: list[EcuItem] = Field(default_factory=list)
    manualNote: str = ""                 # per-category free-text (always available)


class EcuExpansion(BaseModel):
    projectId: str
    ecuType: str
    segment: Optional[str] = None
    provider: str = "mock"
    model: Optional[str] = None
    createdAt: str = Field(default_factory=utcnow_iso)
    categories: list[EcuCategory] = Field(default_factory=list)
    confirmed: bool = False


# --------------------------- Stage 3: refinement ---------------------------
class RefineField(BaseModel):
    id: str
    label: str
    type: str = "text"                   # text | number | boolean | select
    value: Any = None
    options: list[str] = Field(default_factory=list)
    unit: Optional[str] = None
    rationale: Optional[str] = None


class RefineSegment(BaseModel):
    id: str
    label: str
    fields: list[RefineField] = Field(default_factory=list)
    manualNote: str = ""                 # always-present per-segment free text


class EcuRefinement(BaseModel):
    projectId: str
    ecuType: str
    provider: str = "mock"
    model: Optional[str] = None
    createdAt: str = Field(default_factory=utcnow_iso)
    segments: list[RefineSegment] = Field(default_factory=list)
    confirmed: bool = False


# --------------------- Stage 4: platform + L1 requirements ---------------------
class PlatformOption(BaseModel):
    id: str
    name: str
    kind: str                            # controller | compiler | debugger | os | config | rtos | other
    detail: Optional[str] = None
    rationale: Optional[str] = None
    recommended: bool = True
    selected: bool = True


class L1Requirement(BaseModel):
    id: str
    text: str
    category: Optional[str] = None


class PlatformRecommendation(BaseModel):
    projectId: str
    ecuType: str
    provider: str = "mock"
    model: Optional[str] = None
    createdAt: str = Field(default_factory=utcnow_iso)
    controllers: list[PlatformOption] = Field(default_factory=list)
    toolchain: list[PlatformOption] = Field(default_factory=list)
    l1Requirements: list[L1Requirement] = Field(default_factory=list)
    manualNote: str = ""
    confirmed: bool = False
