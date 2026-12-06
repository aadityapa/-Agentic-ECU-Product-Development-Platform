"""K-Stack pin-mapping (Port) and Dio configuration from the wizard's hardware.

The wizard knows which connector pins the engineer uses. The HSIS of each
Karnex board says which MCU pad drives each board signal, in which direction
and with which mux function. This module joins the two and writes the result
in the K-Stack Configurator's ModuleDto XML schema (Config/Port.xml,
Config/Dio.xml), so the pin mapping module opens already filled in.

For the ABS board (NXP S32K144, LQFP100) the pad names, PortPinId values and
the per-pad mux lists are K-Stack's own (taken from a Configurator project).
For the other boards K-Stack's device database was not available, so the
pins are keyed by the package pin / ball number from the HSIS.
"""
from __future__ import annotations

import re
from xml.sax.saxutils import escape

from app.data.karnex_variants import CCM_ACTUATORS, CCM_FANS, CCM_HS_ORDER, connectors_for
from app.data.mcu_pins import MCU_PINS, S32K144_LQFP100, S32K144_PADS, mcu_pins_for
from app.models.ecu_select import HardwareSetup, IoRequirement
from app.models.workspace import PortPinPlan

_GENERIC = {"gpio", "digital input", "digital out", "digital output", "-", "", "spi in"}
_RESERVED_USE = {"osc in", "reset input", "swclk", "swdio", "vddcore", "supply input", "0v",
                 "3.3v supply", "vdd", "avdd", "vrefh", "vrefl", "vss", "xtal", "power supply", "power",
                 "gnd", "avref", "clock in", "clk_in", "clk_out", "jtag", "debug",
                 "porst", "5v"}
_RESERVED_SIG = re.compile(
    r"^(JTAG|XTAL|RESET|PORST|TRST|DAP|TOOL|HWCFG|ESR|VDD|VSS|VAREF|VAGND|EREGC|EVDD|"
    r"PHYRESREF|VAGATE|VGATE|GND|\d+V)", re.I)

_ABS_VALVE = {"IV_LF": 1, "OV_LF": 2, "IV_RF": 3, "OV_RF": 4,
              "IV_LR": 5, "OV_LR": 6, "IV_RR": 7, "OV_RR": 8}
_ABS_WHEEL = {"LF": 1, "RF": 2, "LR": 3, "RR": 4}


