"""Auxiliary requirement inputs: CAN database (DBC), diagnostic identifiers
(DID list), diagnostic trouble codes (DTC list) and a controller datasheet (PDF).
Optional uploads that feed communication, diagnostics and MCAL generation."""
from __future__ import annotations

from pydantic import BaseModel, Field

from app.models.project import utcnow_iso

AUX_KINDS = ("dbc", "did", "dtc", "datasheet")


class AuxInput(BaseModel):
    kind: str                     # dbc | did | dtc | datasheet
    filename: str
    bytes: int = 0
    textChars: int = 0
    uploadedAt: str = Field(default_factory=utcnow_iso)
