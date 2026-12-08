"""Generate schematic in Altium (Hardware Design → Schematic design), services/altium_schematic.py.

GET  /api/projects/{id}/altium             gate, files, plan summary, steps, run history
POST /api/projects/{id}/altium/generate    {mode: "" | "keep" | "restart"}; 409 sheets_exist when sheets are there and no mode
POST /api/projects/{id}/altium/run         start Altium with RunScript on the script (PC app)
POST /api/projects/{id}/altium/open        start Altium with the project (PC app)
GET  /api/projects/{id}/altium/download    the files as a .zip (hosted site: run them on the PC)
POST /api/projects/{id}/altium/readback    read the script's result files (from the folder, or uploaded) and compare
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

from app.services import auth_service as auth
from app.services.altium_schematic import OUT_FILES, AltiumError, AltiumService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["altium"])


def get_service() -> AltiumService:
    return AltiumService()


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _call(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except AltiumError as e:
        raise HTTPException(status_code=409, detail={"message": str(e), "code": e.code, "reasons": e.reasons}) from e
    except ProjectNotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


class GenerateBody(BaseModel):
    mode: str = ""


@router.get("/{project_id}/altium")
def view(project_id: str, svc: AltiumService = Depends(get_service)) -> dict:
    return _call(svc.view, project_id)


@router.post("/{project_id}/altium/generate")
def generate(project_id: str, body: Optional[GenerateBody] = None, svc: AltiumService = Depends(get_service)) -> dict:
    return _call(svc.generate, project_id, (body or GenerateBody()).mode, _who())


@router.post("/{project_id}/altium/run")
def run(project_id: str, svc: AltiumService = Depends(get_service)) -> dict:
    return _call(svc.run, project_id)


@router.post("/{project_id}/altium/open")
def open_(project_id: str, svc: AltiumService = Depends(get_service)) -> dict:
    return _call(svc.open, project_id)


@router.get("/{project_id}/altium/download")
def download(project_id: str, svc: AltiumService = Depends(get_service)) -> Response:
    data = _call(svc.download, project_id)
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="altium_schematic.zip"'})


@router.post("/{project_id}/altium/readback")
async def readback(project_id: str, files: list[UploadFile] | None = File(default=None),
                   svc: AltiumService = Depends(get_service)) -> dict:
    uploads = {}
    for f in files or []:
        name = (f.filename or "").replace("\\", "/").split("/")[-1]
        if name in OUT_FILES:
            uploads[name] = (await f.read())[:5_000_000].decode("utf-8", errors="replace")
    return _call(svc.readback, project_id, uploads or None, _who())
