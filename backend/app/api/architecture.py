"""Phase 9 architecture endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from app.models.architecture import Architecture
from app.services.approval import RequirementsNotApproved
from app.services.architecture_service import ArchitectureService

router = APIRouter(prefix="/api/projects", tags=["architecture"])


def get_arch_service() -> ArchitectureService:
    return ArchitectureService()


@router.get("/{project_id}/architecture", response_model=Architecture | None)
def get_architecture(project_id: str, svc: ArchitectureService = Depends(get_arch_service)):
    return svc.get(project_id)


@router.post("/{project_id}/architecture/generate", response_model=Architecture)
def generate(project_id: str, svc: ArchitectureService = Depends(get_arch_service)):
    try:
        return svc.generate(project_id)
    except RequirementsNotApproved as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/{project_id}/architecture/approve", response_model=Architecture)
def approve(project_id: str, svc: ArchitectureService = Depends(get_arch_service)):
    try:
        return svc.approve(project_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="No architecture to approve")
