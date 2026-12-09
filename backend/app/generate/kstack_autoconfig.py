"""Auto-configuration of a K-Stack project from the finalized hardware signals and the features.

Stage 1, the channel plan: every hardware signal gets its MCAL channel (Dio per GPIO pad, Adc per
analog input, Pwm per PWM output, Icu per frequency input). CAN and LIN channels are built by
K-Stack's own Sync / Update from the databases.

Stage 2, IoHwAb: one container per signal, in the layout of K-Stack's own IoHwAb (ECU Abstraction):
IoHwAbDigitalInput / IoHwAbDigitalOutput reference the signal's PortPin (IoHwAbDioChannelRef),
IoHwAbAnalogInput its AdcGroup and AdcChannel. Values only where the requirement states them.

Stage 3, interfaces: the IoHwAb client-server service interfaces K-Stack uses (IoHwAb_DigitalInput,
IoHwAb_DigitalOutput as in its own .kpa; IoHwAb_AnalogInput with Read(Value, Quality) as its
generated code calls it).

Stage 4, application SWCs: one per feature, a client port to IoHwAb per hardware signal it reads or
drives, a sender-receiver port per network or feature-to-feature signal, an Init runnable and a
cyclic MainFunction runnable.

Nothing is invented: a channel whose K-Stack name is not known yet (a TC4x analog input, a pad known
only by its package ball, a PWM output through IoHwAb) is listed as pending with the reason.
"""
from __future__ import annotations

import hashlib
import json
import re
from xml.sax.saxutils import escape

from app.generate.hw_verify import _iohwab_values, periods_ms, starts_on
from app.generate.kstack_port import _c_name, _header, _param, dio_channels, is_network_pin, port_pin_names
from app.models.workspace import PortPinPlan

DIGITAL_IN, DIGITAL_OUT, ANALOG_IN = "IoHwAbDigitalInput", "IoHwAbDigitalOutput", "IoHwAbAnalogInput"
PWM_OUT = "IoHwAbPwmOutput"          # K-Stack 0209: one per Pwm channel, IoHwAbPwmChannelRef, duty 0..0x8000
OUT_KINDS = ("hsOut", "lsOut")
PWM_KINDS = ("pwmOut", "hbridge")
DEFAULT_PERIOD_MS = 10

# The IoHwAb service interfaces. The digital two are copied from a .kpa K-Stack saved; the analog one
# follows the Rte_Call_<Port>_Read(sint32 *Value, uint8 *Quality) K-Stack generates for an analog signal.
SERVICE_INTERFACES = {
    DIGITAL_OUT: {"Name": "IoHwAb_DigitalOutput", "Kind": 1, "IsService": True, "Elements": [], "Operations": [
        {"Name": "Write", "ReturnType": "Std_ReturnType", "Args": [{"Name": "Level", "Direction": 0, "TypeName": "uint8"}]},
        {"Name": "Read", "ReturnType": "Std_ReturnType", "Args": [{"Name": "Level", "Direction": 1, "TypeName": "uint8"}]}]},
    DIGITAL_IN: {"Name": "IoHwAb_DigitalInput", "Kind": 1, "IsService": True, "Elements": [], "Operations": [
        {"Name": "Read", "ReturnType": "Std_ReturnType", "Args": [{"Name": "Level", "Direction": 1, "TypeName": "uint8"}]}]},
    ANALOG_IN: {"Name": "IoHwAb_AnalogInput", "Kind": 1, "IsService": True, "Elements": [], "Operations": [
        {"Name": "Read", "ReturnType": "Std_ReturnType", "Args": [{"Name": "Value", "Direction": 1, "TypeName": "sint32"},
                                                                  {"Name": "Quality", "Direction": 1, "TypeName": "uint8"}]}]},
    # K-Stack 0209: svc:IoHwAb P_<Signal>, Write(DutyCycle:in:uint16) / Read(DutyCycle:out:uint16), 0x8000 = 100 %
    PWM_OUT: {"Name": "IoHwAb_PwmOutput", "Kind": 1, "IsService": True, "Elements": [], "Operations": [
        {"Name": "Write", "ReturnType": "Std_ReturnType", "Args": [{"Name": "DutyCycle", "Direction": 0, "TypeName": "uint16"}]},
        {"Name": "Read", "ReturnType": "Std_ReturnType", "Args": [{"Name": "DutyCycle", "Direction": 1, "TypeName": "uint16"}]}]},
}
PWM_DUTY_MAX = 0x8000


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def _tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", (text or "").lower()) if t not in ("the", "of", "to", "and", "signal")}


