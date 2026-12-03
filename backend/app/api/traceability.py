"""Phase 19 traceability endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.traceability import ImpactReport, TraceMatrix
from app.services.traceability_service import TraceabilityService

router = APIRouter(prefix="/api/projects", tags=["traceability"])


def get_trace_service() -> TraceabilityService:
    return TraceabilityService()


@router.get("/{project_id}/traceability", response_model=TraceMatrix)
def matrix(project_id: str, svc: TraceabilityService = Depends(get_trace_service)):
    return svc.matrix(project_id)


@router.get("/{project_id}/traceability/impact/{requirement_id}", response_model=ImpactReport)
def impact(
    project_id: str, requirement_id: str, svc: TraceabilityService = Depends(get_trace_service)
):
    return svc.impact(project_id, requirement_id)
