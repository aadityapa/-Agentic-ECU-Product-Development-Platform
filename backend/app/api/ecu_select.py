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
                      save: bool = Form(default=False), schematic: UploadFile | None = File(default=None)):
    """Read an HSIS document into a board. With save=false the board is only
    shown; with save=true it is stored and offered for every project. A schematic
    sent with it (save=true) is kept with the board; it is not read."""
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
            if schematic is not None and schematic.filename:
                sdata = await schematic.read()
                if len(sdata) > 30_000_000:
                    raise HTTPException(422, "The schematic is larger than 30 MB.")
                board["schematic"] = hsis_import.save_schematic(board["id"], schematic.filename, sdata)
            elif prev := hsis_import.custom_board(board["id"]):
                board["schematic"] = prev.get("schematic", "")      # adding the HSIS again keeps its schematic
            hsis_import.save(board, file.filename or "", data)
    except hsis_import.HsisError as e:
        raise HTTPException(422, str(e)) from e
    pins = sum(len(b["pins"]) for c in board["connectors"] for b in c["blocks"])
    return HsisImport(
        variant=KarnexVariant(**{k: board[k] for k in KarnexVariant.model_fields if k in board}),
        saved=save, replaces=replaces, pins=pins, mcuPins=len(board["mcuPins"]), unknown=board["unknown"],
        summary=board["notes"])


@router.post("/karnex-variants/design")
def design_board(body: dict = Body(...)):
    """Propose a board that covers the given requirement, write its HSIS document, and add the
    board to the list. Answers with the board and the document (base64)."""
    import base64

    from app.models.project import utcnow_iso
    from app.models.ecu_select import IoRequirement
    from app.services import board_design, hsis_import

    try:
        req = IoRequirement(**(body.get("requirement") or {}))
        names = {str(k): [str(x)[:80] for x in v][:200] for k, v in (body.get("signals") or {}).items() if isinstance(v, list)}
        board, filename, data = board_design.design(str(body.get("name") or "")[:60], str(body.get("ecuName") or "")[:120], req,
                                                    str(body.get("mcu") or "")[:60], names, str(body.get("basedOn") or "")[:80],
                                                    [str(g)[:160] for g in (body.get("gaps") or [])][:20],
                                                    str(body.get("baseId") or "")[:80])
        replaces = hsis_import.custom_board(board["id"]) is not None
        board["addedAt"] = utcnow_iso()
        hsis_import.save(board, filename, data)
    except hsis_import.HsisError as e:
        raise HTTPException(422, str(e)) from e
    pins = sum(len(b["pins"]) for c in board["connectors"] for b in c["blocks"])
    return {"variant": KarnexVariant(**{k: board[k] for k in KarnexVariant.model_fields if k in board}), "saved": True,
            "replaces": replaces, "pins": pins, "summary": board["notes"], "fileName": filename,
            "document": base64.b64encode(data).decode()}


@router.get("/karnex-variants/{variant_id}/schematic")
def variant_schematic(variant_id: str):
    """The schematic uploaded with an added board."""
    from fastapi.responses import FileResponse

    from app.services import hsis_import

    path = hsis_import.schematic_path(variant_id)
    board = hsis_import.custom_board(variant_id)
    if not path or not board:
        raise HTTPException(404, "This board has no schematic.")
    return FileResponse(path, filename=board.get("schematic") or path.name)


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

    # the web server reads at most 1000 parts of one upload; a ZIP package counts as one
    if len(files) > 1000:
        raise HTTPException(422, "At most 1000 files at a time. Put the rest in a ZIP package.")
    data = [(f.filename or "document", await f.read()) for f in files]
    return requirement_scan.scan(data, ecuName[:120], fast)


@router.post("/ecu-catalog/deep-analysis")
async def deep_analysis_start(files: list[UploadFile] = File(...), ecuName: str = Form(default="")):
    """Start the deep analysis: the AI studies every document in full and writes one report.
    Answers at once with a job id; ask GET .../deep-analysis/{id} for progress and the report."""
    from app.services import deep_analysis

    if deep_analysis.provider() is None:
        raise HTTPException(409, "The deep analysis needs the AI, and no AI key is set on this server.")
    if len(files) > 1000:
        raise HTTPException(422, "At most 1000 files at a time. Put the rest in a ZIP package.")
    data = [(f.filename or "document", await f.read()) for f in files]
    return {"id": deep_analysis.start(data, ecuName[:120])}


