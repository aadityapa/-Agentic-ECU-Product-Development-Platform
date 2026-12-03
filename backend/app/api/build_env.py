"""Build-phase endpoints: detect installed IDE/toolchain/K-Stack and open them.

No compilation happens here — the engineer drives the IDE and K-Stack. A second
build after K-Stack generates BSW/MCAL; `/build/sync-ide` re-syncs the IDE
project file with the K-Stack-generated sources.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.build_env import BuildEnv, IdeSyncResult, OpenResult
from app.services.build_env_service import BuildEnvService

router = APIRouter(prefix="/api/projects", tags=["build-env"])


def get_service() -> BuildEnvService:
    return BuildEnvService()


@router.get("/{project_id}/build/env", response_model=BuildEnv)
def detect_env(project_id: str, svc: BuildEnvService = Depends(get_service)) -> BuildEnv:
    return svc.detect(project_id)


@router.post("/{project_id}/build/open", response_model=OpenResult)
def open_tools(project_id: str, svc: BuildEnvService = Depends(get_service)) -> OpenResult:
    return svc.open(project_id)


@router.post("/{project_id}/build/sync-ide", response_model=IdeSyncResult)
def sync_ide(project_id: str, svc: BuildEnvService = Depends(get_service)) -> IdeSyncResult:
    """Update the IDE project file to include everything K-Stack generated into
    src/bsw (module folders replace the stubs). Prompts a Keil reload if open."""
    return svc.sync_ide(project_id)
