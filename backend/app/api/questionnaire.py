"""Phase 5 questionnaire endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.questionnaire import (
    QuestionField,
    Questionnaire,
    QuestionnaireUpdate,
)
from app.services.questionnaire_service import QuestionnaireService

router = APIRouter(prefix="/api/projects", tags=["questionnaire"])


def get_q_service() -> QuestionnaireService:
    return QuestionnaireService()


@router.get("/{project_id}/questionnaire", response_model=Questionnaire)
def get_questionnaire(
    project_id: str, svc: QuestionnaireService = Depends(get_q_service)
):
    return svc.get_or_generate(project_id)


@router.post("/{project_id}/questionnaire/regenerate", response_model=Questionnaire)
def regenerate(project_id: str, svc: QuestionnaireService = Depends(get_q_service)):
    return svc.generate(project_id)


@router.put("/{project_id}/questionnaire", response_model=Questionnaire)
def update_questionnaire(
    project_id: str,
    body: QuestionnaireUpdate,
    svc: QuestionnaireService = Depends(get_q_service),
):
    return svc.update(project_id, body)


@router.post("/{project_id}/questionnaire/field", response_model=Questionnaire)
def add_field(
    project_id: str,
    field: QuestionField,
    svc: QuestionnaireService = Depends(get_q_service),
):
    return svc.add_field(project_id, field)
