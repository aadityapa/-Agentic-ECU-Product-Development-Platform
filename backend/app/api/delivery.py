"""Phase 22/23 — storage/recovery + final delivery endpoints."""
from __future__ import annotations

import io

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse

from app.services.recovery_service import RecoveryService
from app.services.report_service import ReportService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["delivery"])


def get_recovery() -> RecoveryService:
    return RecoveryService()


def get_reports() -> ReportService:
    return ReportService()


@router.post("/{project_id}/backup")
def backup(project_id: str, svc: RecoveryService = Depends(get_recovery)):
    try:
        return {"backup": svc.backup(project_id)}
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")


@router.get("/{project_id}/versions")
def versions(project_id: str, svc: RecoveryService = Depends(get_recovery)):
    return {"versions": svc.list_versions(project_id)}


@router.post("/{project_id}/restore")
def restore(project_id: str, backup: str, svc: RecoveryService = Depends(get_recovery)):
    try:
        svc.restore(project_id, backup)
        return {"restored": backup}
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Backup not found")


@router.get("/{project_id}/export")
def export_project(project_id: str, svc: RecoveryService = Depends(get_recovery)):
    try:
        data = svc.export_project(project_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    return StreamingResponse(io.BytesIO(data), media_type="application/zip",
                             headers={"Content-Disposition": f'attachment; filename="{project_id}.zip"'})


@router.post("/{project_id}/import")
async def import_project(
    project_id: str, file: UploadFile = File(...), svc: RecoveryService = Depends(get_recovery)
):
    svc.import_project(project_id, await file.read())
    return {"imported": project_id}


@router.get("/{project_id}/report/summary")
def report_summary(project_id: str, svc: ReportService = Depends(get_reports)):
    try:
        return {"summary": svc.summary(project_id)}
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.get("/{project_id}/delivery")
def delivery(project_id: str, svc: ReportService = Depends(get_reports)):
    try:
        data = svc.delivery_package(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    return StreamingResponse(io.BytesIO(data), media_type="application/zip",
                             headers={"Content-Disposition": f'attachment; filename="{project_id}_delivery.zip"'})
