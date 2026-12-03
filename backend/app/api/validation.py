"""Phase 6 validation endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from app.models.issue import ResolveRequest, ValidationIssue
from app.services.validation_service import (
    IgnoreNeedsJustification,
    ValidationService,
)
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["validation"])


def get_validation_service() -> ValidationService:
    return ValidationService()


@router.post("/{project_id}/validate", response_model=list[ValidationIssue])
def validate(project_id: str, svc: ValidationService = Depends(get_validation_service)):
    try:
        return svc.validate(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")


@router.get("/{project_id}/issues", response_model=list[ValidationIssue])
def list_issues(project_id: str, svc: ValidationService = Depends(get_validation_service)):
    return svc.list_issues(project_id)


@router.post("/{project_id}/issues/{issue_id}/resolve", response_model=ValidationIssue)
def resolve(
    project_id: str,
    issue_id: str,
    body: ResolveRequest,
    svc: ValidationService = Depends(get_validation_service),
):
    try:
        return svc.resolve(project_id, issue_id, body)
    except KeyError:
        raise HTTPException(status_code=404, detail="Issue not found")
    except IgnoreNeedsJustification as e:
        raise HTTPException(status_code=422, detail=str(e))
