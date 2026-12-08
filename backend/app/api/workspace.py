"""Project folder, tool choice, DBC inputs and K-Stack hand-over endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from typing import Optional

from pydantic import BaseModel

from app.models.applications import ApplicationSave, ApplicationSet

from app.models.workspace import (
    BrowseRequest, BrowseResult, CreateWorkspaceRequest, DomainSuggestRequest, FolderList,
    DomainSuggestResult, OpenToolRequest, OpenToolResult, PathCheck, PathCheckRequest,
    PortPinPlan, ProjectWorkspace, SetToolsRequest, WorkspaceOptions,
)
from app.services.domain_suggest import suggest_domains
from app.services.workspace_service import WorkspaceError, WorkspaceService
from app.store.file_store import ProjectNotFound

router = APIRouter(prefix="/api", tags=["workspace"])


def get_service() -> WorkspaceService:
    return WorkspaceService()


_LOOPBACK = {"127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"}


def is_remote(request: Request) -> bool:
    """True when the browser is on another computer of the network. The
    frontend server forwards the browser's address in X-Forwarded-For."""
    fwd = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    if fwd:
        return fwd not in _LOOPBACK
    host = request.client.host if request.client else ""
    return bool(host) and host not in _LOOPBACK and host != "testclient"


@router.get("/workspace/options", response_model=WorkspaceOptions)
def options(request: Request, refresh: bool = False, svc: WorkspaceService = Depends(get_service)):
    opts = svc.options(refresh)
    # the folder dialog opens on the computer that runs the app, so it is only
    # offered to a browser on that computer
    return opts.model_copy(update={"canBrowse": False}) if is_remote(request) else opts


@router.post("/workspace/scan-tools", response_model=WorkspaceOptions)
def scan_tools(svc: WorkspaceService = Depends(get_service)):
    """Check this computer for K-Stack, IDEs and compilers (takes up to a few minutes)."""
    return _run(svc.scan_tools)