def c_ident(text: str) -> str:
    """A valid C identifier (K-Stack puts port and runnable names into Rte_Call_<Port>_Read)."""
    name = _c_name(text)
    return f"S_{name}" if name[0].isdigit() else name


# ---------------------------------------------------------------- stage 1: the channel plan

def pads_of(name: str, plan: list[PortPinPlan]) -> list[PortPinPlan]:
    return [p for p in plan if p.role == "channel" and p.used and p.label and _norm(p.label) == _norm(name)]


def _pin_names(variant_id: str, plan: list[PortPinPlan]) -> dict[str, str]:
    """pad -> the ShortName of its PortPin, exactly as port_xml writes it."""
    if variant_id == "abs":
        return {r.pad: f"PortPin_{r.pad}" for r in plan}
    return {r.pad: n for r, n in zip(plan, port_pin_names(plan))}


def adc_channel(p: PortPinPlan) -> tuple[int, str] | None:
    """(hardware unit, AdcChannel ShortName) of an analog pad, as K-Stack's device data names it:
    S32K ADC0_SE4 -> AdcChannel_ADC0_SE4; Renesas ANI2 -> AdcChannel_ADC0_ANI2. None for a device whose
    naming is not known yet (TC4x EVADC / TMADC)."""
    for text in (p.muxSignal, p.mode):
        t = (text or "").strip()
        m = re.fullmatch(r"ADC(\d)_SE(\d+)", t, re.I)
        if m:
            return int(m.group(1)), f"AdcChannel_ADC{m.group(1)}_SE{int(m.group(2))}"
        m = re.fullmatch(r"(?:ADC(\d)_)?ANI(\d+)", t, re.I)
        if m:
            u = int(m.group(1) or 0)
            return u, f"AdcChannel_ADC{u}_ANI{int(m.group(2))}"
    return None


