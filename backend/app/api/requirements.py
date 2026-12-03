"""Phase 7 structured requirement endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from pydantic import BaseModel

from app.models.requirement import (
    ApproveRequest,
    CommentRequest,
    Requirement,
    RequirementPatch,
)
from app.services import approval
from app.services.requirement_service import NoAnalysis, RequirementService


class ApprovalSummaryResponse(BaseModel):
    total: int
    approved: int
    draft: int
    rejected: int
    gateOpen: bool

router = APIRouter(prefix="/api/projects", tags=["requirements"])


def get_req_service() -> RequirementService:
    return RequirementService()


@router.get("/{project_id}/requirements", response_model=list[Requirement])
def list_requirements(project_id: str, svc: RequirementService = Depends(get_req_service)):
    return svc.list(project_id)


@router.post("/{project_id}/requirements/generate", response_model=list[Requirement])
def generate(project_id: str, svc: RequirementService = Depends(get_req_service)):
    try:
        return svc.generate(project_id)
    except NoAnalysis as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.patch("/{project_id}/requirements/{req_id}", response_model=Requirement)
def patch_requirement(
    project_id: str,
    req_id: str,
    body: RequirementPatch,
    svc: RequirementService = Depends(get_req_service),
):
    try:
        return svc.patch(project_id, req_id, body)
    except KeyError:
        raise HTTPException(status_code=404, detail="Requirement not found")


@router.post("/{project_id}/requirements/approve", response_model=list[Requirement])
def approve(
    project_id: str,
    body: ApproveRequest,
    svc: RequirementService = Depends(get_req_service),
):
    return svc.approve(project_id, body)


@router.get("/{project_id}/requirements/approval", response_model=ApprovalSummaryResponse)
def approval_summary(project_id: str):
    s = approval.summarize(project_id)
    return ApprovalSummaryResponse(
        total=s.total, approved=s.approved, draft=s.draft,
        rejected=s.rejected, gateOpen=s.gate_open,
    )


@router.post("/{project_id}/requirements/{req_id}/comment", response_model=Requirement)
def add_comment(
    project_id: str,
    req_id: str,
    body: CommentRequest,
    svc: RequirementService = Depends(get_req_service),
):
    try:
        return svc.add_comment(project_id, req_id, body.text, body.by)
    except KeyError:
        raise HTTPException(status_code=404, detail="Requirement not found")
