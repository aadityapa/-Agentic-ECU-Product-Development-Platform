"""Tool and Environment Setup (Hardware Design, KARNEX 2026-12-08: "Hw design add one phase 1st tool and environment
for hw design with as same as SW but target for HW development"; approved mock-up
https://claude.ai/artifact/DrTBQmzZXBvnxPmz9hah8S).

The first Hardware Design area, the hardware twin of Software Design's Development Environment Setup
(services/dev_env.py). Two tabs:

* *Design environment*: the EDA tool (KiCad / Altium Designer / OrCAD X-Allegro / Fusion Electronics), its
  version, licence and project file, the hardware project folder ``<project>/06_Hardware`` (05_TestEnv is V&V's),
  the libraries and where parts come from, the form factor (outline, size, layers, connectors and keep-outs: limits
  PCB design keeps to), the design rules / manufacturer and the export pack.
* *Test environment*: the bench instruments, the test software and drivers, the board bring-up checks (seeded from
  the hardware design) and a read-only summary of V&V's HIL set-up.

Kept in ``<data>/<project>/hw_env.json``: the settings, the last Check this PC, the files Generate workspace wrote
(sha256, so a file the engineer changed is never overwritten) and the *environment record*: every saved change
numbered HWENV-01, HWENV-02 … (field, old, new, who, when, sha-256 fingerprint of the environment).
Set once for the project, like the software environment: configured from the first save, and changed later.
"""
from __future__ import annotations

import hashlib
import json
import platform
import re
import sys
import threading
import time
from pathlib import Path

from app.core.config import settings
from app.services import ide_detect, test_env_state

_LOCK = threading.Lock()

HW_FOLDER = "06_Hardware"
SUBFOLDERS = ["Schematic", "PCB", "Libraries/Symbols", "Libraries/Footprints", "Libraries/3D", "Outputs", "Docs", "Bench"]

EDA_TOOLS = [
    {"id": "kicad", "label": "KiCad", "project": ".kicad_pro"},
    {"id": "altium", "label": "Altium Designer", "project": ".PrjPcb"},
    {"id": "orcad", "label": "OrCAD X / Allegro", "project": ".opj"},
    {"id": "fusion", "label": "Fusion Electronics (Eagle)", "project": ".fsch"},
]
LICENSES = ["licensed", "evaluation", "free", "not licensed", "unknown"]
PARTS_SOURCES = {"karnex": "Karnex approved parts only", "karnex_then_distributor": "Karnex list, then distributor",
                 "free": "Any part (free choice)"}
OUTLINES = ["preset", "dxf", "step"]
EXPORTS = {"gerber": "Gerber X2 + drill", "odb": "ODB++", "ipc2581": "IPC-2581", "bom": "BOM (.xlsx)",
           "pnp": "Pick-and-place (.csv)", "step": "STEP 3D model", "schpdf": "Schematic PDF", "asmpdf": "Assembly drawing PDF"}
INSTRUMENT_ROLES = ["Power supply", "Oscilloscope", "Digital multimeter", "Electronic load", "CAN / LIN interface",
                    "Function generator"]
SOFTWARE = [("visa", "VISA library"), ("python", "Python / PyVISA"), ("candriver", "CAN / LIN driver"),
            ("kflash", "K-Flash"), ("bridge", "Bench Bridge"), ("runner", "Test runner")]

# the environment: what is fingerprinted, in this order, with the name the record shows
FIELDS: list[tuple[str, str]] = [
    ("edaTool", "EDA tool"), ("edaVersion", "EDA version"), ("edaLicense", "EDA licence"), ("edaProject", "EDA project file"),
    ("hwFolder", "Hardware project folder"),
    ("symbolLib", "Symbol library"), ("footprintLib", "Footprint library"), ("modelLib", "3D model library"),
    ("partsSource", "Parts source"), ("automotiveOnly", "Automotive grade only"), ("needFootprint3d", "Part needs footprint and 3D model"),
    ("secondSource", "Allow second source"),
    ("outline", "Outline from"), ("outlinePreset", "Outline preset"), ("outlineFile", "Enclosure file"),
    ("width", "Width (mm)"), ("height", "Height (mm)"), ("thickness", "Thickness (mm)"), ("layers", "Layers"),
    ("copper", "Copper"), ("holes", "Mounting holes"), ("connectors", "Connectors and keep-outs"),
    ("dfmProfile", "Manufacturer profile"), ("ipcClass", "IPC class"), ("minTrack", "Min track (mm)"), ("minGap", "Min gap (mm)"),
    ("minDrill", "Min drill (mm)"), ("hvClearance", "HV clearance (mm)"),
    ("exports", "Export pack"), ("exportFolder", "Export folder"),
    ("instruments", "Bench instruments"), ("software", "Test software and drivers"), ("bringup", "Bring-up checks"),
]
LABEL = dict(FIELDS)
BOOLS = {"automotiveOnly", "needFootprint3d", "secondSource"}
LISTS = {"connectors", "exports", "instruments", "software", "bringup"}
DESIGN_KEYS = [k for k, _ in FIELDS if k not in ("instruments", "software", "bringup")]

