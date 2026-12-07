"""Sync from K-Stack: compare the K-Stack workspace with the studio's last push, adopt the engineer's edits.

The page reads K-Stack through the local agent and sends the result here; this server keeps the baseline and
works out what changed. Nothing here talks to K-Stack.
"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.services import kstack_sync
from app.services.workspace_service import WorkspaceService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api", tags=["kstack-sync"])

_MAX_VALUES = 400_000
_MAX_FINDINGS = 20_000


def get_service() -> WorkspaceService:
    return WorkspaceService()


class Snapshot(BaseModel):
    """K-Stack as read back by the page: the flat key/value map and K-Stack's findings."""
    kstackProject: str | None = None
    values: dict[str, str] = Field(default_factory=dict)
    findings: list[dict] = Field(default_factory=list, max_length=_MAX_FINDINGS)


class PushSnapshot(Snapshot):
    """After a push: also where AI Studio's Port pins and Dio channels went in K-Stack."""
    aliases: dict[str, str] = Field(default_factory=dict)


class AdoptRequest(Snapshot):
    choices: dict[str, str] = Field(default_factory=dict)       # key -> kstack | studio | later


class Settings(BaseModel):
    beforePush: bool | None = None
    onOpen: bool | None = None
    autoAdopt: bool | None = None


def _check(svc: WorkspaceService, project_id: str) -> None:
    try:
        svc.projects.get(project_id)
    except ProjectNotFound:
        raise HTTPException(404, "Project not found")


def _limit(s: Snapshot) -> None:
    if len(s.values) > _MAX_VALUES:
        raise HTTPException(413, f"K-Stack's project is larger than one sync takes ({len(s.values)} values, at most {_MAX_VALUES}).")
    for c in s.choices.values() if isinstance(s, AdoptRequest) else []:
        if c not in ("kstack", "studio", "later"):
            raise HTTPException(422, "A choice is kstack, studio or later.")


def studio_plan(svc: WorkspaceService, project_id: str, aliases: dict[str, str] | None = None) -> dict[str, str]:
    """What the studio's next push would send (pins and peripheral settings), as keys of the flat map, under
    K-Stack's names of the pins and channels the last push placed."""
    from app.generate import kstack_agent_ops

    ws = svc.get(project_id)
    if not ws or not ws.kstack:
        return {}
    try:
        out = kstack_agent_ops.ops_from_config(Path(ws.kstack) / "Config", list(ws.modules))
    except (OSError, ValueError):
        return {}
    return kstack_sync.aliased(kstack_sync.plan_map(out.get("operations")), aliases)


def imported_modules(svc: WorkspaceService, project_id: str) -> set[str]:
    """The modules a push imports again (networks, diagnostics)."""
    ws = svc.get(project_id)
    return kstack_sync.reimported([d.kind for d in (ws.dbcFiles if ws else [])])


@router.get("/projects/{project_id}/kstack-sync")
def state(project_id: str, svc: WorkspaceService = Depends(get_service)):
    _check(svc, project_id)
    return kstack_sync.public(kstack_sync.load(svc.data_dir, project_id))


@router.put("/projects/{project_id}/kstack-sync/settings")
def settings(project_id: str, body: Settings, svc: WorkspaceService = Depends(get_service)):
    _check(svc, project_id)
    st = kstack_sync.load(svc.data_dir, project_id)
    st["settings"].update({k: v for k, v in body.model_dump().items() if v is not None})
    return kstack_sync.public(kstack_sync.save(svc.data_dir, project_id, st))


@router.post("/projects/{project_id}/kstack-sync/compare")
def compare(project_id: str, body: Snapshot, svc: WorkspaceService = Depends(get_service)):
    """K-Stack now against the baseline. With "adopt without asking" on and no conflict, the edits are adopted."""
    _check(svc, project_id)
    _limit(body)
    st = kstack_sync.load(svc.data_dir, project_id)
    plan = studio_plan(svc, project_id, st.get("aliases"))
    result = kstack_sync.compare(st, body.values, body.findings, plan, imported_modules(svc, project_id))
    kstack_sync.record_sync(st, result)
    result["adopted"] = None
    if result["hasBaseline"] and st["settings"].get("autoAdopt") and result["changes"] and not result["summary"]["conflicts"]:
        st, result["adopted"] = kstack_sync.adopt(st, body.values, body.findings, plan, {c["key"]: "kstack" for c in result["changes"]})
    if not result["hasBaseline"]:
        # the first sync of a project pushed before syncing existed: K-Stack as it is now is the baseline
        kstack_sync.record_push(st, body.values, body.findings, plan, body.kstackProject)
        st["baseline"]["reason"] = "first sync"
        st["history"][0].update(kind="sync", note="First sync: K-Stack as it is now is the baseline")
    kstack_sync.save(svc.data_dir, project_id, st)
    result["state"] = kstack_sync.public(st)
    return result


@router.post("/projects/{project_id}/kstack-sync/adopt")
def adopt(project_id: str, body: AdoptRequest, svc: WorkspaceService = Depends(get_service)):
    _check(svc, project_id)
    _limit(body)
    st = kstack_sync.load(svc.data_dir, project_id)
    if not st.get("baseline"):
        raise HTTPException(409, "Sync from K-Stack first: there is no baseline yet.")
    st, out = kstack_sync.adopt(st, body.values, body.findings, studio_plan(svc, project_id, st.get("aliases")), body.choices)
    kstack_sync.save(svc.data_dir, project_id, st)
    return {**out, "state": kstack_sync.public(st)}


@router.post("/projects/{project_id}/kstack-sync/baseline")
def baseline(project_id: str, body: PushSnapshot, svc: WorkspaceService = Depends(get_service)):
    """After a push: K-Stack as the studio left it becomes the baseline."""
    _check(svc, project_id)
    _limit(body)
    st = kstack_sync.load(svc.data_dir, project_id)
    kstack_sync.record_push(st, body.values, body.findings, studio_plan(svc, project_id, body.aliases), body.kstackProject, body.aliases)
    kstack_sync.save(svc.data_dir, project_id, st)
    return kstack_sync.public(st)
