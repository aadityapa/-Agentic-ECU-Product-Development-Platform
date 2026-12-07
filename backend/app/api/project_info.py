"""Project information and the project's own documents (Project Configuration > Project setup).

Access is the same as for every project route: AuthGuard lets only the project's owner (or the administrator)
reach a path that names the project. The documents live under /project-docs: /documents is the requirement files.
"""
from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, UploadFile

from app.services import project_info as info_svc
from app.services.project_info import ProjectDocument, ProjectInfo
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["project-info"])


def _exists(project_id: str) -> None:
    try:
        store.load(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found") from None


@router.get("/{project_id}/info", response_model=ProjectInfo)
def get_info(project_id: str) -> ProjectInfo:
    _exists(project_id)
    return info_svc.load(project_id)


@router.put("/{project_id}/info", response_model=ProjectInfo)
def put_info(project_id: str, body: ProjectInfo) -> ProjectInfo:
    _exists(project_id)
    return info_svc.save(project_id, body)


@router.get("/{project_id}/project-docs", response_model=dict[str, list[ProjectDocument]])
def list_docs(project_id: str) -> dict[str, list[ProjectDocument]]:
    _exists(project_id)
    return info_svc.list_documents(project_id)


@router.post("/{project_id}/project-docs/{slot}", response_model=list[ProjectDocument])
async def add_docs(project_id: str, slot: str, files: list[UploadFile] = File(...)) -> list[ProjectDocument]:
    _exists(project_id)
    if slot not in info_svc.SLOTS:
        raise HTTPException(status_code=400, detail=f"Unknown document slot: {slot}.")
    read: list[tuple[str, bytes]] = []
    total = 0
    for f in files:
        data = await f.read()
        total += len(data)
        if total > info_svc.MAX_UPLOAD:
            raise HTTPException(status_code=413, detail="The files are larger than 50 MB together.")
        read.append((f.filename or "upload", data))
    try:
        return [info_svc.add_document(project_id, slot, name, data) for name, data in read]
    except info_svc.DocumentError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@router.delete("/{project_id}/project-docs/{slot}/{name}", status_code=204)
def remove_doc(project_id: str, slot: str, name: str) -> None:
    _exists(project_id)
    try:
        info_svc.remove_document(project_id, slot, name)
    except info_svc.DocumentError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="No such document.") from None
