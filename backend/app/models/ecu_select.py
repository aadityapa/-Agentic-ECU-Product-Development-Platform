"""ECU catalogue selection + Karnex Open ECU variant matching models."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class IoRequirement(BaseModel):
    """Generic I/O an ECU typically needs (editable before matching)."""
    di: int = Field(default=0, ge=0)
    ai: int = Field(default=0, ge=0)
    wss: int = Field(default=0, ge=0)
    hsOut: int = Field(default=0, ge=0)
    lsOut: int = Field(default=0, ge=0)
    hbridge: int = Field(default=0, ge=0)
    pwmOut: int = Field(default=0, ge=0)   # analog outputs, delivered as PWM
    can: int = Field(default=0, ge=0)
    lin: int = Field(default=0, ge=0)
    ethernet: int = Field(default=0, ge=0)
    flexray: int = Field(default=0, ge=0)
    kline: int = Field(default=0, ge=0)
    specials: list[str] = Field(default_factory=list)


class CatalogEcu(BaseModel):
    no: int
    category: str
    name: str
    abbr: Optional[str] = None
    primaryFunction: str = ""
    typicalApplication: str = ""
    implementationNote: str = ""
    priority: str = ""
    aliases: list[str] = Field(default_factory=list)
    requirement: IoRequirement = Field(default_factory=IoRequirement)


class KarnexVariant(BaseModel):
    id: str
    name: str
    tier: str
    source: str
    mcu: str
    mcuVendor: str = ""
    mcuAssumed: bool = False
    supply: str = ""
    dedicated: bool = False
    pwmDedicated: bool = False           # PWM outputs have pins of their own
    resources: dict[str, int] = Field(default_factory=dict)
    features: list[str] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)
    connectors: list[dict] = Field(default_factory=list)   # HSIS pinout
    peripherals: list[dict] = Field(default_factory=list)  # MCU peripherals on offer
    custom: bool = False                 # added from an HSIS document, not built in
    # the board's schematic as the engineer uploaded it with the HSIS (file name; kept beside the board's data,
    # GET /api/karnex-variants/{id}/schematic). Not read yet: the board data comes from the HSIS
    schematic: str = ""
    # MCU pins behind each connector channel, "kind:order" -> [{mcuPin, pad, signal, function}]
    mcuMap: dict[str, list[dict]] = Field(default_factory=dict)


class HsisImport(BaseModel):
    """A board read from an HSIS document: shown before it is added."""
    variant: KarnexVariant
    saved: bool = False
    replaces: bool = False               # a board with this name was added before
    pins: int = 0
    mcuPins: int = 0
    unknown: list[str] = Field(default_factory=list)
    summary: list[str] = Field(default_factory=list)


class ResourceCheck(BaseModel):
    key: str
    label: str
    required: int
    available: int
    ok: bool


class VariantMatch(BaseModel):
    variantId: str
    variantName: str
    tier: str
    mcu: str
    # full | external | partial | not_applicable
    status: str
    score: int = 0                       # 0-100 coverage of the countable I/O
    checks: list[ResourceCheck] = Field(default_factory=list)
    gaps: list[str] = Field(default_factory=list)            # I/O shortfalls
    externalNeeds: list[str] = Field(default_factory=list)   # hardware off-board
    reason: str = ""
    recommended: bool = False


class MatchResult(BaseModel):
    ecu: CatalogEcu
    requirement: IoRequirement
    matches: list[VariantMatch] = Field(default_factory=list)
    recommendedVariantId: Optional[str] = None
    summary: str = ""


class CustomEcu(BaseModel):
    """An ECU the engineer described themselves (not in the 150-row catalogue).
    It travels with ecuNo = 0."""
    name: str
    domain: str = "Custom"
    primaryFunction: str = ""


class ScannedDocument(BaseModel):
    name: str
    ok: bool = True
    skipped: bool = False                # opened, but a kind that holds no text (a program, a video)
    chars: int = 0
    error: str = ""


class RequirementEvidence(BaseModel):
    """One count taken from a requirement document, with the sentence it came from."""
    key: str
    label: str
    value: int
    quote: str = ""
    document: str = ""
    assumed: bool = False               # the network is only named: one channel assumed


class RequirementSignal(BaseModel):
    """One named input or output from a requirement document or load sheet."""
    id: str
    name: str
    kind: str                            # di, ai, wss, hsOut, ... or "other" when not recognised
    device: str = ""                     # what is wired to it
    option: str = ""                     # the wizard's choice for that device ("Solenoid valve")
    details: str = ""                    # type, current, level as the document states them
    pin: str = ""                        # connector pin the document asks for
    mcuPin: str = ""                     # MCU pin / port the document asks for
    direction: str = ""
    document: str = ""
    quote: str = ""                      # where it was found: sentence, or sheet and row
    source: str = ""                     # table | ai
    # what the table states about it, by column: type (electrical type), min, max, resolution, unit,
    # sampling (sampling / debounce), init, description. Checked against the configuration later.
    spec: dict[str, str] = Field(default_factory=dict)


class ScanApplication(BaseModel):
    """An application (software function) the documents describe, for the analysis screen."""
    name: str
    inputs: list[str] = Field(default_factory=list)
    outputs: list[str] = Field(default_factory=list)
    # the bus of each input / output, in the same order: hw | can | lin | net (added; older clients ignore it)
    inputVia: list[str] = Field(default_factory=list)
    outputVia: list[str] = Field(default_factory=list)
    # from a feature specification (0 / "" otherwise)
    requirements: int = 0
    asil: str = ""
    dtcs: int = 0
    purpose: str = ""
    # what each input / output is, same order as inputs / outputs
    inputInfo: list[str] = Field(default_factory=list)
    outputInfo: list[str] = Field(default_factory=list)
    # the state machine the document defines: [{name, description}], [{id, source, target, condition, action}]
    states: list[dict] = Field(default_factory=list)
    transitions: list[dict] = Field(default_factory=list)
    note: str = ""                       # open point the document states for it
    document: str = ""


class NetworkSignal(BaseModel):
    name: str
    message: str = ""                    # message / frame / PDU it is in
    sender: str = ""                     # the node that transmits it
    receivers: list[str] = Field(default_factory=list)


class NetworkNode(BaseModel):
    name: str
    tx: int = 0                          # signals it sends
    rx: int = 0                          # signals it receives


class NetworkDoc(BaseModel):
    """A network description: a DBC / LDF (.kdbc / .kldf) or a communication-matrix sheet."""
    document: str
    where: str = ""                      # the sheet of a matrix
    kind: str = "dbc"                    # dbc | ldf | matrix
    bus: str = "CAN"                     # CAN | LIN
    nodes: list[str] = Field(default_factory=list)
    nodeList: list[NetworkNode] = Field(default_factory=list)
    signals: list[NetworkSignal] = Field(default_factory=list)
    suggested: str = ""                  # the node this ECU most likely is, from its name
    local: int = 0                       # matrix rows with no node at all: this ECU's own, not on the bus


class NetworkChoice(BaseModel):
    """Which node of a network description is this ECU, and what that gives it."""
    document: str
    where: str = ""
    bus: str = "CAN"
    node: str = ""                       # "" when the ECU is not on this network
    tx: list[str] = Field(default_factory=list)   # signals it sends: its outputs on the network
    rx: list[str] = Field(default_factory=list)   # signals it receives: its inputs from the network


class OverviewItem(BaseModel):
    """One counted fact about the package, with where it was counted."""
    group: str                           # Features | Network | Hardware | Software | Diagnostics
    label: str
    value: int
    source: str = ""                     # file and sheet
    note: str = ""                       # e.g. "a view of the same signals: not added to the totals"


class RequirementScan(BaseModel):
    overview: list[OverviewItem] = Field(default_factory=list)
    # rows of a matrix that name no node and no input/output type: internal variables of this ECU
    internals: list[str] = Field(default_factory=list)
    networks: list[NetworkDoc] = Field(default_factory=list)
    applications: list[ScanApplication] = Field(default_factory=list)
    documents: list[ScannedDocument] = Field(default_factory=list)
    signals: list[RequirementSignal] = Field(default_factory=list)
    requirement: dict[str, int] = Field(default_factory=dict)      # only what the documents state
    evidence: list[RequirementEvidence] = Field(default_factory=list)
    functions: list[str] = Field(default_factory=list)
    provider: str = ""


class MatchRequest(BaseModel):
    ecuNo: int
    requirement: Optional[IoRequirement] = None
    custom: Optional[CustomEcu] = None


class CanChannel(BaseModel):
    name: str = ""
    bitrate: str = "500 kbit/s"
    canFd: bool = False
    terminated: bool = True              # 120 ohm termination fitted in this ECU
    protocol: str = "Application"


class LinChannel(BaseModel):
    name: str = ""
    role: str = "Master"                 # Master | Slave
    bitrate: str = "19.2 kbit/s"
    nodes: int = Field(default=2, ge=0, le=16)


class PinSetup(BaseModel):
    """What the engineer wired to one connector pin (or channel)."""
    connector: str
    pin: str
    kind: str
    boardSignal: str = ""                # name on the Karnex board, e.g. IP-3
    label: str = ""                      # the engineer's signal name
    option: str = ""                     # per-kind setting (active level, load...)


class PeripheralSetup(BaseModel):
    """An MCU peripheral the software uses (SPI, I2C, FTM …) and how many."""
    id: str = ""                         # catalogue id; "" for the engineer's own
    name: str
    count: int = 1
    custom: bool = False
    note: str = ""


class PinDeviation(BaseModel):
    """A signal the engineer put on a pin whose HSIS function does not suit it,
    accepted on purpose. The pin keeps its HSIS function; this records the choice."""
    signal: str
    signalKind: str = ""                 # what the document says it is ("other": not recognised)
    channelKind: str = ""                # what the board pin is
    pins: list[str] = Field(default_factory=list)   # connector pins, "X2.A4"
    mcu: str = ""                        # the MCU pins and their HSIS functions
    level: str = "mismatch"              # mismatch | caution
    note: str = ""


class RequirementIssue(BaseModel):
    """Something the analysis of the requirement documents asks the engineer about."""
    id: str = ""
    severity: str = "check"              # must | check
    title: str
    detail: str = ""
    file: str = ""
    feature: str = ""
    status: str = "open"                 # open | answered | skipped
    response: str = Field(default="", max_length=2000)


class HardwareSetup(BaseModel):
    issues: list[RequirementIssue] = Field(default_factory=list)
    # the node this ECU is in each network description, with its Tx and Rx signals
    networkNodes: list[NetworkChoice] = Field(default_factory=list)
    domain: str = ""
    functions: list[str] = Field(default_factory=list)
    canChannels: list[CanChannel] = Field(default_factory=list)
    linChannels: list[LinChannel] = Field(default_factory=list)
    pins: list[PinSetup] = Field(default_factory=list)
    peripherals: list[PeripheralSetup] = Field(default_factory=list)
    deviations: list[PinDeviation] = Field(default_factory=list)
    # signals named in the documents that the engineer left out ("Do not consider")
    notConsidered: list[str] = Field(default_factory=list)
    # the hardware signals as finalized in the wizard (duplicates merged, names as typed), with what
    # the documents state about each: the configuration is checked against them
    signals: list[RequirementSignal] = Field(default_factory=list)
    # the main crystal on the board (Hz): from the HSIS, or entered by the engineer when the HSIS does
    # not state it. 0: not known (the clock plan then assumes one and says so)
    crystalHz: float = Field(default=0, ge=0, le=100e6)
    crystalSource: str = ""              # "hsis: <document>" | "engineer"
    # "Is the hardware board already fixed?" (Project setup / Collect system specifications):
    # "fixed" = the board was given; "decide" = Hardware Design picks or designs it; "" = not asked (older projects)
    boardMode: Literal["", "fixed", "decide"] = ""


class FunctionSuggestion(BaseModel):
    ecuNo: int
    functions: list[str] = Field(default_factory=list)
    provider: str = "built-in"           # "openai" when the AI answered
    model: Optional[str] = None


class ConfirmSelectionRequest(BaseModel):
    ecuNo: int
    requirement: Optional[IoRequirement] = None
    variantId: Optional[str] = None      # None = take the recommended variant
    hardware: Optional[HardwareSetup] = None
    custom: Optional[CustomEcu] = None


class EcuSelection(BaseModel):
    projectId: str
    ecuNo: int
    ecuName: str
    category: str
    requirement: IoRequirement
    matches: list[VariantMatch] = Field(default_factory=list)
    recommendedVariantId: Optional[str] = None
    variantId: str
    variantName: str
    mcu: str
    mcuOverride: bool = False            # the engineer stated another target device than the board's
    mcuPackage: str = ""                 # the package chosen from K-Stack's device data ("" = the board's)
    overridden: bool = False             # engineer picked a non-recommended variant
    hardware: HardwareSetup = Field(default_factory=HardwareSetup)
    custom: Optional[CustomEcu] = None
    # the engineer's answer to "Is the hardware board already fixed?" (copied from hardware.boardMode on save)
    boardMode: Literal["", "fixed", "decide"] = ""
    confirmedAt: str = Field(default_factory=utcnow_iso)


# ---- functions added in the wizard (AI suggestion or the engineer's own) ----
class KnownSignal(BaseModel):
    """A signal the requirement documents already define."""
    name: str
    via: str = ""                        # can | lin | hw | internal | net
    info: str = ""
    dir: str = "in"                      # in | out, as the ECU sees it


class FunctionSignal(BaseModel):
    name: str
    via: str = "internal"
    info: str = ""
    # "document": defined in the documents, taken as it is; "ai": new, suggested;
    # "reviewer": added by the reviewer; "changed": a document signal the reviewer changed
    source: str = "ai"


class FunctionIoRequest(BaseModel):
    function: str
    custom: Optional[CustomEcu] = None
    known: list[KnownSignal] = Field(default_factory=list)


class FunctionIo(BaseModel):
    function: str
    inputs: list[FunctionSignal] = Field(default_factory=list)
    outputs: list[FunctionSignal] = Field(default_factory=list)
    provider: str = "built-in"
    model: Optional[str] = None
    # a function of the documents that the reviewer corrected in the wizard
    edited: bool = False
    removed: list[FunctionSignal] = Field(default_factory=list)
    log: list[str] = Field(default_factory=list)          # what was changed, in the reviewer's words
    requirements: list[str] = Field(default_factory=list)  # requirements and preconditions the reviewer added
    document: str = ""                                    # the requirement document it comes from
    states: list[dict] = Field(default_factory=list)      # {name, description}
    transitions: list[dict] = Field(default_factory=list)  # {id, source, target, condition, action}


class UpdatedDocument(BaseModel):
    name: str
    basedOn: str = ""                    # the original it is a copy of ("" = a new document)
    note: str = ""
    content: str = ""                    # base64
