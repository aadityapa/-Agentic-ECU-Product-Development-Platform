"""System Engineering stages of a project (KARNEX, 2026-12-08): Collect system specifications -> Analysis -> Sync ->
HW Signals -> System architecture. The studio works each stage's state out from what was done and for which input
(``frontend/src/components/Tabs/sysStages.ts``) and keeps it here, with those inputs' keys, in ``syseng_stages.json``,
so the progress, the Baseline gate (``progress.syseng_gates``) and every browser read the same state.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.core.config import settings
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["syseng-stages"])

FILE = "syseng_stages.json"
STAGES = ("specs", "analysis", "sync", "sysconfig", "sysarch")
STATES = ("off", "pending", "active", "done")


class StageInfo(BaseModel):
    state: str = "pending"
    done: int = Field(default=0, ge=0)
    total: int = Field(default=1, ge=0)
    text: str = Field(default="", max_length=300)


class StagesBody(BaseModel):
    keys: dict[str, str] = Field(default_factory=dict)
    stages: dict[str, StageInfo] = Field(default_factory=dict)
    issues: list[dict[str, Any]] | None = None


def _path(project_id: str) -> Path:
    try:
        store.load(project_id)
    except (ProjectNotFound, ValueError):
        raise HTTPException(status_code=404, detail="Project not found") from None
    return Path(settings.data_dir) / project_id / FILE


def read(project_dir: Path) -> dict:
    """The kept record of a project folder ({} when none)."""
    try:
        v = json.loads((Path(project_dir) / FILE).read_text(encoding="utf-8"))
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


@router.get("/{project_id}/syseng-stages")
def get_stages(project_id: str) -> dict | None:
    p = _path(project_id)
    return read(p.parent) or None


@router.put("/{project_id}/syseng-stages")
def put_stages(project_id: str, body: StagesBody) -> dict:
    p = _path(project_id)
    stages = {k: v.model_dump() for k, v in body.stages.items() if k in STAGES and v.state in STATES}
    for v in stages.values():
        v["done"] = min(v["done"], v["total"]) if v["total"] else 0
    rec: dict[str, Any] = {
        "keys": {k: str(v)[:20000] for k, v in body.keys.items() if k in ("analysed", "synced", "merged", "pinned", "arch")},
        "stages": stages,
        "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    if body.issues is not None:
        rec["issues"] = body.issues[:2000]
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(rec, indent=1), encoding="utf-8")
    tmp.replace(p)
    return rec
