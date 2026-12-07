"""Hardware Design phase: generate, read, review and approve the project's hardware design.

Access is the same as for every project route: AuthGuard lets only the project's owner (or the administrator)
reach a path that names the project.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services.ecu_select_service import EcuSelectService
from app.services.hw_design import STAGES, HwDesign, HwDesignService, NoSystemData, board_fixed
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["hw-design"])


def _exists(project_id: str) -> None:
    try:
        store.load(project_id)
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found") from None


def _svc() -> HwDesignService:
    return HwDesignService()


def _system(project_id: str):
    """What the Hardware Design works on: the stage's System Engineering baseline when it has one, else the live
    draft (a project without baselines works as before). -> (selection, (asil, stated) or None, baseline id, label)."""
    from app.services.baseline_service import BaselineService
    bs = BaselineService()
    got = bs.stage_selection(project_id, "hwdesign")
    if got and got[0] is not None:
        sel, _, bid = got
        from app.services.hw_design import _asil_of
        # the ASIL as the baseline froze it: its project information, else its features (never the live draft)
        asil = _asil_of(bid, bs.snapshot_dir(project_id, bid).parent)
        return sel, asil, bid, bs.label(project_id, bid)
    return EcuSelectService().get(project_id), None, "", ""


class HwDesignState(BaseModel):
    design: HwDesign | None = None
    ready: bool = False            # System Engineering has finalized signals to design from
    boardFixed: bool = False       # a board was picked in Project Configuration / System Engineering
    board: str = ""
    reason: str = ""
    # the System Engineering baseline Hardware Design works on now ("" = the live draft); when it differs from
    # design.baselineId the design was made from an older baseline and the screen offers to regenerate
    stageBaselineId: str = ""
    stageBaselineLabel: str = ""


class GenerateBody(BaseModel):
    mode: str = ""                 # "" (from the project) | board | new


class ApproveBody(BaseModel):
    by: str = ""
    comment: str = ""


@router.get("/{project_id}/hw-design", response_model=HwDesignState)
def get_design(project_id: str) -> HwDesignState:
    _exists(project_id)
    sel, _, bid, label = _system(project_id)
    ready = bool(sel and sel.hardware.signals)
    return HwDesignState(
        design=_svc().get(project_id), ready=ready, stageBaselineId=bid, stageBaselineLabel=label or bid,
        boardFixed=bool(sel and board_fixed(sel)), board=sel.variantName if sel else "",
        reason="" if ready else "Finalize the H/W signals in System Engineering first (Analysis → H/W Signals).")


@router.post("/{project_id}/hw-design/generate", response_model=HwDesign)
def generate(project_id: str, body: GenerateBody | None = None) -> HwDesign:
    _exists(project_id)
    try:
        sel, asil, bid, label = _system(project_id)
        return _svc().generate(project_id, sel, (body or GenerateBody()).mode, asil, bid, label)
    except NoSystemData as e:
        raise HTTPException(status_code=409, detail=str(e)) from e


@router.post("/{project_id}/hw-design/review", response_model=HwDesign)
def review(project_id: str) -> HwDesign:
    _exists(project_id)
    try:
        return _svc().review(project_id)
    except NoSystemData as e:
        raise HTTPException(status_code=409, detail=str(e)) from e


@router.post("/{project_id}/hw-design/approve/{stage}", response_model=HwDesign)
def approve(project_id: str, stage: str, body: ApproveBody | None = None) -> HwDesign:
    _exists(project_id)
    if stage not in STAGES:
        raise HTTPException(status_code=400, detail=f"Unknown stage: {stage}")
    b = body or ApproveBody()
    try:
        return _svc().approve(project_id, stage, b.by, b.comment)
    except NoSystemData as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
