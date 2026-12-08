"""IDE and compiler detection for the IDE Workspace & Build tab (phase 1).

Finds AURIX Studio + TASKING / AURIX GCC, S32 Design Studio + ARM GCC, e2 studio + CC-RH / CC-RL and
MPLAB X + XC16 / XC32 (and CMake for "CMake only") on the computer the app runs on, from:
  1. the paths the engineer set ("Set path"), kept in <data>/_tools/ide_paths.json;
  2. the Windows registry (the Uninstall entries: DisplayName, DisplayVersion, InstallLocation);
  3. the default install folders.
It reads each installed version and checks it against the supported range in
app/data/ide_support.json (one editable file; a copy in <data>/_tools/ide_support.json wins, so the
ranges can be changed on a server without a new release). The build is blocked when the chosen IDE or
its compiler is missing or outside the range.
"""
from __future__ import annotations

import glob
import json
import os
import platform
import re
import subprocess
import time
from pathlib import Path

_SUPPORT = Path(__file__).resolve().parent.parent / "data" / "ide_support.json"
_VERSION = re.compile(r"v?(\d{4}-\d{2}|\d+\.\d+(?:\.\d+)*(?:r\d+)?)", re.I)


# ---------------------------------------------------------------- the support file
def support(data_dir: Path | None = None) -> dict:
    for f in ([Path(data_dir) / "_tools" / "ide_support.json"] if data_dir else []) + [_SUPPORT]:
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
    return {"ides": [], "toolchains": []}


def ide_spec(ide_id: str, data_dir: Path | None = None) -> dict | None:
    return next((s for s in support(data_dir)["ides"] if s["id"] == ide_id), None)


def toolchain_spec(tc_id: str, data_dir: Path | None = None) -> dict | None:
    return next((s for s in support(data_dir)["toolchains"] if s["id"] == tc_id), None)


# ---------------------------------------------------------------- versions
def parse_version(text: str) -> tuple[int, ...]:
    """'6.3r1' -> (6, 3, 1), '2024-10' -> (2024, 10), '1.10.6' -> (1, 10, 6); () when there is none."""
    m = _VERSION.search(text or "")
    return tuple(int(n) for n in re.findall(r"\d+", m.group(1))) if m else ()


def version_text(text: str) -> str:
    m = _VERSION.search(text or "")
    return m.group(1) if m else ""


def check_range(version: str, sup: dict | None) -> str:
    """ok | old | new | unknown. 'max' is compared on its own length (max 1.10 takes 1.10.6)."""
    v = parse_version(version)
    if not v:
        return "unknown"
    sup = sup or {}
    lo, hi = parse_version(sup.get("min", "")), parse_version(sup.get("max", ""))
    if lo and v < lo:
        return "old"
    if hi and v[:len(hi)] > hi:
        return "new"
    return "ok"


def range_text(sup: dict | None) -> str:
    sup = sup or {}
    lo, hi = sup.get("min", ""), sup.get("max", "")
    if lo and hi:
        return f"{lo} – {hi}"
    if lo:
        return f"{lo} or later"
    if hi:
        return f"up to {hi}"
    return "any version"


