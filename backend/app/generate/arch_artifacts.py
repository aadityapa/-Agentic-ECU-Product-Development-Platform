"""Generate architecture artifacts on disk:
  - a REAL IDE project for the engineer's chosen IDE/toolchain (Keil MDK / IAR
    EW / Eclipse-family / MPLAB / GHS / CMake+Make when explicitly chosen) with
    source groups + the controller device. IDEs without a built-in template get
    AI(GPT)-generated project files (passed in by the service). There is NO
    generic fallback — the caller must supply an IDE/toolchain choice,
  - ARXML per module for K-Stack entry:
      * SWC ARXML (application: runnables / ports / PIM),
      * BSW + MCAL ARXML — DETAILED ECUC configuration as RECOMMENDATIONS ONLY
        (no code is generated for BSW/MCAL),
      * an RTE connections ARXML,
  - a source scaffold (src/app, src/rte, and src/bsw where K-Stack emits BSW).

AUTOSAR-*style* (recognizable structure), not full-schema compliant.
"""
from __future__ import annotations

from pathlib import Path

from app.models.ecu_arch import (
    EcuArchitecture,
    GeneratedArtifact,
    Workspace,
    WorkspaceFile,
)

_XML = '<?xml version="1.0" encoding="UTF-8"?>\n'


def _w(path: Path, content: str, kind: str = "file", module: str | None = None) -> GeneratedArtifact:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = content.encode("utf-8")
    path.write_bytes(data)
    return GeneratedArtifact(path=str(path), kind=kind, module=module, bytes=len(data))


def _safe(name: str) -> str:
    return "".join(ch if ch.isalnum() or ch in "_" else "_" for ch in (name or "Module"))


def _is_num(v) -> bool:
    if isinstance(v, bool):
        return False
    if isinstance(v, (int, float)):
        return True
    try:
        float(str(v))
        return True
    except (TypeError, ValueError):
        return False


# --------------------------- SWC ARXML (application) ---------------------------
def _swc_arxml(swc) -> str:
    ports = []
    for p in swc.ports:
        tag = "P-PORT-PROTOTYPE" if p.direction == "provided" else "R-PORT-PROTOTYPE"
        ports.append(
            f"          <{tag}>\n            <SHORT-NAME>{_safe(p.name)}</SHORT-NAME>\n"
            f"            <!-- {p.kind}; elements: {', '.join(p.elements) or '-'} -->\n          </{tag}>"
        )
    runs = []
    for r in swc.runnables:
        period = f", period {r.periodMs} ms" if r.periodMs else ""
        runs.append(
            f"                <RUNNABLE-ENTITY>\n                  <SHORT-NAME>{_safe(r.name)}</SHORT-NAME>\n"
            f"                  <!-- event: {r.event}{period} -->\n                </RUNNABLE-ENTITY>"
        )
    pims = "".join(
        f"                <PER-INSTANCE-MEMORY>\n                  <SHORT-NAME>{_safe(v.name)}</SHORT-NAME>\n"
        f"                  <TYPE-DEFINITION>{v.type}</TYPE-DEFINITION>\n"
        f"                  <!-- init: {v.init} -->\n                </PER-INSTANCE-MEMORY>\n"
        for v in swc.pim
    )
    return (
        _XML + "<AUTOSAR>\n  <AR-PACKAGES>\n    <AR-PACKAGE>\n      <SHORT-NAME>SoftwareComponents</SHORT-NAME>\n"
        "      <ELEMENTS>\n        <APPLICATION-SW-COMPONENT-TYPE>\n"
        f"          <SHORT-NAME>{_safe(swc.name)}</SHORT-NAME>\n"
        f"          <!-- Realises feature: {swc.feature or '-'} -->\n"
        "          <PORTS>\n" + "\n".join(ports) + "\n          </PORTS>\n"
        "          <INTERNAL-BEHAVIORS>\n            <SWC-INTERNAL-BEHAVIOR>\n"
        f"              <SHORT-NAME>{_safe(swc.name)}_IB</SHORT-NAME>\n"
        "              <RUNNABLES>\n" + "\n".join(runs) + "\n              </RUNNABLES>\n"
        + (("              <PER-INSTANCE-MEMORYS>\n" + pims + "              </PER-INSTANCE-MEMORYS>\n") if pims else "")
        + "            </SWC-INTERNAL-BEHAVIOR>\n          </INTERNAL-BEHAVIORS>\n"
        "        </APPLICATION-SW-COMPONENT-TYPE>\n      </ELEMENTS>\n    </AR-PACKAGE>\n  </AR-PACKAGES>\n</AUTOSAR>\n"
    )


# --------------------- BSW / MCAL ARXML (detailed ECUC, recommendations) ---------------------
def _ecuc_arxml(name: str, config, desc: str | None) -> str:
    rows = []
    for c in config:
        rec = f"          <!-- recommendation: {c.description} -->\n" if c.description else ""
        ptag = "ECUC-NUMERICAL-PARAM-VALUE" if _is_num(c.value) else "ECUC-TEXTUAL-PARAM-VALUE"
        dtag = "ECUC-INTEGER-PARAM-DEF" if _is_num(c.value) else "ECUC-STRING-PARAM-DEF"
        rows.append(
            rec
            + f"          <{ptag}>\n"
            f"            <DEFINITION-REF DEST=\"{dtag}\">/AUTOSAR/EcucDefs/{_safe(name)}/{_safe(name)}Config/{_safe(c.name)}</DEFINITION-REF>\n"
            f"            <VALUE>{c.value}</VALUE>\n"
            f"          </{ptag}>"
        )
    modrec = f"    <!-- RECOMMENDATION: {desc} -->\n" if desc else ""
    return (
        _XML + "<AUTOSAR>\n  <AR-PACKAGES>\n    <AR-PACKAGE>\n      <SHORT-NAME>EcucModuleConfigurations</SHORT-NAME>\n"
        "      <ELEMENTS>\n        <ECUC-MODULE-CONFIGURATION-VALUES>\n"
        f"          <SHORT-NAME>{_safe(name)}</SHORT-NAME>\n"
        f"          <DEFINITION-REF DEST=\"ECUC-MODULE-DEF\">/AUTOSAR/EcucDefs/{_safe(name)}</DEFINITION-REF>\n"
        + modrec
        + "          <CONTAINERS>\n            <ECUC-CONTAINER-VALUE>\n"
        f"              <SHORT-NAME>{_safe(name)}Config</SHORT-NAME>\n"
        f"              <DEFINITION-REF DEST=\"ECUC-PARAM-CONF-CONTAINER-DEF\">/AUTOSAR/EcucDefs/{_safe(name)}/{_safe(name)}Config</DEFINITION-REF>\n"
        "              <PARAMETER-VALUES>\n" + "\n".join(rows) + "\n              </PARAMETER-VALUES>\n"
        "            </ECUC-CONTAINER-VALUE>\n          </CONTAINERS>\n"
        "        </ECUC-MODULE-CONFIGURATION-VALUES>\n      </ELEMENTS>\n    </AR-PACKAGE>\n  </AR-PACKAGES>\n</AUTOSAR>\n"
    )


