"""The ECU's reprogramming (bootloader flashing) procedure: read from the customer's specification in System
Engineering → Analysis, or drafted when the specification has none and reprogramming is required; sent for the
customer's approval; frozen in the baseline; and served to K-Flash per baseline (``/reprogramming/for-flash``).
Service: app/services/reprogramming.py.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.services import auth_service as auth
from app.services.reprogramming import ReprogrammingError, ReprogrammingService
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["reprogramming"])


def _svc() -> ReprogrammingService:
    return ReprogrammingService()


def _project(project_id: str):
    try:
        return store.load(project_id)
    except (ProjectNotFound, ValueError):
        raise HTTPException(status_code=404, detail="Project not found") from None


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except ReprogrammingError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


class ScanBody(BaseModel):
    replace: bool = False


class RequiredBody(BaseModel):
    required: bool
    note: str = Field(default="", max_length=300)


class TemplateBody(BaseModel):
    bootloader: str = "Karnex standard UDS bootloader"


class UpdateBody(BaseModel):
    params: dict | None = None
    steps: list[dict] | None = None
    bootloader: str | None = None
    rebuild: bool = False


class PointBody(BaseModel):
    status: str = "open"
    answer: str = Field(default="", max_length=500)
    text: str = Field(default="", max_length=300)


class SendBody(BaseModel):
    to: str = Field(default="", max_length=120)


class RecordBody(BaseModel):
    decision: str
    approver: str = Field(default="", max_length=120)
    reference: str = Field(default="", max_length=120)
    comment: str = Field(default="", max_length=1000)


@router.get("/{project_id}/reprogramming")
def get_procedure(project_id: str) -> dict:
    _project(project_id)
    return _svc().view(project_id)


@router.post("/{project_id}/reprogramming/scan")
def scan(project_id: str, body: ScanBody | None = None) -> dict:
    _project(project_id)
    return _run(_svc().scan, project_id, _who(), bool(body and body.replace))


@router.post("/{project_id}/reprogramming/required")
def required(project_id: str, body: RequiredBody) -> dict:
    _project(project_id)
    return _run(_svc().set_required, project_id, body.required, _who(), body.note)


@router.post("/{project_id}/reprogramming/template")
def template(project_id: str, body: TemplateBody | None = None) -> dict:
    _project(project_id)
    return _run(_svc().use_template, project_id, _who(), (body or TemplateBody()).bootloader)


@router.put("/{project_id}/reprogramming")
def update(project_id: str, body: UpdateBody) -> dict:
    _project(project_id)
    return _run(_svc().update, project_id, _who(), body.params, body.steps, body.bootloader, body.rebuild)


@router.post("/{project_id}/reprogramming/open-points/{point_id}")
def open_point(project_id: str, point_id: str, body: PointBody) -> dict:
    _project(project_id)
    return _run(_svc().open_point, project_id, point_id, body.status, body.answer, _who(), body.text)


@router.post("/{project_id}/reprogramming/send")
def send(project_id: str, body: SendBody | None = None) -> dict:
    _project(project_id)
    return _run(_svc().send, project_id, _who(), (body or SendBody()).to)


@router.post("/{project_id}/reprogramming/approval")
def record(project_id: str, body: RecordBody) -> dict:
    _project(project_id)
    return _run(_svc().record, project_id, body.decision, body.approver, body.reference, body.comment, _who())


@router.get("/{project_id}/reprogramming/export")
def export(project_id: str, format: str = "pdf") -> Response:   # noqa: A002 - the query name
    """The procedure as Word or PDF, for the customer."""
    p = _project(project_id)
    if format not in ("pdf", "docx"):
        raise HTTPException(status_code=400, detail="The format is pdf or docx.")
    data, media, name = _run(_svc().export, project_id, format, getattr(p, "name", "") or "")
    return Response(content=data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/{project_id}/reprogramming/for-flash")
def for_flash(project_id: str, stage: str = "swdesign") -> dict:
    """The procedures K-Flash may take its sequence from (each baseline's, and the live draft), with the default."""
    _project(project_id)
    return _svc().for_flash(project_id, stage)
