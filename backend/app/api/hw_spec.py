"""Hardware specification (Hardware Design → System specification analysis), services/hw_spec.py.

GET    /api/projects/{id}/hw-spec                the items (HW-REQs, standards checklist, added), decisions, freeze state
POST   /api/projects/{id}/hw-spec/decide         {ids, state: accepted | edited | excluded | "", text, reason}
POST   /api/projects/{id}/hw-spec/items          {topic, standard, text}: an item of your own
DELETE /api/projects/{id}/hw-spec/items/{iid}    remove an item you added
POST   /api/projects/{id}/hw-spec/freeze         freeze the next version (1.0, 1.1 …) with your name and the date
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services import auth_service as auth
from app.services.hw_spec import HwSpecError, HwSpecService
from app.services.spec_analysis import SpecError
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["hw-spec"])


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _call(project_id: str, fn, *args):
    try:
        store.load(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found") from None
    try:
        return fn(project_id, *args)
    except (HwSpecError, SpecError) as e:
        raise HTTPException(status_code=409, detail=str(e)) from e


class DecideBody(BaseModel):
    ids: list[str]
    state: str = ""
    text: str = ""
    reason: str = ""


class AddBody(BaseModel):
    topic: str = ""
    standard: str = ""
    text: str


@router.get("/{project_id}/hw-spec")
def view(project_id: str) -> dict:
    return _call(project_id, HwSpecService().view)


@router.post("/{project_id}/hw-spec/decide")
def decide(project_id: str, body: DecideBody) -> dict:
    return _call(project_id, HwSpecService().decide, body.ids, body.state, body.text, body.reason, _who())


@router.post("/{project_id}/hw-spec/items")
def add(project_id: str, body: AddBody) -> dict:
    return _call(project_id, HwSpecService().add, body.topic, body.text, body.standard, _who())


@router.delete("/{project_id}/hw-spec/items/{iid}")
def remove(project_id: str, iid: str) -> dict:
    return _call(project_id, HwSpecService().remove, iid)


@router.post("/{project_id}/hw-spec/freeze")
def freeze(project_id: str) -> dict:
    return _call(project_id, HwSpecService().freeze, _who())
