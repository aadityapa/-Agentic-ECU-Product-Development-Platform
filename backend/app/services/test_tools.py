"""Test-tool detection for the Test Environment & HIL tab (step 1).

Finds VEH-SIM (Karnex's own test tool) and Vector CANoe on the computer the app runs on, from:
  1. the paths the engineer set, kept in <data>/_tools/test_tool_paths.json;
  2. the Windows registry: CANoe's own keys (HKLM\\SOFTWARE\\Vector\\CANoe*) and the Uninstall entries;
  3. the default install folders (C:\\Program Files\\Vector CANoe* ...).
It reads the installed version and checks it against the supported range in app/data/test_tools.json
(a copy in <data>/_tools/test_tools.json wins). The hosted site cannot see the engineer's PC, so there
every tool is "unknown", as the IDE tab does.

VEH-SIM is Karnex VBS: the version, licence and bus interfaces come from vbs_info / hardware_list
(services/test_tool_adapters.with_vbs) when VBS answers; the scan only finds the install folder.
"""
from __future__ import annotations

import json
import os
import platform
import time
from pathlib import Path

from app.services import ide_detect

_FILE = Path(__file__).resolve().parent.parent / "data" / "test_tools.json"


def support(data_dir: Path | None = None) -> dict:
    for f in ([Path(data_dir) / "_tools" / "test_tools.json"] if data_dir else []) + [_FILE]:
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
    return {"tools": []}


def tool_spec(tool_id: str, data_dir: Path | None = None) -> dict | None:
    return next((t for t in support(data_dir)["tools"] if t["id"] == tool_id), None)


def hosted() -> bool:
    return os.environ.get("ECU_HOSTED", "") == "1"


def vector_registry() -> list[dict]:
    """CANoe's own registry keys: [{name, version, location}] (HKLM\\SOFTWARE\\Vector\\CANoe*). Empty off Windows."""
    if platform.system() != "Windows":
        return []
    try:
        import winreg
    except ImportError:
        return []
    out: list[dict] = []
    for base in (r"SOFTWARE\Vector", r"SOFTWARE\WOW6432Node\Vector"):
        try:
            root = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base)
        except OSError:
            continue
        with root:
            for i in range(1000):
                try:
                    sub = winreg.EnumKey(root, i)
                except OSError:
                    break
                if not sub.lower().startswith("canoe"):
                    continue
                try:
                    with winreg.OpenKey(root, sub) as k:
                        def val(n: str) -> str:
                            try:
                                return str(winreg.QueryValueEx(k, n)[0] or "")
                            except OSError:
                                return ""
                        out.append({"name": f"CANoe {sub}", "version": val("Version") or val("CurrentVersion") or sub,
                                    "location": val("InstallDir") or val("Path") or val("InstallationDirectory"), "icon": ""})
                except OSError:
                    continue
    return out


def _tools_dir(data_dir: Path) -> Path:
    d = Path(data_dir) / "_tools"
    d.mkdir(parents=True, exist_ok=True)
    return d


