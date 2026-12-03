"""Build-phase environment model.

The Build phase does NOT compile in-app. It detects the installed IDE /
toolchain / K-Stack on the engineer's machine, surfaces the generated project +
ARXML paths, and (on request) opens the IDE and K-Stack so the engineer drives
the base build. A second build after K-Stack generates BSW/MCAL.

There is NO generic IDE fallback: when the project has no chosen IDE/toolchain
yet, `needsIde` is set so the UI sends the engineer to the Architecture page.
"""
from __future__ import annotations

from pydantic import BaseModel, Field


class DetectedTool(BaseModel):
    id: str
    label: str
    category: str            # ide | toolchain | kstack
    installed: bool = False
    path: str | None = None
    selected: bool = False   # matches the project's chosen toolchain/IDE
    note: str = ""


class BuildEnv(BaseModel):
    projectId: str
    os: str = "unknown"
    controller: str | None = None
    toolchain: list[str] = Field(default_factory=list)
    hasArtifacts: bool = False
    projectPath: str | None = None
    arxmlPath: str | None = None
    kstackBswPath: str | None = None
    tools: list[DetectedTool] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)   # ids of required-but-missing tools
    # True when no IDE/toolchain was chosen for the project — the UI must send
    # the engineer to the Architecture page (no generic Eclipse fallback).
    needsIde: bool = False
    # engineer's K-Stack workspace (Config XMLs, Input dir) + its .kpa project
    kstackWorkspace: str | None = None
    kstackProject: str | None = None


class IdeSyncResult(BaseModel):
    """Result of re-syncing the chosen IDE's project file(s) with the generated
    sources (run after K-Stack generated its module folders into src/bsw).
    IDE-agnostic — applies to whatever toolchain the engineer chose."""
    projectId: str
    updated: bool = False              # project file(s) rewritten
    files: int = 0                     # source/header entries now in the project
    ideRunning: bool = False           # chosen IDE open -> engineer must reload
    message: str = ""


class OpenResult(BaseModel):
    projectId: str
    opened: list[str] = Field(default_factory=list)    # labels of tools launched
    errors: list[str] = Field(default_factory=list)
    projectPath: str | None = None
    arxmlPath: str | None = None
    arxmlLoaded: list[str] = Field(default_factory=list)  # ARXML staged for K-Stack
