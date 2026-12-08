"""Test Environment & HIL endpoints.

Computer-wide: GET /api/test-env/tools, POST /api/test-env/tools/scan ("Check again"), PUT /api/test-env/tools/path.
VBS (VEH-SIM): /api/test-env/vbs[/settings|/token|/call], per project /test-env/vbs/{plan,record,run,bundle,detected,project-create.json}.
Per project: /api/projects/{id}/test-env (GET the tab, PUT settings), /ecus, /create (preview: which files would
change), /canoe/build-cfg, /channels, /hil, /hil/automap, /hil/wiring-sheet, /download (a zip of 05_TestEnv).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from app.services import test_tools, vbs_client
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


# ------------------------------------------------------------ Karnex VBS (VEH-SIM)
# The page never talks to VBS on this route: these run on the server, which sends no Origin header (VBS refuses
# browser requests). On the hosted site the page goes through the Karnex Bench Bridge on the PC instead and
# reports the answers here (plan -> calls through the bridge -> record).
class VbsSettingsBody(BaseModel):
    port: int | None = None
    transport: str | None = None
    exe: str | None = None


class VbsTokenBody(BaseModel):
    token: str = ""


class VbsCallBody(BaseModel):
    tool: str
    arguments: dict = {}


class VbsPlanBody(BaseModel):
    action: str = "project"
    folder: str = ""
    current: dict | None = None


class VbsRecordBody(BaseModel):
    action: str = "project"
    results: list[dict] = []


class VbsRunBody(BaseModel):
    action: str = "project"


class VbsDetectedBody(BaseModel):
    info: dict | None = None
    hardware: list | dict | None = None
    via: str = "Bench Bridge"          # "Bench Bridge" (vbs_info) or "VbsAgent" (its /api/hello)


@router.get("/test-env/vbs")
def vbs_state(svc: TestEnvService = Depends(get_service)) -> dict:
    hosted = test_tools.hosted()
    client = None if hosted else svc.vbs()
    return {"hosted": hosted, "reachable": client is not None, "via": client.via if client else "",
            "settings": None if hosted else vbs_client.settings(svc.data_dir),
            "token": None if hosted else vbs_client.token_info(svc.data_dir),
            "exe": "" if hosted else vbs_client.find_exe(svc.data_dir)}


@router.put("/test-env/vbs/settings")
def vbs_settings(body: VbsSettingsBody, svc: TestEnvService = Depends(get_service)) -> dict:
    try:
        vbs_client.save_settings(svc.data_dir, body.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return vbs_state(svc)


@router.put("/test-env/vbs/token")
def vbs_token(body: VbsTokenBody, svc: TestEnvService = Depends(get_service)) -> dict:
    """The --token vbs serve runs with, typed by the engineer; kept on the server, never sent back."""
    if test_tools.hosted():
        raise HTTPException(status_code=409, detail="On the hosted site the Bench Bridge on your PC holds the VBS token.")
    return {"token": vbs_client.set_token(svc.data_dir, body.token)}


@router.post("/test-env/vbs/call")
def vbs_call(body: VbsCallBody, svc: TestEnvService = Depends(get_service)) -> dict:
    if body.tool not in vbs_client.TOOLS:
        raise HTTPException(status_code=404, detail=f"{body.tool} is not a VBS tool.")
    return _call(svc.vbs_call, body.tool, body.arguments)


@router.post("/projects/{project_id}/test-env/vbs/plan")
def vbs_plan(project_id: str, body: VbsPlanBody, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.vbs_plan, project_id, body.action, body.folder, body.current)


@router.post("/projects/{project_id}/test-env/vbs/record")
def vbs_record(project_id: str, body: VbsRecordBody, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.vbs_record, project_id, body.action, body.results)


@router.post("/projects/{project_id}/test-env/vbs/run")
def vbs_run(project_id: str, body: VbsRunBody, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.vbs_run, project_id, body.action)


@router.get("/projects/{project_id}/test-env/vbs/bundle")
def vbs_bundle(project_id: str, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.vbs_bundle, project_id)


@router.put("/projects/{project_id}/test-env/vbs/detected")
def vbs_detected(project_id: str, body: VbsDetectedBody, svc: TestEnvService = Depends(get_service)) -> dict:
    return _call(svc.vbs_detected, project_id, body.info, body.hardware, body.via)


@router.get("/projects/{project_id}/test-env/vbs/project-create.json")
def vbs_create_file(project_id: str, svc: TestEnvService = Depends(get_service)):
    data = _call(svc.vbs_create_file, project_id)
    return Response(data, media_type="application/json",
                    headers={"Content-Disposition": 'attachment; filename="vbs_project_create.json"'})