def classify_signal(signal: str, used_as: str = "", direction: str = "") -> tuple[str, int, str]:
    """(kind, channel, role) of one HSIS MCU row.

    role is "channel" (belongs to one connector channel), "system" (always
    needed on the board) or "reserved" (supply, clock, debug — not a port pin).
    """
    s = re.sub(r"[\s-]+", "_", signal.strip()).upper().replace("__", "_")
    if (used_as.strip().lower() in _RESERVED_USE or "power" in direction.lower()
            or _RESERVED_SIG.match(s)):
        return "reserved", 0, "reserved"

    # --- CCM ECU ---
    m = re.match(r"^ACT_PT_([A-Z]+)_ANI", s)
    if m and m.group(1) in CCM_ACTUATORS:
        return "ai", CCM_ACTUATORS.index(m.group(1)) + 1, "channel"
    m = re.match(r"^HSS\d_([A-Z]+)_CTRL", s) or re.match(r"^(FTXV|RTXV)_(CTRL|FF)", s)
    if m and m.group(1) in CCM_HS_ORDER:
        return "hsOut", CCM_HS_ORDER.index(m.group(1)) + 1, "channel"
    m = re.match(r"^FAN_(BK|FR)_PWM", s)
    if m:
        return "pwmOut", CCM_FANS.index(m.group(1)) + 1, "channel"
    m = re.match(r"^FAN_(BK|FR)_FF", s)
    if m:
        return "di", CCM_FANS.index(m.group(1)) + 1, "channel"
    if re.match(r"^HB\d?_", s):
        return "hbridge", 0, "channel"       # bridge-driver SPI: any actuator in use
    m = re.match(r"^CAN(\d)_N?(STB|EN|FF)", s)
    if m:
        return "can", int(m.group(1)), "channel"

    m = re.match(r"^(IV|OV)_(LF|RF|LR|RR)_", s)
    if m:
        return "hsOut", _ABS_VALVE[f"{m.group(1)}_{m.group(2)}"], "channel"
    m = re.match(r"^HSA_SOLENOID_(FRONT|REAR)", s)
    if m:
        return "hsOut", 9 if m.group(1) == "FRONT" else 10, "channel"
    if s.startswith("RETARDER"):
        return "hsOut", 11, "channel"
    if s.startswith("TIL"):
        return "hsOut", 12, "channel"
    m = re.match(r"^WSS_(LF|RF|LR|RR)", s)
    if m:
        return "wss", _ABS_WHEEL[m.group(1)], "channel"
    if s.startswith("HSA_SW"):
        return "di", 1, "channel"
    if s.startswith("XKBR"):
        return "di", 2, "channel"
    if s.startswith("PRESSURE"):
        return "ai", 1, "channel"

    # boards proposed from the requirements name their own PWM and wheel-speed pins like this
    m = re.match(r"^PWM_UC_(\d+)", s)
    if m:
        return "pwmOut", int(m.group(1)), "channel"
    m = re.match(r"^WSS_UC_(\d+)", s)
    if m:
        return "wss", int(m.group(1)), "channel"
    m = re.match(r"^DI_UC_IP(\d+)", s)
    if m:
        return "di", int(m.group(1)), "channel"
    m = re.match(r"^DO_UC_(\d+)$", s) or re.match(r"^OUT_(\d+)_ERROR_FB", s)
    if m:
        return "hsOut", int(m.group(1)), "channel"
    m = re.match(r"^LS_DO_UC_(\d+)", s)
    if m:
        return "lsOut", int(m.group(1)), "channel"
    m = (re.match(r"^DO_UC_M(\d)_\d", s) or re.match(r"^DO_UC_SEL_M(\d)", s)
         or re.match(r"^PWM_OUT_M(\d)", s) or re.match(r"^ADC_IN_UC_M(\d)", s))
    if m:
        return "hbridge", int(m.group(1)), "channel"
    m = re.match(r"^ANI_UC_IN_(\d+)", s)
    if m:
        return "ai", int(m.group(1)), "channel"
    if s.startswith("MUX"):
        return "ai", 0, "channel"            # analogue multiplexer: any AI in use
    m = re.match(r"^CAN(\d)_(TX|RX|SPI)", s)
    if m:
        return "can", int(m.group(1)), "channel"
    m = re.match(r"^LIN(\d)_", s)
    if m:
        return "lin", int(m.group(1)), "channel"
    if s.startswith("KLINE"):
        return "kline", 0, "channel"
    if s.startswith("FLEX"):
        return "flexray", 0, "channel"
    if s.startswith("ETH"):
        return "ethernet", 0, "channel"
    return "system", 0, "system"


def _direction(signal: str, text: str) -> str:
    s, t = signal.upper(), text.lower()
    if re.search(r"(_RX|RXD|_SDI$|_FB|SENSE|_IN_UC)", s):
        return "IN"
    if "/" in t:
        return "IN"                          # bidirectional: starts as input
    if "out" in t:
        return "OUT"
    if t.strip() in ("-", "") and s.endswith("_EN"):
        return "OUT"
    return "IN"


def _function(used_as: str) -> str:
    u = used_as.strip()
    if u.lower() in _GENERIC or re.match(r"^PT[A-E]\d+$", u):
        return "GPIO"
    return re.sub(r"[\s-]+", "_", u)


