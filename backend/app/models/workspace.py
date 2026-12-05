"""Project folder, tool choice and K-Stack hand-over models."""
from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class ToolOption(BaseModel):
    id: str
    label: str
    path: str = ""                       # executable, "" when not found
    found: bool = False
    vendors: list[str] = Field(default_factory=list)   # MCU vendors it suits
    note: str = ""


class WorkspaceOptions(BaseModel):
    defaultLocation: str
    folders: list[dict] = Field(default_factory=list)  # [{key, name, purpose}]
    kstack: list[ToolOption] = Field(default_factory=list)
    platforms: list[ToolOption] = Field(default_factory=list)
    canBrowse: bool = False
    hosted: bool = False                 # the app runs on a server: project folders are on the engineer's PC
    scanned: Optional[dict] = None       # last "Check this computer": {computer, at, tools: [...]}


class PathCheckRequest(BaseModel):
    location: str
    name: str = ""


class PathCheck(BaseModel):
    ok: bool
    projectDir: str = ""
    exists: bool = False
    message: str = ""


class BrowseRequest(BaseModel):
    initial: str = ""
    title: str = "Choose a folder"


class BrowseResult(BaseModel):
    path: Optional[str] = None
    supported: bool = True
    message: str = ""


class FolderList(BaseModel):
    """One folder of the computer the app runs on, for the in-app folder chooser."""
    path: str = ""                 # "" = the list of drives / the top
    parent: Optional[str] = None   # None at the top
    folders: list[str] = Field(default_factory=list)
    drives: list[str] = Field(default_factory=list)
    home: str = ""
    message: str = ""


class DomainSuggestion(BaseModel):
    domain: str
    score: float = 0
    reason: str = ""
    ecuNos: list[int] = Field(default_factory=list)


class DomainSuggestRequest(BaseModel):
    name: str


class DomainSuggestResult(BaseModel):
    name: str
    suggestions: list[DomainSuggestion] = Field(default_factory=list)
    provider: str = "built-in"


class DbcFile(BaseModel):
    """A network or diagnostic description file given to K-Stack:
    DBC (CAN), LDF (LIN) or CDD (diagnostics)."""
    kind: str = "dbc"                    # dbc | ldf | cdd | other
    services: int = 0                    # cdd: diagnostic services found
    bitrate: str = ""                    # ldf: LIN speed, e.g. 19.2 kbit/s
    name: str                            # file name, e.g. Body_CAN.dbc
    path: str                            # copy kept in the user-data folder
    kstackPath: str = ""                 # copy in the K-Stack Input folder
    channel: str = "CAN0"
    network: str = ""
    nodes: list[str] = Field(default_factory=list)
    node: str = ""                       # the node this ECU plays in the DBC
    messages: int = 0
    signals: int = 0
    sha256: str = ""
    bytes: int = 0


class PortPinPlan(BaseModel):
    """One MCU pad as it is written into the K-Stack Port module."""
    mcuPin: str                          # package pin / ball from the HSIS
    pad: str                             # K-Stack pad name (PTE13) or pin id
    signal: str                          # board net name from the HSIS
    function: str = ""                   # HSIS "used as"
    description: str = ""
    kind: str = "system"                 # di, ai, hsOut, can … | system
    channel: int = 0
    role: str = "system"                 # channel | system
    used: bool = True
    direction: str = "IN"                # IN | OUT
    mode: str = "GPIO"
    muxSignal: str = ""
    level: str = "LOW"
    modeKnown: bool = True               # False: K-Stack does not list the mux
    connector: str = ""                  # connector pin(s) this pad serves
    label: str = ""                      # the engineer's signal name
    deviation: str = ""                  # accepted on a pin whose HSIS function does not suit the signal


class CreateWorkspaceRequest(BaseModel):
    location: str                        # parent folder the project folder goes in
    workspaceLocation: str = ""          # "" = inside the project folder
    kstackExe: str = ""
    platformId: str = ""
    platformExe: str = ""
    # tool chain the engineer states for the project
    workspaceVersion: str = ""
    targetDevice: str = ""
    devicePackage: str = ""              # package of the target device, chosen from K-Stack's device data
    compiler: str = ""
    compilerVersion: str = ""
    sipPath: str = ""


class SetToolsRequest(BaseModel):
    kstackExe: str = ""
    platformId: str = ""
    platformExe: str = ""


class OpenToolRequest(BaseModel):
    target: str = "kstack"               # kstack | ide | folder


class OpenToolResult(BaseModel):
    ok: bool
    message: str = ""
    command: list[str] = Field(default_factory=list)


class CreatedItem(BaseModel):
    key: str
    title: str
    path: str = ""
    detail: str = ""
    ok: bool = True


class SyncResult(BaseModel):
    """What an input-file sync found in 01_User_Data and 02_KStack/Input."""
    added: list[str] = Field(default_factory=list)
    changed: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    at: str = Field(default_factory=utcnow_iso)

    @property
    def any(self) -> bool:
        return bool(self.added or self.changed or self.removed)


class GenerateResult(BaseModel):
    """One run of K-Stack's code generation from the command line."""
    ok: bool = False
    configured: bool = False             # a way to generate automatically exists
    method: str = ""                     # cli | ui
    steps: list[dict] = Field(default_factory=list)   # ui: [{name, ok, detail}]
    failed: int = 0                      # modules K-Stack reported as failed
    command: list[str] = Field(default_factory=list)
    returncode: int | None = None
    generated: int = 0                   # files written or changed in GenFolder
    log: list[str] = Field(default_factory=list)
    logFile: str = ""
    message: str = ""
    at: str = Field(default_factory=utcnow_iso)


class ProjectWorkspace(BaseModel):
    projectId: str
    projectName: str = ""
    root: str = ""                       # <location>/<project name>
    hosted: bool = False                 # root is the server's copy; the engineer's folder is clientRoot
    clientRoot: str = ""                 # the project folder on the engineer's PC (hosted only)
    kstackOnPc: bool = False             # K-Stack on the engineer's PC works in that folder's 02_KStack (hosted only)
    userData: str = ""
    kstack: str = ""
    workspace: str = ""
    aiData: str = ""
    kstackExe: str = ""
    platformId: str = ""
    platformLabel: str = ""
    platformExe: str = ""
    # stated by the engineer: workspaceVersion, targetDevice, compiler, compilerVersion, sipPath
    toolchain: dict[str, str] = Field(default_factory=dict)
    kpaPath: str = ""
    portXmlPath: str = ""
    ideProjectPath: str = ""
    genFolder: str = ""
    device: dict = Field(default_factory=dict)
    modules: list[str] = Field(default_factory=list)
    dbcFiles: list[DbcFile] = Field(default_factory=list)
    pinsConfigured: int = 0
    pinsTotal: int = 0
    pinsToCheck: int = 0
    items: list[CreatedItem] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)
    lastSync: Optional[SyncResult] = None        # last sync that changed something
    lastGenerate: Optional[GenerateResult] = None
    genFiles: int = 0                    # files currently in GenFolder
    generateConfigured: bool = False
    automation: str = "none"             # cli | ui | none: how code is generated automatically
    createdAt: str = Field(default_factory=utcnow_iso)
    updatedAt: str = Field(default_factory=utcnow_iso)
