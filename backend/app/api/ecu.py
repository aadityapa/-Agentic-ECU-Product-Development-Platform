"""Guided ECU flow API — build-out (Stage 2), refinement (Stage 3), platform
recommendation + L1 requirements (Stage 4). All generic and AI-driven."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.models.ecu_build import (
    EcuExpansion,
    EcuRefinement,
    PlatformRecommendation,
)
from app.services.ecu_build_service import (
    EcuBuildService,
    EcuNotConfirmed,
    NoExpansion,
    NoRefinement,
)
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["ecu-build"])


def get_service() -> EcuBuildService:
    return EcuBuildService()


# ------------------------------ Stage 2 ------------------------------
class ItemSelection(BaseModel):
    id: str
    selected: bool | None = None
    quantity: int | None = None
    detail: str | None = None


class CategorySelection(BaseModel):
    id: str
    manualNote: str | None = None
    items: list[ItemSelection] = []


class SaveSelectionRequest(BaseModel):
    categories: list[CategorySelection] = []
    confirm: bool = False


class ExpandRequest(BaseModel):
    details: str | None = None


@router.post("/{project_id}/ecu/expand", response_model=EcuExpansion)
def expand(project_id: str, body: ExpandRequest | None = None, svc: EcuBuildService = Depends(get_service)):
    try:
        return svc.expand(project_id, details=body.details if body else None)
    except EcuNotConfirmed as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"ECU build-out failed: {e}")


@router.get("/{project_id}/ecu", response_model=EcuExpansion | None)
def get_expansion(project_id: str, svc: EcuBuildService = Depends(get_service)):
    return svc.get(project_id)


@router.post("/{project_id}/ecu/select", response_model=EcuExpansion)
def save_selection(project_id: str, body: SaveSelectionRequest, svc: EcuBuildService = Depends(get_service)):
    selections = {
        c.id: {
            "manualNote": c.manualNote,
            "items": {
                i.id: {k: v for k, v in (("selected", i.selected), ("quantity", i.quantity), ("detail", i.detail)) if v is not None}
                for i in c.items
            },
        }
        for c in body.categories
    }
    try:
        return svc.save_selection(project_id, selections, confirm=body.confirm)
    except NoExpansion as e:
        raise HTTPException(status_code=409, detail=str(e))


# ------------------------------ Stage 3 ------------------------------
class SegmentSave(BaseModel):
    id: str
    manualNote: str | None = None
    fields: dict[str, Any] = {}


class SaveRefinementRequest(BaseModel):
    segments: list[SegmentSave] = []
    confirm: bool = False


@router.post("/{project_id}/ecu/refine", response_model=EcuRefinement)
def refine(project_id: str, svc: EcuBuildService = Depends(get_service)):
    try:
        return svc.refine(project_id)
    except NoExpansion as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Refinement failed: {e}")


@router.get("/{project_id}/ecu/refinement", response_model=EcuRefinement | None)
def get_refinement(project_id: str, svc: EcuBuildService = Depends(get_service)):
    return svc.get_refinement(project_id)


@router.post("/{project_id}/ecu/refine/save", response_model=EcuRefinement)
def save_refinement(project_id: str, body: SaveRefinementRequest, svc: EcuBuildService = Depends(get_service)):
    segments = {
        s.id: {"manualNote": s.manualNote, "fields": s.fields}
        for s in body.segments
    }
    try:
        return svc.save_refinement(project_id, segments, confirm=body.confirm)
    except NoRefinement as e:
        raise HTTPException(status_code=409, detail=str(e))


# ------------------------------ Stage 4 ------------------------------
class OptionSelection(BaseModel):
    id: str
    selected: bool


class L1Edit(BaseModel):
    id: str | None = None
    text: str
    category: str | None = None


class SavePlatformRequest(BaseModel):
    options: list[OptionSelection] = []
    manualNote: str | None = None
    confirm: bool = False
    l1: list[L1Edit] | None = None


@router.post("/{project_id}/ecu/platform", response_model=PlatformRecommendation)
def recommend_platform(project_id: str, svc: EcuBuildService = Depends(get_service)):
    try:
        return svc.recommend_platform(project_id)
    except NoRefinement as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Platform recommendation failed: {e}")


@router.get("/{project_id}/ecu/platform", response_model=PlatformRecommendation | None)
def get_platform(project_id: str, svc: EcuBuildService = Depends(get_service)):
    return svc.get_platform(project_id)


@router.post("/{project_id}/ecu/platform/save", response_model=PlatformRecommendation)
def save_platform(project_id: str, body: SavePlatformRequest, svc: EcuBuildService = Depends(get_service)):
    selections: dict = {
        "options": {o.id: {"selected": o.selected} for o in body.options},
        "manualNote": body.manualNote,
    }
    if body.l1 is not None:
        selections["l1"] = [
            {"id": x.id, "text": x.text, "category": x.category} for x in body.l1
        ]
    try:
        return svc.save_platform(project_id, selections, confirm=body.confirm)
    except NoRefinement as e:
        raise HTTPException(status_code=409, detail=str(e))