def used_channels(variant_id: str, hardware: HardwareSetup | None,
                  req: IoRequirement | None) -> tuple[set[tuple[str, int]], dict]:
    """Channels the engineer uses: {(kind, order)} and, per channel, the
    connector pins and signal name. Falls back to the first N channels of each
    kind when no per-pin setup was saved."""
    native: dict[tuple[str, str], dict] = {}
    by_kind: dict[str, list[int]] = {}
    for c in connectors_for(variant_id):
        for b in c["blocks"]:
            for p in b["pins"]:
                for key in (f'{b["prefix"]}{p["pin"]}', p["pin"]):
                    native.setdefault((c["id"], key), p)
                if p["kind"] not in ("nc", "gnd", "power", "ign", "supply"):
                    by_kind.setdefault(p["kind"], [])
                    if p["order"] not in by_kind[p["kind"]]:
                        by_kind[p["kind"]].append(p["order"])
    used: set[tuple[str, int]] = set()
    info: dict[tuple[str, int], dict] = {}
    pins = list(hardware.pins) if hardware else []
    for ps in pins:
        p = native.get((ps.connector, ps.pin))
        if not p:
            continue
        key = (p["kind"], p["order"])
        used.add(key)
        d = info.setdefault(key, {"pins": [], "label": ""})
        d["pins"].append(f"{ps.connector}.{ps.pin}")
        if ps.label and ps.label != ps.boardSignal and not d["label"]:
            d["label"] = ps.label
    if not pins and req is not None:
        want = {"di": req.di, "ai": req.ai, "wss": req.wss, "hsOut": req.hsOut,
                "lsOut": req.lsOut, "pwmOut": getattr(req, "pwmOut", 0),
                "hbridge": req.hbridge + (0 if "pwmOut" in by_kind else getattr(req, "pwmOut", 0)),
                "can": req.can, "lin": req.lin, "kline": req.kline, "flexray": req.flexray}
        for kind, n in want.items():
            for order in sorted(by_kind.get(kind, []))[: max(0, n)]:
                used.add((kind, order))
    if req is not None and req.ethernet > 0:
        used.add(("ethernet", 0))
    return used, info


def d_label(d) -> str:
    """One line for an accepted deviation: what was put where, and why it matters."""
    what = "Not recognised" if d.signalKind == "other" else d.signalKind
    return f"{d.signal} ({what}) on a {d.channelKind} pin, accepted. {d.note}".strip()


def plan_port(variant_id: str, hardware: HardwareSetup | None = None,
              req: IoRequirement | None = None) -> list[PortPinPlan]:
    used, info = used_channels(variant_id, hardware, req)
    devs = list(hardware.deviations) if hardware else []
    rows: list[PortPinPlan] = []
    seen_pads: set[str] = set()
    for pin, signal, used_as, desc, direction in mcu_pins_for(variant_id):
        kind, ch, role = classify_signal(signal, used_as, direction)
        if role == "reserved":
            continue
        if variant_id == "abs":
            pad = S32K144_LQFP100.get(int(pin), "")
            if not pad.startswith("PT"):
                continue
            known = S32K144_PADS[pad][1]
        elif variant_id == "high":
            pad, known = pin, None           # BGA ball name
        else:
            pad, known = f"PIN{pin}", None
        if pad in seen_pads:
            continue
        seen_pads.add(pad)

        if role == "system":
            is_used = True
        elif ch == 0:
            # shared by every channel of its kind (analog mux, bridge-driver SPI)
            is_used = any(k == kind for k, _ in used)
        else:
            is_used = (kind, ch) in used
        fn = _function(used_as)
        d = _direction(signal, direction)
        mode, mux, mode_known = "GPIO", "", True
        if is_used and fn != "GPIO":
            mode = mux = fn
            # the HSIS function is always set; flag it when K-Stack's own pad
            # list does not offer it, so the engineer confirms it there
            mode_known = known is None or fn in known
        meta = info.get((kind, ch), {})
        dev = next((d for d in devs if is_used and set(d.pins) & set(meta.get("pins", []))), None)
        rows.append(PortPinPlan(
            deviation=f"{d_label(dev)}" if dev else "",
            mcuPin=pin, pad=pad, signal=signal, function=used_as, description=desc,
            kind=kind, channel=ch, role=role, used=is_used, direction=d,
            mode=mode, muxSignal=mux, level="LOW", modeKnown=mode_known,
            connector=", ".join(meta.get("pins", [])), label=meta.get("label", "")))
    return rows


# ------------------------------- XML writers -------------------------------
def _param(name: str, kind: int, value: str, meta: str = "", literals: list[str] | None = None,
           label: str = "", desc: str = "", ind: str = "            ") -> str:
    lits = ""
    if literals:
        lits = ("\n" + "".join(f"{ind}    <string>{escape(x)}</string>\n" for x in literals) + f"{ind}  ")
    out = (f"{ind}<ParamDto>\n{ind}  <Name>{name}</Name>\n{ind}  <Kind>{kind}</Kind>\n"
           + (f"{ind}  <Value>{escape(value)}</Value>\n" if value != "" else f"{ind}  <Value />\n")
           + (f"{ind}  <Meta>{escape(meta)}</Meta>\n" if meta else f"{ind}  <Meta />\n")
           + (f"{ind}  <EnumLiterals>{lits}</EnumLiterals>\n" if literals else f"{ind}  <EnumLiterals />\n")
           + f"{ind}  <Required>false</Required>\n{ind}  <Label>{escape(label or name)}</Label>\n")
    if desc:
        out += f"{ind}  <Description>{escape(desc)}</Description>\n"
    return out + f"{ind}</ParamDto>\n"


