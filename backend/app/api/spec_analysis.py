"""System specification analysis in Software Design and V&V (app/services/spec_analysis.py), and System Engineering's
side of it: the questions the two stages raise and their answers. Access as for every project route (AuthGuard)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.services import auth_service as auth
from app.services import spec_analysis as sa
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["spec-analysis"])


def _exists(project_id: str) -> None:
    try:
        store.load(project_id)
    except (ProjectNotFound, ValueError):
        raise HTTPException(status_code=404, detail="Project not found") from None


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _run(project_id: str, fn, *args):
    _exists(project_id)
    try:
        return fn(project_id, *args)
    except sa.SpecError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


class ReviewBody(BaseModel):
    keys: list[str] = Field(default_factory=list, max_length=2000)
    status: str = ""


class AskBody(BaseModel):
    key: str = Field(max_length=200)
    text: str = Field(default="", max_length=sa.MAX_QUESTION)


class GenerateBody(BaseModel):
    keys: list[str] = Field(default_factory=list, max_length=2000)


class AnswerBody(BaseModel):
    text: str = Field(default="", max_length=sa.MAX_QUESTION)
    outcome: str = "no_change"


@router.get("/{project_id}/spec-analysis/questions")
def list_questions(project_id: str):
    """Every question Software Design and V&V raised, for System Engineering."""
    return _run(project_id, sa.questions)


@router.post("/{project_id}/spec-analysis/questions/{qid}/answer")
def answer_question(project_id: str, qid: str, body: AnswerBody):
    return _run(project_id, sa.answer, qid, body.text, body.outcome, _who())


@router.post("/{project_id}/spec-analysis/questions/{qid}/withdraw")
def withdraw_question(project_id: str, qid: str):
    return _run(project_id, sa.withdraw, qid, _who())


@router.get("/{project_id}/spec-analysis/{stage}")
def get_view(project_id: str, stage: str):
    """Per feature of the stage's baseline: its signals and requirements with their review, question and links."""
    return _run(project_id, sa.view, stage)


@router.post("/{project_id}/spec-analysis/{stage}/review")
def set_review(project_id: str, stage: str, body: ReviewBody):
    return _run(project_id, sa.review, stage, body.keys, body.status, _who())


@router.post("/{project_id}/spec-analysis/{stage}/question")
def ask_question(project_id: str, stage: str, body: AskBody):
    return _run(project_id, sa.ask, stage, body.key, body.text, _who())


@router.post("/{project_id}/spec-analysis/{stage}/generate")
def generate(project_id: str, stage: str, body: GenerateBody):
    """V&V: test cases per accepted requirement; Software Design: a software requirement allocated to a SWC."""
    return _run(project_id, sa.generate, stage, body.keys, _who())


class AcceptChangesBody(BaseModel):
    keys: list[str] | None = Field(default=None, max_length=5000)     # None: every open change


@router.post("/{project_id}/spec-analysis/{stage}/confirm-design")
def confirm_design(project_id: str, stage: str, body: GenerateBody):
    """Software Design: the confirmed software designs go to Software requirements."""
    return _run(project_id, sa.confirm_design, stage, body.keys, _who())


@router.post("/{project_id}/spec-analysis/{stage}/sync")
def sync_stage(project_id: str, stage: str):
    """The stage moved to a newer baseline: the changes since the baseline its work was on (and, V&V, the unchanged
    test cases carried over)."""
    return _run(project_id, sa.sync, stage, _who())


@router.post("/{project_id}/spec-analysis/{stage}/accept-changes")
def accept_changes(project_id: str, stage: str, body: AcceptChangesBody):
    return _run(project_id, sa.accept_changes, stage, body.keys, _who())
