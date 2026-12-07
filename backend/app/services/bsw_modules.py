"""BSW modules of the IDE project (phases 2 and 3).

Required modules: derived from the project's signals and pin plan, each with the reasons, plus the base
set (Mcu, Port, Dio, Det, EcuM); the engineer may add or remove modules.

Where a module comes from: K-Stack's module catalogue for the MCU (reported by the page from K-Stack's
agent: GET /api/modules/catalog and /api/devices/{part}) says which modules K-Stack has. A required module
K-Stack has is "in K-Stack" (or "not licensed"); one it does not have is "Outside K-Stack" and needs a
provider: a thin AUTOSAR-style wrapper over the vendor SDK (iLLD / FSP / S32 SDK), a complex-driver stub,
or the engineer's own files. Without a provider the build is blocked.

Each K-Stack module is split into static source (from the K-Stack install, linked through KSTACK_ROOT,
or copied into bsw/static/<Module>) and the configuration K-Stack generates for this project (its
GenFolder: gen/<Module> for an AURIX template project, src/bsw/<Module> otherwise). The static source's
<MODULE>_SW_MAJOR_VERSION and AUTOSAR release are checked against the generated configuration's; a
different major version (or AUTOSAR release) stops the build and names the module. A module that needs
another one which is not in the build, or not licensed, stops the build too (IoHwAb needs Dio, and Adc /
Pwm / Icu when the project has analog inputs / PWM outputs / frequency inputs).
"""
from __future__ import annotations

import datetime as dt
import re
from pathlib import Path

from app.services import bsw_licenses

BASE = ["Mcu", "Port", "Dio", "Det", "EcuM"]

# signal kind -> (modules, what it is) ; kinds as the wizard and kstack_port classify signals
_KIND = {
    "di": (["Dio", "IoHwAb"], "digital input"),
    "do": (["Dio", "IoHwAb"], "digital output"),
    "hsOut": (["Dio", "IoHwAb"], "digital output"),
    "lsOut": (["Dio", "IoHwAb"], "digital output"),
    "ai": (["Adc", "IoHwAb"], "analog input"),
    "wss": (["Icu", "IoHwAb"], "frequency / duty input"),
    "freq": (["Icu", "IoHwAb"], "frequency / duty input"),
    "pwmIn": (["Icu", "IoHwAb"], "frequency / duty input"),
    "hbridge": (["Pwm", "IoHwAb", "Mcu"], "PWM output"),
    "pwmOut": (["Pwm", "IoHwAb", "Mcu"], "PWM output"),
    "pwm": (["Pwm", "IoHwAb", "Mcu"], "PWM output"),
    "can": (["Can", "CanIf", "PduR", "Com"], "CAN bus"),
    "lin": (["Lin", "LinIf", "PduR", "Com"], "LIN bus"),
    "ethernet": (["Eth", "EthIf"], "Ethernet"),
    "flexray": (["Fr", "FrIf"], "FlexRay"),
    "kline": (["KLine"], "K-Line"),
}
_REQ_FIELDS = ("di", "ai", "wss", "hsOut", "lsOut", "hbridge", "pwmOut", "can", "lin", "ethernet", "flexray", "kline")

# modules K-Stack is known to have when its catalogue has not been read yet (the sample workspace's set)
FALLBACK_CATALOG = sorted({"Can", "CanTrcv", "Adc", "Dio", "Dma", "Eth", "Fee", "Fls", "Gpt", "Hsm", "Icu", "Lin",
                           "Mcu", "Port", "Pwm", "Spi", "Wdg", "CanIf", "CanSM", "CanTp", "Com", "PduR", "CanNm",
                           "Dcm", "Dem", "Ea", "Eep", "MemIf", "NvM", "BswM", "EcuC", "EcuM", "SchM", "Os",
                           "IoHwAb", "LinIf", "Det", "Rte"})

VENDOR_SDK = {"infineon": "iLLD", "aurix": "iLLD", "renesas": "FSP", "rh850": "FSP", "nxp": "S32 SDK",
              "s32k": "S32 SDK", "microchip": "Harmony", "sam": "Harmony"}


def sdk_for(mcu: str) -> str:
    low = (mcu or "").lower()
    if re.search(r"\btc[234]", low):
        return "iLLD"
    return next((v for k, v in VENDOR_SDK.items() if k in low), "vendor SDK")