@router.get("/ecu-catalog/deep-analysis/{job_id}")
def deep_analysis_get(job_id: str):
    from app.services import deep_analysis

    job = deep_analysis.get(job_id)
    if job is None:
        raise HTTPException(404, "This analysis is no longer known. Start it again.")
    return job


@router.post("/ecu-catalog/network-files")
async def network_files(files: list[UploadFile] = File(default=[])):
    """The network and diagnostic databases among the given documents, also those inside archives:
    .dbc / .kdbc, .ldf / .kldf, .cdd / .kdd. The Networks step attaches them to the buses."""
    import base64
    import re
    from pathlib import Path

    from app.services import requirement_scan

    data, _ = requirement_scan.expand_archives([(f.filename or "document", await f.read()) for f in files])
    kinds = {".dbc": "dbc", ".kdbc": "dbc", ".ldf": "ldf", ".kldf": "ldf", ".cdd": "cdd", ".kdd": "cdd"}
    out, seen, total = [], set(), 0
    for name, content in data:
        short = re.split(r"\s›\s|[\\/]", name)[-1]
        kind = kinds.get(Path(short).suffix.lower())
        if not kind or short.lower() in seen or total + len(content) > 40_000_000:
            continue
        seen.add(short.lower())
        total += len(content)
        rate = ""
        if kind == "dbc":
            m = re.search(rb'BA_\s+"Baudrate"\s+(\d+)\s*;', content)
            rate = str(int(m.group(1)) // 1000 if m and int(m.group(1)) >= 10000 else (m.group(1).decode() if m else ""))
        out.append({"name": short, "kind": kind, "kbit": rate, "content": base64.b64encode(content).decode()})
    return out


@router.post("/ecu-catalog/updated-documents")
async def updated_documents(files: list[UploadFile] = File(default=[]), ecuName: str = Form(default=""),
                            additions: str = Form(default="[]"), general: str = Form(default="[]")):
    """The documents that record the functions and signals added in the wizard. The originals are
    not changed: workbooks come back as "<name>_updated" copies, added functions as new specifications."""
    import base64
    import json

    from app.models.ecu_select import FunctionIo, UpdatedDocument
    from app.services import function_additions, requirement_scan

    try:
        adds = [FunctionIo(**a) for a in json.loads(additions)][:60]
        notes = [str(g) for g in json.loads(general)]
    except Exception:  # noqa: BLE001
        raise HTTPException(422, "The added functions could not be read.")
    data, _ = requirement_scan.expand_archives([(f.filename or "document", await f.read()) for f in files])
    docs = function_additions.updated_documents(ecuName[:120] or "ECU", data, adds, notes)
    return [UpdatedDocument(name=n, basedOn=b, note=note, content=base64.b64encode(c).decode()) for n, b, note, c in docs]


@router.post("/ecu-catalog/{ecu_no}/function-io")
def function_io(ecu_no: int, body: dict = Body(...), svc: EcuSelectService = Depends(get_service)):
    """Inputs and outputs for a function the documents do not specify. Signals the documents
    define are returned as they are defined there; only the rest is new."""
    from app.models.ecu_select import FunctionIoRequest
    from app.services import function_additions

    req = FunctionIoRequest(**body)
    try:
        ecu = svc.ecu(ecu_no, req.custom)
    except UnknownEcu as e:
        raise HTTPException(status_code=404, detail=str(e))
    return function_additions.suggest_io(ecu, req.function.strip()[:160], req.known[:2000])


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
            def names(xs: list[str]) -> str:
                return ", ".join(xs[:25]) + (f" and {len(xs) - 25} more" if len(xs) > 25 else "")

            project_file.set_section(
                project_id, project_file.NETWORK_NODES,
                [(f"{n.document}{' (' + n.where + ')' if n.where else ''}, {n.bus}: " +
                  (f"this ECU is node {n.node}. Tx {len(n.tx)}: {names(n.tx) or 'none'}. Rx {len(n.rx)}: {names(n.rx) or 'none'}."
                   if n.node else "this ECU is not on this network."))
                 for n in (body.hardware.networkNodes if body.hardware else [])],
                "Chosen by the engineer when the requirement documents were analysed.")
            issues = body.hardware.issues if body.hardware else []
            project_file.set_section(
                project_id, project_file.ISSUES,
                [f"[{i.status}] {i.title}"
                 + (f" ({', '.join(x for x in (i.file, i.feature) if x)})" if i.file or i.feature else "")
                 + (f": {i.detail}" if i.detail else "")
                 + (f" Engineer's response: {i.response}" if i.response.strip() else "") for i in issues],
                "Found when the requirement documents were analysed. A response is the engineer's decision.")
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
