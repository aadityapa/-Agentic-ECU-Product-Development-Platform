"""ECU catalogue + Karnex Open ECU variant selection endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, UploadFile

from app.models.ecu_select import (
    CatalogEcu,
    ConfirmSelectionRequest,
    CustomEcu,
    EcuSelection,
    FunctionSuggestion,
    HsisImport,
    KarnexVariant,
    MatchRequest,
    MatchResult,
    RequirementScan,
)
from app.store.file_store import ProjectNotFound
from app.services.ecu_select_service import EcuSelectService, UnknownEcu, UnknownVariant

router = APIRouter(prefix="/api", tags=["ecu-select"])


def get_service() -> EcuSelectService:
    return EcuSelectService()


@router.get("/ecu-catalog", response_model=list[CatalogEcu])
def ecu_catalog(svc: EcuSelectService = Depends(get_service)):
    return svc.catalog()


@router.get("/ecu-catalog/specials", response_model=dict[str, str])
def special_labels(svc: EcuSelectService = Depends(get_service)):
    return svc.special_labels()


@router.get("/karnex-variants", response_model=list[KarnexVariant])
def karnex_variants(svc: EcuSelectService = Depends(get_service)):
    return svc.variants()


@router.post("/karnex-variants/import-hsis", response_model=HsisImport)
async def import_hsis(file: UploadFile = File(...), name: str = Form(default=""), mcu: str = Form(default=""),
                      save: bool = Form(default=False)):
    """Read an HSIS document into a board. With save=false the board is only
    shown; with save=true it is stored and offered for every project."""
    from app.data.peripherals import peripherals_for  # noqa: F401  (same data path as the built-in boards)
    from app.services import hsis_import

    data = await file.read()
    if len(data) > 30_000_000:
        raise HTTPException(422, "The file is larger than 30 MB.")
    try:
        board = hsis_import.parse(file.filename or "hsis.docx", data, name[:60], mcu[:60])
        replaces = hsis_import.custom_board(board["id"]) is not None
        if save:
            from app.models.project import utcnow_iso

            board["addedAt"] = utcnow_iso()
            hsis_import.save(board, file.filename or "", data)
    except hsis_import.HsisError as e:
        raise HTTPException(422, str(e)) from e
    pins = sum(len(b["pins"]) for c in board["connectors"] for b in c["blocks"])
    return HsisImport(
        variant=KarnexVariant(**{k: board[k] for k in KarnexVariant.model_fields if k in board}),
        saved=save, replaces=replaces, pins=pins, mcuPins=len(board["mcuPins"]), unknown=board["unknown"],
        summary=board["notes"])


@router.delete("/karnex-variants/{variant_id}", status_code=204)
def delete_variant(variant_id: str):
    """Remove a board that was added from an HSIS document (built-in boards stay)."""
    from app.services import hsis_import

    if not hsis_import.delete(variant_id):
        raise HTTPException(404, "There is no added board with this id.")


@router.post("/ecu-catalog/match", response_model=MatchResult)
def match(body: MatchRequest, svc: EcuSelectService = Depends(get_service)):
    try:
        return svc.match(body.ecuNo, body.requirement, body.custom)
    except UnknownEcu as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/ecu-catalog/scan-requirements", response_model=RequirementScan)
async def scan_requirements(files: list[UploadFile] = File(...), ecuName: str = Form(default=""),
                            fast: bool = Form(default=False)):
    """Read requirement documents (before the project exists) and return the
    inputs, outputs and network channels they ask for, each with its source sentence."""
    from app.services import requirement_scan

    if len(files) > 20:
        raise HTTPException(422, "At most 20 documents at a time.")
    data = [(f.filename or "document", await f.read()) for f in files]
    return requirement_scan.scan(data, ecuName[:120], fast)


@router.post("/ecu-catalog/{ecu_no}/functions", response_model=FunctionSuggestion)
def suggest_functions(ecu_no: int, custom: CustomEcu | None = Body(default=None, embed=True),
                      svc: EcuSelectService = Depends(get_service)):
    try:
        return svc.suggest_functions(ecu_no, custom)
    except UnknownEcu as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/projects/{project_id}/ecu-select", response_model=EcuSelection | None)
def get_selection(project_id: str, svc: EcuSelectService = Depends(get_service)):
    return svc.get(project_id)


@router.post("/projects/{project_id}/ecu-select", response_model=EcuSelection)
def confirm_selection(project_id: str, body: ConfirmSelectionRequest,
                      svc: EcuSelectService = Depends(get_service)):
    try:
        sel = svc.confirm(project_id, body.ecuNo, body.requirement, body.variantId,
                          body.hardware, body.custom)
        # the assistant and anyone testing the board must know where a signal sits on an unsuitable pin
        try:
            from app.generate.kstack_port import d_label
            from app.services import project_file

            devs = body.hardware.deviations if body.hardware else []
            project_file.set_section(
                project_id, project_file.DEVIATIONS,
                [f"{', '.join(d.pins)}: {d_label(d)} MCU: {d.mcu}" for d in devs],
                "The pins keep their HSIS function. Check these on the hardware before testing.")
            project_file.set_section(
                project_id, project_file.NOT_CONSIDERED,
                list(body.hardware.notConsidered) if body.hardware else [],
                "Named in the requirement documents, left out by the engineer: no pin and no configuration.")
        except Exception:  # noqa: BLE001
            pass
        # keep the K-Stack project, pin mapping and AI data in step with the edit
        try:
            from app.services.workspace_service import WorkspaceService

            WorkspaceService().refresh(project_id)
        except Exception:  # noqa: BLE001 — a hand-over problem must not lose the selection
            pass
        return sel
    except UnknownEcu as e:
        raise HTTPException(status_code=404, detail=str(e))
    except UnknownVariant as e:
        raise HTTPException(status_code=400, detail=str(e))
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