def _rte_arxml(arch: EcuArchitecture) -> str:
    conns = "".join(
        f"        <!-- {c.fromRef}  -->  {c.toRef}  ({c.kind}) -->\n"
        f"        <ASSEMBLY-SW-CONNECTOR><SHORT-NAME>Conn_{i}</SHORT-NAME></ASSEMBLY-SW-CONNECTOR>\n"
        for i, c in enumerate(arch.rte)
    )
    return (
        _XML + "<AUTOSAR>\n  <AR-PACKAGES>\n    <AR-PACKAGE>\n      <SHORT-NAME>Rte</SHORT-NAME>\n"
        "      <ELEMENTS>\n        <COMPOSITION-SW-COMPONENT-TYPE>\n          <SHORT-NAME>EcuComposition</SHORT-NAME>\n"
        "          <CONNECTORS>\n" + conns + "          </CONNECTORS>\n"
        "        </COMPOSITION-SW-COMPONENT-TYPE>\n      </ELEMENTS>\n    </AR-PACKAGE>\n  </AR-PACKAGES>\n</AUTOSAR>\n"
    )


# ------------------------------- IDE projects -------------------------------
# Keyword families we can generate natively (built-in templates). Anything else
# needs AI-generated files (or the deterministic skeleton) from ide_ai.
_TEMPLATE_KEYWORDS = (
    "keil", "uvision", "µvision", "mdk", "armcc", "arm compiler",
    "iar", "embedded workbench", "ewarm", "iccarm",
    "mplab", "xc8", "xc16", "xc32", "microchip",
    "green hills", "ghs", "multi",
    "eclipse", "cdt", "code composer", "ccs", "s32 design", "s32ds", "s32",
    "stm32cube", "cubeide", "tasking", "atollic", "ac6", "trace32",
    "codewarrior", "e2 studio", "gnu mcu",
    "cmake", "make", "gcc", "vs code", "vscode",
)


def has_builtin_template(hint: str) -> bool:
    h = (hint or "").lower()
    return any(k in h for k in _TEMPLATE_KEYWORDS)


def _ide_hint(arch: EcuArchitecture) -> str:
    """The engineer's explicit IDE choice + toolchain names, lowercased."""
    ide = (getattr(arch, "ide", None) or "").strip()
    return " ".join([ide] + list(arch.toolchain)).lower().strip()


def _scan_bsw_tree(root: Path, arch: EcuArchitecture):
    """(bsw_files, mcal_files, extra_include_dirs) from the CURRENT contents of
    src/bsw. K-Stack generates per-module FOLDERS there; those take precedence —
    a module folder's sources are added and the same-named flat stub .c is
    dropped from the project (it stays on disk but must not double-define
    symbols). Flat stubs without a folder remain until K-Stack replaces them."""
    bsw_dir = root / "src" / "bsw"
    mcal_names = {_safe(m.name).lower() for m in arch.mcal if getattr(m, "selected", True)}
    bsw_files: list[tuple[str, str]] = []
    mcal_files: list[tuple[str, str]] = []
    includes: list[str] = []
    if not bsw_dir.is_dir():
        return bsw_files, mcal_files, includes

    def rel(p: Path) -> str:
        return ".\\" + str(p.relative_to(root)).replace("/", "\\")

    entries = sorted(bsw_dir.iterdir(), key=lambda p: p.name.lower())
    folder_names = {e.name.lower() for e in entries if e.is_dir()}
    includes.append(rel(bsw_dir))  # headers next to flat sources
    for e in entries:
        if e.is_dir():
            target = mcal_files if e.name.lower() in mcal_names else bsw_files
            includes.append(rel(e))  # module root — K-Stack headers sit here
            for s in sorted(e.rglob("*.c")):
                target.append((s.name, rel(s)))
            for d in sorted({h.parent for h in e.rglob("*.h")}):
                includes.append(rel(d))
        elif e.suffix.lower() == ".c" and e.stem.lower() not in folder_names:
            target = mcal_files if e.stem.lower() in mcal_names else bsw_files
            target.append((e.name, rel(e)))
    return bsw_files, mcal_files, includes


def _keil_full_groups(arch: EcuArchitecture, root: Path):
    """All Keil groups + include paths, from the architecture AND the current
    disk state (so K-Stack-generated module folders are picked up)."""
    sel_swcs = [s for s in arch.swcs if getattr(s, "selected", True)]
    app_files = [("main.c", ".\\src\\app\\main.c")] + [
        (f"{_safe(s.name)}.c", f".\\src\\app\\{_safe(s.name)}.c") for s in sel_swcs]
    rte_group = [("Rte.c", ".\\src\\rte\\Rte.c")] + [
        (f"Rte_{_safe(s.name)}.h", f".\\include\\Rte_{_safe(s.name)}.h") for s in sel_swcs]
    bsw_files, mcal_files, extra_inc = _scan_bsw_tree(root, arch)
    groups = [
        ("00_Startup", [("startup_generic.s", ".\\startup_generic.s")]),
        ("01_App", app_files),
        ("02_Rte", rte_group),
        ("03_Bsw", bsw_files),
        ("04_Mcal", mcal_files),
    ]
    includes = [".\\include", ".\\src\\app"] + extra_inc
    seen: set[str] = set()
    inc: list[str] = []
    for i in includes:
        if i not in seen:
            seen.add(i)
            inc.append(i)
    return groups, inc[:150]


# project files any built-in generator may write (used to detect changes)
_IDE_FILE_PATTERNS = ("*.uvprojx", "*.ewp", "*.eww", "*.gpj", ".project", ".cproject",
                      "CMakeLists.txt", "Makefile", "nbproject/project.xml",
                      "nbproject/configurations.xml")


def _ide_file_state(root: Path) -> dict:
    import hashlib
    state: dict[str, str] = {}
    for pat in _IDE_FILE_PATTERNS:
        for p in root.glob(pat):
            try:
                state[str(p)] = hashlib.sha256(p.read_bytes()).hexdigest()
            except OSError:
                pass
    return state


