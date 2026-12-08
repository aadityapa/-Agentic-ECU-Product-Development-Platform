"""Development Environment Setup (Software Design): the project directory, K-Stack and its version, the IDE
workspace and the compiler and its version, in one place (services/dev_env.py).

GET  /api/projects/{id}/dev-env          the area's view (settings, what is installed, checks, record)
PUT  /api/projects/{id}/dev-env          save; only the fields given change; each change is recorded
POST /api/projects/{id}/dev-env/folder   make the project folder
POST /api/projects/{id}/dev-env/apply    write it into the project: K-Stack project and IDE project again
POST /api/projects/{id}/dev-env/confirm  the environment as it is counts as configured (first set-up)
GET  /api/projects/{id}/dev-env/status   configured or not (the gate of IDE & Workspace and Build)
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.services import auth_service as auth
from app.services.dev_env import DevEnvError, DevEnvService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["dev-env"])


def get_service() -> DevEnvService:
    return DevEnvService()


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _call(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except DevEnvError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except ProjectNotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


class EnvBody(BaseModel):
    kstackExe: Optional[str] = None
    kstackVersion: Optional[str] = None
    targetDevice: Optional[str] = None
    ide: Optional[str] = None
    ideVersion: Optional[str] = None
    toolchain: Optional[str] = None
    compilerVersion: Optional[str] = None
    configuration: Optional[str] = None
    sipPath: Optional[str] = None


class FolderBody(BaseModel):
    location: str
    workspaceLocation: str = ""


@router.get("/{project_id}/dev-env")
def view(project_id: str, svc: DevEnvService = Depends(get_service)) -> dict:
    return _call(svc.view, project_id)


@router.put("/{project_id}/dev-env")
def save(project_id: str, body: EnvBody, svc: DevEnvService = Depends(get_service)) -> dict:
    return _call(svc.save, project_id, body.model_dump(exclude_none=True), _who())


@router.post("/{project_id}/dev-env/folder")
def folder(project_id: str, body: FolderBody, svc: DevEnvService = Depends(get_service)) -> dict:
    return _call(svc.create_folder, project_id, body.location, body.workspaceLocation, _who())


@router.post("/{project_id}/dev-env/apply")
def apply(project_id: str, svc: DevEnvService = Depends(get_service)) -> dict:
    return _call(svc.apply, project_id)


@router.post("/{project_id}/dev-env/confirm")
def confirm(project_id: str, svc: DevEnvService = Depends(get_service)) -> dict:
    return _call(svc.confirm, project_id, _who())


@router.get("/{project_id}/dev-env/status")
def status(project_id: str, svc: DevEnvService = Depends(get_service)) -> dict:
    return _call(svc.status, project_id)