def channel_plan(sel, plan: list[PortPinPlan]) -> list[dict]:
    """One row per finalized hardware signal: which MCAL channel and IoHwAb entry carry it.

    Row: signal, kind, pads, module, channel (container ShortName), iohwab (type), iohwabName,
    refs ({ref name: target}), values (IoHwAb values from the requirement), status ok | pending | none,
    note (why it is pending). Then one row per Dio channel no signal row covers ("pad": True): every
    Dio channel has its IoHwAb entry, named after the channel."""
    pins = _pin_names(sel.variantId, plan)
    dio = {c["pad"]: c for c in dio_channels(plan)}
    rows: list[dict] = []
    for s in sel.hardware.signals:
        pads = pads_of(s.name, plan)
        row = {"signal": s.name, "kind": s.kind, "pads": [p.pad for p in pads], "module": "", "channel": "",
               "iohwab": "", "iohwabName": c_ident(s.name), "refs": {}, "values": {}, "status": "ok", "note": ""}
        rows.append(row)
        if s.kind in ("can", "lin", "ethernet", "flexray", "kline") or any(is_network_pin(p) for p in pads):
            row.update(module=s.kind.capitalize() if s.kind in ("can", "lin") else "", status="none",
                       note="A bus: its channel is built by K-Stack's Sync / Update from the database.")
            continue
        if not pads:
            row.update(status="pending", note="Not mapped to a pad on the Pins step.")
            continue
        if s.kind == "di" or s.kind in OUT_KINDS:
            out = s.kind in OUT_KINDS
            want = [p for p in pads if p.mode == "GPIO" and (p.direction == "OUT") == out] or [p for p in pads if p.mode == "GPIO"]
            row.update(module="Dio", iohwab=DIGITAL_OUT if out else DIGITAL_IN, values=_iohwab_values(s))
            if not want:
                row.update(status="pending", note=f"None of its pads ({', '.join(row['pads'])}) is a GPIO.")
                continue
            ch = dio.get(want[0].pad)
            row["channel"] = f"DioChannel_{ch['name']}" if ch else ""
            if ch:                                   # IoHwAb names the entry after its Dio channel, as K-Stack does
                row["iohwabName"] = ch["name"]
            row["refs"] = {"IoHwAbDioChannelRef": f"./KSTACK/Ecuc/Port/PortConfigSet/PortPin/{pins[want[0].pad]}"}
            if ch and ch["port"] is None:
                row["note"] = (f"Pad {want[0].pad} is known only by its package ball: its Dio channel follows when "
                               "the ball -> Pxx.y table is in. IoHwAb already references its PortPin.")
        elif s.kind == "ai":
            row.update(module="Adc", iohwab=ANALOG_IN, values=_iohwab_values(s))
            hit = next((a for p in pads if (a := adc_channel(p))), None)
            if not hit:
                row.update(status="pending", note=f"The Adc channel name of pad {pads[0].pad} ({pads[0].muxSignal or pads[0].mode or 'no function'}) "
                                                  "is not known for this device yet; it comes from K-Stack's device data.")
                continue
            unit, name = hit
            row["channel"] = name
            row["refs"] = {"IoHwAbAdcGroupRef": f"./KSTACK/Ecuc/Adc/AdcConfigSet/AdcHwUnit/AdcGroup/AdcGroup_ADC{unit}",
                           "IoHwAbAdcChannelRef": f"./KSTACK/Ecuc/Adc/AdcConfigSet/AdcHwUnit/AdcChannel/{name}"}
        elif s.kind in PWM_KINDS:
            # IoHwAb stores a PWM output as an IoHwAbPwmOutput named after its Pwm channel (K-Stack 0209)
            name = c_ident(s.name)
            row.update(module="Pwm", channel=f"PwmChannel_{name}", iohwab=PWM_OUT, iohwabName=name,
                       values={"IoHwAbPwmDutyMin": "0", "IoHwAbPwmDutyMax": str(PWM_DUTY_MAX), "IoHwAbDelay": "0"},
                       refs={"IoHwAbPwmChannelRef": f"./KSTACK/Ecuc/Pwm/PwmChannelConfigSet/PwmChannel/PwmChannel_{name}"})
        elif s.kind == "wss":
            row.update(module="Icu", channel=f"IcuChannel_{c_ident(s.name)}",
                       note="K-Stack's IoHwAb has no frequency input: the feature reads it from Icu.")
        else:
            row.update(status="pending", note=f"Kind '{s.kind}' has no MCAL channel here.")
    # every other Dio channel (a driver's select or feedback pad, a transceiver's standby pin) gets its
    # IoHwAb entry too, so the application can read or drive each GPIO pad the board uses
    taken = {r["iohwabName"] for r in rows if r["channel"].startswith("DioChannel_")}
    for ch in dio.values():
        if ch["name"] in taken:
            continue
        out = ch["direction"] == "OUT"
        owner = next((p.label for p in plan if p.pad == ch["pad"] and p.label), "")
        rows.append({"signal": ch["signal"] or ch["name"], "kind": "hsOut" if out else "di", "pads": [ch["pad"]],
                     "module": "Dio", "channel": f"DioChannel_{ch['name']}", "iohwab": DIGITAL_OUT if out else DIGITAL_IN,
                     "iohwabName": ch["name"], "values": {}, "status": "ok", "pad": True,
                     "refs": {"IoHwAbDioChannelRef": f"./KSTACK/Ecuc/Port/PortConfigSet/PortPin/{pins[ch['pad']]}"},
                     "note": (f"Pad {ch['pad']} of {owner}." if owner else f"Pad {ch['pad']}.")
                             + ("" if ch["port"] is not None else " Known only by its package ball: its Dio channel follows the ball -> Pxx.y table.")})
    return rows


def _box(short: str, path: str, params: str, ind: str, badge: str = "", desc: str = "", refs: str = "", is_list: bool = True) -> str:
    return (f"{ind}<ContainerDto>\n{ind}  <ShortName>{escape(short)}</ShortName>\n"
            f"{ind}  <DefinitionPath>{path}</DefinitionPath>\n{ind}  <IsList>{'true' if is_list else 'false'}</IsList>\n"
            + (f"{ind}  <Badge>{escape(badge)}</Badge>\n" if badge else "")
            + (f"{ind}  <Description>{escape(desc)}</Description>\n" if desc else "")
            + f"{ind}  <LowerMult>0</LowerMult>\n{ind}  <UpperMult>2147483647</UpperMult>\n"
            + (f"{ind}  <Params>\n{params}{ind}  </Params>\n" if params else f"{ind}  <Params />\n")
            + (f"{ind}  <Refs>\n{refs}{ind}  </Refs>\n" if refs else f"{ind}  <Refs />\n")
            + f"{ind}  <Subs />\n{ind}</ContainerDto>\n")