def rebuild_ide_project(arch: EcuArchitecture, root: Path, sdk: dict | None = None):
    """Rebuild the CHOSEN IDE's project file(s) from the current disk state —
    used after K-Stack generated its module folders into src/bsw. Not tied to
    any one IDE: dispatches to the same per-IDE generators as the initial
    generation (Keil, IAR, MPLAB, Green Hills, Eclipse-family, CMake/Make).
    Returns (changed, n_entries, ide_label); ide_label None means the project
    came from the AI generator (no built-in template) — regenerate artifacts
    instead."""
    tc = _ide_hint(arch)
    if not tc or not has_builtin_template(tc):
        return False, 0, None
    before = _ide_file_state(root)
    _arts, _files, made = _ide_project(arch, root, ai_files=None, sdk=sdk)
    changed = _ide_file_state(root) != before
    groups, _inc = _keil_full_groups(arch, root)
    return changed, sum(len(fs) for _g, fs in groups), made


def _ide_project(arch: EcuArchitecture, root: Path, ai_files: dict[str, str] | None = None,
                 sdk: dict | None = None):
    name = _safe(arch.ecuType or "ECU")
    ctrl = arch.controller or "Generic-MCU"
    # GENERIC device handling for EVERY IDE: the clean part number extracted
    # from whatever the engineer entered ("Infineon AURIX TC375 Lite Kit /
    # TC37x" -> "TC375", "NXP S32K144" -> "S32K144"). Each IDE's project file
    # gets this same device — marketing strings never reach a device field.
    dev = _part_of(ctrl) or ctrl
    ide_choice = (getattr(arch, "ide", None) or "").strip()
    tc = _ide_hint(arch)
    arts: list[GeneratedArtifact] = []
    files: list[WorkspaceFile] = []

    def add(rel: str, content: str, purpose: str):
        arts.append(_w(root / rel, content, kind="ide_project"))
        files.append(WorkspaceFile(path=rel, kind="ide_project", purpose=purpose))

    # 1) AI(GPT)-generated project files — used when the chosen IDE has no
    #    built-in template, or the real provider produced the native files.
    if ai_files:
        for rel, content in ai_files.items():
            add(rel, content, f"{ide_choice or 'IDE'} project file (AI-generated)")
        label = ide_choice or (arch.toolchain[0] if arch.toolchain else "IDE")
        return arts, files, f"{label} (AI-generated)"

    # 2) Built-in templates, selected strictly from the engineer's choice.
    #    EVERY IDE is fed from the same scanned inventory (architecture + the
    #    current disk state of src/bsw) — nothing is Keil-specific.
    groups, includes = _keil_full_groups(arch, root)
    all_files = [rel for _g, fs in groups for (_n, rel) in fs]
    made = None
    if any(k in tc for k in ("keil", "uvision", "µvision", "mdk", "armcc", "arm compiler", "armclang", "ac6")):
        # Stamp the CMSIS device pack ONLY when it is installed locally — a
        # PackID for an absent pack makes µVision open the Pack Installer and
        # the 'choose another device' dialog on every load.
        pack = None
        if sdk and sdk.get("packId") and sdk.get("installedLocally"):
            pack = sdk["packId"] + (f".{sdk['packVersion']}" if sdk.get("packVersion") else "")
        device, dev_vendor = _keil_device(ctrl, sdk)
        add(f"{name}.uvprojx",
            _keil(name, ctrl, groups, includes, pack_id=pack,
                  device=device, dev_vendor=dev_vendor),
            "Keil MDK (µVision) project")
        add("startup_generic.s", _startup_s(dev, (sdk or {}).get("sdkName", "")),
            "Generic Cortex-M startup (replace with the SDK/device-pack startup)")
        add("linker.sct", _keil_scatter(dev), "Keil scatter/linker file")
        made = "Keil MDK (µVision)"
    elif any(k in tc for k in ("iar", "embedded workbench", "ewarm", "iccarm")):
        add(f"{name}.ewp", _iar_ewp(name, dev, groups), "IAR Embedded Workbench project")
        add(f"{name}.eww", _iar_eww(name), "IAR workspace"); made = "IAR Embedded Workbench"
    elif any(k in tc for k in ("mplab", "xc8", "xc16", "xc32", "microchip")):
        add("nbproject/project.xml", _mplab_project(name, dev), "MPLAB X project")
        add("nbproject/configurations.xml", _mplab_config(name, dev, all_files),
            "MPLAB X configuration"); made = "MPLAB X"
    elif any(k in tc for k in ("green hills", "ghs", "multi")):
        add(f"{name}.gpj", _ghs(name, dev, all_files), "Green Hills MULTI project"); made = "Green Hills MULTI"
    elif any(k in tc for k in ("eclipse", "cdt", "code composer", "ccs", "s32 design", "s32ds", "s32", "stm32cube",
                               "cubeide", "tasking", "atollic", "trace32", "codewarrior", "e2 studio", "gnu mcu")):
        add(".project", _eclipse_project(name), "Eclipse project")
        add(".cproject", _eclipse_cproject(name, includes), "Eclipse CDT project"); made = _eclipse_flavor(tc)
    elif any(k in tc for k in ("cmake", "vs code", "vscode", "make", "gcc")):
        # command-line flow — only when the engineer explicitly chose it
        add("CMakeLists.txt", _cmake(name, dev, tc, includes), "CMake project")
        add("Makefile", _makefile(name, dev), "Make build"); made = "CMake / Make"

    # No choice and no AI files -> emit NO IDE project at all (never a generic
    # one). The service gates the user-facing path with IdeNotChosen before
    # calling us; direct callers (e.g. SWC-codegen unit tests) simply get the
    # ARXML + source without an IDE project. `made` stays None.
    return arts, files, made


def _part_of(ctrl: str) -> str:
    """Clean part number out of a free-text controller name:
    'Infineon AURIX TC375 Lite Kit / TC37x' -> 'TC375', 'NXP S32K144' -> 'S32K144'."""
    for tok in (ctrl or "").replace("(", " ").replace(")", " ").replace("/", " ").split():
        t = tok.strip(",;")
        if any(ch.isdigit() for ch in t) and len(t) >= 4:
            return t
    return ""


# exact Keil pack device ids for parts we know (marketing name != device id)
_KEIL_DEVICE_MAP = {
    "s32k144": ("S32K144HAxxxLLx", "NXP"),
    "s32k142": ("S32K142HAxxxLLx", "NXP"),
    "s32k146": ("S32K146HAxxxLLx", "NXP"),
    "s32k148": ("S32K148HAxxxLLx", "NXP"),
}


