"""Phase 12 (subset) — export endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.services.export_service import ExportService
from app.services.project_service import ProjectService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["export"])


def get_export_service() -> ExportService:
    return ExportService()


@router.post("/{project_id}/export/xlsx")
def export_requirements(
    project_id: str, svc: ExportService = Depends(get_export_service)
):
    try:
        project = ProjectService().get(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    path = svc.requirement_workbook(project_id, project.name)
    return FileResponse(
        path,
        filename=f"{project.name}_requirements.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