def _header(name: str, layer: str = "MCAL") -> str:
    return ('<?xml version="1.0" encoding="utf-8"?>\n'
            '<ModuleDto xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
            'xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n'
            f"  <ShortName>{name}</ShortName>\n"
            f"  <DefinitionRef>/AUTOSAR/EcucDefs/{name}</DefinitionRef>\n"
            f"  <Layer>{layer}</Layer>\n  <Status>2</Status>\n"
            "  <Variant>VARIANT-POST-BUILD</Variant>\n  <Containers>\n")


def _general(name: str, params: list[tuple[str, str]]) -> str:
    ps = "".join(_param(n, 0, v, "boolean", label=_label(n), ind="        ") for n, v in params)
    return (f"    <ContainerDto>\n      <ShortName>{name}</ShortName>\n      <DefinitionPath />\n"
            "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
            f"      <Params>\n{ps}      </Params>\n      <Refs />\n      <Subs />\n    </ContainerDto>\n")


def _label(name: str) -> str:
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name)


def _port_pin(pad: str, pid: int | None, row: PortPinPlan | None, all_pads: list[str],
              modes: list[str], package: str, short: str = "", mode: str = "") -> str:
    direction = f"PORT_PIN_{row.direction}" if row else "PORT_PIN_IN"
    mode = mode or (row.mode if row else "GPIO")
    mux = row.muxSignal if row else ""
    level = f"PORT_PIN_LEVEL_{row.level}" if row else "PORT_PIN_LEVEL_LOW"
    changeable = "True" if row and "/" in row.function else "False"
    what = f"Physical pin {pad} on package {package}."
    if row:
        what += f" {row.signal}" + (f" ({row.label})" if row.label else "")
        what += f" - {row.description}." if row.description else "."
        if row.connector:
            what += f" Connector {row.connector}."
        if not row.used:
            what += " Not used by this project."
    lit_modes = list(dict.fromkeys([*modes, mode]))
    ps = (_param("PortPinId", 1, "" if pid is None else str(pid), "uint16", all_pads, "Port Pin Id",
                 None if pid is not None else "Left to K-Stack's device data: the pad is known only by its package ball.")
          + _param("PortPinDirection", 4, direction, "", ["PORT_PIN_IN", "PORT_PIN_OUT"], "Port Pin Direction")
          + _param("PortPinMode", 4, mode, "", lit_modes, "Port Pin Mode",
                   f"Mux function of pad {pad} — only the functions this pad can route.")
          + _param("PortPinLevelValue", 4, level, "", ["PORT_PIN_LEVEL_LOW", "PORT_PIN_LEVEL_HIGH"],
                   "Port Pin Level Value")
          + _param("PortPinDirectionChangeable", 0, changeable, "", None, "Port Pin Direction Changeable")
          + _param("PortPinModeChangeable", 0, "False", "", None, "Port Pin Mode Changeable")
          + _param("PortPinMuxSignal", 5, mux, "", None, "Port Pin Mux Signal",
                   "Pin Mux owner — the peripheral instance and signal this pad is routed to."))
    return ("        <ContainerDto>\n"
            f"          <ShortName>{short or 'PortPin_' + pad}</ShortName>\n"
            "          <DefinitionPath>/AUTOSAR/EcucDefs/Port/PortConfigSet/PortPin</DefinitionPath>\n"
            "          <IsList>true</IsList>\n"
            f"          <Badge>{pad}</Badge>\n"
            f"          <Description>{escape(what)}</Description>\n"
            "          <LowerMult>0</LowerMult>\n          <UpperMult>2147483647</UpperMult>\n"
            "          <Origin>device:port</Origin>\n"
            f"          <Params>\n{ps}          </Params>\n          <Refs />\n          <Subs />\n"
            "        </ContainerDto>\n")


