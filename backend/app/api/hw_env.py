"""Tool and Environment Setup (Hardware Design): the EDA tool, libraries, form factor, design rules and export pack,
and the bench (instruments, test software, bring-up checks) in one place (services/hw_env.py).

GET  /api/projects/{id}/hw-env            the area's view (settings, last PC check, checks, record, V&V's HIL summary)
PUT  /api/projects/{id}/hw-env            save; only the fields given change; each change is recorded (HWENV-nn)
POST /api/projects/{id}/hw-env/check-pc   Check this PC (the computer the studio runs on; "not checked" on the hosted site)
POST /api/projects/{id}/hw-env/generate   Generate workspace: 06_Hardware, its folders, hw_environment.json, README.md
PUT  /api/projects/{id}/hw-env/bench      Apply to bench: save the bench tables
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from app.services import auth_service as auth
from app.services.hw_env import HwEnvError, HwEnvService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api/projects", tags=["hw-env"])


def get_service() -> HwEnvService:
    return HwEnvService()


def _who() -> str:
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


def _call(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except HwEnvError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except ProjectNotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.get("/{project_id}/hw-env")
def view(project_id: str, svc: HwEnvService = Depends(get_service)) -> dict:
    return _call(svc.view, project_id)


@router.put("/{project_id}/hw-env")
def save(project_id: str, body: dict[str, Any], svc: HwEnvService = Depends(get_service)) -> dict:
    return _call(svc.save, project_id, body, _who())


@router.put("/{project_id}/hw-env/bench")
def bench(project_id: str, body: dict[str, Any], svc: HwEnvService = Depends(get_service)) -> dict:
    keep = {k: v for k, v in (body or {}).items() if k in ("instruments", "software", "bringup")}
    return _call(svc.save, project_id, keep, _who(), bench=True)


@router.post("/{project_id}/hw-env/check-pc")
def check_pc(project_id: str, svc: HwEnvService = Depends(get_service)) -> dict:
    return _call(svc.check_pc, project_id)


@router.post("/{project_id}/hw-env/generate")
def generate(project_id: str, svc: HwEnvService = Depends(get_service)) -> dict:
    return _call(svc.generate, project_id, _who())
