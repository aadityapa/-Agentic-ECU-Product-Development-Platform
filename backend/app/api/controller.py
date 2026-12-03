"""Phase 10 controller recommendation endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.models.controller import ControllerResult
from app.services.controller_service import ControllerService

router = APIRouter(prefix="/api/projects", tags=["controller"])


def get_ctrl_service() -> ControllerService:
    return ControllerService()


class ApprovePartRequest(BaseModel):
    part: str


@router.get("/{project_id}/controller", response_model=ControllerResult | None)
def get_controller(project_id: str, svc: ControllerService = Depends(get_ctrl_service)):
    return svc.get(project_id)


@router.post("/{project_id}/controller/recommend", response_model=ControllerResult)
def recommend(project_id: str, svc: ControllerService = Depends(get_ctrl_service)):
    return svc.recommend(project_id)


@router.post("/{project_id}/controller/approve", response_model=ControllerResult)
def approve(
    project_id: str,
    body: ApprovePartRequest,
    svc: ControllerService = Depends(get_ctrl_service),
):
    try:
        return svc.approve(project_id, body.part)
    except KeyError:
        raise HTTPException(status_code=404, detail="No recommendations to approve")
