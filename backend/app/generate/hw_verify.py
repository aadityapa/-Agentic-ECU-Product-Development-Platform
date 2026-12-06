"""Check the hardware modules of a K-Stack configuration against the requirement, value by value.

The requirement is what the documents state about each finalized hardware signal (its kind, active
level, ADC resolution, debounce, value at start-up, PWM frequency …) and where the engineer mapped it
(the MCU pad from the HSIS). The configuration is a snapshot of K-Stack's modules: read from K-Stack
through the KStack Local Agent, or from the Config/*.xml files of a project on disk.

Checked: Port (direction, mode, level at start-up of each signal's pad), Dio (a channel for every
digital signal), Adc (resolution, a channel for every analog signal, in a group), IoHwAb (an entry of
the right type per signal, active level, debounce, start-up value, raw range), Mcu (a clock reference,
within what the device allows) and the clock references of the other modules (every reference
resolves; CAN bit timing reaches the bit rate exactly at that clock).

Every finding says what the requirement states, what K-Stack has, and why. Where the right value is
certain the finding carries a fix (a value to set, or an entry to add); the rest is for the engineer.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

from app.models.ecu_select import EcuSelection, RequirementSignal
from app.generate.kstack_port import pad_port
from app.models.workspace import PortPinPlan

MODULES = ("Port", "Dio", "Adc", "IoHwAb", "Mcu", "Can", "Gpt", "Pwm", "Icu")
INPUTS = ("di", "ai", "wss")
OUTPUTS = ("hsOut", "lsOut", "pwmOut", "hbridge")
# fastest core clock each device family allows (Hz)
DEVICE_MAX = (("TC4", 500e6), ("TC3", 300e6), ("TC2", 300e6), ("S32K14", 112e6), ("S32K3", 240e6),
              ("RH850", 240e6), ("R7F", 240e6), ("SAM", 120e6))


# ---------------------------------------------------------------- the configuration

@dataclass
class Container:
    path: str
    type: str                          # last segment of its definition: PortPin, AdcChannel …
    name: str
    params: dict[str, str] | None = None   # None: not read yet
    refs: dict[str, str] = field(default_factory=dict)


def snapshot_from_dict(data: dict) -> dict[str, list[Container]]:
    """{"Port": [{"path", "type", "name", "params"?, "refs"?}, …], …} → containers per module."""
    out: dict[str, list[Container]] = {}
    for mod, items in (data or {}).items():
        out[mod] = [Container(path=str(i.get("path", "")), type=str(i.get("type", "")), name=str(i.get("name", "")),
                              params=None if i.get("params") is None else {str(k): "" if v is None else str(v) for k, v in i["params"].items()},
                              refs={str(k): str(v) for k, v in (i.get("refs") or {}).items()})
                    for i in items or [] if isinstance(i, dict)]
    return out


def snapshot_from_config(cfg_dir: Path, modules: tuple[str, ...] = MODULES) -> dict[str, list[Container]]:
    """The same snapshot from K-Stack's saved module files (ModuleDto XML)."""
    out: dict[str, list[Container]] = {}
    for mod in modules:
        f = cfg_dir / f"{mod}.xml"
        if not f.is_file():
            continue
        try:
            root = ET.fromstring(f.read_text(encoding="utf-8-sig"))
        except (ET.ParseError, OSError):
            continue
        items: list[Container] = []

        def walk(c, parent: str) -> None:
            name = (c.findtext("ShortName") or "").strip()
            if not name:
                return
            path = f"{parent}/{name}"
            kind = (c.findtext("DefinitionPath") or "").strip().rstrip("/").split("/")[-1] or name.split("_")[0]
            params = {(p.findtext("Name") or "").strip(): (p.findtext("Value") or "").strip() for p in c.findall("./Params/ParamDto")}
            refs = {(r.findtext("Name") or "").strip(): (r.findtext("Target") or "").strip() for r in c.findall("./Refs/RefDto")}
            items.append(Container(path=path, type=kind, name=name, params=params, refs=refs))
            for s in list(c.findall("./Subs/ContainerDto")) + list(c.findall("./SubContainers/ContainerDto")):
                walk(s, path)

        for c in root.findall("./Containers/ContainerDto"):
            walk(c, mod)
        out[mod] = items
    return out


# ---------------------------------------------------------------- what the requirement says

def _num(text: str) -> float | None:
    m = re.search(r"-?\d+(?:\.\d+)?", text or "")
    return float(m.group()) if m else None


def active_level(s: RequirementSignal) -> str | None:
    # the document's words only: the option is the wizard's default for the kind, not a statement
    t = f"{s.spec.get('type', '')} {s.details}".lower()
    if re.search(r"active[\s-]*low|low[\s-]*active|inverted", t):
        return "low"
    if re.search(r"active[\s-]*high|high[\s-]*active", t):
        return "high"
    return None


def adc_bits(s: RequirementSignal) -> int | None:
    m = re.search(r"(\d{1,2})\s*-?\s*bit", f"{s.spec.get('type', '')} {s.details}", re.I)
    return int(m.group(1)) if m and 6 <= int(m.group(1)) <= 16 else None


