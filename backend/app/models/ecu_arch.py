"""AI-generated ECU architecture (AUTOSAR-style *layered* — the layering and
concepts, not a claim of full AUTOSAR compliance).

Layers: Application (SWCs) → RTE → BSW (services / ECU abstraction / complex
drivers) → MCAL (controller specific). SWCs carry runnables, port interfaces and
per-instance-memory (PIM) variables — the DaVinci-Developer concepts, expressed
originally. BSW modules carry ECUC-style configuration so they can be generated
as static code + config (DaVinci-Configurator style). Each layer has a free-text
manual box so the engineer can add anything the AI missed.
"""
from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


# --------------------------- Application layer (SWC) ---------------------------
class Runnable(BaseModel):
    name: str
    event: str = "TimingEvent"        # e.g. TimingEvent | DataReceivedEvent | InitEvent | OperationInvokedEvent
    periodMs: Optional[float] = None  # for TimingEvent
    description: Optional[str] = None
    logic: Optional[str] = None       # AI-described behaviour/algorithm for this runnable
    code: Optional[str] = None        # AI-implemented C body for this runnable (real code)


class PortInterface(BaseModel):
    name: str
    kind: str = "sender-receiver"     # sender-receiver | client-server
    direction: str = "provided"       # provided | required
    elements: list[str] = Field(default_factory=list)  # S/R data elements or C/S operations
    description: Optional[str] = None


class PimVariable(BaseModel):
    name: str
    type: str = "uint8"
    init: Optional[str] = None
    description: Optional[str] = None


class Swc(BaseModel):
    id: str
    name: str
    feature: Optional[str] = None     # the feature/function this SWC implements
    kind: str = "application"         # application | sensor | actuator | service
    runnables: list[Runnable] = Field(default_factory=list)
    ports: list[PortInterface] = Field(default_factory=list)
    pim: list[PimVariable] = Field(default_factory=list)
    description: Optional[str] = None
    selected: bool = True             # engineer includes/excludes this SWC
    note: str = ""                    # per-module manual entry


# ------------------------------------ RTE ------------------------------------
class RteConnection(BaseModel):
    fromRef: str                      # "SwcName.PortName"
    toRef: str                        # "SwcName.PortName"
    kind: str = "sender-receiver"
    description: Optional[str] = None


# ------------------------------------ BSW ------------------------------------
class ConfigParam(BaseModel):
    name: str
    value: Any = None
    description: Optional[str] = None


class BswModule(BaseModel):
    id: str
    name: str                         # e.g. Com, PduR, CanIf, Dcm, Dem, NvM, EcuM, Os, BswM
    category: str = "services"        # services | ecu_abstraction | complex_drivers
    static: bool = True               # static module code + config (DaVinci-Configurator style)
    config: list[ConfigParam] = Field(default_factory=list)
    description: Optional[str] = None
    selected: bool = True             # engineer includes/excludes this module
    note: str = ""                    # per-module manual entry


# ------------------------------------ MCAL ------------------------------------
class McalModule(BaseModel):
    id: str
    name: str                         # e.g. Can, Adc, Pwm, Dio, Port, Mcu, Spi, Gpt, Wdg
    controller: Optional[str] = None  # the target controller/SoC
    config: list[ConfigParam] = Field(default_factory=list)
    description: Optional[str] = None
    selected: bool = True             # engineer includes/excludes this module
    note: str = ""                    # per-module manual entry


# --------------------------- pre-arch clarification ---------------------------
class ArchQuery(BaseModel):
    """A doubt the AI raised about the engineer's manual entries, with a
    suggested answer and a slot for the engineer's own answer."""
    question: str
    suggestedAnswer: str = ""
    rationale: Optional[str] = None
    userAnswer: Optional[str] = None


# ---------------------------------- workspace ----------------------------------
class WorkspaceFile(BaseModel):
    path: str                         # relative path inside the generated project
    kind: str = "file"                # file | dir | config | source | project
    purpose: Optional[str] = None


class Workspace(BaseModel):
    toolchain: list[str] = Field(default_factory=list)
    controller: Optional[str] = None
    projectPath: Optional[str] = None      # where the scaffold was written (abs)
    kstackBswPath: Optional[str] = None     # where K-Stack should emit / where BSW static+config live
    files: list[WorkspaceFile] = Field(default_factory=list)
    notes: str = ""


# ------------------------------ generated artifacts ------------------------------
class GeneratedArtifact(BaseModel):
    path: str
    kind: str                         # arxml | bsw_source | bsw_config | mcal_config | project | rte
    module: Optional[str] = None
    bytes: int = 0


# --------------------------------- architecture ---------------------------------
class EcuArchitecture(BaseModel):
    projectId: str
    ecuType: Optional[str] = None
    controller: Optional[str] = None
    toolchain: list[str] = Field(default_factory=list)
    # Explicit IDE chosen by the engineer on the Architecture page. The IDE
    # project is generated for THIS IDE only — there is no generic fallback.
    ide: Optional[str] = None
    provider: str = "mock"
    model: Optional[str] = None
    createdAt: str = Field(default_factory=utcnow_iso)

    # pre-arch clarifications on the manual entries (must be resolved to generate)
    queries: list[ArchQuery] = Field(default_factory=list)
    queriesResolved: bool = False

    # the layered design
    swcs: list[Swc] = Field(default_factory=list)
    rte: list[RteConnection] = Field(default_factory=list)
    bsw: list[BswModule] = Field(default_factory=list)
    mcal: list[McalModule] = Field(default_factory=list)

    # per-layer free-text manual entries (application | rte | bsw | mcal)
    layerNotes: dict[str, str] = Field(default_factory=dict)

    workspace: Optional[Workspace] = None
    artifacts: list[GeneratedArtifact] = Field(default_factory=list)
    confirmed: bool = False

    # how it was made: "stages" = from the baseline's hardware and features, the software requirements and the
    # Development Environment Setup (app/generate/arch_from_stages.py); "ai" = the earlier AI flow
    source: str = "ai"
    inputs: dict[str, Any] = Field(default_factory=dict)      # what was read from each stage
    findings: list[dict[str, Any]] = Field(default_factory=list)
    builtAt: str = ""
    # every SWC port and the signal it carries: the network database signal (DBC / LDF), the finalized hardware signal
    # and its IoHwAb entry, Dcm / CanNm, or the SWC that writes it, with what to correct (app/generate/port_map.py)
    portMap: list[dict[str, Any]] = Field(default_factory=list)
    portSummary: dict[str, Any] = Field(default_factory=dict)