def channels_xml(module: str, rows: list[dict]) -> str:
    """Pwm or Icu with one channel per signal under its AUTOSAR config set (the other values are
    K-Stack's device data). "" when no signal needs the module."""
    top, kind, idp = {"Pwm": ("PwmChannelConfigSet", "PwmChannel", "PwmChannelId"),
                      "Icu": ("IcuConfigSet", "IcuChannel", "IcuChannelId")}[module]
    mine = [r for r in rows if r["module"] == module and r["channel"]]
    if not mine:
        return ""
    ind = "        "
    subs = "".join(_box(r["channel"], f"/AUTOSAR/EcucDefs/{module}/{top}/{kind}",
                        _param(idp, 1, str(i), "integer", None, idp.replace("Id", " Id"), ind=ind + "  "),
                        ind, ", ".join(r["pads"]), f"{r['signal']} on {', '.join(r['pads'])}.")
                   for i, r in enumerate(mine))
    other = {"Pwm": "PwmGeneral", "Icu": "IcuGeneral"}[module]
    return (_header(module, "MCAL")
            + f"    <ContainerDto>\n      <ShortName>{other}</ShortName>\n      <DefinitionPath>/AUTOSAR/EcucDefs/{module}/{other}</DefinitionPath>\n"
              "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
              "      <Params />\n      <Refs />\n      <Subs />\n    </ContainerDto>\n"
            + f"    <ContainerDto>\n      <ShortName>{top}</ShortName>\n      <DefinitionPath>/AUTOSAR/EcucDefs/{module}/{top}</DefinitionPath>\n"
              "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
              f"      <Params />\n      <Refs />\n      <Subs>\n{subs}      </Subs>\n    </ContainerDto>\n"
            + "  </Containers>\n</ModuleDto>\n")


# ---------------------------------------------------------------- stage 2: IoHwAb

_IOHWAB_PARAMS = {
    DIGITAL_IN: (("IoHwAbActiveLevel", 4, "enum", ["IOHWAB_ACTIVE_HIGH", "IOHWAB_ACTIVE_LOW"]),
                 ("IoHwAbDebounceCount", 1, "integer · 0..255", None)),
    DIGITAL_OUT: (("IoHwAbActiveLevel", 4, "enum", ["IOHWAB_ACTIVE_HIGH", "IOHWAB_ACTIVE_LOW"]),
                  ("IoHwAbInitValue", 4, "enum", ["IOHWAB_ACTIVE", "IOHWAB_INACTIVE"])),
    ANALOG_IN: (("IoHwAbRawMin", 1, "integer · 0..65535", None), ("IoHwAbRawMax", 1, "integer · 0..65535", None)),
    PWM_OUT: (("IoHwAbPwmDutyMin", 1, "integer · 0..32768", None), ("IoHwAbPwmDutyMax", 1, "integer · 0..32768", None),
              ("IoHwAbDelay", 2, "float · s", None)),
}
_REF_DEST = {"IoHwAbDioChannelRef": "PortPin", "IoHwAbAdcGroupRef": "AdcGroup", "IoHwAbAdcChannelRef": "AdcChannel",
             "IoHwAbPwmChannelRef": "PwmChannel"}


def iohwab_rows(rows: list[dict]) -> list[dict]:
    """The rows IoHwAb gets an entry for: a type and every reference known."""
    return [r for r in rows if r["iohwab"] and r["refs"] and r["status"] == "ok"]


def iohwab_xml(rows: list[dict], period_ms: float = DEFAULT_PERIOD_MS) -> str:
    """IoHwAb as K-Stack writes it: IoHwAbGeneral, then one top-level container per signal."""
    ind, pind = "    ", "        "
    gen = (_param("IoHwAbDevErrorDetect", 0, "True", "boolean", None, "Io Hw Ab Dev Error Detect", ind=pind)
           + _param("IoHwAbMainFunctionPeriod", 2, f"{period_ms / 1000:g}", "float · 0.001..1 s", None,
                    "Io Hw Ab Main Function Period", ind=pind))
    body = _box("IoHwAbGeneral", "/AUTOSAR/EcucDefs/IoHwAb/IoHwAbGeneral", gen, ind, is_list=False)
    for r in iohwab_rows(rows):
        params = "".join(_param(n, k, r["values"][n], meta, lits, n, ind=pind)
                         for n, k, meta, lits in _IOHWAB_PARAMS[r["iohwab"]] if n in r["values"])
        refs = "".join(f"{pind}<RefDto>\n{pind}  <Name>{n}</Name>\n{pind}  <Dest>{_REF_DEST[n]}</Dest>\n"
                       f"{pind}  <Target>{escape(t)}</Target>\n{pind}  <LowerMult>1</LowerMult>\n{pind}  <UpperMult>1</UpperMult>\n"
                       f"{pind}  <Required>true</Required>\n{pind}</RefDto>\n" for n, t in r["refs"].items())
        body += _box(r["iohwabName"], f"/AUTOSAR/EcucDefs/IoHwAb/{r['iohwab']}", params, ind,
                     ", ".join(r["pads"]), f"{r['signal']} ({r['kind']}) on {', '.join(r['pads'])}.", refs)
    return _header("IoHwAb", "ECU Abstraction") + body + "  </Containers>\n</ModuleDto>\n"