def periods_ms(s: RequirementSignal) -> tuple[float | None, float | None]:
    """(sampling period, debounce time) in ms, as the table states them."""
    t = s.spec.get("sampling", "")
    first = re.match(r"\s*(\d+(?:\.\d+)?)\s*ms", t)
    deb = re.search(r"debounce\w*\s*(\d+(?:\.\d+)?)\s*ms", t, re.I)
    return (float(first.group(1)) if first else None), (float(deb.group(1)) if deb else None)


def pwm_hz(s: RequirementSignal) -> float | None:
    m = re.search(r"(\d+(?:\.\d+)?)\s*(k)?hz", f"{s.spec.get('type', '')} {s.details}", re.I)
    return float(m.group(1)) * (1000 if m.group(2) else 1) if m else None


def starts_on(s: RequirementSignal) -> bool | None:
    v = (s.spec.get("init") or "").strip().lower()
    if v in ("0", "off", "inactive", "false", "low", "0 %", "0%"):
        return False
    if v in ("1", "on", "active", "true", "high"):
        return True
    return None


def ref_volts(s: RequirementSignal) -> float | None:
    m = re.search(r"0\s*(?:-|\.\.|to)\s*(\d+(?:\.\d+)?)\s*v\b", s.spec.get("type", ""), re.I)
    return float(m.group(1)) if m else None


def _is_on(value: str) -> bool:
    v = (value or "").upper()
    return not re.search(r"INACTIVE|(^|_)OFF$|(^|_)0$|(^|_)LOW$", v) and bool(re.search(r"ACTIVE|(^|_)ON$|(^|_)1$|(^|_)HIGH$", v))


def _why(s: RequirementSignal) -> str:
    t = s.spec.get("type") or s.details or s.kind
    where = f"{s.document}, {s.quote}" if s.quote else s.document
    return f"{t} ({where})" if where else t


def _iohwab_values(s: RequirementSignal) -> dict[str, str]:
    """What a new IoHwAb entry of the signal is set to: only what the requirement states."""
    v: dict[str, str] = {}
    lvl = active_level(s) or ("high" if s.kind in ("hsOut", "lsOut") else None)
    if s.kind in ("di", "hsOut", "lsOut") and lvl:
        v["IoHwAbActiveLevel"] = f"IOHWAB_ACTIVE_{lvl.upper()}"
    if s.kind == "di":
        per, deb = periods_ms(s)
        if per and deb:
            v["IoHwAbDebounceCount"] = str(max(0, round(deb / per)))
    if s.kind in ("hsOut", "lsOut") and starts_on(s) is not None:
        v["IoHwAbInitValue"] = "IOHWAB_ACTIVE" if starts_on(s) else "IOHWAB_INACTIVE"
    if s.kind == "ai" and adc_bits(s):
        v["IoHwAbRawMin"], v["IoHwAbRawMax"] = "0", str(2 ** adc_bits(s) - 1)
    return v


# ---------------------------------------------------------------- matching a signal to containers

def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def _matches(c: Container, keys: list[str]) -> bool:
    n = _norm(c.name)
    for k in keys:
        k = _norm(k)
        if k and (n == k or n.endswith(k) or k in n and len(k) >= 4):
            return True
    return False


def _find(items: list[Container], types: tuple[str, ...], keys: list[str]) -> Container | None:
    pool = [c for c in items if c.type in types or any(c.name.startswith(t) for t in types)]
    exact = [c for c in pool if _norm(c.name) in {_norm(k) for k in keys if k}]
    return (exact or [c for c in pool if _matches(c, keys)] or [None])[0]


def _restyle(current: str, want: str, tokens: tuple[str, ...], fallback: str) -> str:
    """The wanted literal in the style K-Stack uses: PORT_PIN_IN → PORT_PIN_OUT, IOHWAB_ACTIVE_HIGH → …_LOW."""
    for t in tokens:
        if re.search(rf"(^|_){t}($|_)", current or ""):
            return re.sub(rf"(^|_){t}($|_)", rf"\g<1>{want}\g<2>", current, count=1)
    return fallback


# ---------------------------------------------------------------- the check

@dataclass
class Result:
    checked: int = 0
    findings: list[dict] = field(default_factory=list)
    need: list[str] = field(default_factory=list)   # containers whose values are needed (not read yet)

    def add(self, severity: str, module: str, item: str, parameter: str, expected: str, actual: str, note: str,
            fix: dict | None = None) -> None:
        self.findings.append({"severity": severity, "module": module, "item": item, "parameter": parameter,
                              "expected": expected, "actual": actual, "note": note, **({"fix": fix} if fix else {})})


def _value(res: Result, c: Container, name: str) -> str | None:
    if c.params is None:
        if c.path not in res.need:
            res.need.append(c.path)
        return None
    return c.params.get(name)


