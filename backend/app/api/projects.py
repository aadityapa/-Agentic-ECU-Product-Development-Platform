"""Project lifecycle REST endpoints.

The frontend talks only to these. No secret ever crosses this boundary; the
Project model has no secret fields.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from app.models.project import (
    CreateProjectRequest,
    Project,
    ProjectSetup,
    ProjectSnapshot,
    ProjectStatus,
    ProjectSummary,
    RenameProjectRequest,
)
from app.services.project_service import ProjectService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["projects"])


def get_service() -> ProjectService:
    # Overridable in tests via dependency_overrides.
    return ProjectService()


@router.get("", response_model=list[ProjectSummary])
def list_projects(svc: ProjectService = Depends(get_service)):
    return svc.list_projects()


@router.post("", response_model=Project, status_code=201)
def create_project(
    body: CreateProjectRequest, svc: ProjectService = Depends(get_service)
):
    return svc.create(body.name)


@router.get("/{project_id}", response_model=Project)
def get_project(project_id: str, svc: ProjectService = Depends(get_service)):
    try:
        return svc.get(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.post("/{project_id}/open", response_model=Project)
def open_project(project_id: str, svc: ProjectService = Depends(get_service)):
    try:
        return svc.open(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.put("/{project_id}", response_model=Project)
def save_project(
    project_id: str, project: Project, svc: ProjectService = Depends(get_service)
):
    if project.id != project_id:
        raise HTTPException(status_code=400, detail="Project id mismatch")
    return svc.save(project)


@router.put("/{project_id}/setup", response_model=Project)
def update_setup(
    project_id: str,
    setup: ProjectSetup,
    svc: ProjectService = Depends(get_service),
):
    try:
        return svc.update_setup(project_id, setup)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.get("/{project_id}/snapshot", response_model=ProjectSnapshot)
def get_snapshot(project_id: str, svc: ProjectService = Depends(get_service)):
    try:
        return svc.snapshot(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.patch("/{project_id}/name", response_model=Project)
def rename_project(
    project_id: str,
    body: RenameProjectRequest,
    svc: ProjectService = Depends(get_service),
):
    try:
        return svc.rename(project_id, body.name)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.patch("/{project_id}/status", response_model=Project)
def set_status(
    project_id: str,
    status: ProjectStatus,
    svc: ProjectService = Depends(get_service),
):
    try:
        return svc.set_status(project_id, status)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.post("/{project_id}/advance/{stage_id}", response_model=Project)
def advance_stage(
    project_id: str, stage_id: str, svc: ProjectService = Depends(get_service)
):
    try:
        return svc.advance_stage(project_id, stage_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    except KeyError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/{project_id}/close", response_model=Project)
def close_project(project_id: str, svc: ProjectService = Depends(get_service)):
    try:
        return svc.close(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, svc: ProjectService = Depends(get_service)):
    try:
        svc.delete(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


# ---- the set-up wizard as it was left: "Open existing project" goes back to the same step ----
_DRAFT = "wizard_draft.json"
_DRAFT_MAX = 8_000_000


def _draft_file(svc: ProjectService, project_id: str):
    try:
        svc.get(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    return svc.store.data_dir / project_id / _DRAFT


@router.get("/{project_id}/wizard-draft")
def get_wizard_draft(project_id: str, svc: ProjectService = Depends(get_service)):
    import json

    f = _draft_file(svc, project_id)
    try:
        return {"draft": json.loads(f.read_text(encoding="utf-8")) if f.is_file() else None}
    except ValueError:
        return {"draft": None}


@router.put("/{project_id}/wizard-draft")
def put_wizard_draft(project_id: str, body: dict, svc: ProjectService = Depends(get_service)):
    import json

    f = _draft_file(svc, project_id)
    draft = body.get("draft")
    if not isinstance(draft, dict):
        raise HTTPException(status_code=400, detail="No set-up to keep.")
    text = json.dumps(draft)
    if len(text) > _DRAFT_MAX:                       # without what the analysis read: it can be run again
        text = json.dumps({**draft, "scan": None, "analysis": None, "reqPhase": "add", "runs": [], "issues": []})
    f.write_text(text, encoding="utf-8")
    return {"kept": True}


@router.delete("/{project_id}/wizard-draft", status_code=204)
def delete_wizard_draft(project_id: str, svc: ProjectService = Depends(get_service)):
    f = _draft_file(svc, project_id)
    if f.is_file():
        f.unlink()
