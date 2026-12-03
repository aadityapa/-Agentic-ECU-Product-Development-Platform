"""Phase 17 testing endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from app.models.testing import RecordResultRequest, TestSuite
from app.services.test_service import TestService

router = APIRouter(prefix="/api/projects", tags=["testing"])


def get_test_service() -> TestService:
    return TestService()


@router.get("/{project_id}/tests", response_model=TestSuite | None)
def get_tests(project_id: str, svc: TestService = Depends(get_test_service)):
    return svc.get(project_id)


@router.post("/{project_id}/tests/generate", response_model=TestSuite)
def generate(project_id: str, svc: TestService = Depends(get_test_service)):
    return svc.generate(project_id)


@router.post("/{project_id}/tests/{case_id}/result", response_model=TestSuite)
def record(
    project_id: str,
    case_id: str,
    body: RecordResultRequest,
    svc: TestService = Depends(get_test_service),
):
    try:
        return svc.record(project_id, case_id, body)
    except KeyError:
        raise HTTPException(status_code=404, detail="Test case not found")
