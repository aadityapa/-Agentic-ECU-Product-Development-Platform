"""Test Environment & HIL endpoints.

Computer-wide: GET /api/test-env/tools, POST /api/test-env/tools/scan ("Check again"), PUT /api/test-env/tools/path.
Per project: /api/projects/{id}/test-env (GET the tab, PUT settings), /ecus, /create (preview: which files would
change), /canoe/build-cfg, /channels, /hil, /hil/automap, /hil/wiring-sheet, /download (a zip of 05_TestEnv).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from app.services import test_tools
from app.services.test_env_service import TestEnvError, TestEnvService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api", tags=["test-env"])


def get_service() -> TestEnvService:
    return TestEnvService()


def _call(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except TestEnvError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except ProjectNotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


# ------------------------------------------------------------ tools (step 1)
class PathBody(BaseModel):
    id: str
    path: str = ""


@router.get("/test-env/tools")
def tools(svc: TestEnvService = Depends(get_service)) -> dict:
    return svc.tools()


@router.post("/test-env/tools/scan")
def scan(svc: TestEnvService = Depends(get_service)) -> dict:
    return svc.scan()


@router.put("/test-env/tools/path")
def set_path(body: PathBody, svc: TestEnvService = Depends(get_service)) -> dict:
    try:
        return test_tools.set_path(svc.data_dir, body.id, body.path.strip())
    except test_tools.PathError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


# ------------------------------------------------------------ the tab
class SettingsBody(BaseModel):
    tool: str | None = None
    roles: dict[str, str] | None = None          # "<channel>|<ecu>" -> real | simulate
    interface: str | None = None
    ports: dict[str, str] | None = None          # channel -> port ("" = automatic)
    hil: bool | None = None
    hilSystem: str | None = None
    hilMap: dict[str, str] | None = None         # signal -> HIL channel ("" = none)


class CreateBody(BaseModel):
    preview: bool = False


@router.get("/projects/{project_id}/test-env")
def view(project_id: str, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.view, project_id)


@router.put("/projects/{project_id}/test-env")
def settings(project_id: str, body: SettingsBody, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.set_settings, project_id, body.model_dump(exclude_none=True))


@router.get("/projects/{project_id}/test-env/ecus")
def ecus(project_id: str, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.ecus, project_id)


@router.post("/projects/{project_id}/test-env/create")
def create(project_id: str, body: CreateBody, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.create, project_id, body.preview)


@router.post("/projects/{project_id}/test-env/canoe/build-cfg")
def build_cfg(project_id: str, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.run_build_cfg, project_id)


@router.get("/projects/{project_id}/test-env/channels")
def channels(project_id: str, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.channels, project_id)


@router.get("/projects/{project_id}/test-env/hil")
def hil(project_id: str, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.hil, project_id)


@router.post("/projects/{project_id}/test-env/hil/automap")
def hil_automap(project_id: str, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.hil_automap, project_id)


@router.get("/projects/{project_id}/test-env/hil/wiring-sheet")
def wiring_sheet(project_id: str, format: str = "xlsx", svc: TestEnvService = Depends(get_service)):
    if format not in ("xlsx", "csv"):
        raise HTTPException(422, "format is xlsx or csv.")
    data, name, media = _call(svc.wiring_sheet, project_id, format)
    return Response(data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/projects/{project_id}/test-env/download")
def download(project_id: str, svc: TestEnvService = Depends(get_service)):
    data, name = _call(svc.download, project_id)
    return Response(data, media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{name}"'})
