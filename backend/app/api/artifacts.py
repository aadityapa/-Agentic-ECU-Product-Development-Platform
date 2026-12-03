"""Phase 12 artifact endpoints."""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.models.artifact import ArtifactSet
from app.services.artifact_service import ArtifactService

router = APIRouter(prefix="/api/projects", tags=["artifacts"])


def get_artifact_service() -> ArtifactService:
    return ArtifactService()


@router.get("/{project_id}/artifacts", response_model=ArtifactSet | None)
def get_artifacts(project_id: str, svc: ArtifactService = Depends(get_artifact_service)):
    return svc.get(project_id)


@router.post("/{project_id}/artifacts/generate", response_model=ArtifactSet)
def generate(project_id: str, svc: ArtifactService = Depends(get_artifact_service)):
    return svc.generate(project_id)


@router.get("/{project_id}/artifacts/download/{name}")
def download(project_id: str, name: str, svc: ArtifactService = Depends(get_artifact_service)):
    result = svc.get(project_id)
    if not result:
        raise HTTPException(status_code=404, detail="No artifacts")
    art = next((a for a in result.artifacts if a.name == name), None)
    if not art or not Path(art.path).is_file():
        raise HTTPException(status_code=404, detail="Artifact not found")
    return FileResponse(art.path, filename=art.name)