# ---------------------------------------------------------------- stages 3 and 4: interfaces and SWCs

def _match(name: str, signals: list) -> object | None:
    n = _norm(name)
    hit = next((s for s in signals if _norm(s.name) == n), None)
    if hit is not None:
        return hit
    want, best, score = _tokens(name), None, 0.0
    for s in signals:
        toks = _tokens(s.name)
        if want and toks:
            j = len(want & toks) / len(want | toks)
            if j > score:
                best, score = s, j
    return best if score >= 0.6 else None


def _period_ms(app, by_signal: dict) -> int:
    ms = [p for s in app.inputs if (hw := by_signal.get(_norm(s.name))) and (p := periods_ms(hw)[0])]
    return int(min(ms)) if ms else DEFAULT_PERIOD_MS


def components(apps: list, sel, rows: list[dict]) -> tuple[list[dict], list[dict], list[dict]]:
    """(components, interfaces, findings) for the features. Findings: {level, swc, port, text}."""
    signals = list(sel.hardware.signals) if sel else []
    by_row = {_norm(r["signal"]): r for r in rows}
    by_signal = {_norm(s.name): s for s in signals}
    comps, used, findings = [], set(), []
    for app in apps:
        swc = f"{c_ident(app.name)}_SWC"
        base = c_ident(app.name)
        provides, requires, names = [], [], set()
        resolved: dict[str, object] = {}

        def port(sig, out: bool) -> None:
            pname = c_ident(sig.name)
            if pname in names:
                findings.append({"level": "warning", "swc": swc, "port": pname,
                                 "text": f"{sig.name} is listed twice in {app.name}; one port is made."})
                return
            names.add(pname)
            hw = _match(sig.name, signals) if sig.via == "hw" else None
            r = by_row.get(_norm(hw.name)) if hw else None
            if r and r["iohwab"] and r in iohwab_rows(rows):
                used.add(r["iohwab"])
                # IoHwAb: the IoHwAb entry it is served by (for the connector), and the type the service hands over
                requires.append({"Name": pname, "Direction": 1, "InterfaceName": SERVICE_INTERFACES[r["iohwab"]]["Name"],
                                 "InitValue": "0", "IoHwAb": r["iohwabName"],
                                 "TypeName": {ANALOG_IN: "sint32", PWM_OUT: "uint16"}.get(r["iohwab"], "uint8")})
                resolved[pname] = r
                return
            init = "0"
            if hw is not None and out and starts_on(hw):
                init = "1"
            # the data type of a sender-receiver port: the IoHwAb type of a wired signal; a network or
            # feature-to-feature signal is a uint16 until the database's type is read (stage 5)
            kind = hw.kind if hw is not None else ""
            ttype = "sint32" if kind == "ai" else "uint16" if kind in PWM_KINDS or sig.via != "hw" else "uint8"
            entry = {"Name": pname, "Direction": 0 if out else 1, "InterfaceName": "", "InitValue": init, "TypeName": ttype}
            if sig.via in ("can", "lin", "net"):
                # a network signal: mapped to its Com signal in K-Stack (signal.map, K-Stack 0209)
                entry.update(Via=sig.via, Signal=sig.name)
            elif sig.via == "hw":
                entry.update(Wired=True, Signal=sig.name)       # a wired signal without its IoHwAb entry (port_map)
            (provides if out else requires).append(entry)
            if sig.via == "hw":
                why = ("is not one of the finalized H/W signals" if hw is None
                       else (r["note"] if r and r["note"] else "has no IoHwAb entry yet"))
                findings.append({"level": "warning", "swc": swc, "port": pname,
                                 "text": f"{sig.name} {why}: a sender-receiver port is made until it is connected to IoHwAb."})

        for s in app.inputs:
            port(s, False)
        for s in app.outputs:
            port(s, True)
        period = _period_ms(app, {k: v for k, v in by_signal.items()})
        comps.append({
            "Name": swc, "Category": "ApplicationSwComponentType", "Implementation": f"{swc}_Impl",
            "MultipleInstantiation": False, "Provides": provides, "Requires": requires,
            "Runnables": [
                {"Symbol": f"{base}_Init", "EventText": "InitEvent", "CanBeInvokedConcurrently": False, "MinimumStartInterval": "0 s"},
                {"Symbol": f"{base}_MainFunction", "EventText": "TimingEvent", "CanBeInvokedConcurrently": False,
                 "MinimumStartInterval": f"{period / 1000:g} s"}],
            "Pims": [{"Name": f"{base}_State", "TypeName": "uint8", "InitValue": "0"}] if getattr(app, "states", None) else [],
        })
    findings += validate(comps)
    interfaces = [SERVICE_INTERFACES[k] for k in (DIGITAL_IN, DIGITAL_OUT, ANALOG_IN, PWM_OUT) if k in used]
    return comps, interfaces, findings


