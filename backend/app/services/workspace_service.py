"""Project folder, tool choice and the K-Stack / workspace hand-over.

One project folder holds everything:

    <location>/<Project name>/
        01_User_Data/   files the engineer supplies (DBC files, documents)
        02_KStack/      K-Stack Configurator workspace (.kpa, Config, Input)
        03_Workspace/   IDE project for the chosen platform
        04_AI_Data/     what this application decided and generated

The application's own records stay in its data folder; 04_AI_Data receives a
copy on every change so the project folder is complete on its own.
"""
from __future__ import annotations

import glob
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from app.core.config import settings
from app.generate.ide_workspace import ECLIPSE_BASED
from app.generate.kstack_hw_project import (
    build_kstack_project, parse_cdd, parse_dbc, parse_ldf, peripherals_without_module, pick_node, safe_name,
)
from app.generate.kstack_port import pin_map_csv, plan_port
from app.models.project import utcnow_iso
from app.models.workspace import (
    BrowseResult, CreatedItem, CreateWorkspaceRequest, DbcFile, FolderList, GenerateResult, OpenToolResult,
    SyncResult,
    PathCheck, PortPinPlan, ProjectWorkspace, ToolOption, WorkspaceOptions,
)
from app.services import peripheral_settings
from app.services.ecu_select_service import EcuSelectService
from app.services.project_service import ProjectService

_KINDS = ("dbc", "ldf", "cdd", "other")
# K-Stack's own formats count as their standard twin: .kdbc as DBC, .kdd as CDD
_EXT_KIND = {"dbc": "dbc", "kdbc": "dbc", "ldf": "ldf", "cdd": "cdd", "kdd": "cdd"}
_ide_log: list[str] = []                 # what the last IDE import printed
_signatures: dict[str, tuple] = {}       # last seen input-folder state, per project


def sniff_nodes(data: bytes) -> list[str]:
    """Node names from a description file whose format is not DBC/LDF/CDD
    (.kdbc, .kdd): works when the file is JSON with a list of nodes or ECUs."""
    try:
        doc = json.loads(data.decode("utf-8-sig"))
    except Exception:  # noqa: BLE001
        return []
    found: list[str] = []

    def walk(x, depth=0):
        if depth > 6 or len(found) > 64:
            return
        if isinstance(x, dict):
            for k, v in x.items():
                if re.fullmatch(r"(?i)(nodes?|ecus?|network_?nodes)", str(k)) and isinstance(v, list):
                    for item in v:
                        n = item if isinstance(item, str) else (
                            item.get("Name") or item.get("name") or item.get("ShortName")
                            if isinstance(item, dict) else None)
                        if isinstance(n, str) and n and n not in found:
                            found.append(n)
                else:
                    walk(v, depth + 1)
        elif isinstance(x, list):
            for v in x[:200]:
                walk(v, depth + 1)

    walk(doc)
    return found


def input_kind(name: str) -> str:
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    return _EXT_KIND.get(ext, "other")


def _file_order(d: DbcFile):
    return (_KINDS.index(d.kind) if d.kind in _KINDS else 9, d.channel, d.name)


def generate_template() -> str:
    return (os.environ.get("KSTACK_GENERATE_ARGS") or "").strip()


def automation_method() -> str:
    """How code generation can run without the engineer: cli, ui or none."""
    if generate_template():
        return "cli"
    from app.integration import kstack_ui

    return "ui" if kstack_ui.available() else "none"


def expand_args(template: str, ws: ProjectWorkspace) -> list[str]:
    """Split a command-line template into arguments, then fill placeholders, so
    a path with spaces stays one argument without any quoting."""
    import shlex

    values = {"kpa": ws.kpaPath, "gen": ws.genFolder, "workspace": ws.kstack,
              "input": str(Path(ws.kstack) / "Input"), "config": str(Path(ws.kstack) / "Config")}
    out = []
    for tok in shlex.split(template, posix=False):
        tok = tok.strip('"').strip("'")
        for k, v in values.items():
            tok = tok.replace("{" + k + "}", v or "")
        out.append(tok)
    return out


def _tree_state(folder: Path | None) -> dict[str, tuple[int, int]]:
    if not folder or not folder.is_dir():
        return {}
    out = {}
    for p in folder.rglob("*"):
        if p.is_file() and p.name != "README.txt":
            try:
                st = p.stat()
                out[str(p)] = (st.st_mtime_ns, st.st_size)
            except OSError:
                pass
    return out

FOLDERS = [
    {"key": "userData", "name": "01_User_Data", "purpose": "Files you supply: DBC files, documents"},
    {"key": "kstack", "name": "02_KStack", "purpose": "K-Stack project, module configuration, inputs"},
    {"key": "workspace", "name": "03_Workspace", "purpose": "IDE project for the chosen platform"},
    {"key": "aiData", "name": "04_AI_Data", "purpose": "What the assistant decided and generated"},
]

EXTRA_PLATFORMS: list[dict] = [
    {"id": "aurix", "label": "AURIX Development Studio", "keywords": ["aurix"],
     "exe": ["AURIX-Studio.exe", "ADS.exe"], "ext": [".project"],
     "globs": [r"Infineon\AURIX-Studio*\AURIX-Studio.exe", r"Infineon\AURIX-Studio*\*.exe"],
     "abs_any_drive": [r"Infineon\AURIX-Studio*\AURIX-Studio.exe"],
     "abs": [r"C:\Infineon\AURIX-Studio*\AURIX-Studio.exe"], "env": "AURIX_STUDIO_PATH"},
    {"id": "csplus", "label": "Renesas CS+", "keywords": ["cs+", "cubesuite"],
     "exe": ["CubeSuiteW+.exe", "CubeSuite+.exe"], "ext": [".mtpj"],
     "globs": [r"Renesas Electronics\CS+\CC\CubeSuiteW+.exe", r"Renesas Electronics\CS+\CC\CubeSuite+.exe"],
     "env": "CSPLUS_PATH"},
]
PLATFORM_VENDORS = {
    "aurix": ["Infineon"], "tasking": ["Infineon"], "e2studio": ["Renesas"], "csplus": ["Renesas"],
    "s32ds": ["NXP"], "keil": ["NXP"], "iar": ["NXP", "Renesas"], "ghs": ["NXP", "Renesas", "Infineon"],
    "stm32cubeide": [], "mplab": ["Microchip"], "ccs": [], "eclipse": ["NXP", "Renesas", "Infineon"],
}
_PLATFORM_ORDER = ["aurix", "s32ds", "e2studio", "csplus", "tasking", "keil", "iar", "ghs",
                   "eclipse", "stm32cubeide", "ccs", "mplab"]
_INVALID = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_cache: dict = {"at": 0.0, "value": None}


def folder_name(project_name: str) -> str:
    out = _INVALID.sub("_", (project_name or "").strip()).rstrip(". ")
    return out or "ECU Project"


def _platform_specs() -> list[dict]:
    from app.services.build_env_service import IDE_SPECS

    by_id = {s["id"]: s for s in [*IDE_SPECS, *EXTRA_PLATFORMS]}
    return [by_id[i] for i in _PLATFORM_ORDER if i in by_id]


def _find(spec: dict) -> str:
    try:
        from app.services.build_env_service import _find_exe

        return _find_exe(spec) or ""
    except Exception:  # noqa: BLE001 — detection must never break the wizard
        return ""