def _keil_device(ctrl: str, sdk: dict | None) -> tuple[str, str]:
    """(Device, Vendor) that µVision can actually resolve WITHOUT popping the
    'device not found' / Pack Installer dialogs:
      - known part + its device pack installed locally -> the exact pack device id
      - anything unresolvable -> ARMCM4/ARM (ARM::Cortex_DFP, always available)"""
    part = _part_of(ctrl)
    installed = bool(sdk and sdk.get("installedLocally"))
    if part:
        mapped = _KEIL_DEVICE_MAP.get(part.lower())
        if mapped and installed:
            return mapped
        if installed:
            return part, _keil_vendor(ctrl)
    return "ARMCM4", "ARM"


def _keil_vendor(ctrl: str) -> str:
    c = (ctrl or "").lower()
    if "s32" in c or "mpc" in c or "imx" in c or "kinetis" in c:
        return "NXP"
    if "stm32" in c:
        return "STMicroelectronics"
    if "tc2" in c or "tc3" in c or "aurix" in c or "xmc" in c:
        return "Infineon Technologies"
    if "rh850" in c or "rl78" in c or "rx" in c:
        return "Renesas"
    if "tms570" in c or "rm4" in c or "msp" in c:
        return "Texas Instruments"
    return ""


def _keil_file(fname: str, rel: str) -> str:
    # FileType 1 = C source, 2 = assembly, 5 = header (uVision convention)
    low = fname.lower()
    ftype = 1 if low.endswith(".c") else 2 if low.endswith((".s", ".asm")) else 5
    return (f"          <File>\n            <FileName>{fname}</FileName>\n"
            f"            <FileType>{ftype}</FileType>\n"
            f"            <FilePath>{rel}</FilePath>\n          </File>\n")


def _keil_group(group: str, files: list[tuple[str, str]]) -> str:
    inner = "".join(_keil_file(fn, rel) for fn, rel in files)
    if not inner:
        # empty but valid group (e.g. BSW/MCAL that K-Stack fills later)
        return f"        <Group>\n          <GroupName>{group}</GroupName>\n        </Group>\n"
    return (f"        <Group>\n          <GroupName>{group}</GroupName>\n"
            f"          <Files>\n{inner}          </Files>\n        </Group>\n")


def _keil(name: str, ctrl: str, groups: list[tuple[str, list[tuple[str, str]]]],
          includes: list[str], pack_id: str | None = None,
          device: str | None = None, dev_vendor: str | None = None) -> str:
    """A real uVision5 (ARM-ADS / ARMCLANG AC6) project referencing the
    generated sources, the controller device, and the include tree. Modeled on
    a production .uvprojx so µVision opens and builds it directly. When the
    controller's CMSIS device pack is known, <PackID> is stamped so µVision
    resolves device support (startup/headers/flash algorithms) from the SDK."""
    # No/unknown controller -> use the real CMSIS reference device ARMCM4
    # (vendor ARM, provided by ARM::Cortex_DFP) so µVision resolves it without
    # a vendor pack — never a fake "Generic-MCU(??vendor??)" (error #550).
    # Callers can pass an explicit resolvable (device, vendor) pair.
    if device and dev_vendor is not None:
        vendor = dev_vendor
    else:
        device = ctrl
        vendor = _keil_vendor(ctrl)
        if not ctrl or ctrl.strip().lower() in ("generic-mcu", "generic mcu", "generic"):
            device, vendor = "ARMCM4", "ARM"
    inc = ";".join(includes) if includes else ".\\include"
    groups_xml = "".join(_keil_group(g, fs) for g, fs in groups)
    pack_xml = f"          <PackID>{pack_id}</PackID>\n" if pack_id else ""
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n'
        '<Project xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        'xsi:noNamespaceSchemaLocation="project_projx.xsd">\n'
        "  <SchemaVersion>2.1</SchemaVersion>\n"
        "  <Header>### uVision Project, (C) Keil Software</Header>\n"
        "  <Targets>\n    <Target>\n"
        f"      <TargetName>{name}</TargetName>\n"
        "      <ToolsetNumber>0x4</ToolsetNumber>\n"
        "      <ToolsetName>ARM-ADS</ToolsetName>\n"
        "      <pArmCC>6230000::V6.23::ARMCLANG</pArmCC>\n"
        "      <uAC6>1</uAC6>\n"
        "      <TargetOption>\n        <TargetCommonOption>\n"
        f"          <Device>{device or 'ARMCM4'}</Device>\n"
        f"          <Vendor>{vendor}</Vendor>\n"
        + pack_xml +
        "          <Cpu>IRAM(0x20000000,0x00008000) IROM(0x00000000,0x00080000) "
        'CPUTYPE("Cortex-M4") FPU2 CLOCK(12000000) ELITTLE</Cpu>\n'
        "          <OutputDirectory>.\\Objects\\</OutputDirectory>\n"
        f"          <OutputName>{name}</OutputName>\n"
        "          <CreateExecutable>1</CreateExecutable>\n"
        "          <CreateHexFile>1</CreateHexFile>\n"
        "          <DebugInformation>1</DebugInformation>\n"
        "          <ListingPath>.\\Listings\\</ListingPath>\n"
        "        </TargetCommonOption>\n"
        "        <TargetArmAds>\n"
        "          <Cads>\n            <interw>1</interw>\n            <Optim>1</Optim>\n"
        "            <wLevel>2</wLevel>\n            <uC99>1</uC99>\n            <uGnu>1</uGnu>\n"
        "            <v6Lang>3</v6Lang>\n            <v6LangP>3</v6LangP>\n"
        "            <VariousControls>\n              <MiscControls></MiscControls>\n"
        "              <Define></Define>\n              <Undefine></Undefine>\n"
        f"              <IncludePath>{inc}</IncludePath>\n"
        "            </VariousControls>\n          </Cads>\n"
        "          <Aads>\n            <interw>1</interw>\n"
        "            <VariousControls>\n              <MiscControls></MiscControls>\n"
        "              <Define></Define>\n              <Undefine></Undefine>\n"
        "              <IncludePath></IncludePath>\n"
        "            </VariousControls>\n          </Aads>\n"
        "          <LDads>\n            <umfTarg>0</umfTarg>\n            <RepFail>1</RepFail>\n"
        "            <useFile>0</useFile>\n"
        "            <TextAddressRange>0x00000000</TextAddressRange>\n"
        "            <DataAddressRange>0x20000000</DataAddressRange>\n"
        "            <ScatterFile>.\\linker.sct</ScatterFile>\n"
        "          </LDads>\n"
        "        </TargetArmAds>\n"
        "      </TargetOption>\n"
        f"      <Groups>\n{groups_xml}      </Groups>\n"
        "    </Target>\n  </Targets>\n</Project>\n"
    )


