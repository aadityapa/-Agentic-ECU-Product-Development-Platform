"""Phase 11 KStack endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.kstack import KStackRun
from app.services.kstack_service import KStackService

router = APIRouter(prefix="/api/projects", tags=["kstack"])


def get_kstack_service() -> KStackService:
    return KStackService()


@router.get("/{project_id}/kstack", response_model=KStackRun | None)
def get_run(project_id: str, svc: KStackService = Depends(get_kstack_service)):
    return svc.get(project_id)


@router.post("/{project_id}/kstack/run", response_model=KStackRun)
def run(project_id: str, svc: KStackService = Depends(get_kstack_service)):
    return svc.run(project_id)
