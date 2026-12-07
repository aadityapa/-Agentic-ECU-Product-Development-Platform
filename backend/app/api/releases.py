"""Software releases marked with their System Engineering baseline (Release software area, Software Design).

Access is the same as for every project route (AuthGuard: the project's owner or the administrator).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.services import auth_service as auth
from app.services.release_service import ReleaseError, ReleaseService
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["releases"])


def _svc() -> ReleaseService:
    return ReleaseService()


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
    except ReleaseError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e


class VersionBody(BaseModel):
    version: str = Field(max_length=40)


class CreateBody(BaseModel):
    buildId: str = Field(max_length=80)
    notes: str = Field(default="", max_length=4000)


class FlashBody(BaseModel):
    jobId: str = Field(default="", max_length=80)
    state: str = Field(default="", max_length=40)
    channel: str = Field(default="", max_length=40)


@router.get("/{project_id}/releases")
def get_releases(project_id: str) -> dict:
    """The releases, the recent builds (with their baseline and whether a release can be made), the version the next
    build compiles in and Software Design's baseline now."""
    _exists(project_id)
    return _run(_svc().view, project_id)


@router.put("/{project_id}/releases/next-version")
def next_version(project_id: str, body: VersionBody) -> dict:
    _exists(project_id)
    _run(_svc().set_next_version, project_id, body.version)
    return _svc().view(project_id)


@router.post("/{project_id}/releases")
def create_release(project_id: str, body: CreateBody) -> dict:
    """A release from a passed build whose baseline is Approved; it never changes afterwards."""
    _exists(project_id)
    rel = _run(_svc().create, project_id, body.buildId, body.notes, _who())
    return {"release": rel, "state": _svc().view(project_id)}


@router.get("/{project_id}/releases/{release_id}/files/{name}")
def release_file(project_id: str, release_id: str, name: str):
    _exists(project_id)
    path = _run(_svc().file_path, project_id, release_id, name)
    return FileResponse(path, filename=name, media_type="application/octet-stream")


@router.post("/{project_id}/releases/{release_id}/flashes")
def record_flash(project_id: str, release_id: str, body: FlashBody) -> dict:
    """K-Flash flashed this release (the page reports the job); added to the release's own flash log."""
    _exists(project_id)
    return _run(_svc().record_flash, project_id, release_id, body.model_dump(), _who())