def _param(res: Result, module: str, item: str, c: Container, name: str, want: str, ok, why: str,
           fix_value: str | None, missing_ok: bool = True) -> None:
    """One value against the requirement; a fix when the right literal is known."""
    have = _value(res, c, name)
    if c.params is None:
        return
    res.checked += 1
    if have is None:
        if not missing_ok:
            res.add("warning", module, item, name, want, "(no such parameter)", f"K-Stack has no {name} in {c.name}: check it by hand. {why}")
        return
    if ok(have):
        return
    fix = {"op": "set", "path": c.path, "name": name, "value": fix_value} if fix_value is not None else None
    res.add("error", module, item, name, want, have, why, fix)


def _signals_on_pads(sel: EcuSelection, plan: list[PortPinPlan]) -> list[tuple[RequirementSignal, list[PortPinPlan]]]:
    """Each finalized signal with the MCU pads of the pins it was mapped to."""
    out = []
    for s in sel.hardware.signals:
        pads = [p for p in plan if p.role == "channel" and p.used and p.label and _norm(p.label) == _norm(s.name)]
        out.append((s, pads))
    return out


def check(sel: EcuSelection, plan: list[PortPinPlan], snap: dict[str, list[Container]], mcu: str = "",
          clock: dict | None = None) -> Result:
    res = Result()
    port, dio, adc, iohwab, mcu_mod = (snap.get(m, []) for m in ("Port", "Dio", "Adc", "IoHwAb", "Mcu"))
    signals = _signals_on_pads(sel, plan)

    # ---- Port: each signal's pad
    if port:
        for s, pads in signals:
            if not pads:
                continue
            for p in pads:
                # each pad by its own role in the HSIS: an output's driver pad is an output, its
                # diagnostic feedback pad an input
                out = p.direction == "OUT"
                fb = s.kind in OUTPUTS and not out
                c = _find(port, ("PortPin",), [s.name, p.pad, p.mcuPin, p.signal])
                item = f"{s.name} (pad {p.pad})"
                if not c:
                    res.checked += 1
                    res.add("warning", "Port", item, "PortPin", "a pin for this pad", "not found",
                            f"No PortPin in K-Stack's Port could be matched to {p.pad} ({p.signal}): check its direction and mode by hand.")
                    continue
                d = _value(res, c, "PortPinDirection")
                _param(res, "Port", item, c, "PortPinDirection", "OUT" if out else "IN",
                       lambda v, o=out: bool(re.search(r"(^|_)OUT($|_)|OUTPUT", v, re.I)) == o,
                       (f"{p.pad} is the diagnostic feedback of {s.name} ({p.function}): an input." if fb
                        else f"{s.name} is {'an output' if out else 'an input'}: {_why(s)}"),
                       _restyle(d or "", "OUT" if out else "IN", ("IN", "OUT"), "PORT_PIN_OUT" if out else "PORT_PIN_IN"))
                mode = _value(res, c, "PortPinMode")
                if mode is not None:
                    res.checked += 1
                    gpio = bool(re.search(r"GPIO|DIO|GENERAL", mode, re.I))
                    if (s.kind == "ai" or fb and p.mode != "GPIO") and (gpio or not re.search(r"AD|AN|ANALOG", mode, re.I)):
                        res.add("error", "Port", item, "PortPinMode", p.muxSignal or "the ADC (analog) function", mode,
                                (f"{p.pad} reads the diagnostic feedback of {s.name} with the ADC ({p.function})." if fb
                                 else f"{s.name} is read by the ADC: {_why(s)}.") + " Set the pad's mode to its analog function in K-Stack.")
                    elif s.kind == "pwmOut" and gpio and p.mode != "GPIO":
                        res.add("error", "Port", item, "PortPinMode", p.muxSignal or "the timer (PWM) function", mode,
                                f"{s.name} is driven with PWM: {_why(s)}. Set the pad's mode to its timer function in K-Stack.")
                    elif s.kind in ("di", "hsOut", "lsOut") and not gpio and p.mode == "GPIO":
                        res.add("warning", "Port", item, "PortPinMode", "GPIO", mode,
                                f"{s.name} is a digital {'output' if out else 'input'}: the pad is normally a GPIO. Check the function K-Stack set.")
                if out and s.kind in ("hsOut", "lsOut") and p.mode == "GPIO":
                    on = starts_on(s)
                    lvl = active_level(s) or "high"
                    if on is not None:
                        high = (on and lvl == "high") or (not on and lvl == "low")
                        cur = _value(res, c, "PortPinLevelValue")
                        _param(res, "Port", item, c, "PortPinLevelValue", "HIGH" if high else "LOW",
                               lambda v, h=high: bool(re.search(r"HIGH|(^|_)1$|STD_HIGH", v, re.I)) == h,
                               f"At start-up {s.name} is {'on' if on else 'off'} (init {s.spec.get('init')}), active {lvl}: the pin starts {'high' if high else 'low'}.",
                               _restyle(cur or "", "HIGH" if high else "LOW", ("HIGH", "LOW"), "PORT_PIN_LEVEL_HIGH" if high else "PORT_PIN_LEVEL_LOW"))

    # ---- Dio: a channel for every digital signal
    if dio or port:
        chans = [c for c in dio if c.type == "DioChannel" or c.name.startswith("DioChannel")]
        for s, pads in signals:
            if s.kind not in ("di", "hsOut", "lsOut") or not pads:
                continue
            res.checked += 1
            if not _find(chans, ("DioChannel",), [s.name] + [k for p in pads for k in (p.pad, p.mcuPin, p.signal)]):
                # a channel goes under the Dio port of its own pad, never into whichever port there is
                known = [pp for p in pads if (pp := pad_port(p.pad, p.mcuPin))]
                fix = None
                if len(pads) == 1 and known:
                    no, _, label = known[0]
                    port_c = next((c for c in dio if c.type == "DioPort" and ((c.params or {}).get("DioPortId") == str(no)
                                                                               or _norm(c.name).endswith(_norm(label)))), None)
                    if port_c:
                        fix = {"op": "insert", "parent": port_c.path, "type": "DioChannel",
                               "name": f"DioChannel_{re.sub(r'[^A-Za-z0-9_]', '_', pads[0].signal or s.name)}"}
                if not fix and not known:
                    # the pad is known only by its package ball: the push places the channel on the port of
                    # K-Stack's pin for that pad; what is still missing here could not be placed
                    res.add("warning", "Dio", s.name, "DioChannel", f"a channel on {', '.join(p.pad for p in pads)}", "none",
                            f"{s.name} needs a Dio channel on the port of its pad{'s' if len(pads) > 1 else ''}, but "
                            f"{'they are' if len(pads) > 1 else 'it is'} known only by the package ball and no K-Stack pin could be matched to "
                            f"{'them' if len(pads) > 1 else 'it'}, so the port is not known. Not added to an arbitrary port.")
                    continue
                res.add("error", "Dio", s.name, "DioChannel", f"a channel on {', '.join(p.pad for p in pads)}", "none",
                        f"{s.name} is a digital {'input' if s.kind == 'di' else 'output'} ({_why(s)}): the software reads or drives it through a Dio channel."
                        + ("" if fix else " Add it in K-Stack under the pad's Dio port."), fix)

    # ---- Adc: resolution, a channel per analog signal, in a group
    ai = [(s, pads) for s, pads in signals if s.kind == "ai"]
    if ai:
        units = [c for c in adc if c.type == "AdcHwUnit"]
        chans = [c for c in adc if c.type == "AdcChannel"]
        groups = [c for c in adc if c.type == "AdcGroup"]
        if not adc:
            res.checked += 1
            res.add("error", "Adc", "Adc", "", f"{len(ai)} analog inputs", "no Adc module",
                    "The requirement has analog inputs but the configuration has no Adc module. Add Adc in K-Stack.")
        bits = sorted({b for s, _ in ai if (b := adc_bits(s))})
        if len(bits) > 1:
            res.add("warning", "Adc", "resolution", "AdcResolution", " or ".join(f"{b} bit" for b in bits), "",
                    "The analog inputs ask for different resolutions; one ADC unit has one. Check which unit reads which input.")
        for u in units if len(bits) == 1 else []:
            want = bits[0]
            cur = _value(res, u, "AdcResolution")
            _param(res, "Adc", u.name, u, "AdcResolution", f"{want} bit",
                   lambda v, w=want: _num(re.sub(r"[^0-9]", " ", v)) == w,
                   f"The analog inputs are {want}-bit: " + "; ".join(f"{s.name}: {s.spec.get('type')}" for s, _ in ai if adc_bits(s))[:300],
                   re.sub(r"\d+", str(want), cur, count=1) if cur and re.search(r"\d+", cur) else str(want))
        found = 0
        for s, pads in ai:
            c = _find(chans, ("AdcChannel",), [s.name] + [k for p in pads for k in (p.muxSignal, p.signal, p.pad)])
            if not c:
                continue
            found += 1
            b = adc_bits(s)
            if b:
                _param(res, "Adc", s.name, c, "AdcChannelResolution", str(b), lambda v, w=b: _num(v) == w, f"{s.name}: {_why(s)}", str(b))
            v = ref_volts(s)
            if v:
                _param(res, "Adc", s.name, c, "AdcChannelRefVoltsHigh", f"{v:g}", lambda x, w=v: _num(x) == w, f"{s.name} spans 0–{v:g} V: {_why(s)}", f"{v:g}")
            if groups:
                res.checked += 1
                if not any(c.name in (g.params or {}).get("AdcGroupDefinition", "") or c.path in g.refs.values()
                           or any(c.name in t for t in g.refs.values()) for g in groups) and all(g.params is not None for g in groups):
                    res.add("error", "Adc", s.name, "AdcGroupDefinition", f"{c.name} in a group", "in no group",
                            f"{c.name} is converted only when a group holds it. Add it to an Adc group in K-Stack.")
                for g in groups:
                    _value(res, g, "AdcGroupDefinition")
        res.checked += 1
        if adc and len(chans) < len(ai):
            res.add("error", "Adc", "channels", "AdcChannel", f"{len(ai)} channels (one per analog input)", f"{len(chans)}",
                    "Analog inputs without an ADC channel: " + ", ".join(s.name for s, _ in ai)[:300] + ". Add their channels in K-Stack.")
        elif adc and found < len(ai):
            res.add("warning", "Adc", "channels", "AdcChannel", "a channel named after each analog input", f"{found} of {len(ai)} matched by name",
                    "The ADC channels are not named after the signals, so they could not be matched one by one: check that each analog input has its channel.")

    # ---- IoHwAb: one entry per signal, with the requirement's settings
    if "IoHwAb" not in snap and signals and any(m in snap for m in ("Port", "Adc", "Dio")):
        res.checked += 1
        res.add("error", "IoHwAb", "IoHwAb", "module", f"IoHwAb with an entry for each of the {len(signals)} signals", "no IoHwAb module",
                "The application reads and drives the hardware signals through IoHwAb (active level, debounce, start-up value, scaling). "
                "The module is added, then an entry per signal with the requirement's values.", {"op": "module", "name": "IoHwAb"})
    elif iohwab or "IoHwAb" in snap:
        kinds = {"di": "IoHwAbDigitalInput", "ai": "IoHwAbAnalogInput", "hsOut": "IoHwAbDigitalOutput",
                 "lsOut": "IoHwAbDigitalOutput", "pwmOut": "IoHwAbPwmOutput", "wss": "IoHwAbFrequencyInput"}
        for s, pads in signals:
            t = kinds.get(s.kind)
            if not t:
                continue
            # K-Stack names an entry after its Dio channel, i.e. the board signal of the pad (DI_uC_IP1)
            c = _find(iohwab, (t,), [s.name] + [p.signal for p in pads])
            res.checked += 1
            if not c:
                res.add("error", "IoHwAb", s.name, t, f"an {t} named {s.name}", "none",
                        f"The application reads or drives {s.name} through IoHwAb ({_why(s)}).",
                        {"op": "insert", "parent": "IoHwAb", "type": t, "name": re.sub(r"[^A-Za-z0-9_]", "_", s.name), "params": _iohwab_values(s)})
                continue
            lvl = active_level(s)
            if s.kind == "di" and not lvl and s.spec.get("type"):
                res.checked += 1
                res.add("warning", "IoHwAb", s.name, "IoHwAbActiveLevel", "active high or low, as the requirement states", (c.params or {}).get("IoHwAbActiveLevel", ""),
                        f"The requirement does not state the active level of {s.name} (\"{s.spec['type']}\"). Check the level K-Stack has against the wiring.")
            if s.kind in ("di", "hsOut", "lsOut") and lvl:
                cur = _value(res, c, "IoHwAbActiveLevel")
                _param(res, "IoHwAb", s.name, c, "IoHwAbActiveLevel", f"active {lvl}",
                       lambda v, l=lvl: bool(re.search(r"HIGH", v, re.I)) == (l == "high") and bool(re.search(r"HIGH|LOW", v, re.I)),
                       f"{s.name}: {_why(s)}", _restyle(cur or "", lvl.upper(), ("HIGH", "LOW"), f"IOHWAB_ACTIVE_{lvl.upper()}"))
            if s.kind == "di":
                per, deb = periods_ms(s)
                if per and deb:
                    n = max(0, round(deb / per))
                    _param(res, "IoHwAb", s.name, c, "IoHwAbDebounceCount", f"{n} ({deb:g} ms at {per:g} ms)", lambda v, w=n: _num(v) == w,
                           f"{s.name} is sampled every {per:g} ms and debounced {deb:g} ms: {s.spec.get('sampling')}", str(n))
            if s.kind in ("hsOut", "lsOut", "pwmOut"):
                on = starts_on(s)
                if on is not None and s.kind != "pwmOut":
                    cur = _value(res, c, "IoHwAbInitValue")
                    _param(res, "IoHwAb", s.name, c, "IoHwAbInitValue", "ACTIVE" if on else "INACTIVE",
                           lambda v, o=on: _is_on(v) == o,
                           f"{s.name} is {'on' if on else 'off'} at start-up (init {s.spec.get('init')})",
                           _restyle(cur or "", "ACTIVE" if on else "INACTIVE", ("INACTIVE", "ACTIVE"), "IOHWAB_ACTIVE" if on else "IOHWAB_INACTIVE"))
            if s.kind == "ai":
                b = adc_bits(s)
                if b:
                    top = 2 ** b - 1
                    _param(res, "IoHwAb", s.name, c, "IoHwAbRawMax", str(top), lambda v, w=top: _num(v) == w,
                           f"A {b}-bit conversion reads 0..{top}: {_why(s)}", str(top))
            if s.kind == "pwmOut":
                hz = pwm_hz(s)
                if hz:
                    have = next((v for k, v in (c.params or {}).items() if re.search(r"freq|period", k, re.I)), None)
                    if have is not None:
                        res.checked += 1
                        hv = _num(have)
                        k = next(k for k, v in (c.params or {}).items() if re.search(r"freq|period", k, re.I))
                        if hv and "freq" in k.lower() and abs(hv - hz) > 0.01 * hz:
                            res.add("error", "IoHwAb", s.name, k, f"{hz:g} Hz", have, f"{s.name}: {_why(s)}", {"op": "set", "path": c.path, "name": k, "value": f"{hz:g}"})

    # ---- Mcu and the clock references
    _clock(res, snap, mcu, clock)
    return res