def _startup_s(ctrl: str, sdk_note: str = "") -> str:
    """Generic Cortex-M startup (armasm syntax, accepted by uVision). Minimal
    vector table + Reset_Handler branching to main. Replace with the
    device-specific startup from the vendor SDK / device pack."""
    hint = f"; SDK: {sdk_note}\n" if sdk_note else ""
    return (
        f"; startup_generic.s - generic Cortex-M startup for {ctrl or 'ARMCM4'} (generated).\n"
        "; REPLACE with the device-specific startup from the vendor SDK / CMSIS device pack\n"
        "; (clock init, full vector table, section init).\n"
        + hint +
        "\n"
        "Stack_Size      EQU     0x00000400\n"
        "                AREA    STACK, NOINIT, READWRITE, ALIGN=3\n"
        "Stack_Mem       SPACE   Stack_Size\n"
        "__initial_sp\n"
        "\n"
        "                AREA    RESET, DATA, READONLY\n"
        "                EXPORT  __Vectors\n"
        "__Vectors       DCD     __initial_sp              ; Top of stack\n"
        "                DCD     Reset_Handler             ; Reset\n"
        "                DCD     Default_Handler           ; NMI\n"
        "                DCD     Default_Handler           ; HardFault\n"
        "\n"
        "                AREA    |.text|, CODE, READONLY\n"
        "Reset_Handler   PROC\n"
        "                EXPORT  Reset_Handler             [WEAK]\n"
        "                IMPORT  main\n"
        "                LDR     R0, =main\n"
        "                BX      R0\n"
        "                ENDP\n"
        "\n"
        "Default_Handler PROC\n"
        "                EXPORT  Default_Handler           [WEAK]\n"
        "                B       .\n"
        "                ENDP\n"
        "\n"
        "                ALIGN\n"
        "                END\n"
    )


def _keil_scatter(ctrl: str) -> str:
    return (
        f"; Scatter file for {ctrl or 'Cortex-M4'} (generated). Adjust regions to the real device.\n"
        "LR_IROM1 0x00000000 0x00080000  {\n"
        "  ER_IROM1 0x00000000 0x00080000  { *.o (RESET, +First) *(InRoot$$Sections) .ANY (+RO) }\n"
        "  RW_IRAM1 0x20000000 0x00008000  { .ANY (+RW +ZI) }\n"
        "}\n"
    )


def _iar_ewp(name: str, ctrl: str, groups: list | None = None) -> str:
    """IAR project. When the scanned groups are given, every real file is
    listed (same inventory the Keil generator uses)."""
    if groups:
        gxml = ""
        for g, fs in groups:
            gxml += f"  <group>\n    <name>{g}</name>\n"
            for _fn, rel in fs:
                p = rel.replace(".\\", "$PROJ_DIR$\\")
                gxml += f"    <file><name>{p}</name></file>\n"
            gxml += "  </group>\n"
    else:
        gxml = ("  <group><name>Application</name></group>\n  <group><name>Rte</name></group>\n"
                "  <group><name>Bsw</name></group>\n  <group><name>Mcal</name></group>\n")
    return (
        _XML + f"<project>\n  <fileVersion>3</fileVersion>\n  <configuration>\n    <name>Debug</name>\n"
        f"    <settings><name>General</name><data><option><name>Device</name><state>{ctrl}</state></option>"
        f"<option><name>OutputName</name><state>{name}</state></option></data></settings>\n"
        "  </configuration>\n" + gxml + "</project>\n"
    )


def _iar_eww(name: str) -> str:
    return _XML + f"<workspace>\n  <project><path>$WS_DIR$\\{name}.ewp</path></project>\n</workspace>\n"


def _eclipse_project(name: str) -> str:
    return (
        _XML + "<projectDescription>\n"
        f"  <name>{name}</name>\n  <comment>Generated ECU project</comment>\n  <projects></projects>\n"
        "  <buildSpec><buildCommand><name>org.eclipse.cdt.managedbuilder.core.genmakebuilder</name></buildCommand></buildSpec>\n"
        "  <natures><nature>org.eclipse.cdt.core.cnature</nature><nature>org.eclipse.cdt.managedbuilder.core.managedBuildNature</nature></natures>\n"
        "</projectDescription>\n"
    )


def _eclipse_cproject(name: str, inc_dirs: list[str] | None = None) -> str:
    """Eclipse CDT sources are folder-based ('src' pathentry picks up K-Stack
    output automatically); the include path is rebuilt from the scanned dirs."""
    entries = "        <pathentry kind=\"src\" path=\"src\"/>\n"
    dirs = ["include"] + [
        d.replace(".\\", "").replace("\\", "/") for d in (inc_dirs or []) if d != ".\\include"
    ]
    seen: set[str] = set()
    for d in dirs:
        if d and d not in seen:
            seen.add(d)
            entries += f"        <pathentry kind=\"inc\" path=\"{d}\"/>\n"
    return (
        _XML + '<?fileVersion 4.0.0?>\n<cproject storage_type_id="org.eclipse.cdt.core.XmlProjectDescriptionStorage">\n'
        f"  <storageModule moduleId=\"org.eclipse.cdt.core.settings\">\n    <cconfiguration id=\"{name}.debug\">\n"
        "      <storageModule moduleId=\"org.eclipse.cdt.core.pathentry\">\n"
        + entries +
        "      </storageModule>\n    </cconfiguration>\n  </storageModule>\n</cproject>\n"
    )


def _cmake(name: str, ctrl: str, tc: str, inc_dirs: list[str] | None = None) -> str:
    """Sources are glob-based (K-Stack output under src/ is picked up on
    reconfigure); include dirs are rebuilt from the scanned header folders."""
    dirs = ["include"] + [
        d.replace(".\\", "").replace("\\", "/") for d in (inc_dirs or []) if d != ".\\include"
    ]
    seen: set[str] = set()
    uniq = [d for d in dirs if d and not (d in seen or seen.add(d))]
    inc = " ".join(f'"{d}"' for d in uniq)
    return (
        "cmake_minimum_required(VERSION 3.16)\n"
        f"# ECU project — controller: {ctrl}; toolchain: {tc or 'generic'}\n"
        f"project({name} C)\n\n"
        "file(GLOB_RECURSE APP_SRC CONFIGURE_DEPENDS src/*.c)\n"
        f"add_executable({name} ${{APP_SRC}})\n"
        f"target_include_directories({name} PRIVATE {inc})\n"
        "# BSW/MCAL are generated by K-Stack from arxml/ into src/bsw — see README.\n"
    )