def port_xml(variant_id: str, plan: list[PortPinPlan], package: str = "") -> str:
    by_pad = {r.pad: r for r in plan}
    if variant_id == "abs":
        pads = [(p, S32K144_PADS[p][0], S32K144_PADS[p][1]) for p in S32K144_PADS]
        package = package or "LQFP100"
    else:
        # K-Stack names a pin after the board signal the HSIS gives its pad (PortPin_DO_uC_SEL_M4, badge P67)
        # and keeps the pad's port, id and mux list in its own device data. The same names here make the
        # values land in K-Stack's own pins; an id is only written when the pad's port name is known.
        names = [r.pad for r in plan]
        shorts = port_pin_names(plan)
        body = "".join(_port_pin(r.pad, (pp[1] if (pp := pad_port(r.pad, r.mcuPin)) else None), r, names,
                                 list(dict.fromkeys(["GPIO", "PERIPHERAL", "ANALOG", kstack_mode(r)])),
                                 package or "package", shorts[i], kstack_mode(r))
                       for i, r in enumerate(plan))
        pads = []
    names = [p for p, _, _ in pads]
    if pads:
        body = "".join(_port_pin(p, pid, by_pad.get(p), names, modes, package or "package")
                       for p, pid, modes in pads)
    return (_header("Port")
            + _general("PortGeneral", [("PortDevErrorDetect", "False"), ("PortSetPinDirectionApi", "True"),
                                       ("PortSetPinModeApi", "True"), ("PortVersionInfoApi", "False")])
            + "    <ContainerDto>\n      <ShortName>PortConfigSet</ShortName>\n      <DefinitionPath />\n"
              "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
              "      <Params />\n      <Refs />\n      <Subs>\n"
            + body + "      </Subs>\n    </ContainerDto>\n  </Containers>\n</ModuleDto>\n")


def _c_name(text: str) -> str:
    return re.sub(r"_+", "_", re.sub(r"[^A-Za-z0-9]", "_", text)).strip("_") or "Signal"


def _unique(names: list[str], pads: list[str]) -> list[str]:
    """Names made unique: a repeat gets its pad, then a number."""
    seen: dict[str, int] = {}
    for n in names:
        seen[n] = seen.get(n, 0) + 1
    out, taken = [], set()
    for n, pad in zip(names, pads):
        name = f"{n}_{_c_name(pad)}" if seen[n] > 1 else n
        m, k = name, 2
        while m in taken:
            m, k = f"{name}_{k}", k + 1
        taken.add(m)
        out.append(m)
    return out


def port_pin_names(plan: list[PortPinPlan]) -> list[str]:
    """K-Stack's names of the Port pins of a board from an HSIS: PortPin_<board signal of the pad>."""
    return ["PortPin_" + n for n in _unique([_c_name(r.signal or r.pad) for r in plan], [r.pad for r in plan])]


def kstack_mode(r: PortPinPlan) -> str:
    """The pad's mode as K-Stack lists it: GPIO, ANALOG (an ADC input) or PERIPHERAL (the mux function)."""
    if r.mode == "GPIO" or not (r.muxSignal or r.mode):
        return "GPIO"
    if r.kind == "ai" or re.search(r"(^|[_#])(ADC|VADC|TMADC|EVADC|DSADC|AN|ANI)\d*", f"{r.muxSignal} {r.mode}", re.I):
        return "ANALOG"
    return "PERIPHERAL"


_NETWORK = re.compile(r"(^|_)(CAN|LIN)\d*(_?(H|L|HI|LO|HIGH|LOW|BUS))?$", re.I)


def is_network_pin(r: PortPinPlan) -> bool:
    """A bus wire (CAN_H / CAN_L, a LIN bus line): it belongs to a transceiver, never to Dio."""
    return any(_NETWORK.search(re.sub(r"[\s-]+", "_", t.strip())) for t in (r.label, r.signal) if t)


_BALLS: dict[str, str] | None = None


def ball_ports() -> dict[str, str]:
    """Package ball -> port pin (L1 -> P00.0) of the BGA boards, from app/data/pinmaps/*.csv (ball,port)."""
    global _BALLS
    if _BALLS is None:
        from pathlib import Path

        _BALLS = {}
        for f in sorted((Path(__file__).resolve().parent.parent / "data" / "pinmaps").glob("*.csv")):
            for line in f.read_text(encoding="utf-8-sig").splitlines():
                parts = [x.strip() for x in line.split(",")]
                if len(parts) >= 2 and not line.lstrip().startswith("#") and re.fullmatch(r"P\d{1,2}[._]\d{1,2}", parts[1], re.I):
                    _BALLS[parts[0].upper()] = parts[1].upper().replace("_", ".")
    return _BALLS