# ---------------------------------------------------------------- required modules
def _kinds(sel, plan) -> dict[str, list[str]]:
    """signal kind -> signal names, from the finalized signals, the pin plan and the I/O counts."""
    out: dict[str, list[str]] = {}

    def add(kind: str, name: str) -> None:
        if kind in _KIND:
            names = out.setdefault(kind, [])
            if name and name not in names:
                names.append(name)
    if sel is None:
        return out
    hw = getattr(sel, "hardware", None)
    for s in (getattr(hw, "signals", None) or []):
        add(s.kind, s.name)
    for r in plan or []:
        if getattr(r, "used", False) and getattr(r, "role", "") == "channel":
            add(r.kind, r.label or r.signal)
    for c in (getattr(hw, "canChannels", None) or []):
        add("can", getattr(c, "name", "") or "CAN")
    for c in (getattr(hw, "linChannels", None) or []):
        add("lin", getattr(c, "name", "") or "LIN")
    req = getattr(sel, "requirement", None)
    for f in _REQ_FIELDS:
        n = (getattr(req, f, 0) or 0) if req is not None else 0
        if n > 0 and f not in out:
            out[f] = [f"{n} × {_KIND[f][1]}"]
    return out


def derived(sel, plan, peripherals_modules: dict[str, list[str]] | None = None) -> dict[str, list[str]]:
    """module -> reasons, before the engineer's edits."""
    reasons: dict[str, list[str]] = {m: ["base module"] for m in BASE}
    for kind, names in _kinds(sel, plan).items():
        mods, what = _KIND[kind]
        shown = ", ".join(names[:4]) + (f" +{len(names) - 4}" if len(names) > 4 else "")
        for m in mods:
            why = f"{what}: {shown}" if shown else what
            if m == "Mcu" and kind in ("hbridge", "pwmOut", "pwm"):
                why = f"clock for the PWM outputs ({shown})" if shown else "clock for the PWM outputs"
            reasons.setdefault(m, [])
            if why not in reasons[m]:
                reasons[m].append(why)
    for per, mods in (peripherals_modules or {}).items():
        for m in mods:
            reasons.setdefault(m, []).append(f"peripheral: {per}")
    return reasons


def required(sel, plan, state: dict, peripherals_modules: dict[str, list[str]] | None = None) -> list[dict]:
    """[{name, reasons, origin: base|signals|manual, removed}] — removed rows are kept to show and undo."""
    reasons = derived(sel, plan, peripherals_modules)
    edits = state.get("modules", {})
    rows = []
    for name, why in reasons.items():
        rows.append({"name": name, "reasons": why, "origin": "base" if name in BASE else "signals",
                     "removed": name in edits.get("remove", [])})
    for name in edits.get("add", []):
        if name not in reasons:
            rows.append({"name": name, "reasons": ["added by you"], "origin": "manual",
                         "removed": name in edits.get("remove", [])})
    order = {m: i for i, m in enumerate(BASE)}
    rows.sort(key=lambda r: (order.get(r["name"], 99), r["name"]))
    return rows


def dynamic_deps(sel, plan) -> dict[str, list[str]]:
    """IoHwAb needs Adc / Pwm / Icu when the project has analog inputs / PWM outputs / frequency inputs."""
    kinds = _kinds(sel, plan)
    need = []
    if "ai" in kinds:
        need.append("Adc")
    if any(k in kinds for k in ("hbridge", "pwmOut", "pwm")):
        need.append("Pwm")
    if any(k in kinds for k in ("wss", "freq", "pwmIn")):
        need.append("Icu")
    return {"IoHwAb": need} if need else {}


# ---------------------------------------------------------------- the catalogue
def catalog_modules(state: dict, kstack_project_modules: list[str] | None = None) -> tuple[set[str], bool]:
    """(modules K-Stack has for this MCU, read from K-Stack?)."""
    cat = state.get("catalog") or {}
    mods = set(cat.get("modules") or [])
    for d in cat.get("deviceModules") or []:
        if d.get("generation", "family") != "none":
            mods.add(d.get("name") or d.get("module") or "")
    mods.discard("")
    if mods:
        return mods, True
    return set(FALLBACK_CATALOG) | set(kstack_project_modules or []), False