def kstack_crystal(snap: dict[str, list[Container]]) -> float | None:
    """The crystal frequency K-Stack's Mcu states, if it states one (Hz)."""
    for c in snap.get("Mcu", []):
        for k, v in (c.params or {}).items():
            if re.search(r"(osc|xtal|crystal).*(freq|hz)|(freq|hz).*(osc|xtal|crystal)", k, re.I):
                f = _num(v)
                if f:
                    return f * 1e6 if f < 1000 else f * 1e3 if f < 1e6 else f
    return None


def _clock(res: Result, snap: dict[str, list[Container]], mcu: str, clock: dict | None = None) -> None:
    m = snap.get("Mcu")
    if m is None:
        return
    points = [c for c in m if c.type == "McuClockReferencePoint"]
    settings = [c for c in m if c.type == "McuClockSettingConfig"]
    res.checked += 1
    if not settings or not points:
        res.add("error", "Mcu", "clock", "McuClockSettingConfig", "a clock setting with reference points", "none",
                "Every driver's timing (CAN bit rate, ADC, timers, PWM) is derived from a clock reference point of Mcu. Set the clock up in K-Stack.")
        return
    top = next((f for k, f in DEVICE_MAX if (mcu or "").upper().replace(" ", "").startswith(k)), None)
    # which drivers take their clock from which reference point
    used_by: dict[str, set[str]] = {}
    for mod, items in snap.items():
        for c in items:
            for k, target in c.refs.items():
                if re.search(r"clock", k, re.I) and target:
                    used_by.setdefault(target.rstrip("/").split("/")[-1], set()).add(mod)
    freqs: dict[str, float] = {}
    for p in points:
        v = _value(res, p, "McuClockReferencePointFrequency")
        if p.params is None:
            continue
        res.checked += 1
        f = _num(v or "")
        if not f or f <= 0:
            users = sorted(used_by.get(p.name, ()))
            if users:
                res.add("error", "Mcu", p.name, "McuClockReferencePointFrequency", "a frequency above 0", v or "(empty)",
                        f"{', '.join(users)} take{'s' if len(users) == 1 else ''} their clock from {p.name}, which has no frequency: "
                        "those drivers get no timing. Give it the frequency of its clock in K-Stack.")
            else:
                res.add("warning", "Mcu", p.name, "McuClockReferencePointFrequency", "a frequency above 0 if a driver uses it", v or "(empty)",
                        f"No driver read here takes its clock from {p.name}, so 0 Hz does no harm now. "
                        "It matters only if a driver is pointed at it later.")
            continue
        freqs[p.name] = f
        if top and f > top:
            res.add("error", "Mcu", p.name, "McuClockReferencePointFrequency", f"at most {top / 1e6:g} MHz", f"{f / 1e6:g} MHz",
                    f"{mcu} runs at {top / 1e6:g} MHz at most.")
    # every clock reference of the drivers points at an existing reference point
    names = {p.name for p in points} | {p.path for p in points}
    for mod, items in snap.items():
        for c in items:
            for k, target in c.refs.items():
                if not re.search(r"clock", k, re.I):
                    continue
                res.checked += 1
                tail = target.rstrip("/").split("/")[-1]
                if target and target not in names and tail not in names:
                    res.add("error", mod, c.name, k, "an Mcu clock reference point", target or "(none)",
                            f"{c.name} takes its clock from {target or 'nothing'}, which is not a clock reference point of Mcu ({', '.join(sorted(p.name for p in points))[:200]}).")
                elif not target:
                    res.add("error", mod, c.name, k, "an Mcu clock reference point", "(none)", f"{c.name} has no clock reference.")
    # the crystal everything is derived from: stated by the HSIS or the engineer, or only assumed
    if clock and clock.get("crystalSource") == "assumed" and clock.get("family"):
        res.checked += 1
        res.add("warning", "Mcu", "crystal", "crystal frequency", "the crystal fitted on the board", f"{clock['crystal'] / 1e6:g} MHz assumed",
                f"Neither the board's HSIS nor you have stated the crystal frequency, so the clock plan assumes {clock['crystal'] / 1e6:g} MHz. "
                "Every PLL setting and peripheral prescaler follows from it: enter the crystal in the clock plan.")
    # the clocks the drivers take from Mcu: within the data sheet limit of that peripheral
    from app.data.mcu_clocks import family_for
    fam = family_for(mcu)
    if fam:
        lim = {"Can": fam["can"], "Adc": fam["adc"], "Pwm": fam["pwm"], "Gpt": fam["pwm"], "Icu": fam["pwm"]}
        for name, f in freqs.items():
            for mod in sorted(used_by.get(name, ())):
                if mod in lim and f > lim[mod]["max"] * (1 + 1e-9):
                    res.checked += 1
                    res.add("error", "Mcu", name, "McuClockReferencePointFrequency", f"at most {lim[mod]['max'] / 1e6:g} MHz for {lim[mod]['label']}",
                            f"{f / 1e6:g} MHz", f"{mod} runs from {name}; {fam['family']}'s {lim[mod]['label']} allows {lim[mod]['max'] / 1e6:g} MHz "
                            f"({'data sheet' if lim[mod]['basis'] == 'datasheet' else 'assumed limit'}).")

    # CAN: the bit rate must come out exactly from the clock; the planned timing where K-Stack's is not
    from app.generate.clock_plan import can_timing
    plan_can = (clock or {}).get("can") or {}
    for c in snap.get("Can", []):
        if c.type != "CanControllerBaudrateConfig":
            continue
        if c.params is None:
            _value(res, c, "CanControllerBaudRate")
            continue
        rate = _num(c.params.get("CanControllerBaudRate", ""))
        has_prop = "CanControllerPropSeg" in c.params
        seg = [_num(c.params.get(k, "") or "0") or 0 for k in ("CanControllerPropSeg", "CanControllerSeg1", "CanControllerSeg2")]
        tq = 1 + sum(seg)
        clk = _num(c.params.get("CanControllerBaudRateFreq", "") or "")
        clk_hz = clk * 1000 if clk and clk < 1e6 else clk          # K-Stack keeps it in kHz
        if not clk_hz:
            parent = next((x for x in snap.get("Can", []) if c.path.startswith(x.path + "/") and x.refs), None)
            ref = next((t for k, t in (parent.refs if parent else {}).items() if re.search(r"clock", k, re.I)), "")
            clk_hz = freqs.get(ref.rstrip("/").split("/")[-1])
        if not rate or tq <= 1 or not clk_hz:
            continue
        res.checked += 1
        bps = rate * 1000
        pre = clk_hz / (bps * tq)
        sp = (1 + seg[0] + seg[1]) / tq
        exact = abs(pre - round(pre)) <= 1e-6 and round(pre) >= 1
        good = can_timing(clk_hz, bps, fam["can"]) if fam else None
        planned = ""
        if plan_can:
            ch = next((x for x in plan_can.get("channels", []) if x.get("timing")), None)
            if ch:
                t = ch["timing"]
                planned = (f" The clock plan for {clock.get('device')}: CAN clock {plan_can['clock'] / 1e6:g} MHz ({plan_can['domain']}), "
                           f"prescaler {t['prescaler']}, {t['tq']} time quanta, segments {t['tseg1']} + {t['tseg2']}, sample point {t['samplePoint']} %.")
        def fix_for(t: dict) -> dict:
            prop = min(8, t["tseg1"] - 1) if has_prop else 0
            vals = {"CanControllerSeg1": str(t["tseg1"] - prop), "CanControllerSeg2": str(t["tseg2"]),
                    **({"CanControllerPropSeg": str(prop)} if has_prop else {}),
                    **({"CanControllerSyncJumpWidth": str(t["sjw"])} if "CanControllerSyncJumpWidth" in c.params else {})}
            return {"op": "set", "path": c.path, "name": "CanControllerSeg1", "value": vals["CanControllerSeg1"], "also": vals}
        if not exact:
            res.add("error", "Can", c.name, "CanControllerBaudRate", f"{rate:g} kbit/s exactly", f"prescaler {pre:.3f}",
                    f"At {clk_hz / 1e6:g} MHz with {tq:g} time quanta per bit, {rate:g} kbit/s needs a prescaler of {pre:.3f}: not a whole number."
                    + (f" At this clock prescaler {good['prescaler']} with {good['tq']} time quanta ({good['tseg1']} + {good['tseg2']}) is exact, "
                       f"sample point {good['samplePoint']} %: the segments are set to it." if good
                       else f" No timing reaches it exactly at {clk_hz / 1e6:g} MHz: change the CAN clock in Mcu.") + planned,
                    fix_for(good) if good else None)
            continue
        if not 0.75 <= sp <= 0.9:
            res.checked += 1
            res.add("warning" if not good else "error", "Can", c.name, "CanControllerSeg2", "a sample point of 75–87.5 %", f"{sp * 100:.1f} %",
                    "CAN nodes on one bus should sample near the same point (CiA 601: 87.5 % up to 500 kbit/s)."
                    + (f" Prescaler {good['prescaler']}, {good['tq']} time quanta ({good['tseg1']} + {good['tseg2']}) gives {good['samplePoint']} % at this clock." if good else "") + planned,
                    fix_for(good) if good else None)
        if plan_can and abs(plan_can.get("clock", clk_hz) - clk_hz) > 1:
            res.checked += 1
            res.add("warning", "Mcu", c.name, "CAN clock", f"{plan_can['clock'] / 1e6:g} MHz (clock plan)", f"{clk_hz / 1e6:g} MHz",
                    f"K-Stack's CAN clock is not the one the clock plan chose for {clock.get('device')}. The bit rate is exact at both; "
                    f"the planned clock is a CiA 601-3 value that also serves CAN FD and the other channels.{planned}")