DEFAULTS: dict = {
    "edaTool": "kicad", "edaVersion": "", "edaLicense": "unknown", "edaProject": "", "hwFolder": "",
    "symbolLib": "", "footprintLib": "", "modelLib": "", "partsSource": "karnex_then_distributor",
    "automotiveOnly": True, "needFootprint3d": True, "secondSource": False,
    "outline": "preset", "outlinePreset": "", "outlineFile": "", "width": "", "height": "", "thickness": "1.6",
    "layers": "4", "copper": "2 oz outer / 1 oz inner", "holes": "4 × M3, 4 mm from the edge", "connectors": [],
    "dfmProfile": "Automotive standard", "ipcClass": "3", "minTrack": "0.15", "minGap": "0.15", "minDrill": "0.3",
    "hvClearance": "", "exports": list(EXPORTS), "exportFolder": "",
    "instruments": [], "software": [], "bringup": [],
}

# what Check this PC looks for on the computer the studio runs on (Uninstall entries, usual folders, System32)
TOOL_SPECS: list[dict] = [
    {"id": "kicad", "kind": "eda", "label": "KiCad", "displayName": r"^KiCad", "exe": ["kicad.exe"],
     "folders": ["{pf}/KiCad/*", "{pf}/KiCad"], "versionFrom": ["registry", "folder"]},
    {"id": "altium", "kind": "eda", "label": "Altium Designer", "displayName": r"^Altium Designer", "exe": ["X2.EXE", "X2.exe"],
     "folders": ["{pf}/Altium/AD*"], "versionFrom": ["registry", "file", "folder"]},
    {"id": "orcad", "kind": "eda", "label": "OrCAD X / Allegro", "displayName": r"Cadence|OrCAD|Allegro",
     "exe": ["capture.exe", "Capture.exe", "allegro.exe"], "folders": ["{drive}/Cadence/*/tools"], "versionFrom": ["registry", "folder"]},
    {"id": "fusion", "kind": "eda", "label": "Fusion Electronics (Eagle)", "displayName": r"Autodesk Fusion|EAGLE",
     "exe": ["Fusion360.exe", "eagle.exe"], "folders": ["{home}/AppData/Local/Autodesk/webdeploy/production/*", "{pf}/EAGLE*", "{drive}/EAGLE*"],
     "versionFrom": ["registry", "folder"]},
    {"id": "keysight", "kind": "visa", "label": "Keysight IO Libraries", "displayName": r"Keysight IO Libraries|IO Libraries Suite",
     "exe": ["KeysightConnectionExpert.exe", "AgilentConnectionExpert.exe", "IOControl.exe"],
     "folders": ["{pf}/Keysight/IO Libraries Suite"], "versionFrom": ["registry"]},
    {"id": "nivisa", "kind": "visa", "label": "NI-VISA", "displayName": r"^NI-VISA|National Instruments VISA",
     "exe": ["visa64.dll", "visa32.dll"], "folders": ["C:/Windows/System32"], "versionFrom": ["registry"]},
    {"id": "vector-xl", "kind": "can", "label": "Vector XL Driver", "displayName": r"Vector Driver Setup|XL Driver Library|Vector Driver",
     "exe": ["vxlapi64.dll", "vxlapi.dll"], "folders": ["C:/Windows/System32"], "versionFrom": ["registry"]},
    {"id": "pcan", "kind": "can", "label": "PCAN-Basic", "displayName": r"PCAN-Basic|PEAK-Drivers|PEAK-System",
     "exe": ["PCANBasic.dll"], "folders": ["C:/Windows/System32"], "versionFrom": ["registry"]},
    {"id": "canoe", "kind": "can", "label": "Vector CANoe", "displayName": r"^Vector CANoe|^CANoe",
     "exe": ["CANoe64.exe", "CANoe32.exe"], "folders": ["{pf}/Vector CANoe*/Exec64", "{pf}/Vector CANoe*/Exec32"],
     "versionFrom": ["registry", "folder"]},
    {"id": "kflash", "kind": "flash", "label": "K-Flash", "displayName": r"K-?Flash",
     "exe": ["KFlash.exe", "KFlash.Agent.exe"], "folders": ["{pf}/Karnex/K-Flash*", "{pf}/K-Flash*", "{pf}/Karnex/KFlash*"],
     "versionFrom": ["registry", "folder"]},
]


class HwEnvError(ValueError):
    """Something the engineer has to do first (409)."""


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def hosted() -> bool:
    from app.services.workspace_service import hosted as _h
    return _h()


def _canon(v) -> str:
    if isinstance(v, bool):
        return "yes" if v else "no"
    if isinstance(v, (list, dict)):
        return json.dumps(v, sort_keys=True, ensure_ascii=False)
    return str(v if v is not None else "")


def fingerprint(env: dict) -> str:
    return hashlib.sha256(json.dumps({k: _canon(env.get(k)) for k, _ in FIELDS}, sort_keys=True).encode("utf-8")).hexdigest()


def _shown(key: str, v) -> str:
    """A value as the record shows it."""
    if isinstance(v, bool):
        return "yes" if v else "no"
    if key == "exports":
        return ", ".join(EXPORTS.get(x, x) for x in v) or "none"
    if key == "partsSource":
        return PARTS_SOURCES.get(v, v)
    if key == "edaTool":
        return next((t["label"] for t in EDA_TOOLS if t["id"] == v), v)
    if isinstance(v, list):
        if not v:
            return "none"
        first = ", ".join(str(next(iter(r.values()), "")) if isinstance(r, dict) else str(r) for r in v[:4])
        return f"{len(v)} row{'s' if len(v) != 1 else ''}: {first}{' …' if len(v) > 4 else ''}"
    return str(v or "")


