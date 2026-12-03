"""Phase 4 analysis endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.models.analysis import AnalysisResult
from app.services.analysis_service import (
    AnalysisError,
    AnalysisService,
    NoRequirements,
)
from app.services.audit_service import RateLimitExceeded
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["analysis"])


def get_analysis_service() -> AnalysisService:
    return AnalysisService()


class ConfirmEcuRequest(BaseModel):
    ecuType: str


class ClarificationAnswer(BaseModel):
    index: int
    answer: str


class SaveClarificationsRequest(BaseModel):
    answers: list[ClarificationAnswer]


class AnalysisSummary(BaseModel):
    result: AnalysisResult
    classificationCounts: dict[str, int]
    flagCounts: dict[str, int]


def _summary(result: AnalysisResult) -> "AnalysisSummary":
    return AnalysisSummary(
        result=result,
        classificationCounts=result.classification_counts(),
        flagCounts=result.flag_counts(),
    )


@router.post("/{project_id}/analyze", response_model=AnalysisSummary)
def analyze(project_id: str, svc: AnalysisService = Depends(get_analysis_service)):
    try:
        result = svc.analyze(project_id)
    except NoRequirements as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    except RateLimitExceeded as e:
        raise HTTPException(status_code=429, detail=str(e))
    except AnalysisError as e:
        # The AI provider failed — surface the real reason, not a bare 500.
        raise HTTPException(status_code=502, detail=str(e))
    except Exception as e:  # last-resort: never leak a bare 500 with no detail
        raise HTTPException(status_code=500, detail=f"Analysis error: {e}")
    return _summary(result)


@router.get("/{project_id}/analysis", response_model=AnalysisSummary | None)
def get_analysis(project_id: str, svc: AnalysisService = Depends(get_analysis_service)):
    result = svc.get(project_id)
    if not result:
        return None
    return _summary(result)


@router.post("/{project_id}/analysis/clarifications", response_model=AnalysisSummary)
def save_clarifications(
    project_id: str,
    body: SaveClarificationsRequest,
    svc: AnalysisService = Depends(get_analysis_service),
):
    answers = {a.index: a.answer for a in body.answers}
    result = svc.save_clarifications(project_id, answers)
    if not result:
        raise HTTPException(status_code=404, detail="No analysis to answer")
    return _summary(result)


@router.post("/{project_id}/analysis/confirm-ecu", response_model=AnalysisSummary)
def confirm_ecu(
    project_id: str,
    body: ConfirmEcuRequest,
    svc: AnalysisService = Depends(get_analysis_service),
):
    result = svc.confirm_ecu(project_id, body.ecuType)
    if not result:
        raise HTTPException(status_code=404, detail="No analysis to confirm")
    return _summary(result)
