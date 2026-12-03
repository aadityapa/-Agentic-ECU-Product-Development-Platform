"""What the app (and its AI) knows about the installed IDE.

Nothing here is written from memory: scan_s32ds() reads the S32 Design Studio
installation on this computer - version, bundled compilers and tools, SDK /
RTD packages, device support files (linker scripts, start-up code), example
projects, debugger plug-ins and the toolchain ids its projects use - and
stores it as

    <data dir>/_ide/s32ds.json           everything that was found
    <data dir>/_ide/s32ds_knowledge.md   a short summary

The summary is given to the AI model with requests about code, builds and
projects, so its answers fit this installation. (An API key cannot be
"trained"; the model is given the facts with each request instead.)
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import zipfile
from pathlib import Path

from app.core.config import settings

_SKIP_DIRS = {"jre", "p2", ".git", "licenses", "help", "doc", "docs", "documentation", "readme"}
SCHEMA = 3                               # raise to make every installation scan again
_MAX_FILES = 600_000
_MAX_SECONDS = 180
_lock = threading.Lock()


def _dir() -> Path:
    d = Path(settings.data_dir) / "_ide"
    d.mkdir(parents=True, exist_ok=True)
    return d


def profile_path() -> Path:
    return _dir() / "s32ds.json"


def summary_path() -> Path:
    return _dir() / "s32ds_knowledge.md"


def _read(path: Path, limit: int = 200_000) -> str:
    try:
        with open(path, "rb") as f:
            return f.read(limit).decode("utf-8", errors="replace")
    except OSError:
        return ""


def _rel(root: Path, p: str) -> str:
    try:
        return str(Path(p).relative_to(root)).replace("\\", "/")
    except ValueError:
        return p.replace("\\", "/")


def _ids_from_cproject(text: str) -> dict:
    return {
        "toolchains": sorted(set(re.findall(r'<toolChain\b[^>]*\bsuperClass="([^"]+)"', text)))[:12],
        "builders": sorted(set(re.findall(r'<builder\b[^>]*\bsuperClass="([^"]+)"', text)))[:8],
        "tools": sorted(set(re.findall(r'<tool\b[^>]*\bsuperClass="([^"]+)"', text)))[:20],
        "configurations": sorted(set(re.findall(r'<configuration\b[^>]*\bparent="([^"]+)"', text)))[:8],
    }


def _ids_from_plugin_xml(text: str) -> dict:
    def pairs(tag: str) -> list[dict]:
        out = []
        for m in re.finditer(r"<" + tag + r"\b([^>]*)>", text):
            attrs = m.group(1)
            i = re.search(r'\bid="([^"]+)"', attrs)
            n = re.search(r'\bname="([^"]*)"', attrs)
            if i:
                out.append({"id": i.group(1), "name": n.group(1) if n else ""})
        return out[:40]

    return {"projectTypes": pairs("projectType"), "toolChains": pairs("toolChain")}


def scan_s32ds(exe: str) -> dict:
    """Read the S32 Design Studio installation that `exe` belongs to."""
    root = Path(exe).parent.parent
    started = time.time()
    out: dict = {
        "ide": "NXP S32 Design Studio", "exe": exe, "root": str(root), "scannedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "version": {}, "buildTools": [], "softwarePackages": [], "compilers": [], "make": [], "debuggers": [],
        "plugins": [], "linkerScripts": [], "startupFiles": [], "deviceHeaders": [], "exampleFolders": [],
        "sampleProjects": [], "toolchainIds": {"fromProjects": [], "fromPlugins": []},
        "devices": [], "complete": True, "filesSeen": 0, "schema": SCHEMA, "templates": [],
    }
    if not root.is_dir():
        out["complete"] = False
        out["error"] = f"{root} was not found."
        return out

    # --- version ---
    prod = _read(root / "eclipse" / ".eclipseproduct", 4000)
    for key in ("name", "id", "version"):
        m = re.search(rf"^{key}=(.*)$", prod, re.M)
        if m:
            out["version"][key] = m.group(1).strip()
    cfg = _read(root / "eclipse" / "configuration" / "config.ini", 20000)
    for key in ("eclipse.product", "eclipse.buildId", "osgi.framework"):
        m = re.search(rf"^{re.escape(key)}=(.*)$", cfg, re.M)
        if m:
            out["version"][key] = m.group(1).strip()
    out["version"]["folder"] = root.name
    ini = _read(root / "eclipse" / "s32ds.ini", 6000)
    out["launcherIni"] = [ln for ln in ini.splitlines() if ln.strip()][:40]

    # --- top-level folders ---
    for sub, key in (("S32DS/build_tools", "buildTools"), ("S32DS/software", "softwarePackages")):
        d = root / sub
        if d.is_dir():
            out[key] = sorted(p.name for p in d.iterdir() if p.is_dir())[:80]
    plugins = root / "eclipse" / "plugins"
    if plugins.is_dir():
        names = set()
        for p in plugins.iterdir():
            base = re.sub(r"_\d[\w.\-]*?(\.jar)?$", "", p.name)
            if re.match(r"(com\.nxp|com\.freescale|com\.pemicro|com\.segger|com\.lauterbach|ilg\.gnu|org\.eclipse\.cdt\.(managedbuilder|debug\.gdbjtag))", base):
                names.add(base)
        out["plugins"] = sorted(names)[:400]
        out["debuggers"] = sorted({n.split(".")[1] for n in names
                                   if re.match(r"com\.(pemicro|segger|lauterbach)", n)})
        # toolchain definitions live in plugin.xml of the build plug-ins
        for p in sorted(plugins.iterdir()):
            low = p.name.lower()
            if not any(k in low for k in ("cross", "managedbuild", "toolchain", "mbs")) or "eclipse.cdt" in low:
                continue
            text = ""
            try:
                if p.is_dir():
                    text = _read(p / "plugin.xml", 600_000)
                elif low.endswith(".jar"):
                    with zipfile.ZipFile(p) as z:
                        if "plugin.xml" in z.namelist():
                            text = z.read("plugin.xml")[:600_000].decode("utf-8", errors="replace")
            except Exception:  # noqa: BLE001
                text = ""
            if text:
                ids = _ids_from_plugin_xml(text)
                if ids["projectTypes"] or ids["toolChains"]:
                    out["toolchainIds"]["fromPlugins"].append({"plugin": p.name, **ids})
            if len(out["toolchainIds"]["fromPlugins"]) >= 12:
                break

    # --- one walk over the installation ---
    devices: set[str] = set()
    seen = 0
    for cur, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d.lower() not in _SKIP_DIRS]
        low_cur = cur.replace("\\", "/").lower()
        if os.path.basename(cur).lower() == "examples" and len(out["exampleFolders"]) < 30:
            out["exampleFolders"].append({"path": _rel(root, cur), "contains": sorted(dirs)[:60]})
        if os.path.basename(os.path.dirname(cur)).lower() == "devices":
            devices.add(os.path.basename(cur))
        for f in files:
            seen += 1
            low = f.lower()
            full = os.path.join(cur, f)
            if low.endswith(".ld") and len(out["linkerScripts"]) < 120 and ("s32k" in low or "s32k" in low_cur):
                out["linkerScripts"].append(_rel(root, full))
            elif (low.startswith("startup_") and low.endswith((".s", ".c"))) or low.startswith("system_s32"):
                if len(out["startupFiles"]) < 120:
                    out["startupFiles"].append(_rel(root, full))
            elif re.fullmatch(r"s32k1\d\d\w*\.h", low) and len(out["deviceHeaders"]) < 80:
                out["deviceHeaders"].append(_rel(root, full))
            elif low in ("arm-none-eabi-gcc.exe", "arm-none-eabi-gcc"):
                out["compilers"].append(_rel(root, full))
            elif low in ("make.exe", "make") and len(out["make"]) < 6:
                out["make"].append(_rel(root, full))
            elif low == ".cproject" and len(out["sampleProjects"]) < 6:
                ids = _ids_from_cproject(_read(Path(full)))
                if ids["toolchains"]:
                    out["sampleProjects"].append({"path": _rel(root, cur), **ids})
                    out["toolchainIds"]["fromProjects"] = sorted(
                        set(out["toolchainIds"]["fromProjects"]) | set(ids["toolchains"]))[:20]
        if seen > _MAX_FILES or time.time() - started > _MAX_SECONDS:
            out["complete"] = False
            break
    out["templates"] = _save_templates(root)
    out["devices"] = sorted(devices)[:200]
    out["filesSeen"] = seen
    out["seconds"] = round(time.time() - started, 1)
    return out


def _tree(folder: Path, depth: int = 4, cap: int = 400) -> list[str]:
    lines: list[str] = []
    base = len(folder.parts)
    for cur, dirs, files in os.walk(folder):
        level = len(Path(cur).parts) - base
        if level >= depth:
            dirs[:] = []
        dirs.sort()
        rel = "/".join(Path(cur).parts[base:])
        for f in sorted(files):
            lines.append((rel + "/" if rel else "") + f)
            if len(lines) >= cap:
                return lines
    return lines


def _save_templates(root: Path) -> list[dict]:
    """Keep real S32DS project files next to the scan: the project and build
    settings of S32K144 examples and the device's support folder. New projects
    are modelled on these instead of on guesses."""
    out: list[dict] = []
    dest = _dir() / "templates"
    picks: list[Path] = []
    for sdk in sorted((root / "S32DS" / "software").glob("S32SDK_S32K1XX*")):
        ex = sdk / "examples" / "S32K144"
        found = []
        if ex.is_dir():
            for cur, dirs, files in os.walk(ex):
                if ".cproject" in files:
                    found.append(Path(cur))
                    dirs[:] = []
                if len(found) > 60:
                    break
        found.sort(key=lambda p: (0 if "hello_world" in p.name.lower() else 1 if "adc" in p.name.lower() else 2, len(str(p))))
        picks += found[:2]
        dev = sdk / "platform" / "devices" / "S32K144"
        if dev.is_dir():
            out.append({"name": "device_S32K144", "path": _rel(root, str(dev)), "files": _tree(dev)})
    boot = root / "S32DS" / "examples" / "bootloader_S32K"
    if boot.is_dir():
        picks.append(boot)
    for src in picks[:3]:
        name = re.sub(r"[^A-Za-z0-9_]", "_", src.name)
        d = dest / name
        d.mkdir(parents=True, exist_ok=True)
        saved = []
        for f in (".project", ".cproject"):
            text = _read(src / f, 400_000)
            if text:
                (d / (f.lstrip(".") + ".xml")).write_text(text, encoding="utf-8")
                saved.append(f)
        out.append({"name": name, "path": _rel(root, str(src)), "saved": saved, "files": _tree(src)})
    return out


def _pick(items: list[str], needle: str, n: int) -> list[str]:
    hits = [i for i in items if needle.lower() in i.lower()]
    # the SDK's own device folder first, examples after
    hits.sort(key=lambda i: (0 if "/platform/devices/" in i else 1, 0 if "/gcc/" in i else 1, i))
    return hits[:n]


def summarize(profile: dict, max_chars: int = 3500) -> str:
    """Short, factual text about the installation (for people and for the AI)."""
    v = profile.get("version", {})
    lines = [f"# {profile.get('ide', 'IDE')} on this computer",
             f"Install folder: {profile.get('root', '')} ({v.get('folder', '')}); "
             f"product {v.get('eclipse.product') or v.get('id') or 'unknown'}"
             f"{', build ' + v['eclipse.buildId'] if v.get('eclipse.buildId') else ''}"
             f"{', on Eclipse ' + v['version'] if v.get('version') else ''}. Eclipse CDT based.",
             "Projects are Eclipse CDT projects (.project + .cproject) in a workspace folder."]
    if profile.get("buildTools"):
        lines.append("Bundled build tools: " + ", ".join(profile["buildTools"][:12]) + ".")
    if profile.get("compilers"):
        lines.append("ARM GCC: " + "; ".join(profile["compilers"][:3]) + ".")
    if profile.get("make"):
        lines.append("make: " + profile["make"][0] + ".")
    if profile.get("softwarePackages"):
        lines.append("Installed software packages (SDK / RTD): " + ", ".join(profile["softwarePackages"][:14]) + ".")
    else:
        lines.append("No SDK / RTD package folder was found under S32DS/software.")
    if profile.get("devices"):
        k1 = [d for d in profile["devices"] if d.upper().startswith("S32K1")]
        lines.append(f"Device support folders: {len(profile['devices'])}"
                     + (" (S32K1: " + ", ".join(k1[:12]) + ")" if k1 else "") + ".")
    for label, key, needle in (("S32K144 linker scripts", "linkerScripts", "S32K144"),
                               ("S32K144 start-up / system files", "startupFiles", "S32K144"),
                               ("S32K144 device headers", "deviceHeaders", "S32K144")):
        hits = _pick(profile.get(key, []), needle, 4)
        lines.append(f"{label}: " + ("; ".join(hits) if hits else "none found in the installation") + ".")
    if profile.get("debuggers"):
        lines.append("Debugger plug-ins: " + ", ".join(profile["debuggers"]) + ".")
    ids = profile.get("toolchainIds", {})
    if ids.get("fromProjects"):
        lines.append("Toolchain ids used by its projects: " + ", ".join(ids["fromProjects"][:6]) + ".")
    plug = [t["id"] for p in ids.get("fromPlugins", []) for t in p.get("toolChains", [])]
    if plug:
        lines.append("Toolchains defined by its plug-ins: " + ", ".join(plug[:8]) + ".")
    ex = profile.get("exampleFolders", [])
    if ex:
        lines.append("Example folders: " + "; ".join(e["path"] for e in ex[:5]) + ".")
    tpl = {t.get("name"): t for t in profile.get("templates", [])}
    hw = tpl.get("hello_world")
    if hw:
        lines.append(
            f"A real S32K144 project here ({hw['path']}) is a managed-build project: project type "
            "com.nxp.s32ds.cle.arm.mbs.arm32.bare.exe, configurations Debug_FLASH and Debug_RAM, builder "
            "com.freescale.s32ds.cross.gnu.builder, define CPU_S32K144HFT0VLLT, cortex-m4 with hard float "
            "(fpv4-sp-d16), newlib-nano, C99, -ffunction-sections/-fdata-sections with --gc-sections. It links "
            "(as linked resources, not copies) platform/devices/S32K144/startup/gcc/startup_S32K144.S, "
            "platform/devices/startup.c, platform/devices/S32K144/startup/system_S32K144.c and "
            "platform/devices/S32K144/linker/gcc/S32K144_64_flash.ld (or _ram.ld) from the SDK, with the SDK "
            "addressed as ${S32_SDK_PATH}. Folders: src, board (clock_config, pin_mux), Project_Settings, SDK.")
        lines.append("Projects this application creates for the S32K144 are made from that example: same build "
                     "settings, sources in src/app and src/bsw (K-Stack output), headers in include, no SDK drivers.")
    if not profile.get("complete", True):
        lines.append("Note: the scan stopped early, so this list may be incomplete.")
    text = "\n".join(f"- {ln}" if i else ln for i, ln in enumerate(lines))
    return text[:max_chars]


def scan_and_save(exe: str) -> dict:
    with _lock:
        profile = scan_s32ds(exe)
        profile_path().write_text(json.dumps(profile, indent=2), encoding="utf-8")
        summary_path().write_text(summarize(profile) + "\n", encoding="utf-8")
        _cache.update(at=0.0)
        return profile


def templates_dir() -> Path:
    return _dir() / "templates"


def load() -> dict | None:
    p = profile_path()
    if not p.is_file():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None


_cache: dict = {"at": 0.0, "text": ""}


def knowledge_text() -> str:
    """The summary for the AI ('' when nothing was scanned). Cached briefly."""
    if time.time() - _cache["at"] < 60:
        return _cache["text"]
    text = ""
    try:
        if summary_path().is_file():
            text = summary_path().read_text(encoding="utf-8").strip()
    except OSError:
        text = ""
    _cache.update(at=time.time(), text=text)
    return text


_TOPIC = re.compile(r"(?i)\b(ide|toolchain|compiler|build|compile|linker|makefile|workspace|s32|design studio|"
                    r"eclipse|sdk|rtd|mcal|driver|source file|project structure|platform|debug)")


def for_messages(messages: list[dict]) -> list[dict]:
    """Add what is known about the installed IDE to a model request, when the
    request is about code, builds or projects."""
    text = knowledge_text()
    if not text:
        return messages
    body = " ".join(str(m.get("content", ""))[:6000] for m in messages)
    if not _TOPIC.search(body):
        return messages
    note = {"role": "system", "content": (
        "Facts about the development environment on the engineer's computer, read from the "
        "installation itself. Use them when you name tools, paths, toolchains or project "
        "settings; do not invent tools or packages that are not listed.\n\n" + text)}
    head = [m for m in messages if m.get("role") == "system"]
    rest = [m for m in messages if m.get("role") != "system"]
    return [*head, note, *rest]


def start_background_scan() -> None:
    """Scan once at start-up when S32DS is installed and no recent scan exists."""
    if os.environ.get("ECU_IDE_SCAN", "1") == "0":
        return

    def work() -> None:
        try:
            from app.services.build_env_service import IDE_SPECS, _find_exe

            spec = next((s for s in IDE_SPECS if s["id"] == "s32ds"), None)
            exe = _find_exe(spec) if spec else ""
            if not exe:
                return
            p = profile_path()
            fresh = p.is_file() and time.time() - p.stat().st_mtime < 7 * 86400
            old = load() or {}
            if fresh and old.get("exe") == exe and old.get("complete", True) and old.get("schema") == SCHEMA:
                return
            scan_and_save(exe)
        except Exception:  # noqa: BLE001 — a scan problem must never stop the app
            pass

    threading.Thread(target=work, name="ide-scan", daemon=True).start()
