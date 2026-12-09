"""Hardware Design phase: generate, read, review and approve the project's hardware design.

Access is the same as for every project route: AuthGuard lets only the project's owner (or the administrator)
reach a path that names the project.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services.ecu_select_service import EcuSelectService
from app.services.hw_design import STAGES, HwDesign, HwDesignService, NoSystemData, board_fixed
from app.services.hw_arch import HwArchError, HwArchService
from app.services.hw_spec import HwSpecService
from app.store.file_store import ProjectNotFound, store

router = APIRouter(prefix="/api/projects", tags=["hw-design"])


def _who() -> str:
    from app.services import auth_service as auth
    u = auth.current_user.get()
    return (u or {}).get("name") or (u or {}).get("username") or "local"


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
    # the hardware specification (System specification analysis): its latest frozen version, or None
    spec: dict | None = None
    # Hardware architecture opens once the specification is frozen (or its architecture was approved before this flow)
    archOpen: bool = True
    archWhy: str = ""
    # every point of the architecture with the engineer's decision (accept / include / exclude)
    archPoints: dict = {}
    # the hardware specification's items still to decide (section 1 of the architecture)
    specOpen: dict = {}


class DecideBody(BaseModel):
    ids: list[str]
    decision: str = ""             # accept | include | exclude | "" (clear)
    reason: str = ""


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
    design = _svc().get(project_id)
    spec = HwSpecService().frozen(project_id)
    approved = bool(design and design.stages.get("arch") and design.stages["arch"].status == "approved")
    sv = _spec_view(project_id)
    # Hardware architecture opens once hardware requirements were accepted in System specification analysis (KARNEX,
    # 2026-12-09), or a specification was frozen before, or the architecture was approved before this flow
    open_ = bool(spec) or approved or bool(sv and sv["counts"]["requirements"])
    return HwDesignState(
        design=design, ready=ready, stageBaselineId=bid, stageBaselineLabel=label or bid,
        boardFixed=bool(sel and board_fixed(sel)), board=sel.variantName if sel else "",
        reason="" if ready else "Finalize the H/W signals in System Engineering first (Analysis → H/W Signals).",
        spec=spec, archOpen=open_,
        archWhy="" if open_ else ("Accept the hardware-related requirements in System specification analysis first: the "
                                  "architecture is made from them."),
        archPoints=HwArchService().view(project_id, design),
        specOpen={"undecided": sv["counts"]["undecided"], "openIds": sv.get("openIds", []), "total": sv["counts"]["total"],
                  "requirements": sv["counts"]["requirements"]} if sv else {})


def _spec_view(project_id: str) -> dict | None:
    try:
        return HwSpecService().view(project_id)
    except Exception:  # noqa: BLE001 - no analysis yet: the architecture works as before
        return None


@router.get("/{project_id}/hw-design/export")
def export(project_id: str, format: str = "pdf"):  # noqa: A002
    """The Hardware Architecture Specification as Word or PDF (section 1 the hardware requirements with the standards,
    then the architecture with the engineer's decision on each point)."""
    from fastapi.responses import Response
    from app.services.hw_report import export_architecture
    _exists(project_id)
    if format not in ("pdf", "docx"):
        raise HTTPException(status_code=400, detail="format is pdf or docx")
    d = _svc().get(project_id)
    if not d:
        raise HTTPException(status_code=409, detail="No hardware architecture yet.")
    data, media, name = export_architecture(project_id, d, _spec_view(project_id), HwArchService().view(project_id, d), format)
    return Response(data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/{project_id}/hw-design/decide")
def decide(project_id: str, body: DecideBody) -> dict:
    _exists(project_id)
    try:
        return HwArchService().decide(project_id, _svc().get(project_id), body.ids, body.decision, body.reason, _who())
    except HwArchError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e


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
    if stage == "arch":
        pts = HwArchService().view(project_id, _svc().get(project_id))
        if pts["undecided"]:
            raise HTTPException(status_code=409, detail=f"Decide every point of the architecture first: {pts['undecided']} still open "
                                                        "(accept, include or exclude with a reason).")
        sv = _spec_view(project_id)
        if sv and sv["counts"]["requirements"] and sv["counts"]["undecided"]:
            raise HTTPException(status_code=409, detail=f"Decide every hardware requirement and standard first (section 1): "
                                                        f"{sv['counts']['undecided']} still open.")
        if sv and sv["canFreeze"] and not sv["frozen"]:
            # approving the architecture freezes the hardware specification it is made from (the next version)
            HwSpecService().freeze(project_id, b.by or _who())
    try:
        return _svc().approve(project_id, stage, b.by, b.comment)
    except NoSystemData as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