def _sha(path: Path) -> str:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return ""


class HwEnvService:
    def __init__(self, data_dir: Path | None = None, workspaces=None):
        self.data_dir = Path(data_dir or settings.data_dir)
        self._ws = workspaces

    # ------------------------------------------------------------ project facts
    @property
    def workspaces(self):
        if self._ws is None:
            from app.services.workspace_service import WorkspaceService
            self._ws = WorkspaceService()
        return self._ws

    def _project_name(self, project_id: str) -> str:
        return self.workspaces.projects.get(project_id).name     # 404 (ProjectNotFound) for an unknown project

    def _root(self, project_id: str) -> str:
        ws = self.workspaces.get(project_id)
        return str(ws.root) if ws and ws.root else ""

    def _design(self, project_id: str):
        from app.services.hw_design import HwDesignService
        try:
            return HwDesignService(self.data_dir).get(project_id)
        except Exception:  # noqa: BLE001 - an unreadable design only means no seeds
            return None

    def _selection(self, project_id: str):
        try:
            from app.services.ecu_select_service import EcuSelectService
            return EcuSelectService(project_service=self.workspaces.projects).get(project_id)
        except Exception:  # noqa: BLE001
            return None

    # ------------------------------------------------------------ the file
    def _file(self, project_id: str) -> Path:
        return self.data_dir / project_id / "hw_env.json"

    def _load(self, project_id: str) -> dict:
        try:
            r = json.loads(self._file(project_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            r = {}
        return {"env": dict(r.get("env") or {}), "history": list(r.get("history") or []),
                "configuredAt": r.get("configuredAt", ""), "configuredBy": r.get("configuredBy", ""),
                "scan": r.get("scan") or None, "written": dict(r.get("written") or {}),
                "generatedAt": r.get("generatedAt", ""), "benchAt": r.get("benchAt", "")}

    def _write(self, project_id: str, rec: dict) -> None:
        with _LOCK:
            f = self._file(project_id)
            f.parent.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(rec, indent=1, ensure_ascii=False), encoding="utf-8")
            tmp.replace(f)

    # ------------------------------------------------------------ the environment now
    def current(self, project_id: str, rec: dict | None = None) -> dict:
        """The settings as saved, with defaults and the seeds from the hardware design for what was never saved."""
        rec = rec or self._load(project_id)
        env = json.loads(json.dumps(DEFAULTS))
        env.update({k: v for k, v in rec["env"].items() if k in DEFAULTS})
        root = self._root(project_id)
        if not env["hwFolder"] and root:
            env["hwFolder"] = str(Path(root) / HW_FOLDER)
        if not env["exportFolder"] and env["hwFolder"]:
            env["exportFolder"] = str(Path(env["hwFolder"]) / "Outputs")
        if "connectors" not in rec["env"]:
            env["connectors"] = self._seed_connectors(project_id)
        if "instruments" not in rec["env"]:
            env["instruments"] = [{"role": r, "model": "", "connection": "", "address": "", "status": "not checked"}
                                  for r in INSTRUMENT_ROLES]
        if "software" not in rec["env"]:
            env["software"] = [{"id": i, "name": n, "version": ""} for i, n in SOFTWARE]
        if "bringup" not in rec["env"]:
            env["bringup"] = self._seed_bringup(project_id)
        return env

    def _seed_connectors(self, project_id: str) -> list[dict]:
        """The connectors (and bus connections) the Hardware architecture names as external interfaces."""
        d = self._design(project_id)
        out: list[dict] = []
        if not d:
            return out
        for e in d.elements:
            if e.group == "connector":
                out.append({"name": e.name, "kind": "connector", "edge": "", "note": e.responsibility[:120],
                            "source": "Hardware architecture"})
        if not out:
            buses = [i for i in d.interfaces if i.kind == "external" and "↔" in i.between]
            wires = [i for i in d.interfaces if i.kind == "external" and "↔" not in i.between]
            if wires:
                out.append({"name": "Main connector", "kind": "connector", "edge": "",
                            "note": f"{len(wires)} hardwired signals (Hardware architecture interfaces)", "source": "Hardware architecture"})
            for b in buses:
                out.append({"name": b.between.split("↔")[-1].strip(), "kind": "connector", "edge": "",
                            "note": b.characteristics[:120], "source": "Hardware architecture"})
        return out

    def _seed_bringup(self, project_id: str) -> list[dict]:
        """First power-on checks from the hardware design: supply, rails, crystal, CAN / LIN loopback, outputs."""
        rows = [
            {"check": "Supply current at 13.5 V, ECU idle", "limit": "within the power budget (< 150 mA until measured)",
             "instruments": "Power supply, DMM"},
            {"check": "Reverse polarity: no current, no damage", "limit": "-14 V for 60 s, < 1 mA", "instruments": "Power supply"},
            {"check": "5 V rail", "limit": "5.0 V ± 2 %", "instruments": "DMM"},
            {"check": "3.3 V rail", "limit": "3.3 V ± 3 %", "instruments": "DMM"},
            {"check": "MCU core supply", "limit": "as the MCU datasheet states", "instruments": "DMM, oscilloscope"},
        ]
        sel = self._selection(project_id)
        hw = getattr(sel, "hardware", None) if sel else None
        xtal = float(getattr(hw, "crystalHz", 0) or 0) if hw else 0
        rows.append({"check": f"Crystal oscillates{f' at {xtal / 1e6:g} MHz' if xtal else ''}",
                     "limit": "± 50 ppm, clean start-up" if xtal else "the board's crystal, ± 50 ppm",
                     "instruments": "Oscilloscope"})
        d = self._design(project_id)
        if d and d.circuits:
            for c in d.circuits:
                if c.kind in ("can", "lin"):
                    rows.append({"check": f"{c.kind.upper()} loopback on {c.signal}", "limit": "frames sent and received, no error frames",
                                 "instruments": "CAN / LIN interface"})
            for c in d.circuits:
                if c.kind not in ("di", "ai", "wss", "can", "lin"):
                    rows.append({"check": f"Output {c.signal} switches into its load", "limit": (c.values or "as designed")[:80],
                                 "instruments": "Electronic load, oscilloscope"})
        elif hw:
            for c in hw.canChannels:
                rows.append({"check": f"CAN loopback on {c.name or 'CAN'} ({c.bitrate})", "limit": "frames sent and received, no error frames",
                             "instruments": "CAN / LIN interface"})
            for c in hw.linChannels:
                rows.append({"check": f"LIN loopback on {c.name or 'LIN'} ({c.bitrate})", "limit": "frames sent and received",
                             "instruments": "CAN / LIN interface"})
        for r in rows:
            r["source"] = "hardware design"
        return rows

    # ------------------------------------------------------------ configured
    def configured(self, rec: dict) -> dict:
        if rec["configuredAt"]:
            return {"configured": True, "at": rec["configuredAt"], "by": rec["configuredBy"]}
        return {"configured": False, "at": "", "by": ""}

    def _mark(self, rec: dict, by: str) -> None:
        if not rec["configuredAt"]:
            rec["configuredAt"], rec["configuredBy"] = _now(), (by or "")[:80]

    # ------------------------------------------------------------ the page
    def view(self, project_id: str) -> dict:
        name = self._project_name(project_id)
        rec = self._load(project_id)
        env = self.current(project_id, rec)
        root = self._root(project_id)
        fp = fingerprint(env)
        hist = rec["history"]
        last = hist[-1] if hist else None
        eid = last["id"] if last and last.get("fingerprint") == fp else ("" if not last else f"{last['id']}+")
        hw = Path(env["hwFolder"]) if env["hwFolder"] else None
        folders = [{"name": s, "exists": bool(hw and (hw / s).is_dir())} for s in SUBFOLDERS]
        return {
            "projectName": name, "created": bool(root), "hosted": hosted(), "root": root,
            "configured": self.configured(rec), "generatedAt": rec["generatedAt"], "benchAt": rec["benchAt"],
            "settings": env,
            "folders": folders, "hwFolderExists": bool(hw and hw.is_dir()),
            "choices": {"edaTools": EDA_TOOLS, "licenses": LICENSES,
                        "partsSources": [{"id": k, "label": v} for k, v in PARTS_SOURCES.items()],
                        "exports": [{"id": k, "label": v} for k, v in EXPORTS.items()], "outlines": OUTLINES,
                        "roles": INSTRUMENT_ROLES},
            "scan": rec["scan"],
            "hil": self.hil(project_id),
            "design": self._design_facts(project_id),
            "checks": self._checks(env, rec, root),
            "record": {"id": eid, "fingerprint": fp, "short": fp[:8], "text": self._text(env),
                       "history": list(reversed(hist))[:20]},
        }

    def _text(self, env: dict) -> str:
        tool = _shown("edaTool", env["edaTool"])
        size = f"{env['width']} × {env['height']} mm" if env["width"] and env["height"] else ""
        return " · ".join(p for p in (f"{tool} {env['edaVersion']}".strip(), size, f"{env['layers']} layers" if env["layers"] else "",
                                      f"IPC class {env['ipcClass']}" if env["ipcClass"] else "") if p)

    def _design_facts(self, project_id: str) -> dict:
        d = self._design(project_id)
        if not d:
            return {"made": False, "board": "", "mcu": "", "docId": ""}
        return {"made": True, "board": d.board, "mcu": d.mcu, "docId": d.docId}

    def hil(self, project_id: str) -> dict:
        """V&V's HIL set-up, read only: the Test environment owns it (no second copy here)."""
        f = self.data_dir / project_id / "testenv" / "state.json"
        if not f.is_file():
            return {"answered": False, "hil": None, "system": "", "mapped": 0, "unmapped": 0, "tool": ""}
        st = test_env_state.load(self.data_dir, project_id)
        m = st.get("hilMap") or {}
        systems = {"vt": "Vector VT System", "scalexio": "dSPACE SCALEXIO", "ni": "NI PXI / VeriStand", "other": "Other"}
        return {"answered": st.get("hil") is not None, "hil": st.get("hil"), "system": systems.get(st.get("hilSystem", ""), st.get("hilSystem", "")),
                "mapped": sum(1 for v in m.values() if v), "unmapped": sum(1 for v in m.values() if not v),
                "tool": {"vehsim": "VEH-SIM", "canoe": "Vector CANoe"}.get(st.get("tool", ""), st.get("tool", ""))}

    def _checks(self, env: dict, rec: dict, root: str) -> list[dict]:
        out: list[dict] = []

        def add(level: str, text: str) -> None:
            out.append({"level": level, "text": text})

        tool = _shown("edaTool", env["edaTool"])
        scan = rec["scan"] or {}
        found = next((t for t in scan.get("tools", []) if t["id"] == env["edaTool"]), None)
        if not root:
            add("error", "The project folder has not been made yet: make it in Software Design → Development Environment Setup.")
        elif Path(env["hwFolder"]).is_dir():
            add("ok", f"Hardware project folder in place: {env['hwFolder']}.")
        else:
            add("warn", f"{HW_FOLDER} has not been made yet: press Generate workspace.")
        if not scan:
            add("warn", "This PC was not checked yet: press Check this PC.")
        elif found and found.get("status") == "found":
            add("ok", f"{tool} {found.get('version') or ''} is installed.".replace("  ", " "))
            lic = found.get("license")
            if lic:
                add({"licensed": "ok", "expired": "error"}.get(lic.get("state", ""), "warn"), f"{tool} licence: {lic.get('text', '')}")
            if env["edaVersion"] and found.get("version") and not str(found["version"]).startswith(str(env["edaVersion"]).split(".")[0]):
                add("warn", f"You chose {tool} {env['edaVersion']}, but {found['version']} is installed.")
        elif found and found.get("status") == "not checked":
            add("warn", f"{tool} could not be checked from here: the site runs on a server.")
        else:
            add("warn", f"{tool} was not found on this PC.")
        if env["edaLicense"] in ("not licensed", "unknown"):
            add("warn", f"{tool} licence: {env['edaLicense']}.")
        if not (env["width"] and env["height"]) and env["outline"] == "preset":
            add("warn", "No board size yet: PCB design proposes one from the parts.")
        if env["outline"] in ("dxf", "step") and not env["outlineFile"]:
            add("error", f"Outline from the enclosure {env['outline'].upper()}: choose the file.")
        if not env["exports"]:
            add("warn", "No export chosen: nothing would go to the manufacturer.")
        missing = [i["role"] for i in env["instruments"] if not (i.get("model") or "").strip()]
        if missing:
            add("warn", f"Bench instruments without a model: {', '.join(missing)}.")
        else:
            add("ok", f"{len(env['instruments'])} bench instruments named.")
        if not env["bringup"]:
            add("warn", "No board bring-up checks.")
        return out

    # ------------------------------------------------------------ changes
    def _clean(self, key: str, v):
        if key in BOOLS:
            return bool(v)
        if key in LISTS:
            if not isinstance(v, list):
                raise HwEnvError(f"{LABEL[key]} is a list.")
            if key == "exports":
                bad = [x for x in v if x not in EXPORTS]
                if bad:
                    raise HwEnvError(f"Unknown export: {', '.join(map(str, bad))}")
                return [x for x in EXPORTS if x in v]
            rows = []
            for r in v[:200]:
                if not isinstance(r, dict):
                    raise HwEnvError(f"{LABEL[key]}: each row is an object.")
                rows.append({str(k)[:40]: (str(x).strip()[:200] if not isinstance(x, bool) else x) for k, x in r.items()})
            return rows
        s = str(v if v is not None else "").strip().strip('"')[:300]
        if key == "edaTool" and s not in {t["id"] for t in EDA_TOOLS}:
            raise HwEnvError(f"Unknown EDA tool: {s}")
        if key == "edaLicense" and s not in LICENSES:
            raise HwEnvError(f"Licence is one of: {', '.join(LICENSES)}.")
        if key == "partsSource" and s not in PARTS_SOURCES:
            raise HwEnvError(f"Unknown parts source: {s}")
        if key == "outline" and s not in OUTLINES:
            raise HwEnvError("Outline from a preset, an enclosure DXF or an enclosure STEP.")
        if key in ("width", "height", "thickness", "minTrack", "minGap", "minDrill", "hvClearance") and s:
            try:
                if float(s.replace(",", ".")) <= 0:
                    raise ValueError
            except ValueError:
                raise HwEnvError(f"{LABEL[key]} must be a positive number.") from None
            s = s.replace(",", ".")
        if key == "layers" and s and (not s.isdigit() or int(s) < 1 or int(s) > 32):
            raise HwEnvError("Layers: a whole number from 1 to 32.")
        if key == "ipcClass" and s and s not in ("1", "2", "3"):
            raise HwEnvError("IPC class is 1, 2 or 3.")
        return s

    def save(self, project_id: str, changes: dict, by: str = "", bench: bool = False) -> dict:
        """Save; only the keys given change, every change goes into the record (HWENV-nn)."""
        self._project_name(project_id)
        rec = self._load(project_id)
        before = self.current(project_id, rec)
        clean = {k: self._clean(k, v) for k, v in (changes or {}).items() if k in LABEL and v is not None}
        rec["env"].update(clean)
        after = self.current(project_id, rec)
        diff = [{"field": k, "label": LABEL[k], "old": _shown(k, before.get(k)), "new": _shown(k, after.get(k))}
                for k, _ in FIELDS if _canon(before.get(k)) != _canon(after.get(k))]
        self._mark(rec, by)
        if bench:
            rec["benchAt"] = _now()
            # the seeded tables count as the engineer's from now on
            for k in ("instruments", "software", "bringup"):
                rec["env"].setdefault(k, after[k])
        if diff:
            n = len(rec["history"]) + 1
            rec["history"].append({"id": f"HWENV-{n:02d}", "at": _now(), "by": (by or "")[:80], "changes": diff,
                                   "fingerprint": fingerprint(after)})
        self._write(project_id, rec)
        return self.view(project_id)

    # ------------------------------------------------------------ Check this PC
    def check_pc(self, project_id: str) -> dict:
        self._project_name(project_id)
        rec = self._load(project_id)
        rec["scan"] = scan_pc()
        # the software table takes the versions found, where the engineer typed none
        env = self.current(project_id, rec)
        found = {t["id"]: t for t in rec["scan"]["tools"] if t["status"] == "found"}
        pick = {"visa": found.get("keysight") or found.get("nivisa"), "candriver": found.get("vector-xl") or found.get("pcan"),
                "kflash": found.get("kflash")}
        py = rec["scan"].get("python") or {}
        sw = [dict(r) for r in env["software"]]
        changed = False
        for r in sw:
            if r.get("version"):
                continue
            hit = pick.get(r.get("id", ""))
            v = ""
            if hit:
                v = f"{hit['label']} {hit.get('version') or ''}".strip()
            elif r.get("id") == "python" and py.get("python"):
                v = f"Python {py['python']}" + (f" · PyVISA {py['pyvisa']}" if py.get("pyvisa") else " · PyVISA not installed")
            if v:
                r["version"], changed = v, True
        if changed and "software" not in rec["env"]:
            rec["env"]["software"] = sw
        self._write(project_id, rec)
        return self.view(project_id)

    # ------------------------------------------------------------ Generate workspace
    def generate(self, project_id: str, by: str = "") -> dict:
        """Make 06_Hardware with its folders and write hw_environment.json and README.md (and, for KiCad, an empty
        project with the board outline). A file the engineer changed since the studio wrote it is kept."""
        name = self._project_name(project_id)
        rec = self._load(project_id)
        env = self.current(project_id, rec)
        if not self._root(project_id):
            raise HwEnvError("Make the project folder first (Software Design → Development Environment Setup).")
        hw = Path(env["hwFolder"])
        try:
            hw.mkdir(parents=True, exist_ok=True)
            for s in SUBFOLDERS:
                (hw / s).mkdir(parents=True, exist_ok=True)
            if env["exportFolder"]:
                Path(env["exportFolder"]).mkdir(parents=True, exist_ok=True)
        except OSError as e:
            raise HwEnvError(f"Cannot make {hw}: {e}") from e
        files = {"hw_environment.json": json.dumps(self._env_doc(name, env), indent=2, ensure_ascii=False),
                 "README.md": self._readme(name, env)}
        if env["edaTool"] == "kicad":
            safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in name) or "board"
            files[f"{safe}.kicad_pro"] = json.dumps({"meta": {"filename": f"{safe}.kicad_pro", "version": 1},
                                                     "board": {"design_settings": {"rules": {
                                                         "min_track_width": float(env["minTrack"] or 0.15),
                                                         "min_clearance": float(env["minGap"] or 0.15),
                                                         "min_through_hole_diameter": float(env["minDrill"] or 0.3)}}}}, indent=2)
            files[f"{safe}.kicad_sch"] = '(kicad_sch (version 20230121) (generator "karnex_ai_studio") (paper "A3"))\n'
            files[f"{safe}.kicad_pcb"] = self._kicad_pcb(env)
            if not env["edaProject"]:
                proj = str(hw / f"{safe}.kicad_pro")
                rec["env"]["edaProject"] = proj
                rec["history"].append({"id": f"HWENV-{len(rec['history']) + 1:02d}", "at": _now(), "by": (by or "")[:80],
                                       "changes": [{"field": "edaProject", "label": LABEL["edaProject"], "old": "", "new": proj}],
                                       "fingerprint": fingerprint(self.current(project_id, rec))})
        steps, kept = [], []
        for rel, text in files.items():
            p = hw / rel
            data = text.encode("utf-8")
            new_sha = hashlib.sha256(data).hexdigest()
            ours = rec["written"].get(rel)
            if p.exists() and _sha(p) != ours:
                kept.append(rel)
                continue
            p.write_bytes(data)
            rec["written"][rel] = new_sha
            steps.append(f"Wrote {HW_FOLDER}/{rel}.")
        if kept:
            steps.append("Kept (changed by you): " + ", ".join(kept) + ".")
        rec["generatedAt"] = _now()
        self._mark(rec, by)
        self._write(project_id, rec)
        return {"steps": [f"Made {hw} with {', '.join(SUBFOLDERS)}."] + steps, **self.view(project_id)}

    def _env_doc(self, name: str, env: dict) -> dict:
        return {"project": name, "generatedBy": "KARNEX AI Studio · Tool and Environment Setup", "at": _now(),
                "fingerprint": fingerprint(env),
                "eda": {"tool": _shown("edaTool", env["edaTool"]), "version": env["edaVersion"], "licence": env["edaLicense"],
                        "project": env["edaProject"]},
                "libraries": {"symbols": env["symbolLib"], "footprints": env["footprintLib"], "models3d": env["modelLib"],
                              "partsSource": _shown("partsSource", env["partsSource"]), "automotiveOnly": env["automotiveOnly"],
                              "needFootprint3d": env["needFootprint3d"], "secondSource": env["secondSource"]},
                "formFactor": {"outline": env["outline"], "preset": env["outlinePreset"], "file": env["outlineFile"],
                               "widthMm": env["width"], "heightMm": env["height"], "thicknessMm": env["thickness"],
                               "layers": env["layers"], "copper": env["copper"], "holes": env["holes"], "connectors": env["connectors"]},
                "rules": {"profile": env["dfmProfile"], "ipcClass": env["ipcClass"], "minTrackMm": env["minTrack"],
                          "minGapMm": env["minGap"], "minDrillMm": env["minDrill"], "hvClearanceMm": env["hvClearance"]},
                "exports": {"set": [EXPORTS[x] for x in env["exports"]], "folder": env["exportFolder"]}}

    def _readme(self, name: str, env: dict) -> str:
        lines = [f"# {name} · hardware project", "",
                 "Made by KARNEX AI Studio (Hardware Design → Tool and Environment Setup). The studio rewrites this file "
                 "only while nobody has changed it.", "",
                 f"- EDA tool: {_shown('edaTool', env['edaTool'])} {env['edaVersion']} ({env['edaLicense']})",
                 f"- Libraries: symbols {env['symbolLib'] or '-'}, footprints {env['footprintLib'] or '-'}, 3D {env['modelLib'] or '-'}",
                 f"- Parts: {_shown('partsSource', env['partsSource'])}; automotive grade only: {_shown('', env['automotiveOnly'])}; "
                 f"footprint and 3D model needed: {_shown('', env['needFootprint3d'])}; second source: {_shown('', env['secondSource'])}",
                 f"- Board: {env['width'] or '?'} × {env['height'] or '?'} × {env['thickness'] or '?'} mm, {env['layers']} layers, "
                 f"{env['copper']}; holes {env['holes']}; outline from {env['outline']} {env['outlinePreset'] or env['outlineFile']}".rstrip(),
                 f"- Rules: {env['dfmProfile']}, IPC class {env['ipcClass']}, track {env['minTrack']} mm, gap {env['minGap']} mm, "
                 f"drill {env['minDrill']} mm" + (f", HV clearance {env['hvClearance']} mm" if env["hvClearance"] else ""),
                 f"- Export pack: {_shown('exports', env['exports'])} → {env['exportFolder']}", "",
                 "## Folders", ""] + [f"- `{s}/`" for s in SUBFOLDERS]
        if env["connectors"]:
            lines += ["", "## Connectors and keep-outs", ""] + [
                f"- {c.get('name', '')} ({c.get('kind', 'connector')}){' · edge ' + c['edge'] if c.get('edge') else ''}"
                f"{' · ' + c['note'] if c.get('note') else ''}" for c in env["connectors"]]
        return "\n".join(lines) + "\n"

    def _kicad_pcb(self, env: dict) -> str:
        try:
            w, h = float(env["width"]), float(env["height"])
        except ValueError:
            w = h = 0.0
        outline = (f'  (gr_rect (start 0 0) (end {w:g} {h:g}) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts"))\n'
                   if w > 0 and h > 0 else "")
        try:
            thick = float(env["thickness"] or 1.6)
        except ValueError:
            thick = 1.6
        return (f'(kicad_pcb (version 20221018) (generator "karnex_ai_studio")\n  (general (thickness {thick:g}))\n'
                f'  (paper "A4")\n{outline})\n')


