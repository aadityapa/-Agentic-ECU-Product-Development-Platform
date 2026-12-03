"""Phase 16 build endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.build import BuildResult
from app.services.build_service import BuildService

router = APIRouter(prefix="/api/projects", tags=["build"])


def get_build_service() -> BuildService:
    return BuildService()


@router.get("/{project_id}/build", response_model=BuildResult | None)
def get_build(project_id: str, svc: BuildService = Depends(get_build_service)):
    return svc.get(project_id)


@router.post("/{project_id}/build/run", response_model=BuildResult)
def run_build(
    project_id: str,
    kind: str = "base",
    svc: BuildService = Depends(get_build_service),
):
    """kind='base' for the first build (app + RTE); kind='full' to rebuild after
    K-Stack has generated the BSW/MCAL configuration sources."""
    return svc.build(project_id, kind)