def port_pin_of(*names: str) -> str:
    """The port pin name of a pad as K-Stack names it (P00_0), by its port name or its ball; "" when unknown."""
    pp = pad_port(*names)
    return f"{pp[2]}_{pp[1]}" if pp and pp[2].startswith("P") and not pp[2].startswith("PT") else (f"{pp[2]}{pp[1]}" if pp else "")


def pad_port(*names: str) -> tuple[int, int, str] | None:
    """(port, bit, port label) of a pad by its port name: PTA0 (S32K), P00.0 / P00_0 (AURIX), or by its
    package ball through the ball table (L1 -> P00.0). None when the ball is not in the table."""
    for n in names:
        b = ball_ports().get((n or "").strip().upper())
        if b:
            names = (*names, b)
            break
    for n in names:
        m = re.fullmatch(r"PT([A-E])(\d+)", (n or "").strip(), re.I)
        if m:
            return ord(m.group(1).upper()) - 65, int(m.group(2)), f"PT{m.group(1).upper()}"
        m = re.fullmatch(r"P(\d{1,2})[._](\d{1,2})", (n or "").strip(), re.I)
        if m:
            return int(m.group(1)), int(m.group(2)), f"P{int(m.group(1)):02d}"
    return None


def dio_channels(plan: list[PortPinPlan]) -> list[dict]:
    """Every GPIO pad in use as one Dio channel, named per pad. A signal on several pads (a motor
    driver's enable, select and feedback) gets one channel per pad, the pad in its name. Bus wires
    are left out. The port and the channel id come from the pad's port name (PTA0 -> port 0, bit 0;
    P00.3 -> port 0, bit 3); a pad known only by its ball has port None until the package table is in."""
    rows = [r for r in plan if r.used and r.mode == "GPIO" and not is_network_pin(r)]
    # S32K pads (PTxx) carry the engineer's signal name; on a board from an HSIS K-Stack names each
    # channel after the board signal of its pad (DioChannel_DO_uC_SEL_M4), so the same name is used here
    bases = [_c_name(r.label or r.signal) if re.fullmatch(r"PT[A-E]\d+", r.pad) else _c_name(r.signal or r.label or r.pad)
             for r in rows]
    names = _unique(bases, [r.pad for r in rows])
    out: list[dict] = []
    for r, n in zip(rows, names):
        pp = pad_port(r.pad, r.mcuPin)
        out.append({"name": n, "port": pp[0] if pp else None, "bit": pp[1] if pp else None,
                    "portName": pp[2] if pp else "", "pad": r.pad, "direction": r.direction, "signal": r.signal})
    return out


def dio_pending(plan: list[PortPinPlan]) -> list[dict]:
    """The Dio channels that cannot be written yet: their pad's port is not known."""
    return [c for c in dio_channels(plan) if c["port"] is None]


