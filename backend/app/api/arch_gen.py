"""AI-driven architecture stage API (replaces the Architecture tab's behaviour).
Distinct `/ecu-arch` path so it doesn't collide with the legacy /architecture."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.models.ecu_arch import EcuArchitecture
from app.store.file_store import ProjectNotFound
from app.services.arch_gen_service import (
    ArchGenService,
    IdeNotChosen,
    NoArchitecture,
    PlatformNotConfirmed,
    QueriesUnresolved,
)

router = APIRouter(prefix="/api/projects", tags=["ecu-architecture"])


def get_service() -> ArchGenService:
    return ArchGenService()


class QueryAnswer(BaseModel):
    index: int
    answer: str


class AnswerRequest(BaseModel):
    answers: list[QueryAnswer] = []


class ArchSaveRequest(BaseModel):
    layerNotes: dict[str, str] | None = None
    swcs: list[Any] | None = None
    rte: list[Any] | None = None
    bsw: list[Any] | None = None
    mcal: list[Any] | None = None
    # engineer's explicit target — required before IDE project generation
    ide: str | None = None
    toolchain: list[str] | None = None
    comment: str | None = None
    confirm: bool = False


@router.get("/{project_id}/ecu-arch", response_model=EcuArchitecture | None)
def get_arch(project_id: str, svc: ArchGenService = Depends(get_service)):
    return svc.get(project_id)


@router.post("/{project_id}/ecu-arch/open")
def open_arch(project_id: str, svc: ArchGenService = Depends(get_service)):
    try:
        return svc.open_stage(project_id)
    except PlatformNotConfirmed as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/{project_id}/ecu-arch/from-stages", response_model=EcuArchitecture)
def from_stages(project_id: str, svc: ArchGenService = Depends(get_service)):
    """The architecture made from the earlier stages (baseline hardware and features, software requirements,
    Development Environment Setup): no AI, no questions."""
    try:
        return svc.from_stages(project_id)
    except (ProjectNotFound, ValueError) as e:
        raise HTTPException(status_code=404, detail="Project not found") from e


@router.post("/{project_id}/ecu-arch/queries", response_model=EcuArchitecture)
def raise_queries(project_id: str, svc: ArchGenService = Depends(get_service)):
    try:
        return svc.raise_queries(project_id)
    except PlatformNotConfirmed as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Query generation failed: {e}")


@router.post("/{project_id}/ecu-arch/queries/answer", response_model=EcuArchitecture)
def answer_queries(project_id: str, body: AnswerRequest, svc: ArchGenService = Depends(get_service)):
    try:
        return svc.answer_queries(project_id, {a.index: a.answer for a in body.answers})
    except NoArchitecture as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/{project_id}/ecu-arch/generate", response_model=EcuArchitecture)
def generate(project_id: str, svc: ArchGenService = Depends(get_service)):
    try:
        return svc.generate(project_id)
    except PlatformNotConfirmed as e:
        raise HTTPException(status_code=409, detail=str(e))
    except QueriesUnresolved as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Architecture generation failed: {e}")


@router.post("/{project_id}/ecu-arch/save", response_model=EcuArchitecture)
def save(project_id: str, body: ArchSaveRequest, svc: ArchGenService = Depends(get_service)):
    patch = body.model_dump(exclude_none=True)
    try:
        return svc.update(project_id, patch)
    except NoArchitecture as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.post("/{project_id}/ecu-arch/recheck", response_model=EcuArchitecture)
def recheck(project_id: str, body: ArchSaveRequest, svc: ArchGenService = Depends(get_service)):
    """Regenerate the architecture honouring the reviewer's check/uncheck + comments."""
    patch = body.model_dump(exclude_none=True)
    patch.pop("confirm", None)
    try:
        return svc.recheck(project_id, patch)
    except NoArchitecture as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Architecture recheck failed: {e}")


@router.post("/{project_id}/ecu-arch/artifacts", response_model=EcuArchitecture)
def artifacts(project_id: str, svc: ArchGenService = Depends(get_service)):
    try:
        return svc.generate_artifacts(project_id)
    except NoArchitecture as e:
        raise HTTPException(status_code=409, detail=str(e))
    except IdeNotChosen as e:
        # engineer must pick IDE/toolchain on the Architecture page first —
        # no generic project is ever generated
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Artifact generation failed: {e}")
