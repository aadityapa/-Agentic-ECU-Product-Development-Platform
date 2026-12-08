"""Software requirements in Software Design (app/services/sw_requirements.py). Access as for every project route (AuthGuard)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from app.services import auth_service as auth
from app.services import sw_requirements as swr
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["sw-requirements"])


def _exists(project_id: str) -> None:
    try:
        store.load(project_id)
    except (ProjectNotFound, ValueError):
        raise HTTPException(status_code=404, detail="Project not found") from None


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _uid() -> str:
    u = auth.current_user.get()
    return (u or {}).get("username") or _who()


def _run(project_id: str, fn, *args, **kwargs):
    _exists(project_id)
    try:
        return fn(*args, **kwargs)
    except swr.SwReqError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e


class EditBody(BaseModel):
    changes: dict = Field(default_factory=dict)       # {field: value}: text, type, asil, verification, criterion, priority, swc, runnable, periodMs, ports, dem
    reason: str = Field(default="", max_length=swr.MAX_TEXT + 200)
    text: str | None = Field(default=None, max_length=swr.MAX_TEXT + 200)
    rationale: str | None = Field(default=None, max_length=swr.MAX_TEXT + 200)


class ReasonBody(BaseModel):
    reason: str = Field(default="", max_length=swr.MAX_TEXT + 200)


class ResolveBody(BaseModel):
    choice: str = Field(max_length=10)                 # mine | new | merge
    values: dict = Field(default_factory=dict)         # merge: the merged fields


class AskBody(BaseModel):
    text: str = Field(default="", max_length=4000)


class DerivedBody(BaseModel):
    feature: str = Field(max_length=40)
    text: str = Field(default="", max_length=swr.MAX_TEXT + 200)
    rationale: str = Field(default="", max_length=swr.MAX_TEXT + 200)
    swc: str = Field(default="", max_length=120)
    asil: str = Field(default="", max_length=20)
    type: str = Field(default="", max_length=40)


class IdsBody(BaseModel):
    ids: list[str] | None = Field(default=None, max_length=5000)


class ApproveBody(IdsBody):
    password: str = Field(default="", max_length=200)
    name: str = Field(default="", max_length=80)        # sign-in off: the approver's name


@router.get("/{project_id}/sw-requirements")
def get_view(project_id: str):
    return _run(project_id, swr.view, project_id)


@router.put("/{project_id}/sw-requirements/{swr_id}")
def edit(project_id: str, swr_id: str, body: EditBody):
    changes = dict(body.changes)
    if body.text is not None:
        changes.setdefault("text", body.text)
    return _run(project_id, swr.edit, project_id, swr_id, changes, body.reason, body.rationale, _who())


@router.post("/{project_id}/sw-requirements/{swr_id}/reset")
def reset(project_id: str, swr_id: str, body: ReasonBody):
    return _run(project_id, swr.reset, project_id, swr_id, body.reason, _who())


@router.post("/{project_id}/sw-requirements/{swr_id}/resolve")
def resolve(project_id: str, swr_id: str, body: ResolveBody):
    return _run(project_id, swr.resolve, project_id, swr_id, body.choice, body.values, _who())


@router.post("/{project_id}/sw-requirements/{swr_id}/ask")
def ask(project_id: str, swr_id: str, body: AskBody):
    return _run(project_id, swr.ask_system_engineering, project_id, swr_id, body.text, _who())


@router.post("/{project_id}/sw-requirements/derived")
def add_derived(project_id: str, body: DerivedBody):
    return _run(project_id, swr.add_derived, project_id, body.feature, body.text, body.rationale, body.swc, body.asil, body.type, _who())


@router.delete("/{project_id}/sw-requirements/{swr_id}")
def delete_derived(project_id: str, swr_id: str):
    return _run(project_id, swr.delete_derived, project_id, swr_id, _who())


@router.post("/{project_id}/sw-requirements/review")
def review(project_id: str, body: IdsBody):
    return _run(project_id, swr.review, project_id, body.ids, _who(), _uid())


@router.post("/{project_id}/sw-requirements/approve")
def approve(project_id: str, body: ApproveBody):
    return _run(project_id, swr.approve, project_id, body.ids, auth.current_user.get(), body.password, body.name)


@router.post("/{project_id}/sw-requirements/reopen")
def reopen(project_id: str, body: IdsBody):
    return _run(project_id, swr.reopen, project_id, body.ids or [], _who())


@router.get("/{project_id}/sw-requirements/export")
def export(project_id: str, format: str = "pdf") -> Response:   # noqa: A002 - the query name
    """The Software Requirements Specification as Word (format=docx) or PDF."""
    if format not in ("pdf", "docx"):
        raise HTTPException(status_code=400, detail="The format is pdf or docx.")
    data, media, name = _run(project_id, swr.export, project_id, format)
    return Response(content=data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})