# ---------------------------------------------------------------- static source and versions
def static_source(kstack_root: str, module: str, patterns: list[str]) -> str:
    """The module's static source folder inside the K-Stack install ('' when not there)."""
    if not kstack_root:
        return ""
    for pat in patterns:
        for cand in (Path(kstack_root) / pat.format(module=module), Path(kstack_root) / pat.format(module=module.upper())):
            if cand.is_dir():
                return str(cand)
    return ""


def _macro(text: str, name: str) -> int | None:
    m = re.search(rf"#\s*define\s+{name}\s+\(?\s*(\d+)", text)
    return int(m.group(1)) if m else None


def read_version(folder: str | Path, module: str) -> dict:
    """{sw: (major, minor, patch), ar: (major, minor, revision), file} from the module's headers."""
    up = module.upper()
    best: dict = {}
    root = Path(folder)
    if not root.is_dir():
        return best
    files = sorted(root.rglob("*.h"), key=lambda p: (not p.stem.lower().startswith(module.lower()), len(str(p))))
    for f in files[:60]:
        try:
            text = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for prefix in (up, f"{up}_CFG"):
            sw = tuple(_macro(text, f"{prefix}_SW_{p}_VERSION") for p in ("MAJOR", "MINOR", "PATCH"))
            ar = tuple(_macro(text, f"{prefix}_AR_RELEASE_{p}_VERSION") for p in ("MAJOR", "MINOR", "REVISION"))
            if ar[0] is None:
                ar = tuple(_macro(text, f"{prefix}_AR_{p}_VERSION") for p in ("MAJOR", "MINOR", "PATCH"))
            if sw[0] is not None or ar[0] is not None:
                best = {"sw": [v or 0 for v in sw] if sw[0] is not None else None,
                        "ar": [v or 0 for v in ar] if ar[0] is not None else None, "file": f.name}
                return best
    return best


def _vtext(v) -> str:
    return ".".join(str(x) for x in v) if v else ""


def version_check(module: str, static: dict, gen: dict) -> dict:
    """{status: ok|warn|error|unknown, text}. Major or AUTOSAR-release difference = error. The generated
    configuration's own version macros are compared (K-Stack's program version is not a module version)."""
    s_sw, g_sw = (static or {}).get("sw"), (gen or {}).get("sw")
    s_ar, g_ar = (static or {}).get("ar"), (gen or {}).get("ar")
    if not static:
        return {"status": "unknown", "text": "No version in the static source"}
    if not gen:
        return {"status": "unknown", "text": "No version in the generated configuration (or not generated yet)"}
    if s_ar and g_ar and s_ar[:2] != g_ar[:2]:
        return {"status": "error", "text": f"{module}: static source is AUTOSAR {_vtext(s_ar)}, the configuration {_vtext(g_ar)}"}
    if s_sw and g_sw and s_sw[0] != g_sw[0]:
        return {"status": "error", "text": f"{module}: static source {_vtext(s_sw)}, generator {_vtext(g_sw)} (different major version)"}
    if s_sw and g_sw and s_sw != g_sw:
        return {"status": "warn", "text": f"Generator is {_vtext(g_sw)}"}
    return {"status": "ok", "text": "Matches generator"}


def gen_dir(gen_root: str, module: str) -> str:
    if not gen_root:
        return ""
    for cand in (Path(gen_root) / module, Path(gen_root) / module.upper(), Path(gen_root) / module.lower()):
        if cand.is_dir():
            return str(cand)
    return ""


def _gen_files(gen_root: str, module: str) -> list[Path]:
    d = gen_dir(gen_root, module)
    if d:
        return [p for p in Path(d).rglob("*") if p.is_file()]
    if gen_root and Path(gen_root).is_dir():
        return [p for p in Path(gen_root).glob(f"{module}_*") if p.is_file()]
    return []


# ---------------------------------------------------------------- providers for modules outside K-Stack
def _write_new(path: Path, text: str, created: list[str], root: Path) -> None:
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    created.append(path.relative_to(root).as_posix())