# ---------------------------------------------------------------- Check this PC
def _python_facts() -> dict:
    out = {"python": platform.python_version(), "exe": sys.executable, "pyvisa": "", "resources": [], "visaError": ""}
    try:
        from importlib import metadata
        out["pyvisa"] = metadata.version("pyvisa")
    except Exception:  # noqa: BLE001 - not installed
        return out
    try:
        import pyvisa  # type: ignore[import-not-found]
        rm = pyvisa.ResourceManager()
        out["resources"] = [str(r) for r in rm.list_resources()][:50]
    except Exception as e:  # noqa: BLE001 - no VISA library behind it, or no instrument: never fail the check
        out["visaError"] = str(e)[:200]
    return out


def scan_pc() -> dict:
    """The hardware tools on the computer the studio runs on. The hosted site cannot see the engineer's PC: every
    row is "not checked" there."""
    at = _now()
    if hosted():
        return {"at": at, "hosted": True, "python": {},
                "tools": [{"id": s["id"], "kind": s["kind"], "label": s["label"], "status": "not checked", "version": "",
                           "path": "", "source": ""} for s in TOOL_SPECS]}
    reg = ide_detect.registry_entries()
    tools = []
    for s in TOOL_SPECS:
        try:
            hit = ide_detect._locate(s, reg, "", run_versions=False)
        except Exception:  # noqa: BLE001 - one tool never fails the check
            hit = {"path": "", "version": "", "source": ""}
        if not hit["path"]:
            rx = re.compile(s["displayName"], re.I)
            r = next((r for r in reg if rx.search(r["name"])), None)
            if r:
                hit = {"path": r.get("location", ""), "version": ide_detect.version_text(r.get("version", "")) or r.get("version", ""),
                       "source": "registry"}
        row = {"id": s["id"], "kind": s["kind"], "label": s["label"], "status": "found" if (hit["path"] or hit["source"]) else "missing",
               "version": hit.get("version", ""), "path": hit.get("path", ""), "source": hit.get("source", "")}
        if s["id"] == "altium" and row["status"] == "found":
            if not row["version"]:
                m = re.search(r"[\\/]AD(\d{2})(?:[\\/]|$)", row["path"])   # C:/Program Files/Altium/AD24/X2.EXE -> 24
                if m:
                    row["version"], row["versionFrom"] = m.group(1), "folder"
            try:
                row["license"] = altium_license()
            except Exception:  # noqa: BLE001 - the licence never fails the check
                row["license"] = {"state": "unknown", "type": "", "expiry": "", "files": [], "text": "Licence unknown: could not be read."}
        tools.append(row)
    return {"at": at, "hosted": False, "tools": tools, "python": _python_facts()}