def dio_xml(plan: list[PortPinPlan]) -> str:
    """Dio with one DioPort per MCU port in use and a channel per GPIO pad under its own port.
    Channels whose port is not known yet (see dio_pending) are not written."""
    ports: dict[int, list[dict]] = {}
    for ch in dio_channels(plan):
        if ch["port"] is not None:
            ports.setdefault(ch["port"], []).append(ch)
    base = "/AUTOSAR/EcucDefs/Dio/DioConfig"
    subs = ""
    for port in sorted(ports):
        chans = ""
        for ch in sorted(ports[port], key=lambda c: c["bit"]):
            chans += ("            <ContainerDto>\n"
                      f"              <ShortName>DioChannel_{ch['name']}</ShortName>\n"
                      f"              <DefinitionPath>{base}/DioPort/DioChannel</DefinitionPath>\n"
                      "              <IsList>true</IsList>\n"
                      f"              <Badge>{ch['pad']}</Badge>\n"
                      f"              <Description>{escape(ch['signal'])} on {ch['pad']} "
                      f"({'output' if ch['direction'] == 'OUT' else 'input'}).</Description>\n"
                      "              <LowerMult>0</LowerMult>\n              <UpperMult>2147483647</UpperMult>\n"
                      "              <Params>\n"
                      + _param("DioChannelId", 1, str(ch["bit"]), "uint8", None, "Dio Channel Id",
                               ind="                ")
                      + "              </Params>\n              <Refs />\n              <Subs />\n"
                        "            </ContainerDto>\n")
        label = ports[port][0]["portName"]
        short = f"DioPort_{port}" if label.startswith("PT") else f"DioPort_{label}"
        subs += ("        <ContainerDto>\n"
                 f"          <ShortName>{short}</ShortName>\n"
                 f"          <DefinitionPath>{base}/DioPort</DefinitionPath>\n"
                 "          <IsList>true</IsList>\n"
                 f"          <Badge>{label}</Badge>\n          <LowerMult>0</LowerMult>\n"
                 "          <UpperMult>2147483647</UpperMult>\n          <Params>\n"
                 + _param("DioPortId", 1, str(port), "uint8", None, "Dio Port Id")
                 + f"          </Params>\n          <Refs />\n          <Subs>\n{chans}          </Subs>\n"
                   "        </ContainerDto>\n")
    return (_header("Dio")
            + _general("DioGeneral", [("DioDevErrorDetect", "True"), ("DioFlipChannelApi", "True"),
                                      ("DioMaskedWritePortApi", "False"), ("DioVersionInfoApi", "False")])
            + "    <ContainerDto>\n      <ShortName>DioConfig</ShortName>\n"
              f"      <DefinitionPath>{base}</DefinitionPath>\n"
              "      <IsList>false</IsList>\n      <LowerMult>0</LowerMult>\n      <UpperMult>1</UpperMult>\n"
              "      <Params />\n      <Refs />\n"
            + (f"      <Subs>\n{subs}      </Subs>\n" if subs else "      <Subs />\n")
            + "    </ContainerDto>\n  </Containers>\n</ModuleDto>\n")


def pin_map_csv(plan: list[PortPinPlan]) -> str:
    lines = ["MCU pin,Pad,Board signal,Your signal,Connector,Kind,Used,Direction,Mode,Mux signal,Check"]
    for r in plan:
        cells = [r.mcuPin, r.pad, r.signal, r.label, r.connector.replace(",", ";"), r.kind,
                 "yes" if r.used else "no", r.direction, r.mode, r.muxSignal,
                 "" if r.modeKnown else "function not in K-Stack pad list - confirm"]
        lines.append(",".join('"%s"' % c.replace('"', "'") if " " in c or ";" in c else c for c in cells))
    return "\n".join(lines) + "\n"


def hsis_with_requirement(plan: list[PortPinPlan]) -> list[dict]:
    """The board's HSIS MCU pin table with the requirement's names written in (engineer's rule,
    2026-12-06): every pad a hardware signal was mapped to carries that signal's name (L1 LS_DO_uC_15
    -> L1 HW_BrakeLamp), with the port pin K-Stack knows it by and the Port pin name the push gives it."""
    shared: dict[str, int] = {}
    for r in plan:
        if r.used and r.label:
            shared[r.label] = shared.get(r.label, 0) + 1
    out = []
    for r in plan:
        named = bool(r.used and r.label)
        pin = (f"PortPin_{_c_name(r.label)}" + (f"_{_c_name(r.signal or r.pad)}" if shared[r.label] > 1 else "")) if named else ""
        out.append({"ball": r.mcuPin, "portPin": port_pin_of(r.pad, r.mcuPin), "name": r.label if named else r.signal,
                    "hsisSignal": r.signal, "usedAs": r.function, "description": r.description,
                    "direction": "Output" if r.direction == "OUT" else "Input", "kstackPin": pin,
                    "connector": r.connector})
    return out


def hsis_csv(plan: list[PortPinPlan]) -> str:
    """hsis_with_requirement as CSV, in the HSIS's own column order with the port pin and K-Stack name added."""
    import csv
    import io

    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["Pin No", "Port pin", "Signal Name", "HSIS Signal", "Used As", "Function Description", "Direction", "K-Stack Port pin", "Connector"])
    for r in hsis_with_requirement(plan):
        w.writerow([r["ball"], r["portPin"], r["name"], r["hsisSignal"], r["usedAs"], r["description"], r["direction"], r["kstackPin"], r["connector"]])
    return buf.getvalue()