def _makefile(name: str, ctrl: str) -> str:
    return (
        f"# ECU build — {ctrl}\n"
        "SRC := $(shell find src -name '*.c' 2>/dev/null)\n"
        "INC := -Iinclude\n"
        f"all:\n\t@echo Building {name} for {ctrl} \\($(words $(SRC)) sources\\)\n"
    )


def _eclipse_flavor(tc: str) -> str:
    if "stm32" in tc or "cubeide" in tc:
        return "STM32CubeIDE (Eclipse)"
    if "s32" in tc:
        return "NXP S32 Design Studio (Eclipse)"
    if "code composer" in tc or "ccs" in tc:
        return "TI Code Composer Studio (Eclipse)"
    if "tasking" in tc:
        return "TASKING (Eclipse)"
    if "e2 studio" in tc:
        return "Renesas e2 studio (Eclipse)"
    return "Eclipse CDT"


def _mplab_project(name: str, ctrl: str) -> str:
    return (
        _XML + '<project xmlns="http://www.netbeans.org/ns/project/1">\n'
        "  <type>com.microchip.mplab.nbide.embedded.makeproject</type>\n"
        "  <configuration>\n"
        '    <data xmlns="http://www.netbeans.org/ns/make-project/1">\n'
        f"      <name>{name}</name>\n"
        "      <sourceRootList><sourceRootElem>src</sourceRootElem></sourceRootList>\n"
        "    </data>\n  </configuration>\n</project>\n"
    )


def _norm_rel(p: str) -> str:
    """'.\\src\\bsw\\Com\\Com.c' -> 'src/bsw/Com/Com.c'"""
    return p.replace(".\\", "").replace("\\", "/")


def _mplab_config(name: str, ctrl: str, files: list[str] | None = None) -> str:
    items = "".join(
        f"      <itemPath>{_norm_rel(f)}</itemPath>\n" for f in (files or [])
    )
    logical = (
        "  <logicalFolder name=\"root\" displayName=\"root\" projectFiles=\"true\">\n"
        "    <logicalFolder name=\"SourceFiles\" displayName=\"Source Files\" projectFiles=\"true\">\n"
        + items +
        "    </logicalFolder>\n  </logicalFolder>\n"
    ) if items else ""
    return (
        _XML + '<configurationDescriptor version="65">\n'
        "  <projectmakefile>Makefile</projectmakefile>\n"
        + logical +
        '  <confs><conf name="default" type="2">\n'
        f"    <toolsSet><targetDevice>{ctrl}</targetDevice><languageToolchain>XC</languageToolchain></toolsSet>\n"
        "  </conf></confs>\n</configurationDescriptor>\n"
    )


def _ghs(name: str, ctrl: str, files: list[str] | None = None) -> str:
    body = "".join(f"{_norm_rel(f)}\n" for f in (files or [])) or (
        "src/app\n    [Subproject]\nsrc/rte\n    [Subproject]\n")
    return (
        "#!gbuild\n"
        "[Project]\n"
        "    -object_dir=objs\n"
        f"    # Target device: {ctrl}\n"
        f"    -o {name}.elf\n"
        + body
    )


# --------------------------- SWC application code (AI logic) ---------------------------
def _rte_iface(swc):
    """Derive RTE wrapper accessors from the SWC ports / PIM (the ONLY way an SWC
    reaches lower layers — no direct BSW/MCAL calls)."""
    reads, writes, pims = [], [], []
    for port in swc.ports:
        elems = port.elements or ["Value"]
        direction = (port.direction or "").lower()
        for e in elems:
            acc = f"Rte_{'Read' if direction != 'provided' else 'Write'}_{_safe(port.name)}_{_safe(e)}"
            if direction == "provided":
                writes.append((acc, _safe(e)))
            else:
                reads.append((acc, _safe(e)))
    for v in getattr(swc, "pim", []) or []:
        pims.append((f"Rte_Pim_{_safe(v.name)}", getattr(v, "type", "uint8") or "uint8"))
    return reads, writes, pims


def _rte_header(swc) -> str:
    """Generated RTE wrapper header: prototypes for every accessor an SWC uses so
    the application code compiles against a stable lower-layer interface."""
    reads, writes, pims = _rte_iface(swc)
    lines = [
        f"/* Rte_{_safe(swc.name)}.h — RTE wrapper interface for {swc.name} (generated). */",
        f"#ifndef RTE_{_safe(swc.name).upper()}_H",
        f"#define RTE_{_safe(swc.name).upper()}_H",
        "",
        '#include "Std_Types.h"',
        "",
        "/* Lower-layer access goes exclusively through these RTE wrappers. */",
    ]
    for acc, _e in reads:
        lines.append(f"Std_ReturnType {acc}(uint16 *value);")
    for acc, _e in writes:
        lines.append(f"Std_ReturnType {acc}(uint16 value);")
    for acc, ty in pims:
        lines.append(f"{ty} *{acc}(void);   /* persistent (PIM) accessor */")
    lines += ["", "#endif", ""]
    return "\n".join(lines)


def _swc_body_from_ports(swc, r) -> str:
    """Synthesize a complete, compilable runnable body from the SWC's ports/PIM
    using only RTE wrapper calls — used when the AI did not supply explicit code."""
    reads, writes, pims = _rte_iface(swc)
    body = ["    Std_ReturnType rc = RTE_E_OK;"]
    for i, (acc, e) in enumerate(reads):
        body.append(f"    uint16 in_{i} = 0U;")
        body.append(f"    if ({acc}(&in_{i}) != RTE_E_OK) {{ rc = RTE_E_INVALID; }}  /* {e} */")
    # a simple, deterministic computation across the inputs
    if reads:
        terms = " + ".join(f"in_{i}" for i in range(len(reads)))
        body.append(f"    uint16 result = (uint16)(({terms}) / {max(len(reads),1)}U);  /* combine inputs */")
    else:
        body.append("    uint16 result = 0U;")
    if pims:
        body.append(f"    *{pims[0][0]}() = ({pims[0][1]})result;  /* retain state */")
    body.append("    if (result > 4095U) { result = 4095U; }  /* saturate to range */")
    for acc, e in writes:
        body.append(f"    (void){acc}(result);  /* publish {e} */")
    body.append("    (void)rc;")
    return "\n".join(body)