_PS_BROWSE = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# an invisible always-on-top owner, so the folder window opens in front of the browser
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.Opacity = 0
$owner.StartPosition = 'CenterScreen'; $owner.Width = 1; $owner.Height = 1
$owner.Show(); $owner.Activate()
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = $env:KARNEX_BROWSE_TITLE
$dlg.ShowNewFolderButton = $true
if ($env:KARNEX_BROWSE_START -and (Test-Path -LiteralPath $env:KARNEX_BROWSE_START)) { $dlg.SelectedPath = $env:KARNEX_BROWSE_START }
$res = $dlg.ShowDialog($owner)
$owner.Close()
if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }
"""


def _browse_windows(start: str, title: str) -> str | None:
    """Folder window through PowerShell: the chosen path, "" when cancelled, None when it could not run.
    The title and start folder travel in environment variables, never in the command text."""
    exe = shutil.which("powershell") or shutil.which("pwsh")
    if not exe:
        return None
    env = {**os.environ, "KARNEX_BROWSE_TITLE": title, "KARNEX_BROWSE_START": start}
    try:
        out = subprocess.run([exe, "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", _PS_BROWSE],
                             capture_output=True, timeout=600, env=env,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except Exception:  # noqa: BLE001
        return None
    if out.returncode != 0:
        return None
    return out.stdout.decode("utf-8", errors="replace").strip()


def _kstack_installs() -> list[ToolOption]:
    from app.services.build_env_service import KSTACK_SPEC, _EXE_BLACKLIST

    found: dict[str, str] = {}
    env = os.environ.get("KSTACK_PATH") or ""
    if env and os.path.isfile(env):
        found[os.path.normcase(env)] = env
    best = _find(KSTACK_SPEC)
    if best:
        found.setdefault(os.path.normcase(best), best)
    if platform.system() == "Windows":
        for pat in (r"C:\Program Files\KSTACK*\*.exe", r"C:\Program Files (x86)\KSTACK*\*.exe",
                    r"C:\Program Files\*K-Stack*\*.exe", r"C:\Program Files\*KStack*\*.exe"):
            for hit in glob.glob(pat):
                low = os.path.basename(hit).lower()
                if any(b in low for b in _EXE_BLACKLIST) or "configurator" not in low.replace(" ", ""):
                    continue
                found.setdefault(os.path.normcase(hit), hit)
    out = []
    for i, path in enumerate(found.values()):
        folder = os.path.basename(os.path.dirname(path)) or "K-Stack"
        out.append(ToolOption(id=f"kstack{i}", label=folder, path=path, found=True,
                              note=os.path.dirname(path)))
    return out


class WorkspaceError(Exception):
    pass


def hosted() -> bool:
    """The app runs on a server (the AWS site), not on the engineer's PC: the project folder the
    engineer names is a folder of *their* PC. The server prepares the project in its own storage
    and the browser saves it into that folder."""
    return os.environ.get("ECU_HOSTED", "") == "1"


PICKED = "browser:"        # location prefix of a folder chosen in the browser's folder window
_PC_PATH = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+|/)")


_WIN_ABS = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)")     # K-Stack runs on Windows: D:\..., \\server\share


def _pc_join(base: str, name: str) -> str:
    """A path on the engineer's PC (never touched by the server): joined in its own style."""
    sep = "/" if base.startswith("/") else "\\"
    return base.rstrip("\\/") + sep + name if name else base


def autoconfig_notes(rows: list[dict], findings: list[dict], apps: int) -> list[str]:
    """What the auto-configuration did, in a few lines for the project page."""
    if not rows and not apps:
        return []
    pads = [r for r in rows if r.get("pad")]
    io_pads = len(pads)
    rows = [r for r in rows if not r.get("pad")]
    ok = [r for r in rows if r["status"] == "ok" and r["channel"]]
    io = [r for r in rows if r["iohwab"] and r["refs"] and r["status"] == "ok"]
    waiting = [r for r in rows if r["status"] == "pending"]
    out = [f"Auto-configuration: {len(ok)} of {len(rows)} hardware signals have their MCAL channel, "
           f"{len(io)} an IoHwAb entry that references it"
           + (f"; {io_pads} more Dio channel(s) (select, feedback and other GPIO pads) got their IoHwAb entry too." if io_pads else ".")]
    if waiting:
        out.append(f"{len(waiting)} signal(s) wait: " + "; ".join(f"{r['signal']}: {r['note']}" for r in waiting[:4])
                   + (" …" if len(waiting) > 4 else ""))
    if apps:
        errors = [f for f in findings if f["level"] == "error"]
        out.append(f"{apps} feature(s) added as application SWCs with their ports, an Init and a cyclic MainFunction runnable"
                   + (f"; {len(errors)} port error(s): " + "; ".join(f"{f['swc']} / {f['port']}: {f['text']}" for f in errors[:3])
                      if errors else "") + ".")
    return out


