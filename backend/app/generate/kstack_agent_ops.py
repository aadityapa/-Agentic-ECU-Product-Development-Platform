"""The configuration AI Studio wrote for K-Stack, as operations for the KStack Local Agent.

AI Studio writes the hardware side of a K-Stack project itself (Port from the pin map, Dio, Adc and
the other MCAL modules from the HSIS and the peripheral settings). Through the agent the project is
made by K-Stack's own engine on the engineer's PC, so the same configuration is replayed there.

* Every container that carries something to send becomes an "insert" first, its parents before it
  (K-Stack refuses an insert of what its project already has, which is fine). A container that the
  file holds at the module's top but whose AUTOSAR definition sits deeper (``GptChannel_Main`` is a
  ``Gpt/GptChannelConfigSet/GptChannelConfiguration``) is sent under its real parents.
* Every value becomes a "set", every reference a "ref"; K-Stack checks each one as its own fields do.
* Only AUTOSAR parameters are sent: their names start with the module's name (``GptChannelMode``,
  ``McuInitClock``). Anything else (``Device``, ``Channels``, ``OsTickMs`` …, from older generic
  module files) is listed under "skipped" and not sent.

The communication and diagnostic modules are left out: K-Stack builds them from the databases.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path

# modules whose content comes from the hardware setup, in the order they depend on each other
HARDWARE = ("Mcu", "Port", "Dio", "Gpt", "Wdg", "Adc", "Pwm", "Icu", "Ocu", "Spi", "I2c", "Uart", "Fls", "Eep", "IoHwAb")
MAX_OPS = 6000


def _text(el, tag: str) -> str:
    return (el.findtext(tag) or "").strip()


def is_autosar_param(module: str, name: str) -> bool:
    """AUTOSAR parameter names start with their module's name (PortPinId, McuInitClock, IoHwAb…)."""
    return bool(name) and name.startswith(module)


def _defined(c, module: str) -> list[str]:
    """The container's definition below the module: /AUTOSAR/EcucDefs/Gpt/A/B -> [A, B]."""
    parts = [p for p in _text(c, "DefinitionPath").split("/") if p]
    return parts[parts.index(module) + 1:] if module in parts else []


def _walk(c, parent: str, depth: int, module: str, ops: list[dict], skipped: list[str]) -> None:
    name = _text(c, "ShortName")
    if not name:
        return
    defined = _defined(c, module)
    kind = defined[-1] if defined else name.split("_")[0]
    before: list[dict] = []
    if depth == 0 and len(defined) > 1:
        # written at the top of the module, defined deeper: send it under its real (single) parents
        for k in defined[:-1]:
            before.append({"op": "insert", "parent": parent, "type": k, "name": k})
            parent = f"{parent}/{k}"
    path = f"{parent}/{name}"
    mine: list[dict] = []
    for p in c.findall("./Params/ParamDto"):
        value = p.findtext("Value")
        pname = _text(p, "Name")
        if value is None or value.strip() == "":
            continue
        if not is_autosar_param(module, pname):
            skipped.append(f"{path}/{pname}")
            continue
        mine.append({"op": "set", "path": path, "name": pname, "value": value.strip()})
    for r in c.findall("./Refs/RefDto"):
        target = _text(r, "Target")
        if target:
            mine.append({"op": "ref", "path": path, "name": _text(r, "Name"), "target": target})
    for s in c.findall("./Subs/ContainerDto"):
        _walk(s, path, depth + 1, module, mine, skipped)
    if mine:                     # an empty container is left to K-Stack
        ops += before + [{"op": "insert", "parent": parent, "type": kind, "name": name}] + mine


PIN_PREFIX = "PortPin_"                      # engineer's choice: keep K-Stack's prefix (PortPin_HW_BrakeLamp)


