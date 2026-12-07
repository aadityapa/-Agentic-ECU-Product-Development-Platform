"""Project information: who the project is for, the contacts, the commercial and milestone dates, the technical
baseline, compliance targets, and the project's own documents (customer specifications, SOR, NDA, change requests).

Kept beside the project (``<data>/<id>/info.json``; documents under ``<data>/<id>/project_documents/<slot>/``).
Every field is optional; a project made before this has none and reads as all empty. The documents are kept as
they are: they are not requirement files and are never analysed as requirements.

What the studio already knows elsewhere is not stored here a second time: the MCU comes from the chosen ECU and
board, the networks from the Networks step. ``mcu`` and ``networks`` here only hold what the engineer plans before
the ECU set-up has them.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.core.config import settings

STATUSES = ("RFI", "RFQ", "Nominated", "Development", "SOP", "EOL")
SLOTS = ("customer_specs", "sor", "nda", "change_requests")
NETWORKS = ("CAN", "CAN FD", "LIN", "FlexRay", "Ethernet")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TEXT_MAX = 300
MAX_UPLOAD = 50 * 1024 * 1024          # per request, as for the IDE files


def _text(v: str) -> str:
    v = (v or "").strip()
    if len(v) > TEXT_MAX:
        raise ValueError(f"at most {TEXT_MAX} characters")
    return v


def _date(v: str) -> str:
    v = (v or "").strip()
    if v and not _DATE.match(v):
        raise ValueError("a date is written YYYY-MM-DD")
    if v:
        datetime.strptime(v, "%Y-%m-%d")       # a real day
    return v


class _Texts(BaseModel):
    @field_validator("*", mode="before")
    @classmethod
    def _clean(cls, v):  # noqa: N805
        return _text(v) if isinstance(v, str) or v is None else v


class Customer(_Texts):
    oem: str = ""
    plant: str = ""
    partNumber: str = ""
    projectCode: str = ""


class Contacts(_Texts):
    customerTechLead: str = ""
    customerPurchasing: str = ""
    ourProjectManager: str = ""
    ourSystemLead: str = ""
    ourQualityLead: str = ""
    ourSales: str = ""


class Commercial(BaseModel):
    rfiNumber: str = ""
    rfiDate: str = ""
    rfqNumber: str = ""
    rfqDate: str = ""
    quoteRef: str = ""
    targetPrice: str = ""
    annualVolumes: str = ""
    poRef: str = ""

    @field_validator("rfiNumber", "rfqNumber", "quoteRef", "targetPrice", "annualVolumes", "poRef", mode="before")
    @classmethod
    def _t(cls, v):  # noqa: N805
        return _text(v)

    @field_validator("rfiDate", "rfqDate", mode="before")
    @classmethod
    def _d(cls, v):  # noqa: N805
        return _date(v)


class Milestones(BaseModel):
    kickoff: str = ""
    aSample: str = ""
    bSample: str = ""
    cSample: str = ""
    dv: str = ""
    pv: str = ""
    ppap: str = ""
    sop: str = ""

    @field_validator("*", mode="before")
    @classmethod
    def _d(cls, v):  # noqa: N805
        return _date(v)


class Technical(BaseModel):
    mcu: str = ""                                   # only while the ECU set-up has none
    autosar: str = ""
    networks: list[Literal["CAN", "CAN FD", "LIN", "FlexRay", "Ethernet"]] = Field(default_factory=list)
    supplyVoltage: Literal["", "12 V", "24 V", "48 V"] = ""
    temperatureRange: str = ""

    @field_validator("mcu", "autosar", "temperatureRange", mode="before")
    @classmethod
    def _t(cls, v):  # noqa: N805
        return _text(v)


class Compliance(BaseModel):
    asil: Literal["", "QM", "A", "B", "C", "D"] = ""
    cybersecurity: Literal["", "Required", "Not required"] = ""
    aspice: Literal["", "Level 1", "Level 2", "Level 3"] = ""
    customerStandards: str = ""

    @field_validator("customerStandards", mode="before")
    @classmethod
    def _t(cls, v):  # noqa: N805
        return _text(v)


class ProjectInfo(BaseModel):
    projectCode: str = ""
    status: Literal["", "RFI", "RFQ", "Nominated", "Development", "SOP", "EOL"] = ""
    customer: Customer = Field(default_factory=Customer)
    contacts: Contacts = Field(default_factory=Contacts)
    commercial: Commercial = Field(default_factory=Commercial)
    milestones: Milestones = Field(default_factory=Milestones)
    technical: Technical = Field(default_factory=Technical)
    compliance: Compliance = Field(default_factory=Compliance)
    updatedAt: str = ""

    @field_validator("projectCode", mode="before")
    @classmethod
    def _code(cls, v):  # noqa: N805
        return _text(v)


class ProjectDocument(BaseModel):
    name: str
    size: int
    addedAt: str


def _dir(project_id: str) -> Path:
    return Path(settings.data_dir) / project_id


def load(project_id: str) -> ProjectInfo:
    p = _dir(project_id) / "info.json"
    try:
        return ProjectInfo.model_validate(json.loads(p.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return ProjectInfo()                       # none yet (or unreadable): all empty


def save(project_id: str, info: ProjectInfo) -> ProjectInfo:
    info = info.model_copy(update={"updatedAt": datetime.now(timezone.utc).isoformat()})
    d = _dir(project_id)
    d.mkdir(parents=True, exist_ok=True)
    (d / "info.json").write_text(info.model_dump_json(indent=2), encoding="utf-8")
    return info


# ---- documents ----

class DocumentError(ValueError):
    pass


def safe_name(name: str) -> str:
    """The file's own name, without any folder, with no character a file system refuses."""
    base = re.split(r"[\\/]", name or "")[-1].strip()
    base = re.sub(r'[<>:"|?*\x00-\x1f]', "_", base)
    if base in ("", ".", "..") or base.startswith("."):
        raise DocumentError("That file name cannot be used.")
    return base[:160]


def _slot_dir(project_id: str, slot: str) -> Path:
    if slot not in SLOTS:
        raise DocumentError(f"Unknown document slot: {slot}.")
    return _dir(project_id) / "project_documents" / slot


def list_documents(project_id: str) -> dict[str, list[ProjectDocument]]:
    out: dict[str, list[ProjectDocument]] = {}
    for slot in SLOTS:
        d = _slot_dir(project_id, slot)
        files = sorted((f for f in d.iterdir() if f.is_file()), key=lambda f: f.name.lower()) if d.is_dir() else []
        out[slot] = [ProjectDocument(name=f.name, size=f.stat().st_size,
                                     addedAt=datetime.fromtimestamp(f.stat().st_mtime, timezone.utc).isoformat())
                     for f in files]
    return out


def add_document(project_id: str, slot: str, name: str, data: bytes) -> ProjectDocument:
    d = _slot_dir(project_id, slot)
    d.mkdir(parents=True, exist_ok=True)
    target = d / safe_name(name)
    if target.resolve().parent != d.resolve():
        raise DocumentError("That file name cannot be used.")
    target.write_bytes(data)
    return ProjectDocument(name=target.name, size=len(data),
                           addedAt=datetime.fromtimestamp(target.stat().st_mtime, timezone.utc).isoformat())


def remove_document(project_id: str, slot: str, name: str) -> None:
    d = _slot_dir(project_id, slot)
    target = d / safe_name(name)
    if target.resolve().parent != d.resolve() or not target.is_file():
        raise FileNotFoundError(name)
    target.unlink()