class WorkspaceService:
    def __init__(self, project_service: ProjectService | None = None, data_dir: Path | None = None):
        self.projects = project_service or ProjectService()
        self.data_dir = Path(data_dir or getattr(
            getattr(self.projects, "store", None), "data_dir", None) or settings.data_dir)
        # Software Design reads System Engineering from its baseline when it has one (a project without baselines:
        # the live draft, as before); writes (crystal, MCU) still go to the live draft
        from app.services.baseline_service import BaselineService, StageSelections
        self.selections = StageSelections(EcuSelectService(self.projects, self.data_dir), "swdesign",
                                          BaselineService(self.data_dir))

    # ------------------------------ options ------------------------------
    def options(self, refresh: bool = False) -> WorkspaceOptions:
        if not refresh and _cache["value"] and time.time() - _cache["at"] < 120:
            return _cache["value"]
        platforms = []
        for spec in _platform_specs():
            exe = _find(spec)
            platforms.append(ToolOption(id=spec["id"], label=spec["label"], path=exe, found=bool(exe),
                                        vendors=PLATFORM_VENDORS.get(spec["id"], [])))
        opts = WorkspaceOptions(
            defaultLocation="" if hosted() else str(self.default_location()), folders=FOLDERS,
            kstack=_kstack_installs(), platforms=platforms,
            canBrowse=False if hosted() else self._can_browse(), hosted=hosted(),
            scanned=None if hosted() else self._scanned())
        _cache.update(at=time.time(), value=opts)
        return opts

    def _scanned(self) -> dict | None:
        from app.services import tool_scan

        return tool_scan.load(self.data_dir)

    def scan_tools(self) -> WorkspaceOptions:
        """Check this computer for K-Stack, the IDEs and the compilers (registry, install folders, PATH)."""
        from app.services import tool_scan

        if hosted():
            raise WorkspaceError("The server cannot see your PC: Check this PC asks the KStack Local Agent on your PC instead.")
        tool_scan.save(self.data_dir, tool_scan.scan())
        return self.options(refresh=True)

    @staticmethod
    def default_location() -> Path:
        docs = Path.home() / "Documents"
        return (docs if docs.is_dir() else Path.home()) / "ECU Projects"

    @staticmethod
    def _can_browse() -> bool:
        if platform.system() == "Windows":
            return True
        return bool(os.environ.get("DISPLAY")) and shutil.which("python3") is not None

    def browse(self, initial: str = "", title: str = "Choose a folder") -> BrowseResult:
        """Native folder dialog on the machine the backend runs on."""
        if not self._can_browse():
            return BrowseResult(supported=False, message="No desktop available - type the path instead.")
        start = initial if initial and os.path.isdir(initial) else str(Path.home())
        title = (title or "Choose a folder")[:120]
        if platform.system() == "Windows":
            got = _browse_windows(start, title)
            if got is not None:
                return BrowseResult(path=os.path.normpath(got) if got else None)
        # other systems, or Windows without PowerShell: the Tk dialog, brought to the front
        code = (
            "import sys, tkinter as tk\nfrom tkinter import filedialog\n"
            "r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True); r.lift(); r.focus_force(); r.update()\n"
            "p = filedialog.askdirectory(parent=r, initialdir=sys.argv[1] or None, title=sys.argv[2], mustexist=False)\n"
            "sys.stdout.write(p or '')\n")
        try:
            out = subprocess.run([sys.executable, "-c", code, start, title], capture_output=True,
                                 text=True, timeout=600)
        except Exception as e:  # noqa: BLE001
            return BrowseResult(supported=False, message=f"Could not open the folder window: {e}")
        if out.returncode != 0:
            return BrowseResult(supported=False,
                                message="The folder window is not available on this computer - type the path instead.")
        path = out.stdout.strip()
        return BrowseResult(path=os.path.normpath(path) if path else None)

    @staticmethod
    def folders(path: str = "") -> FolderList:
        """The sub-folders of a folder on this computer (drives at the top on Windows)."""
        win = platform.system() == "Windows"
        drives = [f"{c}:\\" for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" if os.path.isdir(f"{c}:\\")] if win else ["/"]
        home = str(Path.home())
        raw = (path or "").strip().strip('"')
        if not raw:
            return FolderList(path="", parent=None, folders=[], drives=drives, home=home)
        p = Path(raw).expanduser()
        if not p.is_absolute():
            return FolderList(drives=drives, home=home, message="Use a full path, for example D:\\Projects.")
        while not p.is_dir() and p.parent != p:        # a path that does not exist yet: its nearest folder
            p = p.parent
        if not p.is_dir():
            return FolderList(drives=drives, home=home, message=f"Not found: {raw}")
        parent = None if p.parent == p else str(p.parent)
        if p.parent == p and win:
            parent = ""                                 # above a drive: the list of drives
        names, message = [], ""
        try:
            with os.scandir(p) as it:
                for e in it:
                    try:
                        if e.is_dir() and not e.name.startswith((".", "$")) and e.name not in ("System Volume Information",):
                            names.append(e.name)
                    except OSError:
                        continue
        except OSError as e:
            message = f"This folder cannot be opened ({e.strerror or e})."
        names.sort(key=str.lower)
        return FolderList(path=str(p), parent=parent, folders=names[:1000], drives=drives, home=home, message=message)

    @staticmethod
    def make_folder(parent: str, name: str) -> FolderList:
        clean = _INVALID.sub("", (name or "").strip()).rstrip(". ")[:100]
        base = Path((parent or "").strip().strip('"'))
        if not clean or not base.is_absolute() or not base.is_dir():
            return FolderList(path=str(base), message="Enter a folder name.")
        try:
            (base / clean).mkdir(exist_ok=True)
        except OSError as e:
            out = WorkspaceService.folders(str(base))
            out.message = f"The folder could not be created ({e.strerror or e})."
            return out
        return WorkspaceService.folders(str(base / clean))

    def check(self, location: str, name: str = "") -> PathCheck:
        loc = (location or "").strip().strip('"')
        if not loc:
            return PathCheck(ok=False, message="Enter the folder the project should be stored in.")
        if hosted():
            if loc.startswith(PICKED):
                # chosen with Browse: the browser holds the folder itself and only tells its name
                folder = _INVALID.sub("_", loc[len(PICKED):].strip()) or "folder"
                return PathCheck(ok=True, projectDir=_pc_join(folder, folder_name(name) if name.strip() else ""),
                                 message="The folder you chose. The project is written into it when it is created.")
            if not _PC_PATH.match(loc):
                return PathCheck(ok=False, message="Use a full path on your PC, for example D:\\ECU Projects, or choose the folder with Browse.")
            return PathCheck(ok=True, projectDir=_pc_join(loc, folder_name(name) if name.strip() else ""),
                             message="A folder on your PC. The project is prepared on the server and saved "
                                     "into this folder from your browser when it is created.")
        p = Path(loc).expanduser()
        if not p.is_absolute():
            return PathCheck(ok=False, message="Use a full path, for example D:\\ECU Projects.")
        proj = p / folder_name(name) if name.strip() else p
        anchor = p
        while not anchor.exists() and anchor.parent != anchor:
            anchor = anchor.parent
        if not anchor.exists():
            return PathCheck(ok=False, projectDir=str(proj), message=f"Drive or root not found: {anchor}")
        if not os.access(anchor, os.W_OK):
            return PathCheck(ok=False, projectDir=str(proj), message=f"No write access to {anchor}.")
        if proj.exists() and name.strip() and any(proj.iterdir()):
            return PathCheck(ok=True, projectDir=str(proj), exists=True,
                             message="This folder already exists - its contents are kept and updated.")
        return PathCheck(ok=True, projectDir=str(proj),
                         message="The folder will be created." if not proj.exists() else "")

    # ------------------------------- store -------------------------------
    def _file(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "workspace.json"

    def get(self, project_id: str) -> ProjectWorkspace | None:
        p = self._file(project_id)
        if not p.is_file():
            return None
        return ProjectWorkspace.model_validate(json.loads(p.read_text(encoding="utf-8")))

    def _save(self, ws: ProjectWorkspace) -> ProjectWorkspace:
        ws.updatedAt = utcnow_iso()
        self._file(ws.projectId).write_text(ws.model_dump_json(indent=2), encoding="utf-8")
        return ws

    # ------------------------------- create -------------------------------
    def create(self, project_id: str, body: CreateWorkspaceRequest) -> ProjectWorkspace:
        project = self.projects.get(project_id)
        chk = self.check(body.location, project.name)
        if not chk.ok:
            raise WorkspaceError(chk.message)
        ws = self.get(project_id) or ProjectWorkspace(projectId=project_id)
        if hosted():
            # the server's own copy; the engineer's folder is written by their browser
            root = self.data_dir / project_id / "files" / folder_name(project.name)
            ws.hosted, ws.clientRoot = True, chk.projectDir
            body.workspaceLocation = ""
        else:
            root = Path(chk.projectDir)
        ws.projectName = project.name
        ws.root = str(root)
        ws.userData = str(root / "01_User_Data")
        ws.kstack = str(root / "02_KStack")
        wl = (body.workspaceLocation or "").strip().strip('"')
        if wl:
            if not Path(wl).expanduser().is_absolute():
                raise WorkspaceError("Use a full path for the workspace location.")
            ws.workspace = str(Path(wl).expanduser())
        else:
            ws.workspace = str(root / "03_Workspace")
        ws.aiData = str(root / "04_AI_Data")
        try:
            for d in (ws.userData, ws.kstack, ws.workspace, ws.aiData):
                Path(d).mkdir(parents=True, exist_ok=True)
            (Path(ws.userData) / "dbc").mkdir(exist_ok=True)
        except OSError as e:
            raise WorkspaceError(f"Could not create the project folders: {e}") from e
        ws.kstackExe = (body.kstackExe or "").strip().strip('"')
        ws.platformId = body.platformId or ""
        spec = next((s for s in _platform_specs() if s["id"] == ws.platformId), None)
        ws.platformLabel = spec["label"] if spec else ""
        ws.platformExe = (body.platformExe or "").strip().strip('"') or (_find(spec) if spec else "")
        ws.toolchain = {k: v for k in ("workspaceVersion", "targetDevice", "devicePackage", "compiler", "compilerVersion", "sipPath")
                        if (v := (getattr(body, k, "") or "").strip().strip('"')[:300])}
        self._save(ws)
        self._note_toolchain(project_id, ws)
        # a target device other than the board's becomes the project's MCU everywhere
        self.selections.set_mcu(project_id, ws.toolchain.get("targetDevice", ""), ws.toolchain.get("devicePackage", ""))
        return self.generate(project_id)

    def _note_toolchain(self, project_id: str, ws: ProjectWorkspace) -> None:
        """The stated tool chain goes into the project's assistant file."""
        labels = {"kstackVersion": "K-Stack version", "workspaceVersion": "Workspace version", "targetDevice": "Target device", "devicePackage": "Device package", "compiler": "Compiler",
                  "compilerVersion": "Compiler version", "sipPath": "SIP package path"}
        lines = [f"{labels[k]}: {v}" for k, v in ws.toolchain.items() if k in labels]
        if ws.platformLabel:
            lines.insert(0, f"Workspace platform: {ws.platformLabel}")
        try:
            from app.services import project_file

            if Path(self.data_dir) == Path(settings.data_dir):
                project_file.set_section(project_id, "## Tool chain", lines, "Stated by the engineer when the project was set up.")
        except Exception:  # noqa: BLE001 - the note must not stop the project
            pass

    def set_tools(self, project_id: str, kstack_exe: str, platform_id: str,
                  platform_exe: str = "") -> ProjectWorkspace:
        ws = self._require(project_id)
        ws.kstackExe = (kstack_exe or "").strip().strip('"')
        ws.platformId = platform_id or ""
        spec = next((s for s in _platform_specs() if s["id"] == ws.platformId), None)
        ws.platformLabel = spec["label"] if spec else ""
        ws.platformExe = (platform_exe or "").strip().strip('"') or (_find(spec) if spec else "")
        self._save(ws)
        return self.generate(project_id)

    # -------------------------------- DBC --------------------------------
    def add_dbc(self, project_id: str, filename: str, data: bytes,
                channel: str | None = None) -> ProjectWorkspace:
        """Add a DBC/KDBC (CAN), LDF (LIN), CDD/KDD (diagnostics) or any other
        file: keep a copy in 01_User_Data and load it into the K-Stack project."""
        ws = self._require(project_id)
        entry = self._ingest(ws, project_id, filename, data, channel)
        ws.dbcFiles = [*[d for d in ws.dbcFiles if d.name != entry.name], entry]
        ws.dbcFiles.sort(key=_file_order)
        self._save(ws)
        return self.generate(project_id)

    def _ingest(self, ws: ProjectWorkspace, project_id: str, filename: str, data: bytes,
                channel: str | None = None, keep: DbcFile | None = None) -> DbcFile:
        """Read one input file, write both copies and describe it. `keep` is
        the earlier entry of the same file: its channel and node are kept."""
        name = _INVALID.sub("_", os.path.basename(filename or "network.dbc"))
        ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
        kind = input_kind(name)
        if not data.strip():
            raise WorkspaceError(f"{name} is empty.")
        # K-Stack saves its own formats (.kdbc) gzip-compressed: describe what is inside
        from app.extract.extractor import unwrap

        plain = unwrap(data)
        if kind == "dbc":
            info = parse_dbc(plain)
            # a .kdbc may not be plain DBC text, so only a .dbc is checked
            if ext == "dbc" and info["messages"] == 0 and b"VERSION" not in data[:4096] and b"BU_" not in data:
                raise WorkspaceError(f"{name} does not look like a DBC file.")
        elif kind == "ldf":
            info = parse_ldf(plain)
            if not info["ok"]:
                raise WorkspaceError(f"{name} does not look like an LDF file.")
        elif kind == "cdd":
            info = parse_cdd(plain)
            # a .kdd may not be CANdela XML, so only a .cdd is checked
            if ext == "cdd" and not info["ok"]:
                raise WorkspaceError(f"{name} does not look like a CANdela CDD file.")
        else:
            info = {"nodes": []}
        if not info.get("nodes"):
            info["nodes"] = sniff_nodes(plain)     # K-Stack's own formats
        user = Path(ws.userData) / kind / name
        kin = Path(ws.kstack) / "Input" / name
        for target in (user, kin):
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.is_file() or target.read_bytes() != data:
                target.write_bytes(data)
        sel = self.selections.get(project_id)
        ch = ""
        if kind in ("dbc", "ldf"):
            prefix = "CAN" if kind == "dbc" else "LIN"
            taken = {d.channel for d in ws.dbcFiles if d.kind == kind and d.name != name}
            ch = (keep.channel if keep and keep.channel and keep.channel not in taken else "") or channel or \
                self._channel_by_name(name, kind, sel, taken) or \
                next(c for c in (f"{prefix}{i}" for i in range(0, 32)) if c not in taken)
        elif kind == "cdd":
            # a diagnostic file can be bound to the CAN bus it is used on; several
            # may share a bus, and "" leaves it unassigned
            # by default the bus whose database is the diagnostic one ("…Diagnostic_CAN.dbc")
            diag = next((d.channel for d in ws.dbcFiles if d.kind == "dbc" and re.search(r"diag|uds|obd", d.name, re.I)), "")
            ch = keep.channel if keep else (channel or diag or self._channel_by_name(name, kind, sel, set()) or "")
        abbr = self.selections.ecu(sel.ecuNo, sel.custom).abbr if sel else None
        node = keep.node if keep and keep.node in info["nodes"] else \
            pick_node(info["nodes"], sel.ecuName if sel else "", abbr)
        return DbcFile(
            kind=kind, name=name, path=str(user), kstackPath=str(kin), channel=ch, network=Path(name).stem,
            nodes=info["nodes"], node=node,
            messages=info.get("messages", 0), signals=info.get("signals", 0),
            services=info.get("services", 0), bitrate=info.get("bitrate", ""),
            sha256=hashlib.sha256(data).hexdigest().upper(), bytes=len(data))

    @staticmethod
    def _channel_by_name(name: str, kind: str, sel, taken: set[str]) -> str:
        """The wizard's channel a file belongs to, told from its name: a diagnostic database goes to
        the channel set up for diagnostics, "Body_CAN.dbc" to the channel named Body. "" when unclear."""
        if not sel:
            return ""
        chans = sel.hardware.canChannels if kind in ("dbc", "cdd") else sel.hardware.linChannels if kind == "ldf" else []
        prefix = "LIN" if kind == "ldf" else "CAN"
        words = set(re.findall(r"[a-z]{3,}", re.sub(r"([a-z])([A-Z])", r"\1 \2", Path(name).stem).lower())) - {"can", "lin", "bus", "ecu"}
        diag = kind == "cdd" or bool(words & {"diag", "diagnostic", "diagnostics", "uds", "obd"})
        best, score = "", 0
        for i, c in enumerate(chans):
            ch = f"{prefix}{i}"
            if ch in taken:
                continue
            is_diag = "diag" in (getattr(c, "protocol", "") or "").lower() or "diag" in c.name.lower()
            s = (3 if diag and is_diag else 0) + len(words & set(re.findall(r"[a-z]{3,}", c.name.lower())))
            if not diag and is_diag and kind == "dbc":
                s = 0                    # an application database is not put on the diagnostic channel by its name
            if s > score:
                best, score = ch, s
        return best

    # ----------------------------- input sync -----------------------------
    def _input_paths(self, ws: ProjectWorkspace) -> list[Path]:
        """Every file the sync looks at: the user-data folders and K-Stack Input."""
        out: list[Path] = []
        for sub in ("dbc", "ldf", "cdd", "other"):
            d = Path(ws.userData) / sub
            if d.is_dir():
                out += [p for p in d.iterdir() if p.is_file()]
        d = Path(ws.kstack) / "Input"
        if d.is_dir():
            out += [p for p in d.iterdir() if p.is_file()]
        return out

    def input_signature(self, ws: ProjectWorkspace) -> tuple:
        sig = []
        for p in self._input_paths(ws):
            try:
                st = p.stat()
                sig.append((str(p), st.st_mtime_ns, st.st_size))
            except OSError:
                pass
        return tuple(sorted(sig))

    def sync_inputs(self, project_id: str, regenerate: bool = True) -> tuple[ProjectWorkspace, SyncResult]:
        """Bring the K-Stack inputs up to date with the files on disk.

        - a file edited in 01_User_Data or in 02_KStack/Input: the newer copy
          wins, it is copied to the other place and read again;
        - a DBC/KDBC, LDF, CDD/KDD dropped into either place, or any file
          dropped into 01_User_Data/other: it is added;
        - a file deleted from both places: it is dropped from the project.
        The K-Stack project is rewritten when anything changed; a changed
        file's entry goes back to "pending" so K-Stack syncs it again.
        """
        ws = self._require(project_id)
        res = SyncResult()
        files: list[DbcFile] = []
        for d in ws.dbcFiles:
            copies = [p for p in (Path(d.path), Path(d.kstackPath)) if str(p) not in ("", ".") and p.is_file()]
            if not copies:
                res.removed.append(d.name)
                continue
            newest = max(copies, key=lambda p: p.stat().st_mtime_ns)
            try:
                data = newest.read_bytes()
            except OSError as e:
                res.errors.append(f"{d.name}: {e}")
                files.append(d)
                continue
            other = [p for p in copies if p != newest]
            stale = len(copies) < 2 or any(p.read_bytes() != data for p in other)
            if hashlib.sha256(data).hexdigest().upper() == d.sha256.upper() and not stale:
                files.append(d)
                continue
            try:
                files.append(self._ingest(ws, project_id, d.name, data, d.channel or None, keep=d))
                if hashlib.sha256(data).hexdigest().upper() != d.sha256.upper():
                    res.changed.append(d.name)
            except WorkspaceError as e:
                res.errors.append(str(e))
                files.append(d)
        ws.dbcFiles = files
        known = {d.name for d in files} | set(res.removed)
        input_dir = Path(ws.kstack) / "Input"
        for p in self._input_paths(ws):
            if p.name in known:
                continue
            in_other = p.parent.name == "other" and p.parent.parent == Path(ws.userData)
            # in K-Stack Input only description files are taken: the rest
            # (ARXML the app or K-Stack put there) stays as it is
            if not in_other and input_kind(p.name) == "other":
                continue
            if p.parent == input_dir and input_kind(p.name) == "other":
                continue
            try:
                entry = self._ingest(ws, project_id, p.name, p.read_bytes())
                ws.dbcFiles.append(entry)
                known.add(entry.name)
                res.added.append(entry.name)
            except (WorkspaceError, OSError) as e:
                res.errors.append(str(e))
        ws.dbcFiles.sort(key=_file_order)
        if res.any:
            ws.lastSync = res
        self._save(ws)
        _signatures[project_id] = self.input_signature(ws)
        if res.any and regenerate:
            ws = self.generate(project_id)
        return ws, res

    def sync_if_changed(self, project_id: str) -> SyncResult | None:
        """Cheap check for the background watcher: sync only when a file in
        the watched folders was added, changed or removed."""
        ws = self.get(project_id)
        if not ws or not ws.root or not Path(ws.root).is_dir():
            return None
        sig = self.input_signature(ws)
        if _signatures.get(project_id) == sig:
            return None
        _, res = self.sync_inputs(project_id)
        return res

    # --------------------------- code generation ---------------------------
    def generate_code(self, project_id: str, sync_first: bool = True) -> ProjectWorkspace:
        """Update K-Stack's inputs and generate the code, without the engineer
        pressing anything in K-Stack.

        Two ways, in this order:
        - command line, when KSTACK_GENERATE_ARGS is set in backend/.env
          (placeholders {kpa} {gen} {input} {config} {workspace});
        - on Windows, by pressing K-Stack's own buttons through UI Automation:
          Project Settings (if shown), Input Files > Sync / Update, then
          Generate Code > Select all > Generate. K-Stack stays open.
        """
        if sync_first:
            self.sync_inputs(project_id)
        ws = self._require(project_id)
        method = automation_method()
        res = GenerateResult(configured=method != "none", method=method if method != "none" else "")
        exe = ws.kstackExe or os.environ.get("KSTACK_PATH") or ""
        gen = Path(ws.genFolder) if ws.genFolder else None
        timeout = int(os.environ.get("KSTACK_GENERATE_TIMEOUT", "300") or 300)
        if method == "none":
            res.message = ("Automatic generation works on Windows, where the app presses K-Stack's "
                           "Sync / Update and Generate buttons. Here, press Generate in K-Stack.")
        elif not exe or not os.path.isfile(exe):
            res.message = "K-Stack was not found on this computer, so the code could not be generated."
        elif not ws.kpaPath or not os.path.isfile(ws.kpaPath):
            res.message = "The K-Stack project has not been created yet."
        elif method == "cli":
            res.command = [exe, *expand_args(generate_template(), ws)]
            before = _tree_state(gen)
            try:
                proc = subprocess.run(res.command, capture_output=True, text=True, timeout=timeout,
                                      cwd=ws.kstack, check=False)  # noqa: S603
                res.returncode = proc.returncode
                res.log = [ln for ln in ((proc.stdout or "") + "\n" + (proc.stderr or "")).splitlines()
                           if ln.strip()][-200:]
            except subprocess.TimeoutExpired:
                res.log = [f"Stopped after {timeout} s without finishing."]
            except OSError as e:
                res.log = [f"Could not start K-Stack: {e}"]
            after = _tree_state(gen)
            res.generated = sum(1 for k, v in after.items() if before.get(k) != v)
            res.ok = res.returncode == 0
            res.message = (f"K-Stack generated the code: {res.generated} files written to {gen}."
                           if res.ok and res.generated else
                           "K-Stack finished but wrote no files. Check the command in KSTACK_GENERATE_ARGS."
                           if res.ok else
                           f"K-Stack code generation failed (exit code {res.returncode}). See the log.")
        else:
            from app.integration import kstack_ui

            before = _tree_state(gen)
            tree_log = str(self.data_dir / project_id / "kstack_ui_tree.txt")
            # 1. sync the input files; 2. if K-Stack applied anything, close it and complete what its
            # sync leaves ungenerable (duplicate names, unset addresses); 3. open it again and generate
            name = safe_name(ws.projectName)
            first = kstack_ui.run(exe, ws.kpaPath, name, ["sync"], tree_log, timeout, modules=len(ws.modules))
            steps = [s for s in first.get("steps") or [] if isinstance(s, dict)]
            out = first
            if first.get("ok"):
                applied = any(s.get("name") == "Input files" and "Nothing to update" not in str(s.get("detail")) for s in steps)
                if applied:
                    from app.generate import kstack_inputs_fix

                    closed = kstack_ui.run(exe, ws.kpaPath, name, ["quit"], tree_log, 60)
                    steps += [s for s in closed.get("steps") or [] if isinstance(s, dict) and s.get("name") != "Open K-Stack"]
                    if closed.get("ok"):
                        try:
                            for note in kstack_inputs_fix.repair_config(Path(ws.kstack) / "Config", Path(ws.kstack) / "Input"):
                                steps.append({"name": "Complete the configuration", "ok": True, "detail": note})
                        except Exception as e:  # noqa: BLE001 - generate anyway; K-Stack reports what is missing
                            steps.append({"name": "Complete the configuration", "ok": True, "detail": f"Not completed: {e}"})
                    else:
                        # K-Stack stayed open: generate anyway, so that the modules that can be generated are
                        steps.append({"name": "Complete the configuration", "ok": False,
                                      "detail": "K-Stack could not be closed, so what its sync leaves open was not completed. "
                                                "Close K-Stack and generate again if modules fail."})
                if out.get("ok"):
                    out = kstack_ui.run(exe, ws.kpaPath, name, ["generate"], tree_log, timeout, modules=len(ws.modules))
                    steps += [s for s in out.get("steps") or [] if isinstance(s, dict) and (applied or s.get("name") != "Open K-Stack")]
            out = {**out, "steps": steps}
            after = _tree_state(gen)
            res.steps = [s for s in out.get("steps") or [] if isinstance(s, dict)]
            res.log = [f"{'ok ' if s.get('ok') else 'FAILED '}{s.get('name')}: {s.get('detail')}" for s in res.steps]
            res.failed = int(out.get("failed") or 0)
            res.generated = sum(1 for k, v in after.items() if before.get(k) != v)
            modules = out.get("generated")
            res.ok = bool(out.get("ok"))
            if res.ok:
                res.message = (f"K-Stack updated the inputs and generated the code: {modules} module"
                               f"{'' if modules == 1 else 's'}, {res.generated} files written or changed in {gen}.")
            elif modules is not None and not res.failed and not out.get("error"):
                res.message = (f"K-Stack generated only {modules} of {len(ws.modules)} modules: the other "
                               "module boxes could not be ticked. Tick Select all in K-Stack and press Generate.")
            elif modules is not None and res.failed:
                which = [str(x) for x in out.get("failedModules") or []]
                res.message = (f"K-Stack generated {modules} modules but {res.failed} failed"
                               + (f": {'; '.join(which)}." if which else
                                  ". Open Generate Code in K-Stack to see which."))
            else:
                err = out.get("error") or "K-Stack automation stopped."
                # a missing licence is explained in full; the layout file adds nothing there
                res.message = err + (f" K-Stack's window layout was saved to {tree_log}."
                                     if os.path.isfile(tree_log) and "not licensed" not in err else "")
        try:
            logf = Path(ws.aiData) / "kstack_generate.log"
            logf.parent.mkdir(parents=True, exist_ok=True)
            logf.write_text("\n".join([res.at, " ".join(res.command), res.message, "", *res.log]) + "\n",
                            encoding="utf-8")
            res.logFile = str(logf)
        except OSError:
            pass
        ws.lastGenerate = res
        ws.genFiles = len(_tree_state(Path(ws.genFolder))) if ws.genFolder else 0
        return self._save(ws)

    def update_dbc(self, project_id: str, name: str, channel: str | None = None,
                   node: str | None = None) -> ProjectWorkspace:
        ws = self._require(project_id)
        hit = next((d for d in ws.dbcFiles if d.name == name), None)
        if not hit:
            raise WorkspaceError(f"{name} is not part of this project.")
        if channel and hit.kind == "cdd":
            hit.channel = "" if channel.lower() == "none" else channel
        elif channel:
            for d in ws.dbcFiles:
                if d is not hit and d.kind == hit.kind and d.channel == channel:
                    d.channel = hit.channel          # swap
            hit.channel = channel
        if node is not None:
            hit.node = node
        ws.dbcFiles.sort(key=_file_order)
        self._save(ws)
        return self.generate(project_id)

    def remove_dbc(self, project_id: str, name: str) -> ProjectWorkspace:
        ws = self._require(project_id)
        hit = next((d for d in ws.dbcFiles if d.name == name), None)
        if hit:
            # out of K-Stack Input; the user-data copy moves to _removed so the
            # input sync does not bring it back
            try:
                if hit.kstackPath:
                    Path(hit.kstackPath).unlink(missing_ok=True)
                if hit.path and Path(hit.path).is_file():
                    keep = Path(ws.userData) / "_removed" / Path(hit.path).name
                    keep.parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(hit.path, keep)
            except OSError:
                pass
        ws.dbcFiles = [d for d in ws.dbcFiles if d.name != name]
        self._save(ws)
        return self.generate(project_id)

    # ------------------------------ generate ------------------------------
    def _require(self, project_id: str) -> ProjectWorkspace:
        ws = self.get(project_id)
        if not ws or not ws.root:
            raise WorkspaceError("This project has no project folder yet.")
        return ws

    def plan(self, project_id: str) -> list[PortPinPlan]:
        sel = self.selections.get(project_id)
        if not sel:
            return []
        return plan_port(sel.variantId, sel.hardware, sel.requirement)

    # ------------------------------ peripheral settings ------------------------------
    def peripheral_settings(self, project_id: str) -> dict:
        try:
            return peripheral_settings.view(project_id, self.get(project_id), self.selections.get(project_id),
                                            self.plan(project_id), self.data_dir)
        except peripheral_settings.SettingsError as e:
            raise WorkspaceError(str(e)) from e

    def save_peripheral_settings(self, project_id: str, values: dict, links: dict) -> dict:
        try:
            return peripheral_settings.save(project_id, self.get(project_id), self.selections.get(project_id),
                                            self.plan(project_id), values, links, self.data_dir)
        except peripheral_settings.SettingsError as e:
            raise WorkspaceError(str(e)) from e
        except OSError as e:
            raise WorkspaceError(f"Could not write the K-Stack Config files: {e}") from e

    def autoconfig(self, project_id: str) -> dict:
        """The auto-configuration as it would be written now: the channel of every hardware signal,
        its IoHwAb entry, the application SWCs with their ports and runnables, and the port findings."""
        from app.generate import kstack_autoconfig as ac
        from app.services import app_blocks

        sel = self.selections.get(project_id)
        if not sel:
            raise WorkspaceError("Choose the ECU and hardware first.")
        plan = plan_port(sel.variantId, sel.hardware, sel.requirement)
        rows = ac.channel_plan(sel, plan)
        try:
            apps = app_blocks.view(project_id, sel.hardware, self.data_dir, getattr(sel, "ecuName", "")).applications
        except app_blocks.AppError:
            apps = []
        comps, interfaces, findings = ac.components(apps, sel, rows)
        comps, swreq = self._sw_requirements(project_id, comps, findings)
        return {"channels": rows, "components": comps, "interfaces": interfaces, "findings": findings, "swRequirements": swreq}

    def _sw_requirements(self, project_id: str, comps: list[dict], findings: list[dict]) -> tuple[list[dict], dict]:
        """The approved software requirements applied to the feature plan (app/generate/kstack_swreq.py)."""
        from app.generate import kstack_autoconfig as ac
        from app.generate import kstack_swreq
        from app.services import sw_requirements

        approved, total = sw_requirements.for_kstack(project_id, self.data_dir)
        before = ac.validate(comps)
        comps, report = kstack_swreq.apply(comps, approved, total)
        if approved:                     # the port checks again, on the SWCs as the requirements make them
            findings[:] = [f for f in findings if f not in before] + ac.validate(comps)
        findings += report["findings"]
        report["portMap"] = self._port_map(project_id, comps, findings)
        return comps, report

    def _port_map(self, project_id: str, comps: list[dict], findings: list[dict]) -> dict:
        """Every port of K-Stack's plan to the signal the Software Architecture's port mapping gives it (the network
        database signal, the IoHwAb entry of its hardware signal, Dcm / CanNm), with the engineer's corrections
        (app/generate/port_map.py). The K-Stack agent maps and connects the ports from it."""
        from app.generate import kstack_autoconfig as ac
        from app.generate import port_map

        sel = self.selections.get(project_id)
        if not sel:
            return {}
        try:
            wsp = self.get(project_id)
        except Exception:  # noqa: BLE001
            wsp = None
        files = list(wsp.dbcFiles) if wsp else []
        try:
            rows = ac.channel_plan(sel, plan_port(sel.variantId, sel.hardware, sel.requirement))
        except Exception:  # noqa: BLE001
            rows = []
        db = port_map.database(files, list(sel.hardware.networkNodes), getattr(sel, "ecuName", ""))
        out, more = port_map.apply(comps, db, list(sel.hardware.signals), rows, port_map.load_choices(self.data_dir, project_id),
                                   has_cdd=any(d.kind == "cdd" for d in files))
        findings += more
        return port_map.summary(out, db)

    def refresh(self, project_id: str) -> ProjectWorkspace | None:
        ws = self.get(project_id)
        return self.generate(project_id) if ws and ws.root else None

    def generate(self, project_id: str) -> ProjectWorkspace:
        """(Re)write the K-Stack project, the workspace project and the AI data
        from the current hardware setup."""
        ws = self._require(project_id)
        project = self.projects.get(project_id)
        sel = self.selections.get(project_id)
        ws.projectName = project.name
        items = [CreatedItem(key="folders", title="Project folder", path=ws.root,
                             detail=", ".join(f["name"] for f in FOLDERS))]
        notes: list[str] = []
        name = safe_name(project.name)
        ide_dir = Path(ws.workspace) / name
        if not sel:
            ws.items, ws.notes = items, ["Choose the ECU and hardware to create the K-Stack project."]
            return self._save(ws)

        plan = plan_port(sel.variantId, sel.hardware, sel.requirement)
        from app.generate.ide_workspace import gen_folder as ide_gen_folder

        gen_folder = ide_gen_folder(Path(ws.workspace), name, ws.platformId, sel.mcu)
        apps = []
        try:                                     # the features become the application SWCs
            from app.services import app_blocks

            bid = self.selections.baseline(project_id)
            frozen = self.selections._baselines.applications_for(project_id, bid, sel.hardware) if bid else None
            apps = [a for a in (frozen or app_blocks.view(project_id, sel.hardware, self.data_dir,
                                                          getattr(sel, "ecuName", ""))).applications]
            if bid:
                notes.append(f"Made from System Engineering baseline {self.selections._baselines.label(project_id, bid)} "
                             "(Software Design's selected baseline), not the live draft.")
        except Exception as e:  # noqa: BLE001 - the features must not stop the project
            notes.append(f"The features were not read, so no application SWCs were added: {e}")
        try:
            res = build_kstack_project(Path(ws.kstack), project.name, sel, plan, ws.dbcFiles, gen_folder, apps,
                                       swc_plan=lambda comps, findings: self._sw_requirements(project_id, comps, findings))
        except OSError as e:
            raise WorkspaceError(f"Could not write the K-Stack project: {e}") from e
        ws.kpaPath, ws.portXmlPath = str(res["kpa"]), str(res["port"])
        ws.genFolder, ws.device, ws.modules = str(gen_folder), res["device"], res["modules"]
        used = [r for r in plan if r.used]
        ws.pinsConfigured, ws.pinsTotal = len(used), len(plan)
        ws.pinsToCheck = sum(1 for r in used if not r.modeKnown)
        notes += res["notes"]
        notes += autoconfig_notes(res.get("channels", []), res.get("findings", []), len(apps))
        # the engineer's peripheral settings go back into the (re)written Config files
        try:
            ps_res = peripheral_settings.apply(project_id, ws, sel, plan, self.data_dir)
            notes += [n for n in ps_res["notes"] if ps_res["files"] or "kept" in n]
        except Exception as e:  # noqa: BLE001 - settings must not stop the project
            notes.append(f"Peripheral settings were not written: {e}")
        items.append(CreatedItem(
            key="kstack", title="K-Stack project", path=ws.kpaPath,
            detail=f"{len(res['modules'])} modules, {self._file_summary(ws.dbcFiles)}, "
                   f"device {res['device']['part']}"))
        items.append(CreatedItem(
            key="pinmap", title="Pin mapping (Port module)", path=ws.portXmlPath,
            detail=f"{len(used)} of {len(plan)} MCU pins configured"))
        if sel.variantId != "abs":
            notes.append("The Port module names each pin after the board signal the HSIS gives its pad "
                         "(PortPin_DO_uC_SEL_M4), as K-Stack does. Pads known only by their package ball get no "
                         "PortPinId here: K-Stack's device data sets it.")
        elif ws.pinsToCheck:
            notes.append(f"{ws.pinsToCheck} pins use a function from the HSIS that K-Stack's S32K144 pad list "
                         "does not offer (for example FTM0_CH3 on PTD1). The function is set and added "
                         "to that pin's mode list - confirm these pins in K-Stack.")
        loose = peripherals_without_module(sel)
        if loose:
            notes.append(f"{', '.join(loose)}: the K-Stack workspace this was built against has no module "
                         "for these. They are recorded in 04_AI_Data and io_map.h - add them in K-Stack "
                         "as a complex driver.")
        kinds = {d.kind for d in ws.dbcFiles}
        if "ldf" in kinds or "cdd" in kinds:
            notes.append("LDF and CDD files are copied to the K-Stack Input folder and listed in the project. "
                         "The K-Stack sample this was built against only showed DBC inputs, so if K-Stack "
                         "does not pick them up, import them from Input by hand.")
        if "other" in kinds:
            notes.append("Other uploaded files are copied to the K-Stack Input folder as they are. They are "
                         "not listed in the .kpa - import them in K-Stack if it does not show them.")
        if "dbc" not in kinds and (sel.requirement.can > 0):
            notes.append("No DBC file yet - add the DBC files so K-Stack can build the CAN stack.")
        if any(not d.node for d in ws.dbcFiles if d.kind == "dbc"):
            notes.append("Could not tell which DBC node is this ECU - choose the node for each DBC file.")

        try:
            from app.services.ide_workspace_service import create_project as create_ide_workspace  # the IDE tab's own path

            ide = create_ide_workspace(Path(ws.workspace), name, ws.platformId, ws.platformLabel, sel, plan,
                                     ws.platformExe)
            ws.ideProjectPath = str(ide["path"])
            detail = ws.platformLabel or "No platform chosen"
            if "Makefile" in ide["created"] or (Path(ide["path"]) / "Makefile").is_file():
                detail += (", S32DS managed project from the SDK example" if ide.get("managed") else ", builds with the IDE's GCC" if ide["buildable"]
                           else ", Makefile written (ARM GCC not found in the IDE folder)")
            items.append(CreatedItem(key="workspace", title="Workspace project", path=ws.ideProjectPath,
                                     detail=detail))
        except OSError as e:
            items.append(CreatedItem(key="workspace", title="Workspace project", ok=False, detail=str(e)))

        ws.items, ws.notes = items, notes
        ws.automation = automation_method()
        ws.generateConfigured = ws.automation != "none"
        ws.genFiles = len(_tree_state(Path(ws.genFolder))) if ws.genFolder else 0
        self._save(ws)
        try:
            self._sync_ai_data(ws, plan, res, sel)
            ws.items.append(CreatedItem(key="ai", title="AI data", path=ws.aiData,
                                        detail="Selection, hardware setup, pin map"))
        except OSError as e:
            ws.items.append(CreatedItem(key="ai", title="AI data", ok=False, detail=str(e)))
        return self._save(ws)

    def _sync_ai_data(self, ws: ProjectWorkspace, plan: list[PortPinPlan], res: dict, sel=None) -> None:
        ai = Path(ws.aiData)
        ai.mkdir(parents=True, exist_ok=True)
        src = self.data_dir / ws.projectId
        for f in src.glob("*.json"):
            shutil.copy2(f, ai / f.name)
        (ai / "pin_map.csv").write_text(pin_map_csv(plan), encoding="utf-8")
        (ai / "kstack_inputs.json").write_text(json.dumps({
            "project": ws.kpaPath, "device": res["device"], "modules": res["modules"],
            "canChannels": res["canChannels"],
            "peripherals": [p.model_dump() for p in sel.hardware.peripherals] if sel else [],
            "dbcFiles": [d.model_dump() for d in ws.dbcFiles],
            "portPins": [r.model_dump() for r in plan if r.used],
        }, indent=2), encoding="utf-8")
        readme = Path(ws.root) / "README.txt"
        lines = [f"{ws.projectName}", "=" * max(8, len(ws.projectName)), ""]
        lines += [f"{f['name']:<14} {f['purpose']}" for f in FOLDERS]
        if Path(ws.workspace).parent != Path(ws.root):
            lines.append(f"\nThe workspace is stored outside this folder: {ws.workspace}")
        lines += ["", f"K-Stack project : {ws.kpaPath}", f"Workspace project: {ws.ideProjectPath}", ""]
        readme.write_text("\n".join(lines), encoding="utf-8")

    @staticmethod
    def _file_summary(files: list[DbcFile]) -> str:
        parts = []
        for kind in ("dbc", "ldf", "cdd"):
            n = sum(1 for d in files if d.kind == kind)
            if n or kind == "dbc":
                parts.append(f"{n} {kind.upper()} file{'' if n == 1 else 's'}")
        n = sum(1 for d in files if d.kind == "other")
        if n:
            parts.append(f"{n} other input file{'' if n == 1 else 's'}")
        return ", ".join(parts)

    # -------------------------------- open --------------------------------
    def open(self, project_id: str, target: str) -> OpenToolResult:
        ws = self._require(project_id)
        if target == "folder":
            return self._start([], ws.root)
        if target == "kstack":
            if not ws.kpaPath or not os.path.isfile(ws.kpaPath):
                return OpenToolResult(ok=False, message="The K-Stack project has not been created yet.")
            exe = ws.kstackExe or os.environ.get("KSTACK_PATH") or ""
            # inputs first, so K-Stack opens on the current files
            ws, sync = self.sync_inputs(project_id)
            done: list[str] = []
            if sync.any:
                done.append(f"Input files updated ({', '.join([*sync.added, *sync.changed, *sync.removed])}).")
            gen = None
            method = automation_method()
            if method != "none" and os.environ.get("KSTACK_GENERATE_ON_OPEN", "1") != "0" \
                    and exe and os.path.isfile(exe):
                ws = self.generate_code(project_id, sync_first=False)
                gen = ws.lastGenerate
                done.append(gen.message)
                if method == "ui":
                    # the automation started K-Stack itself and left it open
                    return OpenToolResult(ok=gen.ok, message=" ".join(done), command=[exe, ws.kpaPath])
            if exe and os.path.isfile(exe):
                argv = [exe, *expand_args(os.environ.get("KSTACK_OPEN_ARGS") or "{kpa}", ws)]
                out = self._start(argv, None)
            else:
                out = self._start([], ws.kpaPath,
                                  missing="K-Stack was not found on this computer. Choose it under "
                                          "'Change tools' on the Dashboard, or open the .kpa file from K-Stack.")
            if out.ok:
                out.message = " ".join([*done, "K-Stack is starting with this project."])
            out.ok = out.ok and (gen is None or gen.ok)
            return out
        if target == "ide":
            if not ws.ideProjectPath:
                return OpenToolResult(ok=False, message="The workspace project has not been created yet.")
            exe = ws.platformExe
            if exe and os.path.isfile(exe):
                if ws.platformId not in ECLIPSE_BASED:
                    return self._start([exe], None)
                return self._open_eclipse(exe, ws, project_id)
            return self._start([], ws.ideProjectPath,
                               missing=f"{ws.platformLabel or 'The IDE'} was not found on this computer - "
                                       "the project folder was opened instead.")
        return OpenToolResult(ok=False, message=f"Unknown target: {target}")

    def _open_eclipse(self, exe: str, ws: ProjectWorkspace, project_id: str) -> OpenToolResult:
        """Import the project, start the IDE on the project's workspace and make
        sure it stays open. An IDE that exits within a few seconds is reported
        with its own error log, and started again without the workspace."""
        _ide_log.clear()
        note = self._import_into_ide(exe, ws)
        argv = [exe, "-data", ws.workspace]
        log_file = self.data_dir / project_id / "ide_open.log"
        wait = float(os.environ.get("ECU_IDE_START_WAIT", "12") or 12)

        def launch(cmd: list[str]) -> tuple[bool, int | None, str]:
            try:
                proc = subprocess.Popen(cmd, cwd=os.path.dirname(exe) or None, close_fds=True)  # noqa: S603
            except OSError as e:
                return False, None, str(e)
            end = time.time() + wait
            while time.time() < end:
                code = proc.poll()
                if code is not None:
                    return False, code, ""
                time.sleep(0.5)
            return True, None, ""

        alive, code, err = launch(argv)
        if alive:
            try:                                   # keep what the import step said
                log_file.parent.mkdir(parents=True, exist_ok=True)
                log_file.write_text("\n".join([utcnow_iso(), "start: " + " ".join(argv), "stayed open",
                                               f"import: {note}", *_ide_log]) + "\n", encoding="utf-8")
            except OSError:
                pass
            return OpenToolResult(ok=True, command=argv,
                                  message=f"{note} {ws.platformLabel} is open on this workspace.".strip())
        # it closed: keep what it said, then try a plain start
        tail: list[str] = []
        elog = Path(ws.workspace) / ".metadata" / ".log"
        try:
            if elog.is_file():
                tail = elog.read_text(encoding="utf-8", errors="replace").splitlines()[-120:]
        except OSError:
            pass
        lines = [utcnow_iso(), "start: " + " ".join(argv),
                 f"closed after start, exit code {code}" if not err else f"could not start: {err}",
                 f"import: {note}", *_ide_log, "", f"--- last lines of {elog} ---", *tail]
        try:
            log_file.parent.mkdir(parents=True, exist_ok=True)
            log_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
        except OSError:
            pass
        reason = next((ln.strip() for ln in reversed(tail) if ln.startswith("!MESSAGE") and len(ln) > 10), "")
        reason = reason.replace("!MESSAGE", "").strip()
        alive2, _, _ = launch([exe])
        msg = (f"{ws.platformLabel} closed right after starting on the project's workspace"
               + (f" (it reported: {reason})" if reason else f" (exit code {code})") + ". ")
        if alive2:
            msg += (f"It was started again without the workspace. In its workspace window choose {ws.workspace}, "
                    "or use File > Import > Existing Projects into Workspace with "
                    f"{ws.ideProjectPath}. ")
        else:
            msg += "A plain start closed as well, so the problem is in the IDE itself. Start it from the Start menu to see its message. "
        msg += f"Details were saved to {log_file}."
        return OpenToolResult(ok=False, message=msg, command=argv)

    @staticmethod
    def import_command(exe: str, workspace: str, project: str) -> list[str]:
        """The headless import as NXP documents it for S32 Design Studio
        (HOWTO_S32_Design_Studio_Command_Line_Interface.pdf in the installation):
        on Windows it has to be eclipsec.exe, told to use the product's s32ds.ini.
        The IDE's own s32ds.exe returns at once and imports nothing."""
        folder = Path(exe).parent
        console = folder / "eclipsec.exe"
        ini = folder / (Path(exe).stem + ".ini")
        cmd = [str(console) if console.is_file() else exe, "-noSplash", "-consoleLog", "--launcher.suppressErrors"]
        if console.is_file() and ini.is_file():
            cmd += ["--launcher.ini", str(ini)]
        return cmd + ["-application", "org.eclipse.cdt.managedbuilder.core.headlessbuild",
                      "-data", workspace, "-import", project]

    @staticmethod
    def _import_into_ide(exe: str, ws: ProjectWorkspace) -> str:
        """Put the project into the Eclipse workspace, so the IDE shows it when
        it opens. Uses the IDE's own headless importer; skipped when the
        workspace already knows the project."""
        name = Path(ws.ideProjectPath).name
        meta = Path(ws.workspace) / ".metadata"
        if (meta / ".plugins" / "org.eclipse.core.resources" / ".projects" / name).is_dir():
            return "The project is already in the workspace."
        if (meta / ".lock").exists():
            try:                                   # an open IDE holds this file
                os.rename(meta / ".lock", meta / ".lock")
            except OSError:
                return ("The IDE is already open on this workspace, so the project could not be added. "
                        "In the IDE: File > Import > Existing Projects into Workspace.")
        cmd = WorkspaceService.import_command(exe, ws.workspace, ws.ideProjectPath)
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=240, check=False)  # noqa: S603
            _ide_log.append("import: " + " ".join(cmd))
            _ide_log.append(f"import exit code {proc.returncode}")
            _ide_log.extend(((proc.stdout or "") + (proc.stderr or "")).splitlines()[-30:])
        except subprocess.TimeoutExpired:
            return "Adding the project to the workspace took too long. Import it from the IDE."
        except OSError as e:
            return f"Could not add the project to the workspace ({e}). Import it from the IDE."
        # a project inside the workspace folder may leave no entry under .projects,
        # so the importer's own exit code counts too
        if proc.returncode == 0 or (meta / ".plugins" / "org.eclipse.core.resources" / ".projects" / name).is_dir():
            return "The project was added to the workspace."
        said = [ln.strip() for ln in ((proc.stdout or "") + (proc.stderr or "")).splitlines() if ln.strip()]
        why = f" It said: {said[-1][:200]}" if said else ""
        return (f"The IDE did not add the project to the workspace (exit code {proc.returncode}).{why} "
                "In the IDE: File > Import > Existing Projects into Workspace.")

    @staticmethod
    def _start(argv: list[str], path: str | None, missing: str = "") -> OpenToolResult:
        try:
            if argv:
                subprocess.Popen(argv, close_fds=True)  # noqa: S603
                return OpenToolResult(ok=True, message="Started.", command=argv)
            if platform.system() == "Windows":
                if missing and path and path.lower().endswith(".kpa"):
                    return OpenToolResult(ok=False, message=missing)
                os.startfile(path)  # type: ignore[attr-defined]  # noqa: S606
            elif platform.system() == "Darwin":
                subprocess.Popen(["open", path])  # noqa: S603,S607
            else:
                if not shutil.which("xdg-open"):
                    return OpenToolResult(ok=False, message=missing or f"Open it by hand: {path}")
                subprocess.Popen(["xdg-open", path])  # noqa: S603,S607
            return OpenToolResult(ok=not missing, message=missing or "Opened.", command=[path or ""])
        except Exception as e:  # noqa: BLE001
            return OpenToolResult(ok=False, message=f"Could not start it: {e}")

    # --------------- K-Stack on the engineer's PC, in the project's own folder ---------------
    def _pc_root(self, ws: ProjectWorkspace, root: str) -> str:
        """The project folder on the engineer's PC, from the full path they gave for the folder chosen
        with Browse (or for the project folder itself). "" when no path was given."""
        root = (root or "").strip().strip('"').rstrip("\\/")
        if not root:
            return ""
        if not _WIN_ABS.match(root + "\\"):
            raise WorkspaceError("Give the full path as Windows shows it, for example D:\\ECU Projects.")
        folder = Path(ws.root).name
        parts = [p for p in re.split(r"[\\/]+", root) if p]
        new = root if parts[-1].lower() == folder.lower() else _pc_join(root, folder)
        if ws.clientRoot and not _WIN_ABS.match(ws.clientRoot) and not ws.clientRoot.startswith("/"):
            # chosen with Browse: its name is known, so the path has to lead to that folder
            chosen = [p for p in re.split(r"[\\/]+", ws.clientRoot) if p][0]
            parent = [p for p in re.split(r"[\\/]+", new) if p][-2]
            if chosen.lower() != parent.lower():
                raise WorkspaceError(f"The path has to end with \\{chosen}, the folder you chose with Browse.")
        return new

    def kstack_place(self, project_id: str, root: str = "") -> dict:
        """Where K-Stack on the engineer's PC keeps this project when it works in the project's own
        folder: full Windows paths for K-Stack, and the same places relative to the project folder for
        the browser that writes into it. `root` is the full path of the folder chosen with Browse (the
        browser tells a web page only its name), or of the project folder itself; it is kept once
        K-Stack has found the project there (set_kstack_on_pc)."""
        ws = self._require(project_id)
        if not ws.hosted:
            return {"possible": False, "reason": "local",
                    "message": "AI Studio runs on this computer: K-Stack on this PC keeps the project in its own projects folder."}
        if not ws.kpaPath or not ws.kstack:
            return {"possible": False, "reason": "setup", "message": "The K-Stack project is not set up yet."}
        base = self._pc_root(ws, root) or ws.clientRoot or ""
        if not _WIN_ABS.match(base):
            picked = [p for p in re.split(r"[\\/]+", base) if p]
            return {"possible": False, "reason": "path",
                    "folder": picked[0] if picked and not base.startswith("/") else "",
                    "message": "K-Stack needs the full path of the folder on this PC."}

        def rel(p: str, fallback: str) -> str:
            try:
                return Path(p).relative_to(ws.root).as_posix() if p else fallback
            except ValueError:
                return fallback

        k = rel(ws.kstack, "02_KStack")
        places = {"workspace": k, "kpa": rel(ws.kpaPath, f"{k}/{Path(ws.kpaPath).name}"),
                  "input": f"{k}/Input", "config": f"{k}/Config", "gen": rel(ws.genFolder, f"{k}/gen")}
        return {"possible": True, "clientRoot": base, "rel": places,
                **{name: base + "\\" + r.replace("/", "\\") for name, r in places.items()}}

    def set_kstack_on_pc(self, project_id: str, owned: bool, root: str = "") -> ProjectWorkspace:
        """K-Stack on the engineer's PC now works in the project folder's 02_KStack (or no longer):
        from then on saving the project to the PC leaves that folder to K-Stack. K-Stack found the
        project by `root`, so that is where the folder is: it is kept, and the paths shown follow it."""
        ws = self._require(project_id)
        new = self._pc_root(ws, root) if owned else ""
        if ws.kstackOnPc != bool(owned) or (new and new != ws.clientRoot):
            ws.kstackOnPc = bool(owned)
            if new:
                ws.clientRoot = new
            self._save(ws)
        return ws

    # ------------------------- the project's files -------------------------
    def files(self, project_id: str) -> dict:
        """Every file of the project folder, for the browser to save on the engineer's PC."""
        ws = self.get(project_id)
        if not ws or not ws.root or not Path(ws.root).is_dir():
            raise WorkspaceError("The project has no folder yet.")
        root = Path(ws.root)
        out = []
        for f in sorted(root.rglob("*")):
            if f.is_file() and not f.is_symlink():
                out.append({"path": f.relative_to(root).as_posix(), "size": f.stat().st_size})
        # K-Stack on the PC keeps its project in 02_KStack there: a save must not put AI Studio's own
        # set-up files over what K-Stack configured
        skip = []
        if ws.hosted and ws.kstackOnPc and ws.kstack:
            try:
                skip = [Path(ws.kstack).relative_to(root).as_posix() + "/"]
            except ValueError:
                skip = []
        return {"folder": root.name, "clientRoot": ws.clientRoot, "files": out, "skip": skip}

    def file_bytes(self, project_id: str, rel: str) -> bytes:
        """A project file as it is saved on the engineer's PC: paths that point into the server's
        copy (in the K-Stack project, the IDE project) point into their folder instead."""
        f = self.file_path(project_id, rel)
        data = f.read_bytes()
        ws = self.get(project_id)
        if not ws or not ws.hosted or not ws.clientRoot or len(data) > 4_000_000:
            return data
        root = ws.root.encode()
        if root not in data:
            return data
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            return data
        win = not ws.clientRoot.startswith("/")

        def there(m: re.Match) -> str:
            tail = m.group(1)
            return ws.clientRoot + (tail.replace("/", "\\") if win else tail)

        swap = lambda t: re.sub(re.escape(ws.root) + r"((?:/[^\s\"'<>|*?]*)?)", there, t)  # noqa: E731

        def walk(v):
            if isinstance(v, str):
                return swap(v)
            if isinstance(v, list):
                return [walk(x) for x in v]
            if isinstance(v, dict):
                return {k: walk(x) for k, x in v.items()}
            return v

        try:
            return json.dumps(walk(json.loads(text)), indent=2).encode("utf-8")
        except ValueError:
            return swap(text).encode("utf-8")

    def file_path(self, project_id: str, rel: str) -> Path:
        ws = self.get(project_id)
        if not ws or not ws.root:
            raise WorkspaceError("The project has no folder yet.")
        root = Path(ws.root).resolve()
        f = (root / rel).resolve()
        if root not in f.parents or not f.is_file():
            raise WorkspaceError("File not found in the project folder.")
        return f

