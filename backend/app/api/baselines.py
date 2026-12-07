"""Milestones and System Engineering baselines: the project's milestones, frozen baselines of System Engineering,
their approval, comparison, and which baseline each downstream stage works on (with change requests).

Access is the same as for every project route: AuthGuard lets only the project's owner (or the administrator)
reach a path that names the project; approving also needs the named reviewer, the owner or the administrator.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.services import auth_service as auth
from app.services.baseline_service import BaselineConflict, BaselineError, BaselineService
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["baselines"])


def _svc() -> BaselineService:
    return BaselineService()


def _exists(project_id: str) -> None:
    try:
        store.load(project_id)
    except (ProjectNotFound, ValueError):
        raise HTTPException(status_code=404, detail="Project not found") from None


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except BaselineConflict as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except BaselineError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e


class MilestoneBody(BaseModel):
    name: str = Field(default="", max_length=60)
    date: str = ""
    status: str = "planned"
    after: str | None = None          # id of the milestone it goes after; "" = first; None = last


class MilestonePatch(BaseModel):
    name: str | None = Field(default=None, max_length=60)
    date: str | None = None
    status: str | None = None
    order: int | None = None


class CreateBody(BaseModel):
    milestoneId: str
    reason: str = Field(default="", max_length=500)
    kind: str = "minor"
    reviewer: str = Field(default="", max_length=80)
    waiver: str = Field(default="", max_length=1000)
    version: str = ""


class ApproveBody(BaseModel):
    comment: str = Field(default="", max_length=500)


class StageBody(BaseModel):
    baselineId: str
    reason: str = Field(default="", max_length=500)


@router.get("/{project_id}/baselines")
def get_baselines(project_id: str) -> dict:
    _exists(project_id)
    return _run(_svc().view, project_id)


@router.post("/{project_id}/baselines/milestones")
def add_milestone(project_id: str, body: MilestoneBody) -> dict:
    _exists(project_id)
    _run(_svc().add_milestone, project_id, body.name, body.date, body.status, body.after)
    return _svc().view(project_id)


@router.post("/{project_id}/baselines/milestones/defaults")
def default_milestones(project_id: str) -> dict:
    _exists(project_id)
    _run(_svc().default_milestones, project_id)
    return _svc().view(project_id)


@router.put("/{project_id}/baselines/milestones/{milestone_id}")
def update_milestone(project_id: str, milestone_id: str, body: MilestonePatch) -> dict:
    _exists(project_id)
    _run(_svc().update_milestone, project_id, milestone_id, body.name, body.date, body.status, body.order)
    return _svc().view(project_id)


@router.delete("/{project_id}/baselines/milestones/{milestone_id}")
def delete_milestone(project_id: str, milestone_id: str) -> dict:
    _exists(project_id)
    _run(_svc().delete_milestone, project_id, milestone_id)
    return _svc().view(project_id)


@router.post("/{project_id}/baselines")
def create_baseline(project_id: str, body: CreateBody) -> dict:
    _exists(project_id)
    b = _run(_svc().create, project_id, body.milestoneId, body.reason, body.kind, body.reviewer, body.waiver,
             _who(), body.version)
    return {"baseline": {k: v for k, v in b.items() if k != "items"}, "state": _svc().view(project_id)}


@router.get("/{project_id}/baselines/compare")
def compare(project_id: str, from_: str = Query("", alias="from"), to: str = "draft") -> dict:
    """What changed from one baseline to another, or to the live draft (to=draft), with the impact per stage."""
    _exists(project_id)
    if not from_:
        raise HTTPException(status_code=400, detail="Say which baseline to compare from (from=).")
    return _run(_svc().compare, project_id, from_, to or "draft")


@router.post("/{project_id}/baselines/{baseline_id}/approve")
def approve(project_id: str, baseline_id: str, body: ApproveBody | None = None) -> dict:
    _exists(project_id)
    b = _run(_svc().approve, project_id, baseline_id, auth.current_user.get(), (body or ApproveBody()).comment)
    return {"baseline": {k: v for k, v in b.items() if k != "items"}, "state": _svc().view(project_id)}


@router.get("/{project_id}/baselines/{baseline_id}/files")
def frozen_files(project_id: str, baseline_id: str) -> list[dict]:
    """The requirement documents and network / diagnostic files the baseline froze (read-only copies)."""
    _exists(project_id)
    return _run(_svc().frozen_files, project_id, baseline_id)


@router.get("/{project_id}/baselines/{baseline_id}/files/{sha}")
def frozen_file(project_id: str, baseline_id: str, sha: str, inline: bool = False):
    """One frozen file, as it was when the baseline was taken: a download (or shown in the browser, ``inline=1``)."""
    _exists(project_id)
    path, name = _run(_svc().frozen_path, project_id, baseline_id, sha)
    return FileResponse(path, filename=name, media_type="application/octet-stream" if not inline else None,
                        content_disposition_type="inline" if inline else "attachment",
                        headers={"Cache-Control": "private, max-age=31536000, immutable"})


@router.put("/{project_id}/baselines/stages/{stage}")
def select_stage(project_id: str, stage: str, body: StageBody) -> dict:
    _exists(project_id)
    cr = _run(_svc().select_stage, project_id, stage, body.baselineId, body.reason, _who())
    return {"cr": cr, "state": _svc().view(project_id)}