def user_paths(data_dir: Path) -> dict[str, str]:
    try:
        return json.loads((_tools_dir(data_dir) / "test_tool_paths.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _driver(spec: dict) -> dict | None:
    d = spec.get("driver")
    if not d:
        return None
    hit = next((f for f in d.get("files", []) if Path(f).is_file()), "")
    return {"label": d.get("label", ""), "found": bool(hit), "path": hit}


def locate(spec: dict, reg: list[dict], vreg: list[dict], user: str, bases: dict | None = None) -> dict:
    """{path, version, source} of a tool ('' path when it is not found)."""
    spec_v = dict(spec)
    order = list(spec.get("versionFrom", ["folder"]))
    # CANoe's own keys first: they carry the install folder and version
    if "vector" in order and vreg:
        best = sorted(vreg, key=lambda r: ide_detect.parse_version(r["version"]), reverse=True)[0]
        loc = best.get("location", "")
        path = ""
        if loc:
            for sub in ("", "Exec64", "Exec32"):
                path = path or ide_detect._exe_in(Path(loc) / sub, spec.get("exe", []))
        if path and not user:
            return {"path": path, "version": ide_detect.version_text(best["version"]) or best["version"], "source": "Vector registry"}
    spec_v["versionFrom"] = [v for v in order if v != "vector"]
    return ide_detect._locate(spec_v, reg, user, run_versions=False, bases=bases)


def _row(spec: dict, hit: dict, hosted_site: bool) -> dict:
    found = bool(hit["path"])
    if hosted_site:
        status = "unknown"
    else:
        status = "missing" if not found else ide_detect.check_range(hit["version"], spec.get("supported"))
    lic = spec.get("license", {})
    if hosted_site:
        license_ = {"state": "unknown", "text": "The hosted site cannot see your PC."}
    elif not found:
        license_ = {"state": "unknown", "text": "Not installed."}
    elif lic.get("how") == "vbs":
        license_ = {"state": "unknown", "text": "Read from vbs_info when VBS answers (vbs serve, or vbs.exe for the CLI)."}
    else:
        license_ = {"state": "unknown", "text": lic.get("text", "Checked by the tool when it starts.")}
    return {"id": spec["id"], "label": spec["label"], "vendor": spec.get("vendor", ""), "description": spec.get("description", ""),
            "found": found, "path": hit["path"], "version": hit["version"], "source": hit["source"],
            "supported": spec.get("supported", {}), "rangeText": ide_detect.range_text(spec.get("supported")),
            "status": status, "license": license_, "driver": None if hosted_site else _driver(spec),
            "interfaces": [{"id": i["id"], "label": i["label"], "ports": i.get("ports", [])} for i in spec.get("interfaces", [])]}


def scan(data_dir: Path, registry: list[dict] | None = None, vector: list[dict] | None = None,
         bases: dict | None = None) -> dict:
    sup = support(data_dir)
    host = hosted()
    reg = [] if host else (ide_detect.registry_entries() if registry is None else registry)
    vreg = [] if host else (vector_registry() if vector is None else vector)
    paths = user_paths(data_dir)
    tools = []
    for spec in sup["tools"]:
        hit = {"path": "", "version": "", "source": ""} if host else \
            locate(spec, reg, vreg if spec["id"] == "canoe" else [], paths.get(spec["id"], ""), bases)
        tools.append(_row(spec, hit, host))
    result = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "computer": platform.node(), "hosted": host,
              "tools": tools, "todo": sup.get("_todo", "")}
    (_tools_dir(data_dir) / "test_tools_found.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def installations(data_dir: Path) -> dict:
    """The last scan; scans once when there is none."""
    try:
        return json.loads((_tools_dir(data_dir) / "test_tools_found.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return scan(data_dir)


class PathError(ValueError):
    pass


def set_path(data_dir: Path, tool_id: str, path: str) -> dict:
    spec = tool_spec(tool_id, data_dir)
    if not spec:
        raise PathError(f"Unknown test tool: {tool_id}")
    paths = user_paths(data_dir)
    if path:
        p = Path(path)
        if not p.exists():
            raise PathError(f"{path} does not exist on this computer.")
        if not (p.is_file() or ide_detect._exe_in(p, spec.get("exe", [])) or
                any(ide_detect._exe_in(p / s, spec.get("exe", [])) for s in ("Exec64", "Exec32"))):
            raise PathError(f"No {' or '.join(spec.get('exe', []))} in {path}.")
        paths[tool_id] = str(p)
    else:
        paths.pop(tool_id, None)
    (_tools_dir(data_dir) / "test_tool_paths.json").write_text(json.dumps(paths, indent=2), encoding="utf-8")
    return scan(data_dir)


_WHY = {"missing": "is not installed (or not found: use Set path)",
        "old": "is older than the supported range ({range})",
        "new": "is newer than the supported range ({range})",
        "unknown": "cannot be checked from here ({why})"}


def blockers(inst: dict, tool_id: str) -> list[str]:
    """Why steps 2 to 5 are locked for this tool ([] = they are open)."""
    row = next((t for t in inst.get("tools", []) if t["id"] == tool_id), None)
    if not row:
        return [f"Choose a test tool ({tool_id or 'none chosen'} is not known)."]
    if row["status"] == "ok":
        return []
    why = "the hosted site cannot see your PC; run AI Studio on the PC" if inst.get("hosted") else "its version could not be read: use Set path"
    return [f"{row['label']} {row['version']}".strip() + " " + _WHY[row["status"]].format(range=row["rangeText"], why=why) + "."]
