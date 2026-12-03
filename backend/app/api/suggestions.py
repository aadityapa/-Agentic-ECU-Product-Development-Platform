"""P9 — per-field AI suggestion endpoint."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.models.suggestion import FieldSuggestion
from app.services.suggestion_service import SuggestionService

router = APIRouter(prefix="/api/projects", tags=["suggestions"])


class SuggestRequest(BaseModel):
    field: str
    label: str = ""
    currentValue: str = ""
    context: dict[str, Any] | None = None


def get_service() -> SuggestionService:
    return SuggestionService()


@router.post("/{project_id}/suggest", response_model=FieldSuggestion)
def suggest_field(
    project_id: str,
    body: SuggestRequest,
    svc: SuggestionService = Depends(get_service),
):
    return svc.suggest(
        project_id, body.field, body.label, body.currentValue, body.context
    )