# ---------------------------------------------------------------- where to look
def registry_entries() -> list[dict]:
    """Installed programs from the Uninstall keys: [{name, version, location, icon}]. Empty off Windows."""
    if platform.system() != "Windows":
        return []
    try:
        import winreg
    except ImportError:
        return []
    out: list[dict] = []
    keys = ((winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
            (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
            (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"))
    for hive, path in keys:
        try:
            root = winreg.OpenKey(hive, path)
        except OSError:
            continue
        with root:
            for i in range(10000):
                try:
                    sub = winreg.EnumKey(root, i)
                except OSError:
                    break
                try:
                    with winreg.OpenKey(root, sub) as k:
                        def val(n: str) -> str:
                            try:
                                return str(winreg.QueryValueEx(k, n)[0] or "")
                            except OSError:
                                return ""
                        name = val("DisplayName")
                        if name:
                            out.append({"name": name, "version": val("DisplayVersion"),
                                        "location": val("InstallLocation"), "icon": val("DisplayIcon")})
                except OSError:
                    continue
    return out


def _bases() -> dict[str, list[str]]:
    pf = [os.environ.get(v, "") for v in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432")]
    pf += [r"C:\Program Files", r"C:\Program Files (x86)"]
    drives = []
    if platform.system() == "Windows":
        import string
        drives = [f"{d}:" for d in string.ascii_uppercase if os.path.isdir(f"{d}:\\")]
    return {"pf": sorted({p for p in pf if p and os.path.isdir(p)}), "drive": drives,
            "home": [str(Path.home())]}


def expand(pattern: str, bases: dict[str, list[str]] | None = None) -> list[str]:
    """'{pf}/NXP/S32DS*' -> one glob per Program Files folder (also {drive} and {home})."""
    bases = bases if bases is not None else _bases()
    out = [pattern]
    for key, values in bases.items():
        token = "{" + key + "}"
        out = [o.replace(token, v) for o in out for v in values] if any(token in o for o in out) else out
    return [o for o in out if "{" not in o]


def _exe_in(folder: Path, names: list[str]) -> str:
    for n in names:
        for cand in (folder / n, folder / "bin" / n, folder / "eclipse" / n):
            if cand.is_file():
                return str(cand)
    return ""


def _run_version(exe: str, args: list[str]) -> str:
    try:
        p = subprocess.run([exe, *args], capture_output=True, text=True, timeout=10, check=False)  # noqa: S603
    except (OSError, subprocess.SubprocessError):
        return ""
    for line in ((p.stdout or "") + "\n" + (p.stderr or "")).splitlines():
        v = version_text(line)
        if v:
            return v
    return ""


def _file_version(exe: str) -> str:
    """The product version stamped into a Windows program (its version resource). Windows only; '' elsewhere
    or when it cannot be read in a few seconds."""
    if platform.system() != "Windows" or not exe:
        return ""
    try:
        import win32api  # type: ignore[import-not-found]
        info = win32api.GetFileVersionInfo(exe, r"\VarFileInfo\Translation")
        if info:
            lang, cp = info[0]
            v = win32api.GetFileVersionInfo(exe, rf"\StringFileInfo\{lang:04x}{cp:04x}\ProductVersion")
            if v:
                return version_text(str(v)) or str(v)
    except Exception:  # noqa: BLE001 - pywin32 is optional; PowerShell below
        pass
    ps = "(Get-Item -LiteralPath $env:KARNEX_VERSION_EXE).VersionInfo.ProductVersion"   # path by env: spaces stay whole
    try:
        p = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],  # noqa: S603,S607
                           capture_output=True, text=True, timeout=8, check=False,
                           env={**os.environ, "KARNEX_VERSION_EXE": exe})
    except (OSError, subprocess.SubprocessError):
        return ""
    out = (p.stdout or "").strip()
    return version_text(out) or ""


def _folder_version(path: str) -> str:
    """The version an install folder is named after: C:\\NXP\\S32DS.3.5\\eclipse -> 3.5."""
    found = _VERSION.findall(path.replace("\\", "/"))
    return found[-1] if found else ""


def _locate(spec: dict, reg: list[dict], user: str, extra_dirs: list[Path] | None = None,
            run_versions: bool = True, bases: dict | None = None) -> dict:
    """{path, version, source} of one IDE or compiler; path '' when it is not found."""
    names = spec.get("exe", [])
    rx = re.compile(spec.get("displayName") or "^$", re.I)
    hit = {"path": "", "version": "", "source": ""}
    reg_hit = next((r for r in reg if rx.search(r["name"])), None)
    if user:
        u = Path(user)
        path = str(u) if u.is_file() else _exe_in(u, names)
        if path:
            hit = {"path": path, "version": "", "source": "set by you"}
    if not hit["path"] and reg_hit:
        loc = reg_hit.get("location") or os.path.dirname(reg_hit.get("icon", "").split(",")[0].strip('"'))
        path = _exe_in(Path(loc), names) if loc else ""
        if not path and loc:
            for pat in spec.get("folders", []):
                tail = pat.split("*/", 1)[1] if "*/" in pat else ""
                if tail:
                    path = _exe_in(Path(loc) / tail, names)
                if path:
                    break
        if path:
            hit = {"path": path, "version": "", "source": "registry"}
    if not hit["path"]:
        for d in extra_dirs or []:
            for pat in spec.get("inIde", []):
                for folder in sorted(glob.glob(str(d / pat)), reverse=True):
                    path = _exe_in(Path(folder), names)
                    if path:
                        hit = {"path": path, "version": "", "source": "inside the IDE"}
                        break
                if hit["path"]:
                    break
    if not hit["path"]:
        for pat in spec.get("folders", []):
            for g in expand(pat, bases):
                for folder in sorted(glob.glob(g), reverse=True):
                    path = _exe_in(Path(folder), names)
                    if path:
                        hit = {"path": path, "version": "", "source": "install folder"}
                        break
                if hit["path"]:
                    break
            if hit["path"]:
                break
    if not hit["path"]:
        return hit
    for how in spec.get("versionFrom", ["folder"]):
        if how == "registry" and reg_hit and reg_hit.get("version") and hit["source"] in ("registry", "install folder", "set by you"):
            hit["version"] = version_text(reg_hit["version"]) or reg_hit["version"]
        elif how == "file":
            hit["version"] = _file_version(hit["path"])
        elif how == "folder":
            hit["version"] = _folder_version(str(Path(hit["path"]).parent))
        elif how == "run" and run_versions:
            hit["version"] = _run_version(hit["path"], spec.get("versionArgs", ["--version"]))
        if hit["version"]:
            break
    return hit


# ---------------------------------------------------------------- the scan
def _tools_dir(data_dir: Path) -> Path:
    d = Path(data_dir) / "_tools"
    d.mkdir(parents=True, exist_ok=True)
    return d


def user_paths(data_dir: Path) -> dict[str, str]:
    try:
        return json.loads((_tools_dir(data_dir) / "ide_paths.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _row(spec: dict, hit: dict) -> dict:
    found = bool(hit["path"])
    status = "missing" if not found else check_range(hit["version"], spec.get("supported"))
    return {"id": spec["id"], "label": spec["label"], "found": found, "path": hit["path"],
            "version": hit["version"], "source": hit["source"], "supported": spec.get("supported", {}),
            "rangeText": range_text(spec.get("supported")), "status": status}


def scan(data_dir: Path, registry: list[dict] | None = None, run_versions: bool = True,
         bases: dict | None = None) -> dict:
    sup = support(data_dir)
    reg = registry_entries() if registry is None else registry
    paths = user_paths(data_dir)
    tcs = {t["id"]: t for t in sup["toolchains"]}
    ides = []
    for spec in sup["ides"]:
        ide = _row(spec, _locate(spec, reg, paths.get(spec["id"], ""), run_versions=run_versions, bases=bases))
        ide_dir = [Path(ide["path"]).parent] if ide["path"] else []
        ide["toolchains"] = [
            _row(tcs[t], _locate(tcs[t], reg, paths.get(t, ""), ide_dir, run_versions=run_versions, bases=bases))
            for t in spec.get("toolchains", []) if t in tcs]
        ides.append(ide)
    result = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "computer": platform.node(), "ides": ides,
              "hosted": os.environ.get("ECU_HOSTED", "") == "1",
              "todo": sup.get("_todo", "")}
    (_tools_dir(data_dir) / "ide_installations.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def installations(data_dir: Path) -> dict:
    """The last scan; scans once when there is none."""
    try:
        return json.loads((_tools_dir(data_dir) / "ide_installations.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return scan(data_dir)


class PathError(ValueError):
    pass


def set_path(data_dir: Path, tool_id: str, path: str) -> dict:
    """Remember where an IDE or compiler is ('' forgets it), then scan again."""
    sup = support(data_dir)
    spec = next((s for s in [*sup["ides"], *sup["toolchains"]] if s["id"] == tool_id), None)
    if tool_id == "kstack":                      # the K-Stack install folder (KSTACK_ROOT)
        spec = {"id": "kstack", "exe": []}
    if not spec:
        raise PathError(f"Unknown IDE or compiler: {tool_id}")
    paths = user_paths(data_dir)
    if path:
        p = Path(path)
        if not p.exists():
            raise PathError(f"{path} does not exist on this computer.")
        if spec["exe"] and not (p.is_file() or _exe_in(p, spec.get("exe", []))):
            raise PathError(f"No {' or '.join(spec.get('exe', []))} in {path}.")
        paths[tool_id] = str(p)
    else:
        paths.pop(tool_id, None)
    (_tools_dir(data_dir) / "ide_paths.json").write_text(json.dumps(paths, indent=2), encoding="utf-8")
    return scan(data_dir)


def find(inst: dict, ide_id: str, tc_id: str = "") -> tuple[dict | None, dict | None]:
    ide = next((i for i in inst.get("ides", []) if i["id"] == ide_id), None)
    tc = next((t for t in (ide or {}).get("toolchains", []) if t["id"] == tc_id), None) if ide else None
    return ide, tc


_WHY = {"missing": "is not installed (or not found: use Set path)",
        "old": "is older than the supported range ({range})",
        "new": "is newer than the supported range ({range})"}


def blockers(inst: dict, ide_id: str, tc_id: str) -> list[str]:
    """Why the build cannot run with this IDE and compiler ([] = it can)."""
    ide, tc = find(inst, ide_id, tc_id)
    out: list[str] = []
    if not ide:
        return [f"Unknown IDE: {ide_id or 'none chosen'}."]
    if ide["status"] in _WHY:
        out.append(f"{ide['label']} {ide['version']}".strip() + " " + _WHY[ide["status"]].format(range=ide["rangeText"]) + ".")
    if not tc:
        out.append(f"Choose a compiler {ide['label']} supports.")
    elif tc["status"] in _WHY:
        out.append(f"{tc['label']} {tc['version']}".strip() + " " + _WHY[tc["status"]].format(range=tc["rangeText"]) + ".")
    return out


def kstack_root(data_dir: Path) -> str:
    """The K-Stack install folder: KSTACK_ROOT, a path the engineer set, or the folder of K-Stack's program."""
    if os.environ.get("KSTACK_ROOT"):
        return os.environ["KSTACK_ROOT"]
    p = user_paths(data_dir).get("kstack", "")
    if p:
        return str(Path(p).parent if Path(p).is_file() else Path(p))
    try:
        from app.services.build_env_service import KSTACK_SPEC, _find_exe
        exe = _find_exe(KSTACK_SPEC)
    except Exception:  # noqa: BLE001 - detection must not break the page
        exe = None
    return str(Path(exe).parent) if exe else ""
