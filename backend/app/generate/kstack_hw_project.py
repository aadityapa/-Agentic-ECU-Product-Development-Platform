"""K-Stack Configurator project built from the hardware wizard.

Writes, into the project's own K-Stack folder:
  <Name>.kpa            the Configurator project (same JSON schema the
                        Configurator saves): device, input files, module refs
  Input/*.dbc           the DBC files the engineer supplied
  Config/Port.xml       pin mapping (see kstack_port.py)
  Config/Dio.xml        digital channels for every GPIO pad in use
  Config/Can.xml        one controller per CAN channel with its bit rate
  Config/<Module>.xml   a starting configuration for every other module

A file is only overwritten when it still is exactly what this application
wrote last time. If the engineer (or the Configurator) changed it, the new
proposal is written next to it under Config/_proposed/ instead.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from xml.sax.saxutils import escape

from app.generate import kstack_autoconfig as autoconfig
from app.generate.kstack_port import _header, _param, dio_pending, dio_xml, port_xml
from app.data.peripherals import modules_of
from app.generate.kstack_project import device_info
from app.models.ecu_select import EcuSelection
from app.models.workspace import DbcFile, PortPinPlan

MANIFEST = "ai_generated.json"

# The layer names K-Stack itself writes into its module files (its Project
# Explorer groups modules by them; an unknown layer lands under "Other").
LAYERS = {
    "Can": "MCAL", "CanTrcv": "MCAL", "Adc": "MCAL", "Dio": "MCAL", "Dma": "MCAL", "Eth": "MCAL",
    "Fee": "MCAL", "Fls": "MCAL", "Gpt": "MCAL", "Hsm": "MCAL", "Icu": "MCAL", "Lin": "MCAL",
    "Mcu": "MCAL", "Port": "MCAL", "Pwm": "MCAL", "Spi": "MCAL", "Wdg": "MCAL",
    "CanIf": "Communication", "CanSM": "Communication", "CanTp": "Communication",
    "Com": "Communication", "PduR": "Communication", "CanNm": "Communication",
    "Dcm": "Diagnostics", "Dem": "Diagnostics",
    "Ea": "Memory", "Eep": "Memory", "MemIf": "Memory", "NvM": "Memory",
    "BswM": "System", "EcuC": "System", "EcuM": "System", "SchM": "System", "Os": "System",
    "IoHwAb": "ECU Abstraction",
}


def empty_module_xml(name: str) -> str:
    """A module with nothing in it yet. Used for the modules K-Stack fills from
    the databases (Com, PduR, CanIf …), so nothing of ours gets in its way."""
    return _header(name, LAYERS.get(name, "System")).replace("  <Containers>\n", "  <Containers />\n") + "</ModuleDto>\n"
DEVICES = {
    "abs": {"vendor": "NXP", "family": "S32K1xx", "part": "S32K144", "package": "LQFP100"},
    "low": {"vendor": "Renesas", "family": "RH850", "part": "RH850F1K", "package": "LQFP100"},
    "high": {"vendor": "Infineon", "family": "AURIX TC4x", "part": "TC4D7XP", "package": "LFBGA292"},
    "ccm": {"vendor": "Microchip", "family": "SAM E5x", "part": "ATSAME51N20A", "package": "TQFP100"},
}


def safe_name(name: str) -> str:
    out = re.sub(r"[^A-Za-z0-9_]", "_", (name or "").strip())
    out = re.sub(r"_+", "_", out).strip("_")
    return out or "EcuProject"


def parse_dbc(data: bytes) -> dict:
    text = data.decode("latin-1", errors="replace")
    nodes: list[str] = []
    m = re.search(r"^BU_\s*:(.*)$", text, re.M)
    if m:
        nodes = [n for n in m.group(1).split() if n]
    return {"nodes": nodes,
            "messages": len(re.findall(r"^BO_\s+\d+", text, re.M)),
            "signals": len(re.findall(r"^\s*SG_\s+", text, re.M))}


def parse_ldf(data: bytes) -> dict:
    """Nodes, frame and signal counts and the speed of a LIN description file."""
    text = data.decode("latin-1", errors="replace")
    nodes: list[str] = []
    m = re.search(r"Master\s*:\s*([A-Za-z_]\w*)", text)
    if m:
        nodes.append(m.group(1))
    m = re.search(r"Slaves\s*:\s*([^;]*);", text)
    if m:
        nodes += [n.strip() for n in m.group(1).split(",") if n.strip()]

    def block(name: str) -> str:
        b = re.search(r"^\s*" + name + r"\s*\{", text, re.M)
        if not b:
            return ""
        depth, i = 1, b.end()
        while i < len(text) and depth:
            depth += {"{": 1, "}": -1}.get(text[i], 0)
            i += 1
        return text[b.end():i - 1]

    frames = len(re.findall(r"^\s*[A-Za-z_]\w*\s*:\s*(?:0x[0-9A-Fa-f]+|\d+)\s*,[^{;]*\{", block("Frames"), re.M))
    signals = len(re.findall(r"^\s*[A-Za-z_]\w*\s*:\s*\d+\s*,", block("Signals"), re.M))
    sp = re.search(r"LIN_speed\s*=\s*([\d.]+)\s*kbps", text)
    return {"nodes": nodes, "messages": frames, "signals": signals,
            "bitrate": f"{sp.group(1)} kbit/s" if sp else "",
            "ok": "LIN_description_file" in text or bool(sp)}


def parse_cdd(data: bytes) -> dict:
    """Light read of a CANdela diagnostic description (XML): ECU name and the
    number of diagnostic services and data identifiers it describes."""
    text = data.decode("utf-8", errors="replace")
    ecu = ""
    m = re.search(r"<ECU\b[^>]*>.*?<TUV[^>]*>([^<]+)</TUV>", text, re.S)
    if m:
        ecu = m.group(1).strip()
    return {"nodes": [ecu] if ecu else [],
            "services": len(re.findall(r"<DIAGINST\b", text)) + len(re.findall(r"<DIAGCLASS\b", text)),
            "signals": len(re.findall(r"<DID\b", text)),
            "ok": "<CANDELA" in text[:4096].upper() or "<ECUDOC" in text.upper()}


def pick_node(nodes: list[str], ecu_name: str, abbr: str | None) -> str:
    """The DBC node this ECU most likely is (ABS -> 'ABS', BCM -> 'BCM_1')."""
    keys = [k.lower() for k in ([abbr] if abbr else []) + re.findall(r"[A-Za-z]{3,}", ecu_name)]
    for k in keys:
        for n in nodes:
            if n.lower() == k:
                return n
    for k in keys:
        for n in nodes:
            if k in n.lower():
                return n
    return ""


def _kbps(text: str) -> int:
    m = re.match(r"\s*([\d.]+)\s*([kKmM])?", text or "")
    if not m:
        return 500
    v = float(m.group(1))
    return int(v * 1000) if (m.group(2) or "k").lower() == "m" else int(v)


def _bps(text: str) -> int:
    m = re.match(r"\s*([\d.]+)\s*([kKmM])?", text or "")
    if not m:
        return 19200
    mult = {"k": 1000, "m": 1000000}.get((m.group(2) or "k").lower(), 1)
    return int(round(float(m.group(1)) * mult))


def can_xml(channels: list[dict]) -> str:
    """channels: [{channel: 'CAN1', label, kbps, fd}]"""
    subs = ""
    for i, ch in enumerate(channels):
        c = ch["channel"]
        ind = "            "
        params = (_param("CanControllerId", 1, str(i), "integer · 0..255", None, "Can Controller Id", ind=ind)
                  + _param("CanControllerActivation", 0, "True", "boolean", None, "Can Controller Activation", ind=ind)
                  + _param("CanBusOffProcessing", 4, "INTERRUPT", "enum", ["INTERRUPT", "POLLING"], "Can Bus Off Processing", ind=ind)
                  + _param("CanRxProcessing", 4, "INTERRUPT", "enum", ["INTERRUPT", "POLLING"], "Can Rx Processing", ind=ind)
                  + _param("CanTxProcessing", 4, "INTERRUPT", "enum", ["INTERRUPT", "POLLING"], "Can Tx Processing", ind=ind)
                  + _param("FDBaudRateSupported", 0, "True" if ch.get("fd") else "False", "boolean", None,
                           "FD Baud Rate Supported", ind=ind))
        bind = "                "
        baud = (_param("CanControllerBaudRate", 1, str(ch["kbps"]), "uint16 · kbps", None, "Can Controller Baud Rate", ind=bind)
                + _param("CanControllerBaudRateConfigID", 1, "0", "uint16", None, "Can Controller Baud Rate Config ID", ind=bind)
                # 16 time quanta per bit, sample point 87.5 % (as in K-Stack's own projects)
                + _param("CanControllerPropSeg", 1, "0", "uint16 · Tq", None, "Can Controller Prop Seg", ind=bind)
                + _param("CanControllerSeg1", 1, "13", "uint16 · Tq", None, "Can Controller Seg1", ind=bind)
                + _param("CanControllerSeg2", 1, "2", "uint16 · Tq", None, "Can Controller Seg2", ind=bind)
                + _param("CanControllerSyncJumpWidth", 1, "2", "uint16 · Tq", None, "Can Controller Sync Jump Width", ind=bind))
        ref = ("          <Refs>\n            <RefDto>\n"
               "              <Name>CanControllerDefaultBaudrate</Name>\n"
               "              <Dest>CanControllerBaudrateConfig</Dest>\n"
               f"              <Target>./KSTACK/Ecuc/Can/CanConfigSet/CanController_{c}/CanControllerBaudrateConfig_{c}</Target>\n"
               "              <Label>Can Controller Default Baudrate</Label>\n"
               "              <LowerMult>0</LowerMult>\n              <UpperMult>1</UpperMult>\n"
               "              <Required>true</Required>\n            </RefDto>\n          </Refs>\n")
        subs += ("        <ContainerDto>\n"
                 f"          <ShortName>CanController_{c}</ShortName>\n"
                 "          <DefinitionPath>/AUTOSAR/EcucDefs/Can/CanConfigSet/CanController</DefinitionPath>\n"
                 f"          <IsList>true</IsList>\n          <Badge>{c}</Badge>\n"
                 f"          <Label>{escape(ch.get('label') or c)}</Label>\n"
                 "          <LowerMult>0</LowerMult>\n          <UpperMult>1</UpperMult>\n"
                 f"          <Origin>ch:{c}</Origin>\n          <Params>\n{params}          </Params>\n"
                 f"{ref}          <Subs>\n"
                 "            <ContainerDto>\n"
                 f"              <ShortName>CanControllerBaudrateConfig_{c}</ShortName>\n"
                 "              <DefinitionPath>/AUTOSAR/EcucDefs/Can/CanConfigSet/CanController/CanControllerBaudrateConfig</DefinitionPath>\n"
                 f"              <IsList>true</IsList>\n              <Label>{ch['kbps']} kbps</Label>\n"
                 "              <LowerMult>0</LowerMult>\n              <UpperMult>1</UpperMult>\n"
                 f"              <Origin>ch:{c}</Origin>\n              <Params>\n{baud}              </Params>\n"
                 "              <Refs />\n              <Subs />\n            </ContainerDto>\n"
                 "          </Subs>\n        </ContainerDto>\n")
    return (_header("Can")
            + "    <ContainerDto>\n      <ShortName>CanConfigSet</ShortName>\n"
              "      <DefinitionPath>/AUTOSAR/EcucDefs/Can/CanConfigSet</DefinitionPath>\n"
              "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
              "      <Params />\n      <Refs />\n      <Subs>\n"
            + subs + "      </Subs>\n    </ContainerDto>\n  </Containers>\n</ModuleDto>\n")


def adc_xml(signals: list[str]) -> str:
    """Adc in the layout K-Stack's device data produces: one AdcHwUnit per ADC
    in use, one AdcChannel per input and one software-triggered group per unit.
    K-Stack refuses to generate an Adc without a hardware unit. Returns "" when
    the signal names are not of the ADCn_SEm form (other MCUs)."""
    units: dict[int, list[int]] = {}
    for s in signals:
        m = re.fullmatch(r"ADC(\d)_SE(\d+)", s.strip())
        if m:
            units.setdefault(int(m.group(1)), [])
            if int(m.group(2)) not in units[int(m.group(1))]:
                units[int(m.group(1))].append(int(m.group(2)))
    if not units:
        return ""
    all_names = [f"ADC{u}_SE{c}" for u in sorted(units) for c in sorted(units[u])]

    def box(short: str, path: str, badge: str, params: str, subs: str, ind: str, upper: str) -> str:
        return (f"{ind}<ContainerDto>\n{ind}  <ShortName>{short}</ShortName>\n"
                f"{ind}  <DefinitionPath>{path}</DefinitionPath>\n{ind}  <IsList>true</IsList>\n"
                f"{ind}  <Badge>{badge}</Badge>\n{ind}  <LowerMult>0</LowerMult>\n"
                f"{ind}  <UpperMult>{upper}</UpperMult>\n{ind}  <Origin>device:adc</Origin>\n"
                f"{ind}  <Params>\n{params}{ind}  </Params>\n{ind}  <Refs />\n"
                + (f"{ind}  <Subs>\n{subs}{ind}  </Subs>\n" if subs else f"{ind}  <Subs />\n")
                + f"{ind}</ContainerDto>\n")

    base = "/AUTOSAR/EcucDefs/Adc/AdcConfigSet/AdcHwUnit"
    hw = ""
    for u in sorted(units):
        chans = sorted(units[u])
        ci = "            "
        subs = ""
        for c in chans:
            cp = (_param("AdcChannelId", 1, str(c), "uint8", all_names, "Adc Channel Id", ind=ci)
                  + _param("AdcChannelResolution", 1, "12", "uint8 · bits", None, "Adc Channel Resolution", ind=ci)
                  + _param("AdcChannelSampTime", 1, "12", "cycles", None, "Adc Channel Samp Time", ind=ci)
                  + _param("AdcChannelConvTime", 1, "20", "cycles", None, "Adc Channel Conv Time", ind=ci)
                  + _param("AdcChannelHighLimit", 1, "4095", "uint16", None, "Adc Channel High Limit", ind=ci)
                  + _param("AdcChannelLowLimit", 1, "0", "uint16", None, "Adc Channel Low Limit", ind=ci)
                  + _param("InterruptEnable", 0, "False", "boolean", None, "Interrupt Enable", ind=ci)
                  + _param("AdcChannelRangeSelect", 4, "ADC_RANGE_ALWAYS", "enum",
                           ["ADC_RANGE_ALWAYS", "ADC_RANGE_BETWEEN", "ADC_RANGE_NOT_BETWEEN",
                            "ADC_RANGE_ABOVE_HIGH", "ADC_RANGE_BELOW_LOW"], "Adc Channel Range Select", ind=ci)
                  + _param("AdcChannelRefVoltsHigh", 2, "5", "float · V", None, "Adc Channel Ref Volts High", ind=ci))
            subs += box(f"AdcChannel_ADC{u}_SE{c}", base + "/AdcChannel", f"ADC{u}_SE{c}", cp, "", "          ", "2147483647")
        gp = (_param("AdcGroupId", 1, str(u), "uint8", None, "Adc Group Id", ind=ci)
              + _param("AdcGroupAccessMode", 4, "ADC_ACCESS_MODE_SINGLE", "enum",
                       ["ADC_ACCESS_MODE_SINGLE", "ADC_ACCESS_MODE_STREAMING"], "Adc Group Access Mode", ind=ci)
              + _param("AdcGroupConversionMode", 4, "ADC_CONV_MODE_ONESHOT", "enum",
                       ["ADC_CONV_MODE_ONESHOT", "ADC_CONV_MODE_CONTINUOUS"], "Adc Group Conversion Mode", ind=ci)
              + _param("AdcGroupTriggSrc", 4, "ADC_TRIGG_SRC_SW", "enum",
                       ["ADC_TRIGG_SRC_SW", "ADC_TRIGG_SRC_HW"], "Adc Group Trigg Src", ind=ci)
              + _param("AdcGroupDefinition", 5, ", ".join(f"AdcChannel_ADC{u}_SE{c}" for c in chans), "string",
                       None, "Adc Group Definition", ind=ci)
              + _param("AdcNotification", 6, "NULL", "function", None, "Adc Notification", ind=ci)
              + _param("AdcStreamingBufferMode", 4, "ADC_STREAM_BUFFER_LINEAR", "enum",
                       ["ADC_STREAM_BUFFER_LINEAR", "ADC_STREAM_BUFFER_CIRCULAR"], "Adc Streaming Buffer Mode", ind=ci))
        subs += box(f"AdcGroup_ADC{u}", base + "/AdcGroup", f"ADC{u}", gp, "", "          ", "2147483647")
        ui = "          "
        up = (_param("AdcHwUnitId", 1, str(u), "uint8", None, "Adc Hw Unit Id", ind=ui)
              + _param("AdcClockSource", 4, "ADC_CLOCK_SOURCE_ALT1", "enum",
                       ["ADC_CLOCK_SOURCE_ALT1", "ADC_CLOCK_SOURCE_ALT2", "ADC_CLOCK_SOURCE_BUS",
                        "ADC_CLOCK_SOURCE_BUS_DIV2"], "Adc Clock Source", ind=ui)
              + _param("AdcPrescale", 1, "4", "uint16", None, "Adc Prescale", ind=ui)
              + _param("AdcResolution", 4, "ADC_RESOLUTION_12BIT", "enum",
                       ["ADC_RESOLUTION_8BIT", "ADC_RESOLUTION_10BIT", "ADC_RESOLUTION_12BIT"], "Adc Resolution", ind=ui)
              + _param("AdcChannels", 1, str(len(chans)), "uint8", None, "Adc Channels", ind=ui)
              + _param("AdcGroups", 1, "1", "uint8", None, "Adc Groups", ind=ui)
              + _param("AdcPdbInstance", 4, f"INST_PDB_{u}", "enum", ["INST_PDB_0", "INST_PDB_1"], "Adc Pdb Instance", ind=ui))
        hw += box(f"AdcHwUnit_ADC{u}", base, f"ADC{u}", up, subs, "        ", "2")
    gen = "".join(_param(n, 0, v, "boolean", None, n, ind="        ") for n, v in (
        ("AdcDevErrorDetect", "True"), ("AdcEnableStartStopGroupApi", "True"), ("AdcHwTriggerApi", "False"),
        ("AdcReadGroupApi", "True"), ("AdcVersionInfoApi", "False"), ("AdcDeInitApi", "True"),
        ("AdcGroupNotificationApi", "True")))
    return (_header("Adc", "MCAL")
            + "    <ContainerDto>\n      <ShortName>AdcGeneral</ShortName>\n      <DefinitionPath />\n"
              "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
              f"      <Params>\n{gen}      </Params>\n      <Refs />\n      <Subs />\n    </ContainerDto>\n"
            + "    <ContainerDto>\n      <ShortName>AdcConfigSet</ShortName>\n      <DefinitionPath />\n"
              "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
              f"      <Params />\n      <Refs />\n      <Subs>\n{hw}      </Subs>\n    </ContainerDto>\n"
            + "  </Containers>\n</ModuleDto>\n")


def os_xml() -> str:
    """Os with one periodic task: K-Stack refuses to generate an Os without any
    OsTask. Layout follows the AUTOSAR Os definition (OsOS, OsTask); the
    engineer replaces the task with the real ones."""
    ind = "        "
    os_params = (_param("OsScalabilityClass", 4, "SC1", "enum", ["SC1", "SC2", "SC3", "SC4"], "Os Scalability Class", ind=ind)
                 + _param("OsStatus", 4, "EXTENDED", "enum", ["STANDARD", "EXTENDED"], "Os Status", ind=ind)
                 + _param("OsStackMonitoring", 0, "True", "boolean", None, "Os Stack Monitoring", ind=ind))
    task = (_param("OsTaskPriority", 1, "1", "integer · 0..255", None, "Os Task Priority", ind=ind)
            + _param("OsTaskActivation", 1, "1", "integer · 1..255", None, "Os Task Activation", ind=ind)
            + _param("OsTaskSchedule", 4, "FULL", "enum", ["FULL", "NON"], "Os Task Schedule", ind=ind)
            + _param("OsTaskStackSize", 1, "1024", "integer · bytes", None, "Os Task Stack Size", ind=ind))

    def box(short: str, path: str, is_list: bool, params: str, label: str = "") -> str:
        return ("    <ContainerDto>\n"
                f"      <ShortName>{short}</ShortName>\n"
                f"      <DefinitionPath>{path}</DefinitionPath>\n"
                f"      <IsList>{'true' if is_list else 'false'}</IsList>\n"
                + (f"      <Label>{label}</Label>\n" if label else "")
                + "      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
                f"      <Params>\n{params}      </Params>\n      <Refs />\n      <Subs />\n    </ContainerDto>\n")

    return (_header("Os", "System")
            + box("OsOS", "/AUTOSAR/EcucDefs/Os/OsOS", False, os_params)
            + box("OsTask_Main_10ms", "/AUTOSAR/EcucDefs/Os/OsTask", True, task, "Main task, 10 ms")
            + "  </Containers>\n</ModuleDto>\n")


# The top containers of each module, by their AUTOSAR names. A module file of ours holds only these,
# empty: K-Stack's own device data fills them, and the peripheral settings add channels under them.
# (Values such as "Device", "Channels" or "OsTickMs" are not AUTOSAR parameters: K-Stack refuses them.)
SKELETON = {
    "Mcu": ("McuGeneralConfiguration", "McuModuleConfiguration"),
    "Gpt": ("GptDriverConfiguration", "GptChannelConfigSet"),
    "Wdg": ("WdgGeneral", "WdgSettingsConfig"),
    "Adc": ("AdcGeneral", "AdcConfigSet"),
    "Pwm": ("PwmGeneral", "PwmChannelConfigSet"),
    "Spi": ("SpiGeneral", "SpiDriver"),
    "Icu": ("IcuGeneral", "IcuConfigSet"),
    "Ocu": ("OcuGeneral", "OcuConfigSet"),
    "CanTrcv": ("CanTrcvGeneral", "CanTrcvConfigSet"),
    "Lin": ("LinGeneral", "LinGlobalConfig"),
    "Eth": ("EthGeneral", "EthConfigSet"),
    "Fls": ("FlsGeneral", "FlsConfigSet"),
    "Eep": ("EepGeneral", "EepInitConfiguration"),
}


def skeleton_xml(name: str, layer: str | None = None) -> str:
    """The module with its AUTOSAR top containers and no values in them."""
    tops = SKELETON.get(name, ())
    if not tops:
        return empty_module_xml(name)
    body = "".join(
        "    <ContainerDto>\n"
        f"      <ShortName>{t}</ShortName>\n"
        f"      <DefinitionPath>/AUTOSAR/EcucDefs/{name}/{t}</DefinitionPath>\n"
        "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
        "      <Params />\n      <Refs />\n      <Subs />\n    </ContainerDto>\n" for t in tops)
    return _header(name, layer or LAYERS.get(name, "MCAL")) + body + "  </Containers>\n</ModuleDto>\n"


def _mux(plan: list[PortPinPlan], pattern: str) -> list[str]:
    return list(dict.fromkeys(r.muxSignal for r in plan
                              if r.used and r.muxSignal and re.search(pattern, r.muxSignal, re.I)))


def module_set(sel: EcuSelection, plan: list[PortPinPlan], can_channels: list[dict]) -> list[tuple[str, str, str | None]]:
    """[(module, layer, xml or None)] for this hardware. None = generic file."""
    hw, req = sel.hardware, sel.requirement
    adc = _mux(plan, r"^(ADC|AN|ANI)")
    icu = _mux(plan, r"^FTM") if sel.variantId == "abs" else []
    pwm = _mux(plan, r"^(T\d*CCU|TO\d|PWM|EGTM_A?TOM)")
    spi = _mux(plan, r"(SPI|SSI|SCK|^SO\d|MTSR|MRST|SCLK|I2C)")
    lins = hw.linChannels or []
    mods: list[tuple[str, str, str | None]] = [
        ("Mcu", "MCAL", skeleton_xml("Mcu")),
        ("Port", "MCAL", "PORT"), ("Dio", "MCAL", "DIO"),
        ("Gpt", "MCAL", skeleton_xml("Gpt")),
        ("Wdg", "MCAL", skeleton_xml("Wdg")),
    ]
    if adc:
        mods.append(("Adc", "MCAL", adc_xml(adc) or skeleton_xml("Adc")))
    if icu:
        mods.append(("Icu", "MCAL", skeleton_xml("Icu")))
    if pwm:
        mods.append(("Pwm", "MCAL", skeleton_xml("Pwm")))
    if spi:
        mods.append(("Spi", "MCAL", skeleton_xml("Spi")))
    if can_channels:
        mods += [("Can", "MCAL", "CAN"), ("CanTrcv", "MCAL", skeleton_xml("CanTrcv"))]
    if lins:
        mods.append(("Lin", "MCAL", skeleton_xml("Lin")))
    if req.ethernet > 0:
        mods.append(("Eth", "MCAL", skeleton_xml("Eth")))
    # peripherals the engineer asked for: make sure their modules are present
    have = {m for m, _, _ in mods}
    for per in hw.peripherals:
        if per.count <= 0:
            continue
        for mod in modules_of(per.id):
            if mod in have:
                continue
            have.add(mod)
            layer = LAYERS.get(mod, "MCAL")
            mods.append((mod, layer, skeleton_xml(mod, layer)))
    if can_channels:
        mods += [(m, "BSW", None) for m in ("CanIf", "CanSM", "CanTp", "Com", "PduR", "Dcm", "Dem")]
    mods += [(m, "BSW", None) for m in ("BswM", "EcuC", "EcuM", "SchM")]
    mods.append(("Os", "BSW", os_xml()))
    return mods


def peripherals_without_module(sel: EcuSelection) -> list[str]:
    """Requested peripherals the K-Stack sample workspace has no module for."""
    return [p.name for p in sel.hardware.peripherals
            if p.count > 0 and (p.custom or not modules_of(p.id))]


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _write_owned(cfg_dir: Path, name: str, xml: str, manifest: dict, notes: list[str]) -> Path:
    """Write Config/<name>.xml unless someone else changed it since we wrote it."""
    path = cfg_dir / f"{name}.xml"
    if path.is_file():
        current = _sha(path.read_text(encoding="utf-8", errors="replace"))
        if manifest.get(name) != current and current != _sha(xml):
            prop = cfg_dir / "_proposed"
            prop.mkdir(exist_ok=True)
            (prop / f"{name}.xml").write_text(xml, encoding="utf-8")
            notes.append(f"{name}.xml was edited outside this application, so it was kept. "
                         f"The updated proposal is in Config/_proposed/{name}.xml.")
            return path
    path.write_text(xml, encoding="utf-8")
    manifest[name] = _sha(xml)
    return path


def build_kstack_project(ws: Path, project_name: str, sel: EcuSelection,
                         plan: list[PortPinPlan], dbcs: list[DbcFile],
                         gen_folder: Path, apps: list | None = None, swc_plan=None) -> dict:
    cfg_dir, in_dir = ws / "Config", ws / "Input"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    in_dir.mkdir(parents=True, exist_ok=True)
    name = safe_name(project_name)
    notes: list[str] = []
    mpath = ws / MANIFEST
    try:
        manifest = json.loads(mpath.read_text(encoding="utf-8")) if mpath.is_file() else {}
    except Exception:  # noqa: BLE001
        manifest = {}

    dev = dict(DEVICES.get(sel.variantId) or device_info(sel.mcu))
    if getattr(sel, "mcuOverride", False):          # the engineer's target device, not the board's own
        dev.update({k: v for k, v in device_info(sel.mcu).items() if v})
    if getattr(sel, "mcuPackage", ""):              # the package chosen from K-Stack's own device data
        dev["package"] = sel.mcuPackage

    # CAN channels: the wizard's channels, each optionally fed by one DBC
    hw_can = sel.hardware.canChannels or []
    files = dbcs
    dbcs = [d for d in files if d.kind == "dbc"]
    ldfs = [d for d in files if d.kind == "ldf"]
    cdds = [d for d in files if d.kind == "cdd"]
    count = max(len(hw_can), sel.requirement.can, len(dbcs))
    by_channel = {d.channel: d for d in dbcs}
    can_channels = []
    for i in range(count):
        ch = f"CAN{i}"
        cfg = hw_can[i] if i < len(hw_can) else None
        dbc = by_channel.get(ch)
        can_channels.append({"channel": ch,
                             "label": (dbc.network if dbc else "") or (cfg.name if cfg else "") or ch,
                             "kbps": _kbps(cfg.bitrate) if cfg else 500,
                             "fd": bool(cfg.canFd) if cfg else False})

    refs, modules = [], []
    mods = module_set(sel, plan, can_channels)
    # stage 1 and 2 of the auto-configuration: a channel per signal, an IoHwAb entry per signal
    rows = autoconfig.channel_plan(sel, plan)
    for mod in ("Pwm", "Icu"):
        xml = autoconfig.channels_xml(mod, rows)
        if not xml:
            continue
        mods = [(m, layer, xml if m == mod else x) for m, layer, x in mods]
        if mod not in {m for m, _, _ in mods}:
            mods.insert(next((i for i, (m, _, _) in enumerate(mods) if m == "Can"), len(mods)), (mod, "MCAL", xml))
    if autoconfig.iohwab_rows(rows):
        mods.append(("IoHwAb", LAYERS["IoHwAb"], autoconfig.iohwab_xml(rows)))
    have = {m for m, _, _ in mods}
    if ldfs and "Lin" not in have:       # an LDF needs the LIN stack
        mods.append(("Lin", "MCAL", skeleton_xml("Lin")))
    if cdds:                             # a CDD needs the diagnostic stack
        mods += [(m, "BSW", None) for m in ("Dcm", "Dem") if m not in have]
    for mod, layer, xml in mods:
        if xml == "PORT":
            xml = port_xml(sel.variantId, plan, dev["package"])
        elif xml == "DIO":
            xml = dio_xml(plan)
            waiting = dio_pending(plan)
            if waiting:
                notes.append(f"Dio: {len(waiting)} GPIO pad(s) are known only by their package ball "
                             f"({', '.join(c['pad'] for c in waiting[:6])}{' …' if len(waiting) > 6 else ''}), so their "
                             "Dio port is not known and their channels are not written yet. They follow when the "
                             "package pin table (ball -> Pxx.y) is in.")
        elif xml == "CAN":
            # a channel with a database is built by K-Stack's Sync / Update
            # (controller, bit timing, hardware objects): a controller written
            # here as well ends in broken references after the sync
            with_db = {d.channel for d in dbcs}
            xml = can_xml([c for c in can_channels if c["channel"] not in with_db])
        elif xml is None:
            xml = empty_module_xml(mod)
        _write_owned(cfg_dir, mod, xml, manifest, notes)
        refs.append({"ShortName": mod, "File": f"Config/{mod}.xml"})
        modules.append(mod)

    # The node this ECU plays in the databases. It decides Rx/Tx direction, so a
    # name that is not in the database (the project name, say) makes K-Stack
    # generate an empty stack. Order: the engineer's / detected node, then the
    # ECU named by the diagnostic file, then whatever K-Stack saved earlier.
    old_kpa: dict = {}
    if (ws / f"{name}.kpa").is_file():
        try:
            old_kpa = json.loads((ws / f"{name}.kpa").read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            old_kpa = {}
    old_files = {Path(str(f.get("Path", ""))).name.lower(): f for f in old_kpa.get("InputFiles", [])
                 if isinstance(f, dict)}
    hint = (next((d.node for d in dbcs if d.node), "")
            or next((d.node for d in files if d.node), "")
            or next((d.nodes[0] for d in cdds if d.nodes), ""))

    def node_of(d: DbcFile) -> str:
        if d.node:
            return d.node
        kept = str(old_files.get(d.name.lower(), {}).get("Node") or "")
        if kept and kept != name:                 # what K-Stack (or the engineer there) chose
            return kept
        if hint and (not d.nodes or hint in d.nodes):
            return hint
        return d.nodes[0] if d.nodes else ""

    node = hint or next((n for n in (node_of(d) for d in files) if n), "")
    channels = {d.network or Path(d.name).stem: d.channel for d in dbcs}
    inputs = [{"Path": d.kstackPath or d.path, "Kind": "Comm", "Format": Path(d.name).suffix.lower() or ".dbc",
               "Channel": d.channel, "NetworkName": d.network or Path(d.name).stem,
               "Node": node_of(d), "Status": "pending", "Hash": d.sha256.upper()} for d in dbcs]
    channels.update({d.network or Path(d.name).stem: d.channel for d in ldfs})
    inputs += [{"Path": d.kstackPath or d.path, "Kind": "Comm", "Format": ".ldf",
                "Channel": d.channel, "NetworkName": d.network or Path(d.name).stem,
                "Node": node_of(d), "Status": "pending", "Hash": d.sha256.upper()} for d in ldfs]
    inputs += [{"Path": d.kstackPath or d.path, "Kind": "Diag", "Format": Path(d.name).suffix.lower() or ".cdd",
                "Channel": d.channel, "NetworkName": d.network or Path(d.name).stem,
                "Node": node_of(d), "Status": "pending", "Hash": d.sha256.upper()} for d in cdds]
    # the same message name in two databases breaks K-Stack's generation: it reads unique copies
    try:
        from app.generate import kstack_inputs_fix

        copies, more = kstack_inputs_fix.unique_copies(in_dir, {Path(d.kstackPath or d.path).name: d.channel for d in dbcs if (d.kstackPath or d.path)})
        notes += more
    except Exception as e:  # noqa: BLE001
        copies = {}
        notes.append(f"The CAN databases were not checked for repeated message names: {e}")
    for f in inputs:
        hit = copies.get(Path(f["Path"]).name)
        if hit:
            f["Path"] = str(hit)
        try:                                        # the hash of what K-Stack reads
            f["Hash"] = hashlib.sha256(Path(f["Path"]).read_bytes()).hexdigest().upper()
        except OSError:
            pass
    # what the app last wrote, for a K-Stack that records no hash of its own
    seen_path = ws / "ai_inputs.json"
    try:
        seen = json.loads(seen_path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        seen = {}
    digests = {Path(f["Path"]).name.lower(): f["Hash"] for f in inputs}
    kpa = {
        "Name": name, "Variant": "PostBuild", "Target": dev["part"],
        "SchemaVersion": "AUTOSAR_00046",
        "Description": f"{sel.ecuName} on {sel.variantName}",
        "GenFolder": str(gen_folder), "WorkspacePath": str(ws),
        "InputFolder": str(in_dir), "ConfigFolder": str(cfg_dir),
        "EcuNodeName": node or name,
        "DeviceVendor": dev["vendor"], "DeviceFamily": dev["family"],
        "DevicePartNumber": dev["part"], "DevicePackage": dev["package"],
        "NetworkChannels": channels, "InputFiles": inputs,
        "ModuleRefs": refs, "Modules": [],
        "Composition": {"Name": f"{name}_Composition", "DataTypes": [], "Interfaces": [],
                        "Components": [], "Connectors": [], "NetworkSignals": []},
    }
    kpa_path = ws / f"{name}.kpa"
    composition = kpa["Composition"]
    # keep what the Configurator added (components, synced signals) on update
    if kpa_path.is_file():
        try:
            old = json.loads(kpa_path.read_text(encoding="utf-8"))
            # an unchanged file keeps everything K-Stack recorded for it (sync
            # status and time, options); a changed node makes it pending again
            for f in kpa["InputFiles"]:
                prev = old_files.get(Path(f["Path"]).name.lower())
                # K-Stack reads "Hash" as "this content has been synced": it is only kept from what
                # K-Stack itself recorded, for the same content. Written for a file that was never
                # synced, it makes K-Stack call the file up to date and generate empty tables.
                digest = f.pop("Hash")
                synced = bool(prev) and not str(prev.get("Status") or "pending").lower().startswith("pending")
                if not synced or str(prev.get("Hash") or seen.get(Path(f["Path"]).name.lower()) or "").upper() != digest:
                    continue
                if prev.get("Hash"):
                    f["Hash"] = digest
                for k, v in prev.items():
                    if k not in f:
                        f[k] = v
                if prev.get("Status") and prev.get("Node") == f["Node"] and prev.get("Channel") == f["Channel"]:
                    f["Status"] = prev["Status"]
            if old.get("Composition"):
                composition = old["Composition"]
            known = {r["ShortName"] for r in refs}
            kpa["ModuleRefs"] += [r for r in old.get("ModuleRefs", []) if r.get("ShortName") not in known]
            if old.get("Modules"):
                kpa["Modules"] = old["Modules"]
        except Exception:  # noqa: BLE001
            pass
    # stages 3 and 4: one SWC per feature with its ports and runnables, merged with what K-Stack has
    findings: list[dict] = []
    if apps:
        comps, interfaces, findings = autoconfig.components(apps, sel, rows)
        if swc_plan:                     # the approved software requirements decide the SWCs they are allocated to
            comps, swreq = swc_plan(comps, findings)
            if swreq.get("swcs"):
                notes.append(f"Application layer from {swreq['used']} approved software requirement(s): "
                             + "; ".join(f"{x['swc']} ({len(x['runnables'])} runnable(s), {len(x['ports'])} port(s))" for x in swreq["swcs"]) + ".")
            elif swreq.get("note"):
                notes.append(swreq["note"])
        owned = manifest.get("_composition") if isinstance(manifest.get("_composition"), dict) else {}
        composition, manifest["_composition"] = autoconfig.merge_composition(composition, comps, interfaces, owned, notes)
    kpa["Composition"] = composition
    for f in kpa["InputFiles"]:
        if str(f.get("Status") or "pending").lower().startswith("pending"):
            f.pop("Hash", None)
    seen_path.write_text(json.dumps(digests, indent=1), encoding="utf-8")
    kpa_path.write_text(json.dumps(kpa, indent=2, ensure_ascii=False), encoding="utf-8")
    mpath.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return {"kpa": kpa_path, "port": cfg_dir / "Port.xml", "modules": modules,
            "device": dev, "notes": notes, "canChannels": can_channels,
            "channels": rows, "findings": findings}
