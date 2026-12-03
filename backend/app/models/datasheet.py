"""Datasheet-derived MCU peripheral profile (P2)."""
from __future__ import annotations

from pydantic import BaseModel, Field


class Peripheral(BaseModel):
    name: str
    options: dict[str, str] = Field(default_factory=dict)  # keep ALL datasheet options
    present: bool = True
    source: str = "catalog"                                # datasheet | catalog | flag


class DatasheetProfile(BaseModel):
    projectId: str
    part: str = ""
    source: str = "catalog"          # datasheet | catalog
    datasheetChars: int = 0
    peripherals: list[Peripheral] = Field(default_factory=list)