# ---------------------------------------------------------------- Altium licence
_MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
_EXPIRY = re.compile(r"(expir\w*|valid\s*(?:to|until|thru|through)|end\s*date|subscription\s*end\w*)\W{0,6}([^\r\n<>\"]{0,40})", re.I)


def _date_in(text: str) -> str:
    """The first date in a short text as YYYY-MM-DD ('' none). ISO, 31-Dec-2026 / 31 December 2026, 31.12.2026 / 31/12/2026."""
    m = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m = re.search(r"(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s,-]+(\d{4})", text)
        if m and m.group(2).lower() in _MONTHS:
            d, mo, y = int(m.group(1)), _MONTHS[m.group(2).lower()], int(m.group(3))
        else:
            m = re.search(r"(\d{1,2})[./](\d{1,2})[./](\d{4})", text)
            if not m:
                return ""
            d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return ""
    return f"{y:04d}-{mo:02d}-{d:02d}"


def _alf(path: Path) -> dict:
    """What one Altium licence file (.alf) says: its type and its expiry. The format is not published, so only
    words the file states are read; nothing is guessed."""
    try:
        text = path.read_bytes()[:1_000_000].decode("utf-8", errors="ignore")
    except OSError:
        return {"file": str(path), "expiry": "", "perpetual": False, "type": ""}
    expiry = ""
    for m in _EXPIRY.finditer(text):
        expiry = _date_in(m.group(2))
        if expiry:
            break
    perpetual = bool(re.search(r"perpetual|never\s*expires", text, re.I))
    kind = "on-demand" if re.search(r"on[-\s]?demand", text, re.I) else "private server" if re.search(r"private\s*(licen[cs]e\s*)?server", text, re.I) else "standalone"
    return {"file": str(path), "expiry": expiry, "perpetual": perpetual, "type": kind}


