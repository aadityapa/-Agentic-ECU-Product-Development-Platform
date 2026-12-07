"""IDE Workspace & Build endpoints.

Computer-wide: GET /api/ide/installations, POST /api/ide/installations/scan, PUT /api/ide/path
(/api/ide/scan was already the IDE-knowledge scan of api/workspace.py).
Per project: /api/projects/{id}/ide[...] - the tab's view, settings, Update workspace, BSW modules and
licences, project files, include paths, build (with the log streamed as server-sent events), clean and
Open in IDE.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.services import ide_build, ide_detect
from app.services.ide_workspace_service import IdeError, IdeWorkspaceService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api", tags=["ide"])

_MAX_UPLOAD = 50 * 1024 * 1024


def get_service() -> IdeWorkspaceService:
    return IdeWorkspaceService()


def _call(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except IdeError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except ProjectNotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


# ------------------------------------------------------------ installations (phase 1)
class PathBody(BaseModel):
    id: str
    path: str = ""


@router.get("/ide/installations")
def installations(svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return ide_detect.installations(svc.data_dir)


@router.post("/ide/installations/scan")       # /api/ide/scan is the IDE-knowledge scan (api/workspace.py)
def scan(svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return ide_detect.scan(svc.data_dir)


@router.put("/ide/path")
def set_path(body: PathBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    try:
        return ide_detect.set_path(svc.data_dir, body.id, body.path.strip())
    except ide_detect.PathError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


# ------------------------------------------------------------ the tab
class SettingsBody(BaseModel):
    ide: str | None = None
    toolchain: str | None = None
    configuration: str | None = None
    copyStatic: bool | None = None
    autoInclude: bool | None = None


@router.get("/projects/{project_id}/ide")
def view(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.view, project_id)


@router.put("/projects/{project_id}/ide/settings")
def settings(project_id: str, body: SettingsBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.set_settings, project_id, body.model_dump(exclude_none=True))


@router.post("/projects/{project_id}/ide/update")
def update(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.update_workspace, project_id)


# ------------------------------------------------------------ modules and licences (phases 2 and 3)
class LicenseReport(BaseModel):
    reached: bool = True                       # False: K-Stack's agent / licence server did not answer
    product: dict = Field(default_factory=dict)   # K-Stack agent GET /api/license
    modules: dict = Field(default_factory=dict)   # per-module states, when K-Stack gives them


class CatalogReport(BaseModel):
    part: str = ""
    catalog: list[dict] = Field(default_factory=list)          # GET /api/modules/catalog: [{layer, modules[]}]
    modules: list[str] = Field(default_factory=list)
    deviceModules: list[dict] = Field(default_factory=list)    # GET /api/devices/{part}: modules[] with generation
    projectModules: list[str] = Field(default_factory=list)    # the K-Stack project's modules
    generator: str = ""                                         # K-Stack's version


class ModulesBody(BaseModel):
    add: list[str] = Field(default_factory=list)
    remove: list[str] = Field(default_factory=list)
    restore: list[str] = Field(default_factory=list)


class ProviderBody(BaseModel):
    kind: str | None = None                    # wrapper | cdd | import | None (forget)


@router.get("/projects/{project_id}/ide/modules")
def modules(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.modules, project_id)


@router.put("/projects/{project_id}/ide/modules")
def set_modules(project_id: str, body: ModulesBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.set_modules, project_id, body.add, body.remove, body.restore)


@router.put("/projects/{project_id}/ide/modules/{module}/provider")
def set_provider(project_id: str, module: str, body: ProviderBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.set_provider, project_id, module, body.kind)


@router.post("/projects/{project_id}/ide/license")
def license_report(project_id: str, body: LicenseReport, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.record_license, project_id, body.model_dump())


@router.post("/projects/{project_id}/ide/catalog")
def catalog_report(project_id: str, body: CatalogReport, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.record_catalog, project_id, body.model_dump())


# ------------------------------------------------------------ files and include paths (phase 4)
class FolderBody(BaseModel):
    parent: str = ""
    name: str


class MoveBody(BaseModel):
    src: str
    dst: str


class ExcludeBody(BaseModel):
    path: str
    excluded: bool = True


class IncludesBody(BaseModel):
    manual: list[str] | None = None
    defines: list[str] | None = None
    autoInclude: bool | None = None


@router.get("/projects/{project_id}/ide/files")
def files(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.files, project_id)


@router.post("/projects/{project_id}/ide/files")
async def add_files(project_id: str, folder: str = Form("src/app"), overwrite: bool = Form(False),
                    files: list[UploadFile] = File(...), svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    items, total = [], 0
    for f in files:
        data = await f.read()
        total += len(data)
        if total > _MAX_UPLOAD:
            raise HTTPException(status_code=413, detail="The files are larger than 50 MB together.")
        items.append((f.filename or "file", data))
    return _call(svc.add_files, project_id, folder, items, overwrite)


@router.post("/projects/{project_id}/ide/files/folder")
def new_folder(project_id: str, body: FolderBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.new_folder, project_id, body.parent, body.name)


@router.post("/projects/{project_id}/ide/files/move")
def move(project_id: str, body: MoveBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.move, project_id, body.src, body.dst)


@router.post("/projects/{project_id}/ide/files/exclude")
def exclude(project_id: str, body: ExcludeBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.exclude, project_id, body.path, body.excluded)


@router.get("/projects/{project_id}/ide/includes")
def includes(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.includes, project_id)


@router.put("/projects/{project_id}/ide/includes")
def set_includes(project_id: str, body: IncludesBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.set_includes, project_id, body.manual, body.defines, body.autoInclude)


@router.post("/projects/{project_id}/ide/includes/sync")
def sync_includes(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.sync_includes, project_id)


# ------------------------------------------------------------ build (phase 5)
class BuildBody(BaseModel):
    configuration: str | None = None


@router.post("/projects/{project_id}/ide/build")
def build(project_id: str, body: BuildBody, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.build, project_id, body.configuration)


@router.get("/projects/{project_id}/ide/builds")
def builds(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> list[dict]:
    return ide_build.history(svc.data_dir, project_id)


@router.get("/projects/{project_id}/ide/build/{build_id}")
def build_result(project_id: str, build_id: str, offset: int = 0, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    res = ide_build.result(svc.data_dir, project_id, build_id)
    if res is None:
        raise HTTPException(status_code=404, detail="No such build.")
    return {**res, "log": ide_build.log_lines(svc.data_dir, project_id, build_id, max(0, offset))}


@router.get("/projects/{project_id}/ide/build/{build_id}/stream")
def build_stream(project_id: str, build_id: str, offset: int = 0, svc: IdeWorkspaceService = Depends(get_service)):
    if ide_build.result(svc.data_dir, project_id, build_id) is None:
        raise HTTPException(status_code=404, detail="No such build.")
    return StreamingResponse(ide_build.stream(svc.data_dir, project_id, build_id, max(0, offset)),
                             media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/projects/{project_id}/ide/build/cancel")
def cancel(project_id: str) -> dict:
    return {"cancelled": ide_build.cancel(project_id)}


@router.post("/projects/{project_id}/ide/clean")
def clean(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.clean, project_id)


@router.post("/projects/{project_id}/ide/open")
def open_ide(project_id: str, svc: IdeWorkspaceService = Depends(get_service)) -> dict:
    return _call(svc.open_in_ide, project_id)