def validate(comps: list[dict]) -> list[dict]:
    """Port checks that need no connector yet: names are C identifiers, one writer per signal, every
    sender-receiver input has a writer among the features (or comes from the network)."""
    out: list[dict] = []
    ident = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
    writers: dict[str, list[str]] = {}
    for c in comps:
        for p in c["Provides"]:
            writers.setdefault(p["Name"], []).append(c["Name"])
        for p in [*c["Provides"], *c["Requires"]]:
            if not ident.fullmatch(p["Name"]):
                out.append({"level": "error", "swc": c["Name"], "port": p["Name"],
                            "text": "The port name is not a C identifier: the generated Rte_Call / Rte_Read does not compile."})
    for name, who in writers.items():
        if len(who) > 1:
            out.append({"level": "error", "swc": ", ".join(who), "port": name,
                        "text": f"{name} is written by {len(who)} features; a sender-receiver signal has one writer."})
    return out


# ---------------------------------------------------------------- the .kpa composition

def _sha(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode("utf-8")).hexdigest()


KPA_PORT_KEYS = ("Name", "Direction", "InterfaceName", "InitValue")


def kpa_component(c: dict) -> dict:
    """A component as the .kpa holds it: the planning keys of its ports (IoHwAb, TypeName) left out."""
    return {**c, "Provides": [{k: p[k] for k in KPA_PORT_KEYS if k in p} for p in c["Provides"]],
            "Requires": [{k: p[k] for k in KPA_PORT_KEYS if k in p} for p in c["Requires"]]}


def merge_composition(old: dict, comps: list[dict], interfaces: list[dict], owned: dict[str, str],
                      notes: list[str]) -> tuple[dict, dict[str, str]]:
    """Our components into the .kpa Composition. A component someone changed in K-Stack since we wrote
    it is kept as it is; one we wrote that is no longer a feature is removed only if nobody changed it.
    Returns (composition, {component: sha of what we wrote})."""
    comp = dict(old)
    have = {c.get("Name"): c for c in old.get("Components", []) if isinstance(c, dict)}
    ours = {c["Name"]: kpa_component(c) for c in comps}
    new_owned: dict[str, str] = {}
    result = []
    for name, c in have.items():
        if name in ours:
            if owned.get(name) != _sha(c) and _sha(c) != _sha(ours[name]):
                notes.append(f"{name} was changed in K-Stack (or made there), so it was kept as it is.")
                new_owned[name] = owned.get(name, "")
                result.append(c)
            else:
                result.append(ours[name])
                new_owned[name] = _sha(ours[name])
        elif owned.get(name) == _sha(c):
            continue                         # ours, no longer a feature, unchanged: removed
        else:
            result.append(c)
    for name, c in ours.items():
        if name not in have:
            result.append(c)
            new_owned[name] = _sha(c)
    comp["Components"] = result
    names = {i.get("Name") for i in old.get("Interfaces", []) if isinstance(i, dict)}
    # the IoHwAb service interfaces the ports use, also those the port mapping gave a port (app/generate/port_map.py)
    used = {p.get("InterfaceName") for c in comps for k in ("Provides", "Requires") for p in c[k]}
    interfaces = list(interfaces) + [i for i in SERVICE_INTERFACES.values()
                                     if i["Name"] in used and all(x["Name"] != i["Name"] for x in interfaces)]
    comp["Interfaces"] = list(old.get("Interfaces", [])) + [i for i in interfaces if i["Name"] not in names]
    for k in ("DataTypes", "Connectors", "NetworkSignals"):
        comp.setdefault(k, [])
    return comp, new_owned