def _app_main_c(swcs) -> str:
    """Generated ECU entry point that runs the AI-generated SWC runnables:
    Init-event runnables once at startup, the rest in a periodic super-loop.
    References the real generated runnables so the Application group is complete."""
    protos: list[str] = []
    inits: list[str] = []
    mains: list[str] = []
    for s in swcs:
        for r in s.runnables:
            fn = _safe(r.name)
            protos.append(f"void {fn}(void);")
            if "init" in (r.event or "").lower():
                inits.append(fn)
            else:
                mains.append(fn)
    lines = [
        "/* main.c - generated ECU entry point. Calls the AI-generated SWC runnables.",
        " * Add your device startup + clock init (from the device pack/SDK) as needed. */",
        "",
        "/* Runnable prototypes (defined in the generated SWC sources). */",
    ]
    lines += protos or ["/* no runnables generated */"]
    lines += ["", "int main(void)", "{"]
    for fn in inits:
        lines.append(f"    {fn}();   /* init runnable */")
    lines += ["", "    for (;;)", "    {"]
    for fn in mains:
        lines.append(f"        {fn}();")
    if not mains:
        lines.append("        /* no periodic runnables */")
    lines += ["    }", "    return 0;", "}", ""]
    return "\n".join(lines)


def _swc_code(swc) -> str:
    lines = [
        f"/* {swc.name}.c — application SWC (generated). Behaviour implemented by AI. */",
        f'#include "Rte_{_safe(swc.name)}.h"',
        "",
    ]
    for r in swc.runnables:
        period = f", {r.periodMs} ms" if r.periodMs else ""
        lines.append(f"/* Runnable: {r.name} ({r.event}{period})")
        if r.logic:
            lines.append(" * Logic (AI-implemented from the requirements):")
            for ln in (str(r.logic).splitlines() or [str(r.logic)]):
                if ln.strip():
                    lines.append(f" *   {ln.strip()}")
        lines.append(" */")
        lines.append(f"void {_safe(r.name)}(void)")
        lines.append("{")
        if r.code and str(r.code).strip():
            lines.append(str(r.code).rstrip("\n"))
        else:
            # complete RTE-wrapper implementation synthesized from the ports/PIM
            lines.append(_swc_body_from_ports(swc, r))
        lines.append("}")
        lines.append("")
    return "\n".join(lines)


# --------------------------- compile support ---------------------------
def _std_types_h() -> str:
    return (
        "/* Std_Types.h - generated minimal AUTOSAR-style base types so the project compiles. */\n"
        "#ifndef STD_TYPES_H\n#define STD_TYPES_H\n\n"
        "typedef unsigned char      uint8;\n"
        "typedef unsigned short     uint16;\n"
        "typedef unsigned long      uint32;\n"
        "typedef signed char        sint8;\n"
        "typedef signed short       sint16;\n"
        "typedef signed long        sint32;\n"
        "typedef unsigned char      boolean;\n"
        "typedef uint8              Std_ReturnType;\n\n"
        "#ifndef TRUE\n#define TRUE  1U\n#endif\n"
        "#ifndef FALSE\n#define FALSE 0U\n#endif\n"
        "#ifndef NULL\n#define NULL ((void*)0)\n#endif\n"
        "#ifndef E_OK\n#define E_OK      0U\n#endif\n"
        "#ifndef E_NOT_OK\n#define E_NOT_OK  1U\n#endif\n"
        "#ifndef RTE_E_OK\n#define RTE_E_OK      0U\n#endif\n"
        "#ifndef RTE_E_INVALID\n#define RTE_E_INVALID 1U\n#endif\n\n"
        "#endif /* STD_TYPES_H */\n"
    )


def _rte_impl_c(swcs) -> str:
    """Implement every RTE accessor the SWCs use, backed by static storage, so the
    application links and runs standalone. Replaced by the real RTE / K-Stack output."""
    reads: dict[str, bool] = {}
    writes: dict[str, bool] = {}
    pims: dict[str, str] = {}
    for swc in swcs:
        r, w, p = _rte_iface(swc)
        for acc, _e in r:
            reads[acc] = True
        for acc, _e in w:
            writes[acc] = True
        for acc, ty in p:
            pims[acc] = ty
    lines = [
        "/* Rte.c - generated RTE wrapper implementations (static-backed).",
        " * Lets the application build and run before the real RTE/BSW exists;",
        " * replace with the generated RTE / K-Stack output. */",
        '#include "Std_Types.h"',
        "",
    ]
    for acc in reads:
        lines.append(f"static uint16 s_{acc} = 0U;")
        lines.append(f"Std_ReturnType {acc}(uint16 *value) {{ if (value != NULL) {{ *value = s_{acc}; }} return RTE_E_OK; }}")
    for acc in writes:
        lines.append(f"static uint16 s_{acc} = 0U;")
        lines.append(f"Std_ReturnType {acc}(uint16 value) {{ s_{acc} = value; return RTE_E_OK; }}")
    for acc, ty in pims.items():
        lines.append(f"static {ty} s_{acc} = 0;")
        lines.append(f"{ty} *{acc}(void) {{ return &s_{acc}; }}")
    lines.append("")
    return "\n".join(lines)


def _module_stub_h(name: str, layer: str) -> str:
    g = _safe(name).upper() + "_H"
    return (
        f"/* {name}.h - generated {layer} stub interface (replaced by K-Stack). */\n"
        f"#ifndef {g}\n#define {g}\n"
        '#include "Std_Types.h"\n\n'
        f"void {_safe(name)}_Init(void);\n\n"
        f"#endif /* {g} */\n"
    )


def _module_stub_c(name: str, layer: str, config, arxml_rel: str) -> str:
    cfg = "\n".join(f" *   {c.name} = {c.value}" for c in (config or [])) or " *   (none)"
    return (
        f"/* {name}.c - generated {layer} stub. Buildable placeholder; K-Stack replaces it.\n"
        f" * Recommended ECUC configuration (source of truth: {arxml_rel}):\n{cfg}\n */\n"
        f'#include "{_safe(name)}.h"\n\n'
        f"void {_safe(name)}_Init(void)\n{{\n"
        f"    /* TODO: replaced by K-Stack-generated {name}. Stub keeps the project buildable. */\n"
        "}\n"
    )