def altium_license(folders: list[Path] | None = None, today: str | None = None) -> dict:
    """The Altium licence as its licence files show it, without starting Altium: the .alf files in
    %PROGRAMDATA%/Altium/Licenses. Licensed (a file not past its expiry, or perpetual), expired (every file past it),
    or, with no file, managed by Altium (on-demand from the Altium account or a private licence server), which only
    Altium itself can tell: the engineer confirms it."""
    import os
    if folders is None:
        pd = os.environ.get("PROGRAMDATA") or "C:/ProgramData"
        folders = [Path(pd) / "Altium" / "Licenses"]
    today = today or time.strftime("%Y-%m-%d")
    files = []
    for f in folders:
        try:
            files += sorted(Path(f).glob("*.alf")) + sorted(Path(f).glob("*.ALF"))
        except OSError:
            continue
    seen, rows = set(), []
    for p in files:
        if str(p).lower() in seen:
            continue
        seen.add(str(p).lower())
        rows.append(_alf(p))
    if not rows:
        return {"state": "managed by Altium", "type": "on-demand / server", "expiry": "", "files": [],
                "text": "No licence file on this PC: the licence is managed by Altium (on-demand or a private server). Confirm it in Altium."}
    good = [r for r in rows if r["perpetual"] or not r["expiry"] or r["expiry"] >= today]
    dated = sorted((r["expiry"] for r in good if r["expiry"]), reverse=True)
    best = good[0] if good else max(rows, key=lambda r: r["expiry"])
    if good:
        exp = dated[0] if dated and not any(r["perpetual"] for r in good) else ""
        undated = not exp and not any(r["perpetual"] for r in good)
        text = (f"Licensed ({best['type']}), " + (f"valid until {exp}" if exp else "perpetual" if not undated else "expiry not stated in the file")
                + f": {Path(best['file']).name}.")
        return {"state": "licensed", "type": best["type"], "expiry": exp, "files": [r["file"] for r in rows], "text": text}
    return {"state": "expired", "type": best["type"], "expiry": best["expiry"], "files": [r["file"] for r in rows],
            "text": f"Expired on {best['expiry']} ({Path(best['file']).name}). Renew it, or Altium may use an on-demand licence."}
