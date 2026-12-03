"""Phase 14 toolchain/IDE endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from app.models.toolchain import IdeKind, ToolchainProject
from app.services.toolchain_service import IdeNotChosen, NoCode, ToolchainService

router = APIRouter(prefix="/api/projects", tags=["toolchain"])


def get_toolchain_service() -> ToolchainService:
    return ToolchainService()


@router.get("/{project_id}/toolchain", response_model=ToolchainProject | None)
def get_toolchain(project_id: str, svc: ToolchainService = Depends(get_toolchain_service)):
    return svc.get(project_id)


@router.post("/{project_id}/toolchain/generate", response_model=ToolchainProject)
def generate(
    project_id: str,
    ide: IdeKind | None = None,
    svc: ToolchainService = Depends(get_toolchain_service),
):
    try:
        return svc.generate(project_id, ide)
    except NoCode as e:
        raise HTTPException(status_code=409, detail=str(e))
    except IdeNotChosen as e:
        # engineer must choose the IDE/toolchain first — no generic project
        raise HTTPException(status_code=409, detail=str(e))