def port_pins(cfg_dir: Path, plan: list | None = None) -> list[dict]:
    """The Port pins AI Studio assigned, with what identifies each one's pad: the page finds K-Stack's own
    pin for that pad (K-Stack creates every pin of the MCU when the device is chosen, and a port takes no
    more pins than it has), renames it to the assignment and configures it, instead of adding a pin.
    [{"name": "PortPin_DO_uC_SEL_M4", "rename": "PortPin_HW_Drl", "pad": "A6", "port": "P00_0" | "", "keys": […]}]"""
    from app.generate.kstack_port import _c_name, port_pin_of

    f = cfg_dir / "Port.xml"
    if not f.is_file():
        return []
    try:
        root = ET.fromstring(f.read_text(encoding="utf-8-sig"))
    except (ET.ParseError, OSError):
        return []
    by_pad = {r.pad: r for r in plan or []}
    shared: dict[str, int] = {}                     # a signal on several pads: each pin also carries its board signal
    for r in plan or []:
        if r.used and r.label:
            shared[r.label] = shared.get(r.label, 0) + 1
    out = []
    for c in root.iter("ContainerDto"):
        name = _text(c, "ShortName")
        if not name.startswith("PortPin_"):
            continue
        pad = _text(c, "Badge")
        r = by_pad.get(pad)
        keys = [name[len("PortPin_"):], pad]
        if r is not None:
            keys += [r.mcuPin, r.signal]
            if r.used and r.label:
                keys.append(r.label)
        port = port_pin_of(pad, r.mcuPin if r is not None else "")
        if port:
            keys.append(port)                       # K-Stack's own pin of this pad: PortPin_P00_0
        # the pin is renamed to the requirement's name of its signal (PortPin_HW_BrakeLamp, engineer's rule)
        rename = name
        if r is not None and r.used and r.label:
            rename = f"{PIN_PREFIX}{_c_name(r.label)}" + (f"_{_c_name(r.signal or pad)}" if shared[r.label] > 1 else "")
        # what the pad is for, so the page can route it with K-Stack's device knowledge (the pad's own functions)
        use = ""
        if r is not None and r.used:
            use = "analog" if r.kind == "ai" or r.mode == "ANALOG" else ("gpio" if r.mode == "GPIO" else "peripheral")
        out.append({"name": name, "rename": rename, "pad": pad, "port": port, "keys": list(dict.fromkeys(k for k in keys if k)),
                    "use": use, "function": (r.muxSignal or r.function) if r is not None and use == "peripheral" else "",
                    "direction": (r.direction if r is not None else "")})
    return out


def dio_asks(plan: list, port_pin_of: dict[str, str]) -> list[dict]:
    """The Dio channel each GPIO pad needs, with the Port pin of its pad: the page renames K-Stack's channel
    for that pin, or creates it under the Dio port of that pin (the port first when K-Stack has none).
    [{"name": "DioChannel_DO_uC_7", "pad": "P02.5", "portPin": "PortPin_DO_uC_7", "port": [2, 5, "P02"] | None, "keys": […]}]"""
    from app.generate.kstack_port import dio_channels, pad_port

    rows = {r.pad: r for r in plan or []}
    out = []
    for c in dio_channels(plan or []):
        r = rows.get(c["pad"])
        pp = pad_port(c["pad"], r.mcuPin if r else "")
        keys = [c["name"], c["pad"], c["signal"]] + ([r.mcuPin] if r else [])
        out.append({"name": f"DioChannel_{c['name']}", "pad": c["pad"], "portPin": port_pin_of.get(c["pad"], ""),
                    "port": list(pp) if pp else None, "keys": list(dict.fromkeys(k for k in keys if k))})
    return out


def adc_asks(plan: list, port_pin_of: dict[str, str]) -> list[dict]:
    """The Adc channel each analog hardware signal needs, from the pad it is mapped to on the connector.
    "name" is K-Stack's device name of the channel when it is known (AdcChannel_ADC0_ANI2, the name the
    IoHwAb entries point at), else "" (TC4x: the page finds K-Stack's channel for the pad, or names a new one
    after the pad's analog input). [{"signal", "pad", "mux", "portPin", "name", "unit", "keys"}]"""
    try:
        from app.generate.kstack_autoconfig import adc_channel
    except ImportError:                                     # pragma: no cover - older tree
        def adc_channel(_r):
            return None
    out = []
    for r in plan or []:
        if not (r.used and r.role == "channel" and r.label and r.kind == "ai"):
            continue
        hit = adc_channel(r)
        mux = (r.muxSignal or r.mode or "").strip()
        unit = re.search(r"(TMADC\d+|EVADC_?G\d+|VADC_?G\d+|DSADC\d+|ADC\d+)", mux.upper())
        keys = [mux, r.signal, r.pad, r.mcuPin, r.label] + ([hit[1], hit[1].replace("AdcChannel_", "")] if hit else [])
        out.append({"signal": r.label, "pad": r.pad, "mux": mux, "portPin": port_pin_of.get(r.pad, ""),
                    "name": hit[1] if hit else "", "unit": f"ADC{hit[0]}" if hit else (unit.group(1) if unit else ""),
                    "keys": list(dict.fromkeys(k for k in keys if k))})
    return out


def ops_from_config(cfg_dir: Path, modules: list[str] | None = None) -> dict:
    """{"modules", "operations", "truncated", "skipped"} for the hardware modules found in cfg_dir."""
    ops: list[dict] = []
    skipped: list[str] = []
    done: list[str] = []
    for mod in HARDWARE:
        f = cfg_dir / f"{mod}.xml"
        if (modules is not None and mod not in modules) or not f.is_file():
            continue
        try:
            root = ET.fromstring(f.read_text(encoding="utf-8-sig"))
        except (ET.ParseError, OSError):
            continue
        before = len(ops)
        for c in root.findall("./Containers/ContainerDto"):
            _walk(c, mod, 0, mod, ops, skipped)
        if len(ops) > before:
            done.append(mod)
    return {"modules": done, "operations": ops[:MAX_OPS], "truncated": len(ops) > MAX_OPS, "skipped": skipped}
