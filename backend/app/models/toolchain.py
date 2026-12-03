"""Phase 14 models — IDE/toolchain project generation."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso


class IdeKind(str, Enum):
    CMAKE = "cmake"
    KEIL = "keil"
    IAR = "iar"
    GCC = "gcc"
    MAKE = "make"
    ECLIPSE = "eclipse"
    STM32CUBEIDE = "stm32cubeide"
    S32DS = "s32ds"
    E2STUDIO = "e2studio"
    MPLAB = "mplab"
    VSCODE = "vscode"


# Map free-text IDE / toolchain names onto a known generator (substring match).
IDE_ALIASES: dict[str, IdeKind] = {
    "stm32cubeide": IdeKind.STM32CUBEIDE,
    "stm32": IdeKind.STM32CUBEIDE,
    "cubeide": IdeKind.STM32CUBEIDE,
    "s32 design": IdeKind.S32DS,
    "s32ds": IdeKind.S32DS,
    "s32": IdeKind.S32DS,
    "e2 studio": IdeKind.E2STUDIO,
    "e2studio": IdeKind.E2STUDIO,
    "mplab": IdeKind.MPLAB,
    "keil": IdeKind.KEIL,
    "uvision": IdeKind.KEIL,
    "mdk": IdeKind.KEIL,
    "iar": IdeKind.IAR,
    "embedded workbench": IdeKind.IAR,
    "ewarm": IdeKind.IAR,
    "vs code": IdeKind.VSCODE,
    "vscode": IdeKind.VSCODE,
    "eclipse": IdeKind.ECLIPSE,
    "cmake": IdeKind.CMAKE,
    "make": IdeKind.MAKE,
    "gcc": IdeKind.GCC,
}


def resolve_ide(*hints):
    """Pick an IdeKind from free-text hints (setup.ide, toolchain names...).

    Returns None when nothing matches — there is NO generic fallback. The
    engineer must choose the IDE/toolchain (Architecture page / project setup)
    before a project can be generated.
    """
    for hint in hints:
        if not hint:
            continue
        low = str(hint).strip().lower()
        for k in IdeKind:
            if low == k.value:
                return k
        for alias in sorted(IDE_ALIASES, key=len, reverse=True):
            if alias in low:
                return IDE_ALIASES[alias]
    return None


class FileChange(BaseModel):
    path: str
    action: str  # added | modified | preserved | backed_up


class ToolchainProject(BaseModel):
    projectId: str
    createdAt: str = Field(default_factory=utcnow_iso)
    ide: IdeKind
    compiler: str = ""
    part: str = ""
    changes: list[FileChange] = Field(default_factory=list)
    projectRoot: str = ""
