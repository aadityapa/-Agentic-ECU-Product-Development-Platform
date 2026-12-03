"""ECU catalogue selection + Karnex Open ECU variant matching models."""
from __future__ import annotations

from typing import Optional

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


class RequirementScan(BaseModel):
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


class HardwareSetup(BaseModel):
    domain: str = ""
    functions: list[str] = Field(default_factory=list)
    canChannels: list[CanChannel] = Field(default_factory=list)
    linChannels: list[LinChannel] = Field(default_factory=list)
    pins: list[PinSetup] = Field(default_factory=list)
    peripherals: list[PeripheralSetup] = Field(default_factory=list)
    deviations: list[PinDeviation] = Field(default_factory=list)
    # signals named in the documents that the engineer left out ("Do not consider")
    notConsidered: list[str] = Field(default_factory=list)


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
    overridden: bool = False             # engineer picked a non-recommended variant
    hardware: HardwareSetup = Field(default_factory=HardwareSetup)
    custom: Optional[CustomEcu] = None
    confirmedAt: str = Field(default_factory=utcnow_iso)