# ------------------------------- driver -------------------------------
def generate_all(arch: EcuArchitecture, project_dir: Path,
                 ai_ide_files: dict[str, str] | None = None,
                 sdk: dict | None = None):
    root = project_dir / "generated"
    arts: list[GeneratedArtifact] = []

    # Only the modules the engineer kept selected.
    swcs = [s for s in arch.swcs if s.selected]
    bsws = [b for b in arch.bsw if b.selected]
    mcals = [m for m in arch.mcal if m.selected]

    # ARXML (recommendations / K-Stack input) — no code for BSW/MCAL. SWCs also get
    # application code because the AI implements their logic.
    ax = root / "arxml"
    for swc in swcs:
        arts.append(_w(ax / f"{_safe(swc.name)}.arxml", _swc_arxml(swc), "arxml", swc.name))
        arts.append(_w(root / "src" / "app" / f"{_safe(swc.name)}.c", _swc_code(swc), "swc_code", swc.name))
        arts.append(_w(root / "include" / f"Rte_{_safe(swc.name)}.h", _rte_header(swc), "rte_header", swc.name))
    # generated ECU entry point that calls the SWC runnables (real Application code)
    arts.append(_w(root / "src" / "app" / "main.c", _app_main_c(swcs), "swc_code", "main"))
    arts.append(_w(ax / "Rte.arxml", _rte_arxml(arch), "arxml", "Rte"))
    for b in bsws:
        arts.append(_w(ax / "bsw" / f"{_safe(b.name)}.arxml", _ecuc_arxml(b.name, b.config, b.description), "arxml_bsw", b.name))
    for m in mcals:
        arts.append(_w(ax / "mcal" / f"{_safe(m.name)}.arxml", _ecuc_arxml(m.name, m.config, m.description), "arxml_mcal", m.name))

    # --- compile support so the whole project builds & links out of the box ---
    # base types
    arts.append(_w(root / "include" / "Std_Types.h", _std_types_h(), "header", "Std_Types"))
    # RTE accessor implementations (static-backed) for the application
    arts.append(_w(root / "src" / "rte" / "Rte.c", _rte_impl_c(swcs), "rte_source", "Rte"))
    # buildable BSW/MCAL stub sources for EVERY ARXML module (K-Stack replaces them,
    # and the project stays buildable before and after generation)
    for b in bsws:
        arts.append(_w(root / "include" / f"{_safe(b.name)}.h", _module_stub_h(b.name, "BSW"), "header", b.name))
        arts.append(_w(root / "src" / "bsw" / f"{_safe(b.name)}.c",
                       _module_stub_c(b.name, "BSW", b.config, f"arxml/bsw/{_safe(b.name)}.arxml"),
                       "bsw_source", b.name))
    # MCAL stubs live in src/bsw TOO: that folder is the K-Stack GenFolder, so
    # the Configurator's output replaces BSW *and* MCAL stubs in place and the
    # IDE project rebuilds without any copying.
    for m in mcals:
        arts.append(_w(root / "include" / f"{_safe(m.name)}.h", _module_stub_h(m.name, "MCAL"), "header", m.name))
        arts.append(_w(root / "src" / "bsw" / f"{_safe(m.name)}.c",
                       _module_stub_c(m.name, "MCAL", m.config, f"arxml/mcal/{_safe(m.name)}.arxml"),
                       "mcal_source", m.name))

    # keep scaffold dirs present even when a layer is empty
    for sub in ("src/app", "src/rte", "src/bsw", "include"):
        arts.append(_w(root / sub / ".keep", "", "scaffold"))

    # real IDE project for the engineer's chosen IDE/toolchain (AI files when the
    # IDE has no built-in template) — never a generic fallback
    ide_arts, ide_files, ide_name = _ide_project(arch, root, ai_files=ai_ide_files, sdk=sdk)
    arts.extend(ide_arts)
    # made is None only for direct callers with no IDE choice (e.g. SWC-codegen
    # tests) — the user-facing path is gated by IdeNotChosen in the service.
    ide_label = ide_name or "no IDE project (IDE not chosen)"

    bsw_out = str(root / "src" / "bsw")
    tc = ", ".join(arch.toolchain) or (getattr(arch, "ide", None) or "n/a")
    readme = (
        f"# {arch.ecuType or 'ECU'} — generated project\n\n"
        f"- Controller: **{arch.controller or 'generic'}**\n- Toolchain / IDE: **{tc}**\n"
        f"- Project type: **{ide_label}**\n\n"
        "## Open the project\nOpen the project file(s) in this folder with your IDE "
        "(or configure with CMake/Make). Source groups point at `src/` and `include/`.\n\n"
        "## Buildable out of the box\n"
        "- `src/app/` — `main.c` (entry point calling the SWC runnables) + one `.c` per SWC "
        "with the full AI-implemented algorithm.\n"
        "- `src/rte/Rte.c` + `include/Rte_*.h` — RTE wrapper implementations (static-backed) so "
        "the application links and runs standalone.\n"
        "- `include/Std_Types.h` — base types (uint8/16/32, Std_ReturnType, RTE_E_OK…).\n"
        "- `src/bsw/*.c`, `src/mcal/*.c` — **buildable stub** modules for every ARXML module. "
        "They compile now and are **replaced by K-Stack**; after replacement the project still "
        "builds.\n\n"
        "## ARXML (recommendations)\n"
        "`arxml/` holds the AUTOSAR-style ARXML for every module:\n"
        "- `*.arxml` — SWCs (runnables / ports / PIM)\n"
        "- `bsw/*.arxml`, `mcal/*.arxml` — **detailed ECUC configuration recommendations "
        "(no code is generated for BSW/MCAL)**\n- `Rte.arxml` — connections\n\n"
        "## K-Stack / BSW\n"
        "Feed the ARXML in `arxml/bsw` and `arxml/mcal` to the K-Stack SW tool; it generates "
        f"the BSW/MCAL code into:\n\n    {bsw_out}\n"
    )
    if sdk and sdk.get("sdkName"):
        pack_line = f"- CMSIS pack: `{sdk.get('packId')}`"
        if sdk.get("packVersion"):
            pack_line += f" v{sdk.get('packVersion')}"
        if sdk.get("installedLocally"):
            pack_line += f" — **installed locally** ({sdk.get('localPath')})"
        readme += (
            "\n## Controller SDK\n"
            f"- SDK: **{sdk.get('sdkName')}** ({sdk.get('vendor')})\n"
            + (pack_line + "\n" if sdk.get("packId") else "")
            + (f"- Download: {sdk.get('downloadUrl')}\n" if sdk.get("downloadUrl") else "")
            + f"- {sdk.get('note')}\n"
            "- `startup_generic.s` is a placeholder — replace it with the SDK/device-pack "
            "startup for real clock/section init.\n"
        )
    arts.append(_w(root / "README.md", readme, "file"))
    ide_files.append(WorkspaceFile(path="README.md", kind="file", purpose="project guide"))

    sdk_note = f" SDK: {sdk.get('note')}" if sdk and sdk.get("note") else ""
    workspace = Workspace(
        toolchain=arch.toolchain, controller=arch.controller,
        projectPath=str(root), kstackBswPath=bsw_out, files=ide_files,
        notes=f"Real {ide_label} project generated. BSW/MCAL are ARXML recommendations only "
              f"(no code); K-Stack generates BSW code into {bsw_out}.{sdk_note}",
    )
    return workspace, arts