# ---------------------------------------------------------------- fixing the project's own files

def _param_dto(name: str, value: str):
    p = ET.Element("ParamDto")
    ET.SubElement(p, "Name").text = name
    kind = "1" if re.fullmatch(r"-?\d+", value) else "4" if re.fullmatch(r"[A-Z][A-Z0-9_]+", value) else "5"
    ET.SubElement(p, "Kind").text = kind
    ET.SubElement(p, "Value").text = value
    ET.SubElement(p, "Required").text = "false"
    return p


def _node(root, path: str):
    """The ContainerDto at module-relative path "Mod/A/B" (None: not there); the module root for "Mod"."""
    parts = path.split("/")[1:]
    node, nodes = root, root.findall("./Containers/ContainerDto")
    for name in parts:
        node = next((n for n in nodes if (n.findtext("ShortName") or "").strip() == name), None)
        if node is None:
            return None
        nodes = list(node.findall("./Subs/ContainerDto")) + list(node.findall("./SubContainers/ContainerDto"))
    return node


def apply_to_config(cfg_dir: Path, fixes: list[dict]) -> list[dict]:
    """Set values in, and add entries to, the project's own Config/*.xml (K-Stack's files on disk).
    Returns the fixes done."""
    done = []
    for f in fixes:
        if f.get("op") == "module" and not (cfg_dir / f"{f['name']}.xml").exists() and re.fullmatch(r"[A-Za-z]+", f["name"]):
            from app.generate.kstack_hw_project import empty_module_xml
            (cfg_dir / f"{f['name']}.xml").write_bytes(b"\xef\xbb\xbf" + empty_module_xml(f["name"]).replace("  <Containers />\n", "  <Containers>\n  </Containers>\n").encode("utf-8"))
            for kpa in cfg_dir.parent.glob("*.kpa"):              # K-Stack loads the modules its project file lists
                try:
                    import json
                    d = json.loads(kpa.read_text(encoding="utf-8-sig"))
                    if not any(r.get("ShortName") == f["name"] for r in d.get("ModuleRefs", [])):
                        d.setdefault("ModuleRefs", []).append({"ShortName": f["name"], "File": f"Config/{f['name']}.xml"})
                        kpa.write_text(json.dumps(d, indent=2), encoding="utf-8")
                except (OSError, ValueError):
                    pass
            done.append(f)
    by_mod: dict[str, list[dict]] = {}
    for f in fixes:
        if f.get("op") in ("set", "insert"):
            by_mod.setdefault((f.get("path") or f.get("parent") or "").split("/")[0], []).append(f)
    for mod, items in by_mod.items():
        p = cfg_dir / f"{mod}.xml"
        try:
            raw = p.read_bytes()
            text = raw.decode("utf-8-sig")
            root = ET.fromstring(text)
        except (OSError, ET.ParseError):
            continue
        changed = False
        for f in items:
            if f["op"] == "insert":
                parent = _node(root, f["parent"])
                if parent is None:
                    continue
                holder = parent.find("./Containers") if parent is root else (parent.find("./Subs") or parent.find("./SubContainers"))
                if holder is None:
                    holder = ET.SubElement(parent, "Containers" if parent is root else "Subs")
                if any((n.findtext("ShortName") or "").strip() == f["name"] for n in holder.findall("./ContainerDto")):
                    continue
                c = ET.SubElement(holder, "ContainerDto")
                ET.SubElement(c, "ShortName").text = f["name"]
                defn = (parent.findtext("DefinitionRef") if parent is root else parent.findtext("DefinitionPath")) or f"/AUTOSAR/EcucDefs/{mod}"
                ET.SubElement(c, "DefinitionPath").text = f"{defn.rstrip('/')}/{f['type']}"
                ET.SubElement(c, "IsList").text = "true"
                prm = ET.SubElement(c, "Params")
                for k, v in (f.get("params") or {}).items():
                    prm.append(_param_dto(k, str(v)))
                ET.SubElement(c, "Refs")
                ET.SubElement(c, "Subs")
                changed = True
                done.append(f)
                continue
            node = _node(root, f["path"])
            if node is None or node is root:
                continue
            want = f.get("also") or {f["name"]: f["value"]}          # a fix may set several values together
            hit = False
            for prm in node.findall("./Params/ParamDto"):
                name = (prm.findtext("Name") or "").strip()
                if name in want:
                    v = prm.find("Value")
                    if v is not None:
                        v.text = str(want[name])
                        changed = hit = True
            if hit:
                done.append(f)
        if changed:
            ET.indent(root, space="  ")
            body = ET.tostring(root, encoding="unicode")
            # K-Stack's own header: the namespace declarations ElementTree drops when nothing uses them
            head = re.search(r"<ModuleDto\b[^>]*>", text)
            if head and "xmlns" in head.group(0):
                body = re.sub(r"^<ModuleDto\b[^>]*>", head.group(0), body, count=1)
            p.write_bytes((b"\xef\xbb\xbf" if raw.startswith(b"\xef\xbb\xbf") else b"")
                          + ('<?xml version="1.0" encoding="utf-8"?>\n' + body).encode("utf-8"))
    return done


def summary(res: Result) -> dict:
    return {"checked": res.checked, "findings": res.findings, "need": res.need}