def make_provider(proj: Path, module: str, kind: str, mcu: str) -> dict:
    """Write the provider's files into the IDE project (never over existing ones). kind: wrapper | cdd | import."""
    created: list[str] = []
    name = re.sub(r"\W", "", module) or "Custom"
    if kind == "wrapper":
        sdk = sdk_for(mcu)
        folder = proj / "drivers" / f"wrap_{name.lower()}"
        up = name.upper()
        _write_new(folder / f"{name}.h",
                   f"/* {name} - AUTOSAR-style API over the {sdk} (written by KARNEX AI Studio; yours to edit).\n"
                   f" * K-Stack has no {name} module for {mcu or 'this MCU'}, so this thin wrapper maps the\n"
                   f" * AUTOSAR calls onto the {sdk}. */\n"
                   f"#ifndef {up}_H\n#define {up}_H\n\n#include \"Std_Types.h\"\n\n"
                   f"#define {up}_SW_MAJOR_VERSION 1u\n#define {up}_SW_MINOR_VERSION 0u\n#define {up}_SW_PATCH_VERSION 0u\n\n"
                   f"typedef struct {{\n    uint8 Reserved; /* TODO: the {sdk} settings this module needs */\n}} {name}_ConfigType;\n\n"
                   f"void {name}_Init(const {name}_ConfigType *ConfigPtr);\nvoid {name}_DeInit(void);\n"
                   f"void {name}_GetVersionInfo(Std_VersionInfoType *VersionInfo);\nvoid {name}_MainFunction(void);\n\n#endif\n",
                   created, proj)
        _write_new(folder / f"{name}.c",
                   f"#include \"{name}.h\"\n/* TODO: include the {sdk} headers for {name} here. */\n\n"
                   f"void {name}_Init(const {name}_ConfigType *ConfigPtr)\n{{\n    (void)ConfigPtr;\n"
                   f"    /* TODO: initialise the peripheral with the {sdk}. */\n}}\n\n"
                   f"void {name}_DeInit(void)\n{{\n    /* TODO: stop the peripheral. */\n}}\n\n"
                   f"void {name}_GetVersionInfo(Std_VersionInfoType *VersionInfo)\n{{\n    if (VersionInfo != NULL_PTR) {{\n"
                   f"        VersionInfo->sw_major_version = {up}_SW_MAJOR_VERSION;\n"
                   f"        VersionInfo->sw_minor_version = {up}_SW_MINOR_VERSION;\n"
                   f"        VersionInfo->sw_patch_version = {up}_SW_PATCH_VERSION;\n    }}\n}}\n\n"
                   f"void {name}_MainFunction(void)\n{{\n    /* TODO: cyclic work, if the module has any. */\n}}\n",
                   created, proj)
        return {"kind": kind, "folder": folder.relative_to(proj).as_posix(), "sdk": sdk, "created": created}
    if kind == "cdd":
        low = name.lower()
        folder = proj / "drivers" / f"cdd_{low}"
        api = f"Cdd_{name}"
        up = api.upper()
        _write_new(folder / f"{api}.h",
                   f"/* {api} - complex device driver (written by KARNEX AI Studio; yours to edit). */\n"
                   f"#ifndef {up}_H\n#define {up}_H\n\n#include \"Std_Types.h\"\n\n"
                   f"void {api}_Init(void);\nvoid {api}_MainFunction(void);\n"
                   f"Std_ReturnType {api}_Read(uint8 *Data, uint16 Length);\n"
                   f"Std_ReturnType {api}_Write(const uint8 *Data, uint16 Length);\n\n#endif\n", created, proj)
        _write_new(folder / f"{api}.c",
                   f"#include \"{api}.h\"\n\nvoid {api}_Init(void)\n{{\n    /* TODO: set up the {name} hardware. Called by Cdd_InitAll(). */\n}}\n\n"
                   f"void {api}_MainFunction(void)\n{{\n    /* TODO: cyclic work. */\n}}\n\n"
                   f"Std_ReturnType {api}_Read(uint8 *Data, uint16 Length)\n{{\n    (void)Data; (void)Length;\n    return E_NOT_OK; /* TODO */\n}}\n\n"
                   f"Std_ReturnType {api}_Write(const uint8 *Data, uint16 Length)\n{{\n    (void)Data; (void)Length;\n    return E_NOT_OK; /* TODO */\n}}\n",
                   created, proj)
        return {"kind": kind, "folder": folder.relative_to(proj).as_posix(), "created": created}
    if kind == "import":
        folder = proj / "drivers" / re.sub(r"\W", "_", module).lower()
        folder.mkdir(parents=True, exist_ok=True)
        return {"kind": kind, "folder": folder.relative_to(proj).as_posix(), "created": created}
    raise ValueError(f"Unknown provider: {kind}")


