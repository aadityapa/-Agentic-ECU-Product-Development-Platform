"""K-Stack Configurator project (.kpa) generation.

Creates the .kpa INPUT for the KSTACK Configurator from the architecture the
engineer confirmed: every SWC (runnables / ports / PIM), every selected BSW and
MCAL module (as ModuleRefs + ModuleDto Config XMLs), the device identity, and
ONLY this project's own DBC inputs (staged under Input/<EcuName>/ in the
workspace — DBCs belonging to other projects are never referenced).

Path sync contract (keeps K-Stack and the toolchain project in lockstep):
  - GenFolder      -> <IDE project>/src/bsw  (same folder the buildable stubs
                      live in, and the same folder the Keil groups reference) —
                      K-Stack output REPLACES the stubs in place, so the IDE
                      project rebuilds directly after generation.
  - WorkspacePath/InputFolder/ConfigFolder -> the engineer's K-Stack workspace
                      (e.g. D:/AI ECU/KStack) when present, else a project-local
                      kstack/ workspace is laid out the same way.

Modeled 1:1 on a real Configurator project (testAbsProject.kpa) and its
Config/*.xml ModuleDto schema. Existing Config XMLs are never overwritten.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from app.models.ecu_arch import EcuArchitecture, GeneratedArtifact


def _safe(name: str) -> str:
    return "".join(ch if ch.isalnum() or ch in "_" else "_" for ch in (name or "Ecu"))


# --------------------------- device identity ---------------------------
def device_info(controller: str | None) -> dict:
    c = (controller or "").strip()
    low = c.lower()
    part = ""
    for tok in reversed(c.replace("(", " ").replace(")", " ").split()):
        t = tok.strip(",;")
        if any(ch.isdigit() for ch in t):
            part = t
            break
    part = part or c or "GENERIC"
    if "s32k1" in low:
        vendor, family = "NXP", "S32K1xx"
    elif "s32k3" in low:
        vendor, family = "NXP", "S32K3xx"
    elif "s32" in low:
        vendor, family = "NXP", "S32"
    elif "stm32" in low:
        vendor, family = "STMicroelectronics", part[:7].upper() + "xx" if len(part) >= 7 else "STM32"
    elif "tc4" in low or "tc3" in low or "tc2" in low or "aurix" in low:
        vendor, family = "Infineon", "AURIX"
    elif "rh850" in low:
        vendor, family = "Renesas", "RH850"
    elif "tms570" in low:
        vendor, family = "Texas Instruments", "Hercules TMS570"
    else:
        vendor, family = "", ""
    # best-effort package hint for common parts (Configurator lets the engineer
    # adjust; matches the reference project for S32K144 = LQFP100)
    package = ""
    pl = part.lower()
    if pl.startswith("s32k144"):
        package = "LQFP100"
    elif pl.startswith("s32k142"):
        package = "LQFP64"
    elif pl.startswith("s32k146"):
        package = "LQFP144"
    elif pl.startswith("s32k148"):
        package = "LQFP176"
    return {"vendor": vendor, "family": family, "part": part, "package": package}


# --------------------------- ModuleDto Config XML ---------------------------
def _param_meta(value) -> tuple[str, str]:
    """(Meta, Value-string) for a ParamDto, matching the Configurator schema."""
    if isinstance(value, bool):
        return "boolean", ("True" if value else "False")
    if isinstance(value, int) and not isinstance(value, bool):
        return "int", str(value)
    if isinstance(value, float):
        return "float", str(value)
    s = str(value)
    if s.lower() in ("true", "false"):
        return "boolean", s.capitalize()
    try:
        int(s)
        return "int", s
    except ValueError:
        return "string", s


def _label(name: str) -> str:
    out, prev_low = [], False
    for ch in name:
        if ch.isupper() and prev_low:
            out.append(" ")
        out.append(ch)
        prev_low = ch.islower() or ch.isdigit()
    return "".join(out)


def module_config_xml(name: str, layer: str, config) -> str:
    """A ModuleDto Config XML (same schema as the Configurator's own files),
    seeded from the ECUC parameters recommended during architecture design."""
    n = _safe(name)
    params = []
    for c in (config or []):
        meta, val = _param_meta(getattr(c, "value", None))
        params.append(
            "        <ParamDto>\n"
            f"          <Name>{_safe(str(c.name))}</Name>\n"
            "          <Kind>0</Kind>\n"
            f"          <Value>{val}</Value>\n"
            f"          <Meta>{meta}</Meta>\n"
            "          <EnumLiterals />\n"
            "          <Required>false</Required>\n"
            f"          <Label>{_label(_safe(str(c.name)))}</Label>\n"
            "        </ParamDto>\n"
        )
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<ModuleDto xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        'xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n'
        f"  <ShortName>{n}</ShortName>\n"
        f"  <DefinitionRef>/AUTOSAR/EcucDefs/{n}</DefinitionRef>\n"
        f"  <Layer>{layer}</Layer>\n"
        "  <Status>2</Status>\n"
        "  <Variant>VARIANT-POST-BUILD</Variant>\n"
        "  <Containers>\n"
        "    <ContainerDto>\n"
        f"      <ShortName>{n}GeneralConfiguration</ShortName>\n"
        "      <DefinitionPath />\n"
        "      <IsList>false</IsList>\n"
        "      <LowerMult>0</LowerMult>\n"
        "      <UpperMult>1</UpperMult>\n"
        "      <Params>\n" + "".join(params) +
        "      </Params>\n"
        "    </ContainerDto>\n"
        "  </Containers>\n"
        "</ModuleDto>\n"
    )


# ------------------------------- .kpa build -------------------------------
def _components(arch: EcuArchitecture) -> list[dict]:
    comps = []
    for swc in arch.swcs:
        if not getattr(swc, "selected", True):
            continue
        provides, requires = [], []
        for p in swc.ports:
            elems = p.elements or ["Value"]
            for e in elems:
                entry = {
                    "Name": f"{_safe(p.name)}_{_safe(e)}" if len(elems) > 1 else _safe(p.name),
                    "Direction": 0 if (p.direction or "").lower() == "provided" else 1,
                    "InterfaceName": "",
                    "InitValue": "0",
                }
                (provides if entry["Direction"] == 0 else requires).append(entry)
        runnables = [
            {
                "Symbol": _safe(r.name),
                "EventText": r.event or "TimingEvent",
                "CanBeInvokedConcurrently": False,
                "MinimumStartInterval": (
                    f"{(r.periodMs or 0) / 1000:g} s" if r.event == "TimingEvent" and r.periodMs else "0 s"
                ),
            }
            for r in swc.runnables
        ]
        pims = [
            {"Name": _safe(v.name), "TypeName": v.type or "uint8", "InitValue": str(v.init or "0")}
            for v in swc.pim
        ]
        comps.append({
            "Name": _safe(swc.name),
            "Category": "ApplicationSwComponentType",
            "Implementation": f"{_safe(swc.name)}_Impl",
            "MultipleInstantiation": False,
            "Provides": provides,
            "Requires": requires,
            "Runnables": runnables,
            "Pims": pims,
        })
    return comps


def _input_files(dbcs: list[Path], node: str) -> tuple[dict, list[dict]]:
    """Channel/InputFile entries for THIS project's DBC files only.

    Never sweeps the shared workspace Input folder — a DBC left there by a
    different project must not leak into this project's CanIf/Com config.
    """
    channels: dict[str, str] = {}
    files: list[dict] = []
    for i, dbc in enumerate(dbcs):
        ch = f"CAN{i + 1}"
        net = dbc.stem
        try:
            digest = hashlib.sha256(dbc.read_bytes()).hexdigest().upper()
        except Exception:  # noqa: BLE001
            digest = ""
        channels[net] = ch
        files.append({
            "Path": str(dbc), "Kind": "Comm", "Format": ".dbc",
            "Channel": ch, "NetworkName": net, "Node": node,
            "Status": "pending",          # no "Hash": K-Stack reads it as "already synced"
        })
    return channels, files


def write_kstack_project(arch: EcuArchitecture, gen_root: Path,
                         workspace: Path | None, sdk: dict | None = None,
                         project_dbcs: list[Path] | None = None
                         ) -> list[GeneratedArtifact]:
    """Create the .kpa + any missing Config/*.xml. Returns generated artifacts.

    The .kpa is written into the K-Stack WORKSPACE (so the Configurator opens it
    directly); when no workspace exists a project-local one is laid out under
    <gen_root>/kstack with the same structure. GenFolder always points at the
    IDE project's src/bsw so K-Stack output replaces the stubs in place.
    """
    arts: list[GeneratedArtifact] = []
    name = _safe(arch.ecuType or "Ecu")
    ws = workspace if workspace else (gen_root / "kstack")
    cfg_dir = ws / "Config"
    in_dir = ws / "Input"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    in_dir.mkdir(parents=True, exist_ok=True)

    dev = device_info(arch.controller)
    if sdk and sdk.get("vendor") and not dev["vendor"]:
        dev["vendor"] = sdk["vendor"]

    # Module refs + ensure a Config XML exists for every selected module.
    module_refs: list[dict] = []
    seen: set[str] = set()
    for mod, layer in (
        [(b, "BSW") for b in arch.bsw if getattr(b, "selected", True)]
        + [(m, "MCAL") for m in arch.mcal if getattr(m, "selected", True)]
    ):
        n = _safe(mod.name)
        if n in seen:
            continue
        seen.add(n)
        module_refs.append({"ShortName": n, "File": f"Config/{n}.xml"})
        xml_path = cfg_dir / f"{n}.xml"
        if not xml_path.is_file():  # never clobber the engineer's tuned config
            xml_path.write_text(module_config_xml(n, layer, mod.config), encoding="utf-8")
            arts.append(GeneratedArtifact(path=str(xml_path), kind="kstack_config", module=n,
                                          bytes=xml_path.stat().st_size))

    # Project-scoped DBC inputs: only DBCs uploaded to THIS project (staged
    # into Input/<name>/), plus any the engineer dropped into that project
    # subfolder. DBCs from other projects in the shared Input folder are
    # deliberately ignored.
    proj_in = in_dir / name
    proj_in.mkdir(parents=True, exist_ok=True)
    staged: set[Path] = set()
    for src in (project_dbcs or []):
        try:
            if src and src.is_file():
                base = src.name.split("__", 1)[-1] or src.name
                dst = proj_in / base
                if dst.suffix.lower() != ".dbc":
                    dst = dst.with_suffix(".dbc")
                if not dst.is_file() or dst.read_bytes() != src.read_bytes():
                    dst.write_bytes(src.read_bytes())
                staged.add(dst)
        except Exception:  # noqa: BLE001
            continue
    dbcs = sorted(staged | set(proj_in.glob("*.dbc")))
    channels, input_files = _input_files(dbcs, name)

    kpa = {
        "Name": name,
        "Variant": "PostBuild",
        "Target": dev["part"],
        "SchemaVersion": "AUTOSAR_00046",
        "Description": arch.ecuType or name,
        # >>> path sync: K-Stack generates STRAIGHT INTO the IDE project's BSW
        # folder, replacing the buildable stubs so the toolchain rebuilds as-is.
        "GenFolder": str(gen_root / "src" / "bsw"),
        "WorkspacePath": str(ws),
        "InputFolder": str(in_dir),
        "ConfigFolder": str(cfg_dir),
        "EcuNodeName": name,
        "DeviceVendor": dev["vendor"],
        "DeviceFamily": dev["family"],
        "DevicePartNumber": dev["part"],
        "DevicePackage": dev.get("package", ""),
        "NetworkChannels": channels,
        "InputFiles": input_files,
        "ModuleRefs": module_refs,
        "Modules": [],
        "Composition": {
            "Name": f"{name}_Composition",
            "DataTypes": [],
            "Interfaces": [],
            "Components": _components(arch),
            # Connector/NetworkSignal entries are synced by the Configurator
            # itself (from the RTE ARXML + DBC inputs staged alongside).
            "Connectors": [],
            "NetworkSignals": [],
        },
    }

    kpa_path = ws / f"{name}.kpa"
    kpa_path.write_text(json.dumps(kpa, indent=2), encoding="utf-8")
    arts.append(GeneratedArtifact(path=str(kpa_path), kind="kstack_project", module=name,
                                  bytes=kpa_path.stat().st_size))
    return arts