@router.get("/workspace/scan-tools.ps1")
def scan_tools_script():
    """The PowerShell scan "Check this PC" runs (the K-Stack agent runs the copy installed beside it)."""
    from fastapi.responses import Response
    from app.services import tool_scan

    return Response(tool_scan.ps_script(), media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="Scan-ECU-Tools.ps1"'})


@router.get("/workspace/check-this-pc.bat")
def check_this_pc_bat():
    """Check this PC on the hosted site when the K-Stack agent cannot scan (no `tools-scan`): the engineer runs this
    .bat, which writes Downloads\\ECU-Tools.json, and picks that file on the page."""
    from fastapi.responses import Response
    from app.services import tool_scan

    return Response(tool_scan.bat_script(), media_type="application/octet-stream",
                    headers={"Content-Disposition": 'attachment; filename="Check-this-PC.bat"'})


@router.post("/workspace/browse", response_model=BrowseResult)
def browse(body: BrowseRequest, request: Request, svc: WorkspaceService = Depends(get_service)):
    if is_remote(request):
        return BrowseResult(supported=False, message="The folder dialog only opens on the computer that "
                                                     "runs the app. Type the path on that computer instead.")
    return svc.browse(body.initial, body.title)


class NewFolder(BaseModel):
    parent: str
    name: str


@router.get("/workspace/folders", response_model=FolderList)
def list_folders(request: Request, path: str = "", svc: WorkspaceService = Depends(get_service)):
    """Sub-folders of a folder on the computer that runs the app, for the folder chooser on the page.
    Only for a browser on that same computer."""
    if is_remote(request) or not svc._can_browse():
        raise HTTPException(status_code=403, detail="Folders can only be browsed on the computer that runs the app. "
                                                    "Type the path instead.")
    return svc.folders(path)


@router.post("/workspace/folders", response_model=FolderList)
def new_folder(body: NewFolder, request: Request, svc: WorkspaceService = Depends(get_service)):
    if is_remote(request) or not svc._can_browse():
        raise HTTPException(status_code=403, detail="Folders can only be created on the computer that runs the app.")
    return svc.make_folder(body.parent, body.name)


@router.post("/workspace/check", response_model=PathCheck)
def check(body: PathCheckRequest, svc: WorkspaceService = Depends(get_service)):
    return svc.check(body.location, body.name)


@router.post("/ecu-catalog/suggest-domain", response_model=DomainSuggestResult)
def suggest_domain(body: DomainSuggestRequest, ai: bool = False,
                   svc: WorkspaceService = Depends(get_service)):
    return suggest_domains(body.name, svc.selections.catalog(), use_ai=ai)


@router.get("/ide/knowledge")
def ide_knowledge_get():
    """What was read from the installed S32 Design Studio."""
    from app.services import ide_knowledge

    prof = ide_knowledge.load()
    return {"scanned": prof is not None, "summary": ide_knowledge.knowledge_text(), "profile": prof}


@router.post("/ide/scan")
def ide_scan(svc: WorkspaceService = Depends(get_service)):
    """Read the S32 Design Studio installation again (takes up to a few minutes)."""
    from app.services import ide_knowledge

    exe = next((p.path for p in svc.options(True).platforms if p.id == "s32ds" and p.found), "")
    if not exe:
        raise HTTPException(status_code=404, detail="S32 Design Studio was not found on this computer.")
    prof = ide_knowledge.scan_and_save(exe)
    return {"scanned": True, "summary": ide_knowledge.knowledge_text(), "profile": prof}


def _run(fn):
    try:
        return fn()
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    except WorkspaceError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/projects/{project_id}/workspace", response_model=ProjectWorkspace | None)
def get_workspace(project_id: str, svc: WorkspaceService = Depends(get_service)):
    return svc.get(project_id)


class PeripheralSettingsBody(BaseModel):
    values: dict[str, float | int | str] = {}
    links: dict[str, dict[str, str]] = {}


@router.get("/projects/{project_id}/peripheral-settings")
def get_peripheral_settings(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """Tier-1 peripheral settings with the values in the K-Stack Config files."""
    return _run(lambda: svc.peripheral_settings(project_id))


@router.get("/projects/{project_id}/workspace/autoconfig")
def get_autoconfig(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """Channels, IoHwAb entries, application SWCs and port findings the K-Stack project gets."""
    return _run(lambda: svc.autoconfig(project_id))


@router.put("/projects/{project_id}/peripheral-settings")
def put_peripheral_settings(project_id: str, body: PeripheralSettingsBody,
                            svc: WorkspaceService = Depends(get_service)):
    """Keep the engineer's values and write them into the K-Stack Config files."""
    return _run(lambda: svc.save_peripheral_settings(project_id, body.values, body.links))


# ---- application block diagram (applications with their inputs and outputs)
def _apps(fn):
    from app.services import app_blocks

    try:
        return fn(app_blocks)
    except app_blocks.AppError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


def _hardware(svc: WorkspaceService, project_id: str):
    sel = svc.selections.get(project_id)
    return (sel.hardware if sel else None), (sel.ecuName if sel and hasattr(sel, "ecuName") else "")


@router.get("/projects/{project_id}/applications", response_model=ApplicationSet)
def get_applications(project_id: str, svc: WorkspaceService = Depends(get_service)):
    hw, ecu = _hardware(svc, project_id)
    return _apps(lambda ab: ab.view(project_id, hw, svc.data_dir, ecu))


@router.post("/projects/{project_id}/applications/rebuild", response_model=ApplicationSet)
def rebuild_applications(project_id: str, ai: bool = False, svc: WorkspaceService = Depends(get_service)):
    """Read the applications from the project's documents again (ai=true: let the AI read them)."""
    hw, ecu = _hardware(svc, project_id)
    return _apps(lambda ab: ab.rebuild(project_id, ai, hw, svc.data_dir, ecu))


@router.put("/projects/{project_id}/applications", response_model=ApplicationSet)
def put_applications(project_id: str, body: ApplicationSave, svc: WorkspaceService = Depends(get_service)):
    hw, _ = _hardware(svc, project_id)
    return _apps(lambda ab: ab.save(project_id, body.applications, hw, svc.data_dir))


@router.post("/projects/{project_id}/workspace", response_model=ProjectWorkspace)
def create_workspace(project_id: str, body: CreateWorkspaceRequest,
                     svc: WorkspaceService = Depends(get_service)):
    out = _run(lambda: svc.create(project_id, body))
    try:                                    # every project folder gets its assistant file
        from app.services import project_file

        project_file.ensure(project_id)
    except Exception:  # noqa: BLE001
        pass
    return out


@router.post("/projects/{project_id}/workspace/tools", response_model=ProjectWorkspace)
def set_tools(project_id: str, body: SetToolsRequest, svc: WorkspaceService = Depends(get_service)):
    return _run(lambda: svc.set_tools(project_id, body.kstackExe, body.platformId, body.platformExe))


@router.post("/projects/{project_id}/workspace/sync", response_model=ProjectWorkspace)
def sync_inputs(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """Bring K-Stack's input files up to date with 01_User_Data and Input."""
    return _run(lambda: svc.sync_inputs(project_id)[0])


@router.post("/projects/{project_id}/workspace/generate-code", response_model=ProjectWorkspace)
def generate_code(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """Sync the inputs, then run K-Stack's code generation (KSTACK_GENERATE_ARGS)."""
    return _run(lambda: svc.generate_code(project_id))


@router.post("/projects/{project_id}/workspace/generate", response_model=ProjectWorkspace)
def generate(project_id: str, svc: WorkspaceService = Depends(get_service)):
    return _run(lambda: svc.generate(project_id))


@router.get("/projects/{project_id}/workspace/pinmap", response_model=list[PortPinPlan])
def pinmap(project_id: str, svc: WorkspaceService = Depends(get_service)):
    return svc.plan(project_id)


@router.post("/projects/{project_id}/workspace/dbc", response_model=ProjectWorkspace)
async def add_dbc(project_id: str, file: UploadFile = File(...), channel: str = Form(""),
                  svc: WorkspaceService = Depends(get_service)):
    data = await file.read()
    return _run(lambda: svc.add_dbc(project_id, file.filename or "network.dbc", data, channel or None))


@router.get("/projects/{project_id}/workspace/agent-ops")
def agent_ops(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """The pins and peripheral settings of the project as operations for the KStack Local Agent, and
    the node address of the first LIN slave (K-Stack's LIN transport needs it)."""
    import re
    from pathlib import Path

    from app.generate import kstack_agent_ops

    ws = svc.get(project_id)
    if not ws or not ws.kstack:
        raise HTTPException(404, "The project has no K-Stack setup yet.")
    out = kstack_agent_ops.ops_from_config(Path(ws.kstack) / "Config", list(ws.modules))
    nad = ""
    for d in ws.dbcFiles:
        if d.kind == "ldf":
            try:
                m = re.search(r"configured_NAD\s*=\s*(0x[0-9A-Fa-f]+|\d+)", Path(d.path).read_text(encoding="latin-1"))
                nad = str(int(m.group(1), 0)) if m else nad
            except OSError:
                pass
    # which CAN channels the hardware set-up has as CAN FD: K-Stack turns FD on from the device's ability,
    # so the page sets the others back to classic CAN
    sel = svc.selections.get(project_id)
    fd = [f"CAN{i}" for i, c in enumerate(sel.hardware.canChannels if sel else []) if c.canFd]
    pins = kstack_agent_ops.port_pins(Path(ws.kstack) / "Config", svc.plan(project_id)) if "Port" in out["modules"] else []
    dio = (kstack_agent_ops.dio_asks(svc.plan(project_id), {p["pad"]: p["name"] for p in pins})
           if "Dio" in out["modules"] or "Port" in out["modules"] else [])
    adc = kstack_agent_ops.adc_asks(svc.plan(project_id), {p["pad"]: p["name"] for p in pins}) if "Adc" in (ws.modules or []) else []
    hsis = ""
    try:                                   # the updated HSIS pin table, kept beside the K-Stack project
        from app.generate.kstack_port import hsis_csv

        f = Path(ws.kstack) / "HSIS_Requirement_Pins.csv"
        f.write_text(hsis_csv(svc.plan(project_id)), encoding="utf-8-sig")
        hsis = str(f)
    except OSError:
        pass
    return {**out, "linNad": nad, "canFd": fd, "portPins": pins, "dioChannels": dio, "adcChannels": adc, "hsisTable": hsis}


@router.get("/projects/{project_id}/workspace/hsis-pins")
def hsis_pins(project_id: str, format: str = "json", svc: WorkspaceService = Depends(get_service)):
    """The HSIS MCU pin table with the requirement's signal names written in, and the port pin of each
    ball (from the package table). format=csv gives it as a file."""
    from fastapi.responses import Response

    from app.generate.kstack_port import hsis_with_requirement

    rows = hsis_with_requirement(svc.plan(project_id))
    if format != "csv":
        return {"rows": rows, "portsKnown": sum(1 for r in rows if r["portPin"])}
    from app.generate.kstack_port import hsis_csv

    return Response(hsis_csv(svc.plan(project_id)), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="hsis-requirement-pins.csv"'})


class VerifyHardwareBody(BaseModel):
    # K-Stack's configuration read through the agent: {"Port": [{"path", "type", "name", "params", "refs"}], …};
    # none: the project's own Config files are checked
    snapshot: Optional[dict] = None
    fix: bool = False                      # with the project's own files: set the values that are certain


_VERIFY_LOCKS: dict[str, "threading.Lock"] = {}


@router.post("/projects/{project_id}/workspace/verify-hardware")
def verify_hardware(project_id: str, body: VerifyHardwareBody, svc: WorkspaceService = Depends(get_service)):
    """Port, Dio, Adc, IoHwAb, Mcu and the clock references against what the documents state about each
    hardware signal and where it was mapped. Findings carry a fix where the right value is certain."""
    import threading

    # one check of a project's files at a time: a second waits, then sees the corrected files
    with _VERIFY_LOCKS.setdefault(project_id, threading.Lock()):
        return _verify_hardware(project_id, body, svc)


def _verify_hardware(project_id: str, body: VerifyHardwareBody, svc: WorkspaceService):
    from pathlib import Path

    from app.generate import hw_verify
    from app.generate.kstack_port import plan_port

    sel = svc.selections.get(project_id)
    if not sel:
        raise HTTPException(404, "The project has no board yet.")
    plan = plan_port(sel.variantId, sel.hardware, sel.requirement)
    ws = svc.get(project_id)
    own = body.snapshot is None
    if own:
        if not ws or not ws.kstack or not (Path(ws.kstack) / "Config").is_dir():
            raise HTTPException(404, "The project has no K-Stack configuration to check yet.")
        cfg = Path(ws.kstack) / "Config"
        snap = hw_verify.snapshot_from_config(cfg)
    else:
        snap = hw_verify.snapshot_from_dict(body.snapshot or {})
    clock = _clock_plan(project_id, sel, ws, kstack=hw_verify.kstack_crystal(snap))
    res = hw_verify.check(sel, plan, snap, sel.mcu, clock)
    out = {**hw_verify.summary(res), "signals": len(sel.hardware.signals)}
    if own and body.fix:
        # set what is certain; a module that was added gets its entries in a second round
        tried: list[dict] = list(res.findings)
        done = hw_verify.apply_to_config(cfg, [f["fix"] for f in res.findings if f.get("fix")])
        if any(f["op"] == "module" for f in done):
            nxt = hw_verify.check(sel, plan, hw_verify.snapshot_from_config(cfg), sel.mcu, clock)
            tried += nxt.findings
            done += hw_verify.apply_to_config(cfg, [f["fix"] for f in nxt.findings if f.get("fix") and f["fix"]["op"] != "module"])
        if done:
            # the result is a fresh check of the files as they are now, plus what was corrected
            again = hw_verify.check(sel, plan, hw_verify.snapshot_from_config(cfg), sel.mcu, clock)
            open_keys = {(f["module"], f["item"], f["parameter"]) for f in again.findings}
            fixed, seen = [], set()
            for f in tried:
                k = (f["module"], f["item"], f["parameter"])
                if f.get("fix") in done and k not in open_keys and k not in seen:
                    seen.add(k)
                    fixed.append({**{x: y for x, y in f.items() if x != "fix"}, "severity": "fixed"})
            out = {**hw_verify.summary(again), "findings": again.findings + fixed, "signals": len(sel.hardware.signals)}
    return {**out, "clockPlan": clock}


def board_crystal(sel) -> tuple[float, str]:
    """The board's crystal: the engineer's entry or the HSIS (saved with the hardware), else what the
    HSIS of a board added from a document states. (0, "") when neither says."""
    if sel.hardware.crystalHz:
        return sel.hardware.crystalHz, sel.hardware.crystalSource or "engineer"
    from app.services import hsis_import

    b = hsis_import.custom_board(sel.variantId) or {}
    if b.get("crystal", {}).get("hz"):
        return float(b["crystal"]["hz"]), f"hsis: {b['crystal'].get('document', '')} ({b['crystal'].get('quote', '')})"
    return 0.0, ""


def _clock_plan(project_id: str, sel, ws, crystal: float | None = None, kstack: float | None = None) -> dict:
    """The clock tree the project's peripherals need on its MCU (bit rates from its databases).
    The crystal: one given here, else the board's (engineer or HSIS), else the one K-Stack's Mcu states."""
    from pathlib import Path

    from app.generate import clock_plan, kstack_expect

    dbc_rates, ldf_rates = {}, {}
    for d in (ws.dbcFiles if ws else []):
        try:
            text = Path(d.path).read_text(encoding="latin-1")
        except OSError:
            continue
        if d.kind == "dbc":
            r = kstack_expect.dbc(text, d.node).get("bitrate")
            if r:
                dbc_rates.setdefault(d.channel, r)
        elif d.kind == "ldf":
            r = kstack_expect.ldf(text, d.node).get("bitrate")
            if r:
                ldf_rates.setdefault(d.channel, r)
    hz, src = (crystal, "engineer") if crystal else board_crystal(sel)
    if not hz and kstack:
        hz, src = kstack, "kstack"
    return clock_plan.plan(sel.mcu, clock_plan.needs_of(sel, dbc_rates, ldf_rates), hz or None, src)


class ClockPlanBody(BaseModel):
    crystal: Optional[float] = None        # Hz; none: the board's (engineer or HSIS), else the assumed one
    review: bool = False                   # ask the AI for a second look
    save: bool = False                     # keep `crystal` as the board's crystal (the engineer's entry)


@router.post("/projects/{project_id}/workspace/clock-plan")
def clock_plan_api(project_id: str, body: ClockPlanBody, svc: WorkspaceService = Depends(get_service)):
    """Crystal → PLL → clock domains → each peripheral's clock, prescaler and timing, worked out from what
    the CAN, LIN, ADC and PWM of this project need and the MCU's data sheet limits."""
    from app.generate import clock_plan

    sel = svc.selections.get(project_id)
    if not sel:
        raise HTTPException(404, "The project has no board yet.")
    if body.save and body.crystal:
        if not 1e6 <= body.crystal <= 100e6:
            raise HTTPException(400, "Give the crystal frequency in Hz, between 1 and 100 MHz.")
        svc.selections.set_crystal(project_id, body.crystal)
        sel = svc.selections.get(project_id)
    out = _clock_plan(project_id, sel, svc.get(project_id), None if body.save else body.crystal)
    if body.review and out.get("family"):
        out["review"] = clock_plan.ai_review(out)
    return out


@router.get("/projects/{project_id}/workspace/agent-expect")
def agent_expect(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """What the project's network files ask of the K-Stack configuration (bit rates, messages, signals,
    LIN frames), for the page to check K-Stack's configuration against after the import."""
    from pathlib import Path

    from app.generate import kstack_expect, kstack_inputs_fix

    ws = svc.get(project_id)
    if not ws:
        raise HTTPException(404, "The project has no K-Stack setup yet.")
    sel = svc.selections.get(project_id)
    fd = {f"CAN{i}": bool(c.canFd) for i, c in enumerate(sel.hardware.canChannels if sel else [])}
    dbcs = sorted((d for d in ws.dbcFiles if d.kind == "dbc"), key=lambda d: (d.channel, d.name))
    networks = []
    try:                                   # as K-Stack read them: message names made unique across channels
        texts, _ = kstack_inputs_fix.unique_messages([(d.channel, kstack_inputs_fix.db_text(Path(d.path).read_bytes())[0]) for d in dbcs])
    except OSError:
        texts = []
    for d, text in zip(dbcs, texts):
        networks.append({"kind": "can", "channel": d.channel, "file": d.name, "node": d.node, "fd": fd.get(d.channel, False),
                         **kstack_expect.dbc(text, d.node)})
    for d in ws.dbcFiles:
        if d.kind == "ldf":
            try:
                networks.append({"kind": "lin", "channel": d.channel, "file": d.name, "node": d.node,
                                 **kstack_expect.ldf(Path(d.path).read_text(encoding="latin-1"), d.node)})
            except OSError:
                pass
    return {"networks": networks}


@router.get("/projects/{project_id}/workspace/dbc/{name}/content")
def dbc_content(project_id: str, name: str, svc: WorkspaceService = Depends(get_service)):
    """One network or diagnostic file of the project, as K-Stack shall read it: the page hands it to the
    K-Stack agent on the engineer's PC. A CAN database that repeats message names of an earlier channel
    comes with those names made unique (K-Stack cannot take the same name twice)."""
    from pathlib import Path

    from fastapi.responses import Response

    from app.generate import kstack_inputs_fix

    ws = svc.get(project_id)
    hit = next((d for d in (ws.dbcFiles if ws else []) if d.name == name), None)
    if not hit:
        raise HTTPException(404, "There is no such file in the project.")
    try:
        data = Path(hit.path).read_bytes()
        if hit.kind == "dbc":
            dbcs = sorted((d for d in ws.dbcFiles if d.kind == "dbc"), key=lambda d: (d.channel, d.name))
            read = [kstack_inputs_fix.db_text(Path(d.path).read_bytes()) for d in dbcs]
            texts, _ = kstack_inputs_fix.unique_messages([(d.channel, t) for d, (t, _) in zip(dbcs, read)])
            i = [d.name for d in dbcs].index(name)
            if texts[i] != read[i][0]:          # names made unique: as K-Stack reads it, packed again if it came packed
                data = kstack_inputs_fix.db_bytes(texts[i], read[i][1])
    except OSError as e:
        raise HTTPException(404, f"The file could not be read: {e}") from e
    return Response(content=data, media_type="application/octet-stream")


@router.patch("/projects/{project_id}/workspace/dbc/{name}", response_model=ProjectWorkspace)
def update_dbc(project_id: str, name: str, channel: str | None = None, node: str | None = None,
               svc: WorkspaceService = Depends(get_service)):
    return _run(lambda: svc.update_dbc(project_id, name, channel, node))


@router.delete("/projects/{project_id}/workspace/dbc/{name}", response_model=ProjectWorkspace)
def remove_dbc(project_id: str, name: str, svc: WorkspaceService = Depends(get_service)):
    return _run(lambda: svc.remove_dbc(project_id, name))


@router.post("/projects/{project_id}/workspace/open", response_model=OpenToolResult)
def open_tool(project_id: str, body: OpenToolRequest, request: Request,
              svc: WorkspaceService = Depends(get_service)):
    out = _run(lambda: svc.open(project_id, body.target))
    if is_remote(request) and out.ok:
        out.message = (out.message + " It opened on the computer that runs the app, not on this one.").strip()
    return out


class KStackPlaceBody(BaseModel):
    root: str = ""


class KStackOnPcBody(BaseModel):
    owned: bool = True
    root: str = ""                       # the full path K-Stack found the project by


@router.post("/projects/{project_id}/workspace/kstack-place")
def kstack_place(project_id: str, body: KStackPlaceBody, svc: WorkspaceService = Depends(get_service)):
    """Where K-Stack on the engineer's PC keeps the project inside the project's own folder."""
    return _run(lambda: svc.kstack_place(project_id, body.root))


@router.post("/projects/{project_id}/workspace/kstack-on-pc", response_model=ProjectWorkspace)
def kstack_on_pc(project_id: str, body: KStackOnPcBody, svc: WorkspaceService = Depends(get_service)):
    """K-Stack on the engineer's PC works in the project folder (or not any more)."""
    return _run(lambda: svc.set_kstack_on_pc(project_id, body.owned, body.root))


@router.get("/projects/{project_id}/workspace/files")
def project_files(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """The files of the project folder (the browser saves them on the engineer's PC)."""
    return _run(lambda: svc.files(project_id))


@router.get("/projects/{project_id}/workspace/files/content")
def project_file_content(project_id: str, path: str, svc: WorkspaceService = Depends(get_service)):
    from fastapi.responses import Response

    return Response(_run(lambda: svc.file_bytes(project_id, path)), media_type="application/octet-stream")


@router.get("/projects/{project_id}/workspace/files.zip")
def project_files_zip(project_id: str, svc: WorkspaceService = Depends(get_service)):
    """The whole project folder as one zip, for browsers that cannot write into a folder."""
    import io
    import zipfile
    from fastapi.responses import Response

    listing = _run(lambda: svc.files(project_id))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for it in listing["files"]:
            z.writestr(f"{listing['folder']}/{it['path']}", svc.file_bytes(project_id, it["path"]))
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{listing["folder"]}.zip"'})