def write_cdd_hooks(proj: Path, providers: dict[str, dict]) -> str:
    """drivers/Cdd_Init.c / .h: Cdd_InitAll() calls every complex driver's init (rewritten each update)."""
    cdds = sorted(f"Cdd_{re.sub(r'[^A-Za-z0-9]', '', m)}" for m, p in providers.items() if p.get("kind") == "cdd")
    d = proj / "drivers"
    if not cdds:
        return ""
    d.mkdir(parents=True, exist_ok=True)
    mark = "/* Written by KARNEX AI Studio on every workspace update. */\n"
    (d / "Cdd_Init.h").write_text(mark + "#ifndef CDD_INIT_H\n#define CDD_INIT_H\nvoid Cdd_InitAll(void);\n#endif\n", encoding="utf-8")
    (d / "Cdd_Init.c").write_text(mark + '#include "Cdd_Init.h"\n' + "".join(f'#include "{c}.h"\n' for c in cdds)
                                  + "\nvoid Cdd_InitAll(void)\n{\n" + "".join(f"    {c}_Init();\n" for c in cdds) + "}\n",
                                  encoding="utf-8")
    return "drivers/Cdd_Init.c"


# ---------------------------------------------------------------- everything together
def overview(*, sel, plan, state: dict, support: dict, kstack_root: str, gen_root: str, proj: Path | None,
             kstack_project_modules: list[str] | None = None, peripherals_modules: dict | None = None,
             now: dt.datetime | None = None) -> dict:
    """The module rows, mismatches and build blockers for the page."""
    rows = required(sel, plan, state, peripherals_modules)
    active = [r["name"] for r in rows if not r["removed"]]
    in_kstack, catalog_read = catalog_modules(state, kstack_project_modules)
    lic = bsw_licenses.view(state.get("license"), [m for m in active if m in in_kstack], support, now)
    providers = state.get("modules", {}).get("providers", {})
    patterns = support.get("kstackStatic", ["BSW/{module}"])
    deps_table = {k: list(v) for k, v in (support.get("moduleDeps") or {}).items()}
    for k, v in dynamic_deps(sel, plan).items():
        deps_table.setdefault(k, [])
        deps_table[k] += [d for d in v if d not in deps_table[k]]
    blockers: list[dict] = []
    out_rows = []
    for r in rows:
        name = r["name"]
        row = {**r, "where": "kstack" if name in in_kstack else "outside"}
        if r["removed"]:
            row.update(inBuild=False, why="removed by you")
            out_rows.append(row)
            continue
        if row["where"] == "kstack":
            st = lic["modules"].get(name, {"state": "unknown", "daysLeft": None, "message": ""})
            row["license"] = st
            if st["state"] == bsw_licenses.NOT_LICENSED:
                row["where"] = "not-licensed"
            src = static_source(kstack_root, name, patterns)
            if state.get("copyStatic") and proj is not None and (proj / "bsw" / "static" / name).is_dir():
                src = str(proj / "bsw" / "static" / name)
            sv = read_version(src, name) if src else {}
            gfiles = _gen_files(gen_root, name)
            gdir = gen_dir(gen_root, name)
            gv = read_version(gdir, name) if gdir else {}
            row["static"] = {"path": src, "shown": f"$KSTACK_ROOT/{Path(src).relative_to(kstack_root).as_posix()}"
                             if src and kstack_root and src.startswith(kstack_root) else src,
                             "version": _vtext((sv or {}).get("sw")), "ar": _vtext((sv or {}).get("ar"))}
            when = max((p.stat().st_mtime for p in gfiles), default=0)
            row["config"] = {"path": gdir or (gen_root if gfiles else ""), "files": len(gfiles),
                             "at": dt.datetime.fromtimestamp(when).strftime("%Y-%m-%dT%H:%M:%S") if when else "",
                             "shown": (f"{Path(gen_root).name}/{name}" if gdir else "") if gfiles else ""}
            row["versionCheck"] = version_check(name, sv, gv) if src else {"status": "unknown", "text": "Static source not found"}
            row["inBuild"] = st["state"] in (bsw_licenses.LICENSED, bsw_licenses.EVALUATION)
            row["why"] = "" if row["inBuild"] else ("not licensed" if st["state"] == bsw_licenses.NOT_LICENSED else "licence not checked")
            if row["versionCheck"]["status"] == "error":
                blockers.append({"module": name, "kind": "version", "text": row["versionCheck"]["text"]})
            if st["state"] == bsw_licenses.NOT_LICENSED:
                blockers.append({"module": name, "kind": "license", "text": f"{name} is not licensed: request a licence or remove it."})
            elif st["state"] == bsw_licenses.UNKNOWN:
                blockers.append({"module": name, "kind": "license", "text": f"{name}: {st['message'] or 'licence not checked.'}"})
        else:
            prov = providers.get(name)
            row["provider"] = prov
            row["inBuild"] = bool(prov)
            row["why"] = "Custom" if prov else "needs a provider"
            if not prov:
                blockers.append({"module": name, "kind": "provider",
                                 "text": f"{name} is not in K-Stack: choose a vendor driver wrapper, a CDD stub or your own files."})
        out_rows.append(row)
    names_in = {r["name"] for r in out_rows if not r["removed"]}
    usable = {r["name"] for r in out_rows if r.get("inBuild")}
    for r in out_rows:
        if r["removed"] or not r.get("inBuild"):
            continue
        for dep in deps_table.get(r["name"], []):
            if dep not in names_in:
                blockers.append({"module": r["name"], "kind": "dependency",
                                 "text": f"{r['name']} needs {dep}, which is not in the build. Add {dep}."})
            elif dep not in usable:
                blockers.append({"module": r["name"], "kind": "dependency",
                                 "text": f"{r['name']} needs {dep}, which is not licensed or has no provider."})
    # mismatches: what the engineer may want to fix
    need = derived(sel, plan, peripherals_modules)
    mismatches = []
    for r in out_rows:
        if r["removed"] and r["name"] in need and r["origin"] != "manual":
            mismatches.append({"kind": "add", "module": r["name"],
                               "text": f"{r['name']} was removed, but {need[r['name']][0]} needs it.", "action": "add"})
        if not r["removed"] and r["origin"] == "manual" and r["name"] not in need:
            mismatches.append({"kind": "remove", "module": r["name"],
                               "text": f"{r['name']} is in the build but no signal uses it.", "action": "remove"})
    kp = set((state.get("catalog") or {}).get("projectModules") or kstack_project_modules or [])
    want = {r["name"] for r in out_rows if not r["removed"] and r["where"] != "outside"}
    if kp:
        missing = sorted(want - kp)
        extra = sorted(kp - want - {"EcuC", "Os", "Rte", "SchM", "BswM"})     # K-Stack's own system modules
        for m in missing:
            mismatches.append({"kind": "sync", "module": m, "text": f"{m} is required but not in the K-Stack project.", "action": "sync"})
        for m in extra:
            mismatches.append({"kind": "remove", "module": m,
                               "text": f"{m} is in the K-Stack project but has no channels here.", "action": "remove"})
    return {"modules": out_rows, "blockers": blockers, "mismatches": mismatches, "license": lic["server"],
            "catalogRead": catalog_read, "catalogAt": (state.get("catalog") or {}).get("at", ""),
            "kstackModules": sorted(r["name"] for r in out_rows if not r["removed"] and r["where"] == "kstack"),
            "kstackRoot": kstack_root, "sdk": sdk_for(getattr(sel, "mcu", "") if sel else "")}


def link_static(proj: Path, kstack_root: str, modules: list[str], patterns: list[str], copy: bool) -> dict:
    """Static BSW source for the IDE: Eclipse linked folders bsw/static/<Module> -> KSTACK_ROOT/... (or a copy)."""
    import shutil

    links, copied, missing = {}, [], []
    for m in modules:
        src = static_source(kstack_root, m, patterns)
        if not src:
            missing.append(m)
            continue
        rel = Path(src).relative_to(kstack_root).as_posix()
        if copy:
            dst = proj / "bsw" / "static" / m
            if not dst.exists():
                shutil.copytree(src, dst)
                copied.append(m)
        else:
            links[f"bsw/static/{m}"] = f"KSTACK_ROOT/{rel}"
    return {"links": links, "copied": copied, "missing": missing}
