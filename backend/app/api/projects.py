"""Project lifecycle REST endpoints.

The frontend talks only to these. No secret ever crosses this boundary; the
Project model has no secret fields.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request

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
    import shutil

    f = _draft_file(svc, project_id)
    if f.is_file():
        f.unlink()
    shutil.rmtree(f.parent / _FILES, ignore_errors=True)


# ---- the set-up's own files (specification documents, DBC / LDF / CDD and other network files) ----
# A project being set up kept these only in the browser that added them (IndexedDB), so another PC or browser saw
# the file names and the analysis but no files: Analysis said "Every file is obsolete" and Sync had nothing
# (KARNEX, 2026-12-09, BYD_VCU). They are kept here as well: each file once (by the browser's id for it), with a
# manifest saying which list it belongs to (with its name, size, date and bus), so any browser builds them again.
_FILES = "wizard_files"
_FILE_MAX = 200_000_000
_LISTS = ("reqDocs", "reqOld", "dbc", "ldf", "cdd", "otherFiles")


def _files_dir(svc: ProjectService, project_id: str):
    return _draft_file(svc, project_id).parent / _FILES


def _blob_id(blob_id: str) -> str:
    import re

    if not re.fullmatch(r"[0-9a-z]{6,40}", blob_id):
        raise HTTPException(status_code=400, detail="Not a file id.")
    return blob_id


@router.get("/{project_id}/wizard-files")
def get_wizard_files(project_id: str, svc: ProjectService = Depends(get_service)):
    import json

    d = _files_dir(svc, project_id)
    have = sorted(p.stem for p in d.glob("*.bin")) if d.is_dir() else []
    m = d / "manifest.json"
    try:
        manifest = json.loads(m.read_text(encoding="utf-8")) if m.is_file() else None
    except ValueError:
        manifest = None
    return {"manifest": manifest, "have": have}


@router.put("/{project_id}/wizard-files/blob/{blob_id}")
async def put_wizard_file(project_id: str, blob_id: str, request: Request, svc: ProjectService = Depends(get_service)):
    d = _files_dir(svc, project_id)
    bid = _blob_id(blob_id)
    data = await request.body()
    if len(data) > _FILE_MAX:
        raise HTTPException(status_code=413, detail="The file is too large to keep.")
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f"{bid}.part"
    tmp.write_bytes(data)
    tmp.replace(d / f"{bid}.bin")
    return {"kept": True, "size": len(data)}


@router.get("/{project_id}/wizard-files/blob/{blob_id}")
def get_wizard_file(project_id: str, blob_id: str, svc: ProjectService = Depends(get_service)):
    from fastapi.responses import FileResponse

    f = _files_dir(svc, project_id) / f"{_blob_id(blob_id)}.bin"
    if not f.is_file():
        raise HTTPException(status_code=404, detail="File not kept.")
    return FileResponse(f, media_type="application/octet-stream")


@router.put("/{project_id}/wizard-files")
def put_wizard_files(project_id: str, body: dict, svc: ProjectService = Depends(get_service)):
    """The lists as the set-up has them now; every file must be kept first. Files no list names are dropped."""
    import json

    d = _files_dir(svc, project_id)
    manifest = body.get("manifest")
    if not isinstance(manifest, dict):
        raise HTTPException(status_code=400, detail="No file list.")
    clean: dict[str, list[dict]] = {}
    used: set[str] = set()
    for key in _LISTS:
        rows = manifest.get(key) or []
        if not isinstance(rows, list):
            raise HTTPException(status_code=400, detail=f"{key} is not a list.")
        out = []
        for r in rows:
            if not isinstance(r, dict):
                raise HTTPException(status_code=400, detail="Not a file entry.")
            bid = _blob_id(str(r.get("id", "")))
            if not (d / f"{bid}.bin").is_file():
                raise HTTPException(status_code=409, detail=f"{r.get('name') or bid} is not kept yet.")
            row = {"id": bid, "name": str(r.get("name", ""))[:500], "size": int(r.get("size") or 0),
                   "lastModified": int(r.get("lastModified") or 0), "type": str(r.get("type", ""))[:200]}
            if "channel" in r:
                row["channel"] = str(r.get("channel") or "")[:40]
            out.append(row)
            used.add(bid)
        clean[key] = out
    d.mkdir(parents=True, exist_ok=True)
    (d / "manifest.json").write_text(json.dumps(clean), encoding="utf-8")
    for p in d.glob("*.bin"):
        if p.stem not in used:
            p.unlink(missing_ok=True)
    return {"kept": True, "files": len(used)}
