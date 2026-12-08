"""Test specification and test scripts, one specification per feature.

Built from three sources only, nothing invented:
  * the feature (its state machine, its inputs and outputs as the feature document states them),
  * the network databases (message, identifier, cycle, timeout, init value and value table of each
    signal, as the signal description or the DBC/LDF scan states them),
  * the HSIS (the connector pin each hardware signal is mapped to) and the signal table of the
    requirement documents (range, resolution, debounce, diagnosis thresholds).

Every test is a list of steps of a small fixed vocabulary (set, expect, stays, wait, stop, cycle,
event, xcp, measure, tester). The specification sheet, the Python (pytest + python-can) script and
the CAPL (CANoe) test module are all rendered from those same steps, so they cannot drift apart.
A value the sources do not state is never made up: the step is written for the tester instead, or
named as a test parameter (``P.<name>``, ``@sysvar::Cal::<name>``) to be set on the bench.
"""
from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field

# ----------------------------------------------------------------------------- signal descriptions

_BUS_NAMES = {"pt-can": "PT-CAN", "body-can": "Body-CAN", "diag-can": "Diag-CAN"}


@dataclass
class Sig:
    """What the sources state about one signal."""
    name: str
    via: str = "internal"            # hw | can | lin | net | internal
    out: bool = False                # sent / driven by this ECU
    desc: str = ""
    enum: dict[int, str] = field(default_factory=dict)
    bus: str = ""                    # PT-CAN, Body-CAN, LIN1 ...
    msg: str = ""
    msg_id: str = ""
    node: str = ""                   # sender (inputs)
    lo: float | None = None
    hi: float | None = None
    res: float | None = None
    unit: str = ""
    cycle: int | None = None         # ms
    timeout: int | None = None       # ms
    timeout_text: str = ""           # "3 missing resp." when not in ms
    init: str = ""
    debounce: int | None = None      # ms
    pin: str = ""                    # connector pin (HSIS mapping, else the document's pin)
    pin_name: str = ""               # the HSIS / board name of that pin
    pin_from: str = ""               # "hsis" | "document"
    kind: str = ""                   # di, ai, hsOut, lsOut, pwmOut ...
    dtype: str = ""
    diag: str = ""

    @property
    def analog(self) -> bool:
        return self.kind == "ai" or ("analog" in self.dtype.lower()) or (self.unit.upper() == "V" and self.via == "hw")

    @property
    def where(self) -> str:
        if self.via == "hw":
            return f"{self.pin} · {self.pin_name}" if self.pin_name else self.pin or "pin not mapped"
        if self.msg:
            return f"{self.msg} ({self.msg_id}) · {self.bus}" if self.msg_id else f"{self.msg} · {self.bus}"
        return "internal signal" if self.via == "internal" else self.bus

    def label(self, v) -> str:
        """`2 (Closed)`, `13.5 V`."""
        if isinstance(v, (int, float)) and not isinstance(v, bool) and float(v).is_integer() and int(v) in self.enum:
            return f"{int(v)} ({self.enum[int(v)]})"
        return f"{num(v, self)} {self.unit}".strip() if self.unit else str(num(v, self))


def num(v, s: Sig | None = None):
    """A number as the scripts write it: 1.0 for volts, 1 for states."""
    if isinstance(v, float) and v.is_integer():
        return f"{v:.1f}" if s is not None and s.unit.upper() == "V" else str(int(v))
    return str(v)


def _f(x: str) -> float | None:
    try:
        return float(x.replace(",", "."))
    except (TypeError, ValueError):
        return None


def _ms(text: str) -> int | None:
    m = re.search(r"([\d.]+)\s*ms", text or "")
    return int(float(m.group(1))) if m else (int(float(m.group(1)) * 1000) if (m := re.search(r"([\d.]+)\s*s\b", text or "")) else None)


def parse_enum(text: str) -> dict[int, str]:
    m = re.search(r"\[([^\]]*=[^\]]*)\]", text or "")
    out: dict[int, str] = {}
    for part in (m.group(1).split(",") if m else []):
        k, _, v = part.partition("=")
        if k.strip().lstrip("-").isdigit() and v.strip():
            out[int(k.strip())] = v.strip()
    return out


def parse_info(name: str, via: str, info: str, out: bool) -> Sig:
    """The signal description the requirement analysis keeps for each input and output:
    ``desc [0=Off, 1=On] | Source: BMS / PT-CAN / 0x2A0 BMS_Sts1 | Data type: Enum (uint2) | Range: 0 .. 3 |
    Resolution: 1 | Unit: V | Cycle / timeout: 20 ms / 100 ms | Init: 0``."""
    s = Sig(name=name, via=via or "internal", out=out)
    parts = [p.strip() for p in (info or "").split("|")]
    s.desc = parts[0] if parts else ""
    s.enum = parse_enum(s.desc)
    s.diag = (re.search(r"Diagnosis:\s*(.*)$", s.desc) or [None, ""])[1]
    for p in parts[1:]:
        key, _, val = p.partition(":")
        key, val = key.strip().lower(), val.strip()
        if key in ("source", "destination"):
            pin = re.search(r"pin\s+([A-Z]+\d*[.\-]?\w+)", val, re.I)
            if pin:
                s.pin, s.pin_from = pin.group(1), "document"
                continue
            chunks = [c.strip() for c in val.split("->")[0].split("/")]
            if len(chunks) >= 3:
                s.node = chunks[0] if key == "source" else ""
                s.bus = _BUS_NAMES.get(chunks[1].lower(), chunks[1])
                mid = re.match(r"(0x[0-9A-Fa-f]+)\s+(\w+)", chunks[2])
                if mid:
                    s.msg_id, s.msg = mid.group(1).upper().replace("0X", "0x"), mid.group(2)
            elif len(chunks) == 2:
                s.bus = _BUS_NAMES.get(chunks[0].lower(), chunks[0])
                mid = re.match(r"(0x[0-9A-Fa-f]+)\s+(\w+)", chunks[1])
                if mid:
                    s.msg_id, s.msg = mid.group(1), mid.group(2)
        elif key == "data type":
            s.dtype = val
        elif key == "range":
            m = re.match(r"(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)", val)
            if m:
                s.lo, s.hi = _f(m.group(1)), _f(m.group(2))
        elif key == "resolution":
            s.res = _f(val)
        elif key == "unit":
            s.unit = val
        elif key.startswith("cycle"):
            a, _, b = val.partition("/")
            s.cycle = _ms(a)
            if b:
                s.timeout = _ms(b)
                if s.timeout is None:
                    s.timeout_text = b.strip()
            deb = re.search(r"debounce\s*([\d.]+)\s*ms", val)
            if deb:
                s.debounce = int(float(deb.group(1)))
        elif key == "init":
            s.init = val
    return s


def merge_requirement_signal(s: Sig, rs: dict) -> None:
    """What the finalized H/W signal (signal table of the documents) adds."""
    spec = rs.get("spec") or {}
    s.kind = s.kind or rs.get("kind", "")
    s.dtype = s.dtype or spec.get("type", "")
    if s.lo is None and _f(spec.get("min", "")) is not None:
        s.lo = _f(spec["min"])
    if s.hi is None and _f(spec.get("max", "")) is not None:
        s.hi = _f(spec["max"])
    s.res = s.res if s.res is not None else _f(spec.get("resolution", ""))
    s.unit = s.unit or spec.get("unit", "")
    s.init = s.init or spec.get("init", "")
    if s.debounce is None:
        deb = re.search(r"debounce\s*([\d.]+)\s*ms", spec.get("sampling", ""))
        if deb:
            s.debounce = int(float(deb.group(1)))
    desc = spec.get("description", "")
    if not s.diag:
        s.diag = (re.search(r"Diagnosis:\s*(.*)$", desc) or [None, ""])[1]
    if not s.desc:
        s.desc = desc


_WORD = re.compile(r"[A-Za-z0-9]+")


def _tokens(name: str) -> set[str]:
    return {t.upper() for t in re.split(r"[_\W]+", name) if t and t.upper() not in {"HW", "IN", "OUT", "SIG", "VCU"}}


def map_pins(sigs: list[Sig], pins: list[dict]) -> None:
    """The connector pin of each hardware signal: the pin the engineer named after it in the pin mapping
    (HSIS), else the pin the document asks for."""
    by_label = {(p.get("label") or "").strip().lower(): p for p in pins}
    for s in sigs:
        if s.via != "hw":
            continue
        p = by_label.get(s.name.lower())
        if p is None:                                  # the board signal the document pin names (X1.02 -> pin 2)
            p = next((q for q in pins if s.pin and f"{q.get('connector')}.{q.get('pin')}".lower() == s.pin.lower()), None)
        if p is not None:
            s.pin = f"{p.get('connector')}.{p.get('pin')}"
            s.pin_name = p.get("boardSignal") or p.get("label") or ""
            s.pin_from = "hsis"
            s.kind = s.kind or p.get("kind", "")


# ----------------------------------------------------------------------------- steps

def step(k: str, **kw) -> dict:
    return {"k": k, **kw}


def within(s: Sig) -> int:
    """How long an expected value may take: three cycles of its message (at least 100 ms); 100 ms for a pin."""
    return max(3 * s.cycle, 100) if s.cycle else (100 if s.via == "hw" else 500)


_BOOL = {"on": 1, "off": 0, "true": 1, "false": 0, "active": 1, "inactive": 0, "pressed": 1, "released": 0,
         "closed": None, "open": None}


def value_of(s: Sig, text: str):
    t = text.strip().strip("{}").split(",")[0].strip()
    for k, v in s.enum.items():
        if v.lower() == t.lower() or v.lower().replace("_", "") == t.lower().replace("_", ""):
            return k
    n = _f(t)
    if n is not None:
        return int(n) if n.is_integer() else n
    b = _BOOL.get(t.lower())
    if b is not None:
        return b
    for k, v in s.enum.items():                       # "Close" -> "CloseContactors"
        if v.lower().startswith(t.lower()) and len(t) >= 3:
            return k
    return None


@dataclass
class Feature:
    name: str
    code: str
    document: str
    asil: str
    requirements: int
    sigs: dict[str, Sig]
    inputs: list[str]
    outputs: list[str]
    states: list[dict]
    transitions: list[dict]

    def find(self, token: str, outputs: bool | None = None) -> Sig | None:
        token = token.strip()
        pool = self.outputs if outputs else self.inputs if outputs is False else self.inputs + self.outputs
        if token in self.sigs and token in pool:
            return self.sigs[token]
        want = _tokens(token)
        if not want:
            return None
        hits = [n for n in pool if want <= _tokens(n)]
        return self.sigs[hits[0]] if len(hits) == 1 else (self.sigs[hits[0]] if hits and outputs is not None else None)


def feature_code(name: str, document: str) -> str:
    m = re.search(r"_FS_\d+_([A-Z]{2,5})_", document or "")
    if m:
        return m.group(1)
    words = [w for w in _WORD.findall(name) if w[0].isupper() or len(w) > 3]
    return ("".join(w[0] for w in words[:3]) or name[:3]).upper()


def _state_signal(f: Feature) -> Sig | None:
    names = {s["name"].upper() for s in f.states}
    best, score = None, 0
    for n in f.outputs:
        s = f.sigs[n]
        k = len(names & {v.upper() for v in s.enum.values()})
        if k > score or (k == score and k and s.via != "internal" and best is not None and best.via == "internal"):
            best, score = s, k
    return best if score >= 2 else None


_COND_SPLIT = re.compile(r"\bAND\b|&&|;", re.I)


def _condition_steps(f: Feature, cond: str) -> tuple[list[dict], list[str]]:
    """Steps that bring about a transition condition, and notes on what could not be."""
    out, notes = [], []
    first = re.split(r"\bOR\b", cond, flags=re.I)[0]
    for part in [p.strip(" .()") for p in _COND_SPLIT.split(first) if p.strip(" .()")]:
        neg = bool(re.match(r"NOT\s+", part, re.I))
        part = re.sub(r"^NOT\s+", "", part, flags=re.I).strip()
        m = re.match(r"([A-Za-z_]\w*)\s*(>=|<=|==|=|>|<|\bin\b)\s*(.+)$", part)
        name, op, rhs = (m.group(1), m.group(2), m.group(3).strip()) if m else (part.split()[0] if part.split() else "", "", "")
        rhs = re.split(r"\s+(?:within|for|after|during)\b", rhs)[0].strip()
        s = f.find(name, outputs=False) if name else None
        if s is None and not m:                       # "Any valid wake source (KL15, SKM_WakeReq, ...)": the first one we can drive
            listed = re.search(r"\(([^)]*)", part)
            for cand in (listed.group(1).split(",") if listed else []):
                c = f.find(cand.strip(), outputs=False)
                if c is not None and c.via != "internal":
                    s, name = c, c.name
                    out.append(step("set", s=c.name, v=value_of(c, "On") if value_of(c, "On") is not None else 1))
                    break
            if s is not None:
                continue
        if s is None:
            out.append(step("man", t=f"Bring about: {('NOT ' if neg else '') + part}"))
            continue
        if op in (">=", ">") and re.match(r"[A-Za-z_]", rhs):          # pressed for at least a calibrated time
            out.append(step("set", s=s.name, v=1, ms=f"{rhs} + 100"))
            out.append(step("set", s=s.name, v=0))
            continue
        v = 0 if neg else (value_of(s, rhs) if rhs else 1)
        if v is None and op in ("<", "<="):
            notes.append(f"{s.name} {op} {rhs}")
            v = 0
        if v is None and s.via == "internal" and rhs:
            out.append(step("man", t=f"Make {s.name} = {rhs.strip('{}').split(',')[0].strip()} (internal signal: through the feature that sets it)"))
            continue
        if v is None:
            out.append(step("man", t=f"Bring about: {part}"))
            continue
        if s.via == "internal":
            out.append(step("man", t=f"Make {s.name} = {s.label(v)} (internal signal: through the feature that sets it)"))
        else:
            out.append(step("set", s=s.name, v=v))
    return out, notes


_ACTION_SPLIT = re.compile(r",|\bAND\b|;", re.I)


def _action_steps(f: Feature, action: str) -> list[dict]:
    out = []
    for part in [p.strip(" .") for p in _ACTION_SPLIT.split(action or "") if p.strip(" .")]:
        dtc = re.search(r"\bDTC\s+([PCBU][0-9A-F]{4,6})", part, re.I)
        if dtc:
            out.append(step("dtc", c=dtc.group(1).upper(), txt="stored, confirmed bit set (UDS 0x19 02)"))
            continue
        m = re.match(r"([A-Za-z_]\w*)\s*=\s*([\w.\-]+)", part)
        if m:
            s = f.find(m.group(1), outputs=True)
            v = value_of(s, m.group(2)) if s else None
            if s is not None and v is not None and s.via != "internal":
                out.append(step("exp", s=s.name, v=v, ms=within(s)))
                continue
        hw = re.match(r"(close|open|switch on|switch off|energi[sz]e|de-?energi[sz]e)\s+([A-Za-z_]\w*)", part, re.I)
        if hw:
            s = f.find(hw.group(2), outputs=True)
            if s is not None and s.via == "hw":
                on = hw.group(1).lower() in ("close", "switch on", "energise", "energize")
                out.append(step("exp", s=s.name, v=1 if on else 0, ms=within(s)))
                continue
        out.append(step("man", t=f"Check: {part}"))
    return out


def _pass_line(f: Feature, p: dict) -> str:
    s = f.sigs.get(p.get("s", ""))
    ref = (f"{s.msg}.{s.name}" if s and s.msg else s.name if s else "")
    if p["k"] == "exp":
        if s and s.via == "hw":
            return f"{s.name} ({s.pin or 'pin'}) == {s.label(p['v'])} within {p['ms']} ms"
        tol = p.get("tol")
        return f"{ref} == {s.label(p['v'])}" + (f" ± {num(tol)}" if tol else "") + (f" within {p['ms']} ms" if p.get("ms") else "")
    if p["k"] == "stay":
        return f"{ref} stays {s.label(p['v'])} for the whole {p['ms']} ms"
    if p["k"] == "meas":
        return f"{s.name} read over XCP == {s.label(p['v'])} ± {num(p['tol'])}{(' ' + s.unit) if s.unit else ''}"
    if p["k"] == "dtc":
        return f"{p['c']}: {p['txt']}"
    if p["k"] == "cyc":
        return f"{p['n']} consecutive gaps of {p['m']}, each {p['lo']} ms <= gap <= {p['hi']} ms"
    if p["k"] == "man":
        return p["t"].replace("Check: ", "Tester confirms: ")
    return ""


def _test(f: Feature, n: int, kind: str, title: str, req: tuple[str, str], pre: list[dict], steps: list[dict],
          exp: list[dict], manual: bool = False, extra_pass: list[str] | None = None) -> dict:
    pass_ = [x for x in (_pass_line(f, p) for p in exp) if x] + (extra_pass or [])
    return {"id": f"TS_{f.code}_{n:03d}", "type": kind, "title": title, "req": list(req), "manual": manual or any(p["k"] == "man" for p in steps + exp),
            "pre": pre, "steps": steps, "exp": exp, "pass": pass_}


# ----------------------------------------------------------------------------- the specification

def build_feature(f: Feature) -> list[dict]:
    tests: list[dict] = []
    n = 0
    doc = re.sub(r"\.(docx?|xlsx?|pdf)$", "", f.document or f.name)
    short = (re.search(r"(FS_\d+)", doc) or [None, doc])[1]
    state = _state_signal(f)
    state_val = {v.upper(): k for k, v in (state.enum.items() if state else [])}

    # ---- functional: one test per state transition
    for t in f.transitions:
        n += 1
        pre: list[dict] = []
        src, tgt = (t.get("source") or "").strip(), (t.get("target") or "").strip()
        if state and src.upper() in state_val:
            pre.append(step("req", s=state.name, v=state_val[src.upper()]))
        elif src:
            pre.append(step("man", t=f"ECU in {src}"))
        steps, _ = _condition_steps(f, t.get("condition", ""))
        made = [x for x in steps if x["k"] == "man" and x["t"].startswith("Make ")]
        if made and len(made) < len(steps):               # interlocks held by other features are preconditions
            pre += made
            steps = [x for x in steps if x not in made]
        if not steps:
            steps = [step("man", t=f"Bring about: {t.get('condition', '')}")]
        timeout = re.match(r"\s*timeout\s+(.*)$", t.get("condition", ""), re.I)
        if timeout:
            # (split outside the f-string: a backslash inside an f-string expression needs Python 3.12; CI runs 3.11)
            limit = re.split(r"\s+or\s+", timeout.group(1), flags=re.I)[0].strip()
            steps = [step("wait", ms=f"{limit} + 100", why="the awaited answer never comes")]
        exp: list[dict] = []
        if state and tgt.upper() in state_val:
            exp.append(step("exp", s=state.name, v=state_val[tgt.upper()], ms=within(state)))
        exp += _action_steps(f, t.get("action", ""))
        title = f"{src} to {tgt}" if src and tgt else t.get("id", "transition")
        tests.append(_test(f, n, "Functional", f"{t.get('id', '')} {title}".strip(),
                           (f"{short} · State transition {t.get('id', '')} ({src} → {tgt})",
                            f"Condition: {t.get('condition', '')}. Action: {t.get('action', '')}."), pre, steps, exp))

    # ---- functional, no state machine: every output starts at its init value with the inputs at theirs
    if not f.transitions:
        ins = [f.sigs[i] for i in f.inputs if f.sigs[i].via in ("can", "lin", "hw") and f.sigs[i].init]
        for o in [f.sigs[x] for x in f.outputs if f.sigs[x].via in ("can", "lin", "hw") and f.sigs[x].init]:
            v = value_of(o, o.init)
            if v is None:
                continue
            n += 1
            pre = [step("set", s=i.name, v=value_of(i, i.init)) for i in ins if value_of(i, i.init) is not None]
            tests.append(_test(f, n, "Functional", f"{o.name} at its init value with every input at its init value",
                               (f"{short} · output {o.name}", f"{o.desc} Init: {o.init}."), pre,
                               [step("wait", ms=within(o), why="three cycles of its message")],
                               [step("exp", s=o.name, v=v, ms=within(o))]))

    # ---- network: per message the feature sends (cycle, init values); per message it receives (timeout)
    tx: dict[str, list[Sig]] = {}
    rx: dict[str, list[Sig]] = {}
    for name in f.outputs:
        s = f.sigs[name]
        if s.via in ("can", "lin") and s.msg:
            tx.setdefault(s.msg, []).append(s)
    for name in f.inputs:
        s = f.sigs[name]
        if s.via in ("can", "lin") and s.msg:
            rx.setdefault(s.msg, []).append(s)
    for msg, sigs in tx.items():
        s0 = sigs[0]
        if s0.cycle and s0.via == "can":
            n += 1
            lo, hi = round(s0.cycle * 0.9), round(s0.cycle * 1.1 + 0.4999)
            frames = max(50, min(1000, 10000 // s0.cycle))
            tests.append(_test(f, n, "Network", f"{msg} is sent every {s0.cycle} ms",
                               (f"{s0.bus} · {msg} {s0.msg_id}", f"Cycle {s0.cycle} ms; this ECU sends it ({', '.join(x.name for x in sigs)})."),
                               [], [step("cyc", m=msg, ms=s0.cycle, lo=lo, hi=hi, n=frames)], [step("cyc", m=msg, ms=s0.cycle, lo=lo, hi=hi, n=frames)]))
        inits = [(x, value_of(x, x.init)) for x in sigs if x.init and value_of(x, x.init) is not None]
        if inits:
            n += 1
            tests.append(_test(f, n, "Network", f"{msg} starts at its init values",
                               (f"{s0.bus} · {msg} {s0.msg_id}", "Init: " + ", ".join(f"{x.name} = {x.init}" for x, _ in inits) + "."),
                               [step("man", t="ECU powered off or asleep")], [step("man", t="Wake the ECU (KL15 on)")],
                               [step("exp", s=x.name, v=v, ms=within(x), first=True) for x, v in inits]))
    for msg, sigs in rx.items():
        s0 = sigs[0]
        if s0.timeout:
            n += 1
            tests.append(_test(f, n, "Network", f"Loss of {msg} is detected",
                               (f"{s0.bus} · {msg} {s0.msg_id}", f"Cycle / timeout: {s0.cycle} ms / {s0.timeout} ms; read by this feature: {', '.join(x.name for x in sigs)}."),
                               [step("man", t=f"{msg} sent by the rest-bus simulation with valid values")],
                               [step("stop", m=msg), step("wait", ms=s0.timeout + (s0.cycle or 0), why=f"timeout {s0.timeout} ms + one cycle")],
                               [step("dtc", c=f"{msg} timeout", txt="communication-loss event set"),
                                step("man", t=f"Check: the feature's timeout reaction for {', '.join(x.name for x in sigs)} as its document states")]))
        elif s0.timeout_text and s0.via == "lin":
            n += 1
            tests.append(_test(f, n, "Network", f"Missing {msg} responses are detected",
                               (f"{s0.bus} · {msg} {s0.msg_id}", f"Schedule {s0.cycle} ms; timeout: {s0.timeout_text}."),
                               [step("man", t=f"{msg} answered by the LIN slave simulation")],
                               [step("stop", m=msg), step("wait", ms=5 * (s0.cycle or 40), why="five schedule slots")],
                               [step("dtc", c=f"{msg} no response", txt="LIN response-error event set")]))

    # ---- hardware: per wired input and output of the feature
    for name in f.inputs + f.outputs:
        s = f.sigs[name]
        if s.via != "hw":
            continue
        where = f"HSIS {s.pin} {s.pin_name}".strip() if s.pin_from == "hsis" else (f"document pin {s.pin}" if s.pin else "pin not mapped yet")
        ref = (f"{short} signal table · {s.name}; {where}", f"{s.dtype or s.kind}. " + (f"Diagnosis: {s.diag}." if s.diag else "") + (f" Debounce {s.debounce} ms." if s.debounce else ""))
        if not s.out and s.analog:
            lo_d, hi_d = _thresholds(s.diag)
            lo, hi = (s.lo if s.lo is not None else 0.0), (s.hi if s.hi is not None else 5.0)
            a, b = (lo_d if lo_d is not None else lo), (hi_d if hi_d is not None else hi)
            tol = round(max((s.res or 0) * 10, (hi - lo) * 0.01), 3)
            pts = sorted({round(a + (b - a) * x, 2) for x in (0.1, 0.5, 0.9)})
            n += 1
            st, ex = [], []
            for v in pts:
                st.append(step("set", s=s.name, v=v, ms=200))
                ex.append(step("meas", s=s.name, v=v, tol=tol))
            tests.append(_test(f, n, "Hardware", f"{s.name} reads {', '.join(num(p, s) for p in pts)} {s.unit}".strip(), ref, [], st, ex))
            if lo_d is not None or hi_d is not None:
                n += 1
                st, ex = [], []
                if lo_d is not None:
                    st.append(step("set", s=s.name, v=round(lo_d * 0.8, 3), ms=500))
                    ex.append(step("dtc", c=f"{s.name} low", txt=f"event set below {num(lo_d, s)} {s.unit}"))
                if hi_d is not None:
                    st.append(step("set", s=s.name, v=round(hi_d * 1.03 if hi_d else 0.1, 3), ms=500))
                    ex.append(step("dtc", c=f"{s.name} high", txt=f"event set above {num(hi_d, s)} {s.unit}"))
                tests.append(_test(f, n, "Hardware", f"{s.name} out of range is diagnosed", ref, [], st, ex))
        elif not s.out:
            low_active = "active low" in (s.dtype + " " + s.desc).lower()
            on, off = (0, 1) if low_active else (1, 0)
            n += 1
            tests.append(_test(f, n, "Hardware", f"{s.name} follows its pin ({'active low' if low_active else 'active high'})", ref,
                               [], [step("set", s=s.name, v=off, ms=200, raw=True), step("set", s=s.name, v=on, ms=200, raw=True)],
                               [step("meas", s=s.name, v=1, tol=0)]))
            if s.debounce:
                n += 1
                short_p, long_p = max(1, s.debounce // 2), s.debounce * 2
                tests.append(_test(f, n, "Hardware", f"{s.name} ignores pulses shorter than its {s.debounce} ms debounce", ref,
                                   [step("set", s=s.name, v=off, raw=True)],
                                   [step("set", s=s.name, v=on, ms=short_p, raw=True), step("set", s=s.name, v=off, ms=200, raw=True),
                                    step("set", s=s.name, v=on, ms=long_p, raw=True)],
                                   [step("meas", s=s.name, v=1, tol=0)],
                                   extra_pass=[f"After the {short_p} ms pulse {s.name} still reads 0"]))
        else:
            d = (s.diag or "").lower()
            if "open" in d:
                n += 1
                tests.append(_test(f, n, "Hardware", f"{s.name} open load is diagnosed", ref,
                                   [step("man", t=f"{s.name} switched on")], [step("man", t=f"Disconnect the load at {s.pin or s.name}")],
                                   [step("dtc", c=f"{s.name} open load", txt="event set from the driver status")], manual=True))
            if "short" in d:
                n += 1
                tests.append(_test(f, n, "Hardware", f"{s.name} short circuit is diagnosed", ref,
                                   [step("man", t=f"{s.name} switched on")], [step("man", t=f"Short {s.pin or s.name} to ground, then to battery")],
                                   [step("dtc", c=f"{s.name} short", txt="event set for each fault")], manual=True))
    return tests


def _thresholds(diag: str) -> tuple[float | None, float | None]:
    lo = hi = None
    m = re.search(r"(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)", diag or "")
    if m:
        lo, hi = _f(m.group(1)), _f(m.group(2))
    a = re.search(r"<\s*([\d.]+)", diag or "")
    b = re.search(r">\s*([\d.]+)", diag or "")
    return (lo if lo is not None else (_f(a.group(1)) if a else None), hi if hi is not None else (_f(b.group(1)) if b else None))


def features_from(apps: list[dict], hw_signals: list[dict], pins: list[dict], networks: list[dict] | None = None) -> list[Feature]:
    """Features with their signals, from the wizard's (or the project's) features, finalized H/W
    signals, pin mapping and the network scan (message and sender of a signal its description lacks)."""
    on_bus: dict[str, dict] = {}
    for d in networks or []:
        for s in d.get("signals", []):
            on_bus.setdefault(s.get("name", ""), {**s, "bus": d.get("bus", ""), "document": d.get("document", "")})
    req = {r.get("name", "").lower(): r for r in hw_signals}
    feats, codes = [], set()
    for a in apps:
        sigs: dict[str, Sig] = {}
        ins, outs = [], []
        for out, lst in ((False, a.get("inputs", [])), (True, a.get("outputs", []))):
            for x in lst:
                name = x.get("name", "") if isinstance(x, dict) else str(x)
                if not name:
                    continue
                s = parse_info(name, (x.get("via") if isinstance(x, dict) else "") or "internal", x.get("info", "") if isinstance(x, dict) else "", out)
                if s.via in ("can", "lin") and not s.msg and name in on_bus:
                    b = on_bus[name]
                    s.msg, s.node = b.get("message", ""), b.get("sender", "")
                    s.bus = s.bus or f"{b.get('bus', '')} {b.get('document', '')}".strip()
                if name.lower() in req:
                    merge_requirement_signal(s, req[name.lower()])
                sigs[name] = s
                (outs if out else ins).append(name)
        map_pins(list(sigs.values()), pins)
        code = feature_code(a.get("name", ""), a.get("document", ""))
        base, i = code, 2
        while code in codes:
            code, i = f"{base}{i}", i + 1
        codes.add(code)
        feats.append(Feature(name=a.get("name", ""), code=code, document=a.get("document", ""), asil=a.get("asil", ""),
                             requirements=int(a.get("requirements") or 0), sigs=sigs, inputs=ins, outputs=outs,
                             states=a.get("states") or [], transitions=a.get("transitions") or []))
    return feats


def specification(apps: list[dict], hw_signals: list[dict], pins: list[dict], networks: list[dict] | None = None,
                  edits: dict[str, dict] | None = None) -> dict:
    """The whole answer for the page: per feature its tests, signals (for the sheet) and scripts. ``edits``: the
    tester's version of some tests ({id: {title, pre, steps, expected, pass}} as text, from the test catalogue): such a
    test keeps its ID, shows the edited text on the sheet and runs as a tester's procedure in the scripts."""
    out = []
    for f in features_from(apps, hw_signals, pins, networks):
        tests = build_feature(f)
        for t in tests:
            e = (edits or {}).get(t["id"])
            if e:
                t["edited"] = {k: e.get(k) for k in ("title", "pre", "steps", "expected", "pass")}
                t["title"] = e.get("title") or t["title"]
                t["pass"] = list(e.get("pass") or t["pass"])
                t["manual"] = True
        py, pymap = python_script(f, tests)
        capl, caplmap = capl_script(f, tests)
        used = {p.get("s") for t in tests for p in t["pre"] + t["steps"] + t["exp"] if p.get("s")}
        out.append({"code": f.code, "name": f.name, "document": f.document, "asil": f.asil, "requirements": f.requirements,
                    "tests": tests,
                    "signals": {n: {"where": s.where, "via": s.via, "unit": s.unit, "enum": {str(k): v for k, v in s.enum.items()},
                                    "pin": s.pin, "pinFrom": s.pin_from, "msg": s.msg} for n, s in f.sigs.items() if n in used},
                    "scripts": {"py": {"file": f"test_{f.code.lower()}.py", "text": py, "lines": pymap},
                                "capl": {"file": f"TS_{f.code}.can", "text": capl, "lines": caplmap}}})
    return {"features": out, "library": {"py": {"file": "karnex_bench.py", "text": PY_LIB}, "capl": {"file": "karnex_bench.cin", "text": CAPL_LIB}}}


# ----------------------------------------------------------------------------- scripts

def _tm(x) -> str:
    """A time: a number, or a calibration name ``P.PWR_tStartBtnMin + 100``."""
    return str(x) if isinstance(x, (int, float)) else re.sub(r"^([A-Za-z_]\w*)", r"P.\1", str(x)).replace(" ", "")


def _ctm(x) -> str:
    return str(x) if isinstance(x, (int, float)) else re.sub(r"^([A-Za-z_]\w*)", r"@sysvar::Cal::\1", str(x)).replace(" ", "")


def _py(f: Feature, p: dict) -> list[str]:
    s = f.sigs.get(p.get("s", "")) if p.get("s") else None
    k = p["k"]
    lab = (lambda v: f"  # {s.enum[v]}" if s and isinstance(v, int) and v in s.enum else "")
    if k == "set":
        if s.via == "hw":
            line = (f'bench.io.set_voltage("{s.pin}", {num(p["v"], s)})  # {s.name}' if s.analog and not p.get("raw")
                    else f'bench.io.set_digital("{s.pin}", {p["v"]})  # {s.name}')
        elif s.via == "internal":
            line = f'bench.xcp.write("{s.name}", {p["v"]})'
        else:
            line = f'bench.send("{s.msg or s.name}", {s.name}={num(p["v"], s)}){lab(p["v"])}'
        return [line] + ([f"bench.wait_ms({_tm(p['ms'])})"] if p.get("ms") else [])
    if k in ("exp", "req"):
        fn = "require" if k == "req" else "expect"
        if s.via == "hw":
            return [f'bench.io.{fn}_output("{s.pin}", {p["v"]}, within_ms={p.get("ms", 100)})  # {s.name}']
        first = ", first_frame=True" if p.get("first") else ""
        ms = f", within_ms={p['ms']}" if p.get("ms") and k == "exp" else ""
        ref = f"{s.msg}.{s.name}" if s.msg else s.name
        return [f'bench.{fn}("{ref}", {num(p["v"], s)}{ms}{first}){lab(p["v"])}']
    if k == "stay":
        return [f'bench.expect_stays("{s.msg}.{s.name}", {num(p["v"], s)}, for_ms={p["ms"]}){lab(p["v"])}']
    if k == "meas":
        return [f'bench.xcp.expect("{s.name}", {num(p["v"], s)}, tol={num(p["tol"])})  # read over XCP']
    if k == "wait":
        return [f"bench.wait_ms({_tm(p['ms'])})" + (f"  # {p['why']}" if p.get("why") else "")]
    if k == "stop":
        return [f'bench.stop("{p["m"]}")']
    if k == "cyc":
        return [f'bench.expect_cycle("{p["m"]}", min_ms={p["lo"]}, max_ms={p["hi"]}, frames={p["n"]})']
    if k == "dtc":
        return [f'bench.uds.expect_event("{p["c"]}")  # {p["txt"]}']
    if k == "man":
        return ['bench.operator("' + p["t"].replace('"', "'") + '")']
    return []


def _capl(f: Feature, p: dict) -> list[str]:
    s = f.sigs.get(p.get("s", "")) if p.get("s") else None
    k = p["k"]
    lab = (lambda v: f"  // {s.enum[v]}" if s and isinstance(v, int) and v in s.enum else "")
    if k == "set":
        if s.via == "hw":
            line = f"@sysvar::KarnexIO::{s.name} = {num(p['v'], s)};  // {s.pin}"
        elif s.via == "internal":
            line = f'xcpWrite("{s.name}", {p["v"]});'
        else:
            line = f"${s.msg}::{s.name} = {num(p['v'], s)};{lab(p['v'])}" if s.msg else f"${s.name} = {num(p['v'], s)};"
        return [line] + ([f"testWaitForTimeout({_ctm(p['ms'])});"] if p.get("ms") else [])
    if k in ("exp", "req"):
        fn = "require" if k == "req" else "expect"
        if s.via == "hw":
            return [f"{fn}Output(@sysvar::KarnexIO::{s.name}, {p['v']}, {p.get('ms', 100)});  // {s.pin}"]
        ref = f"{s.msg}::{s.name}" if s.msg else s.name
        return [f"{fn}Signal({ref}, {num(p['v'], s)}, {p.get('ms', 500)});{lab(p['v'])}"]
    if k == "stay":
        return [f"expectStays({s.msg}::{s.name}, {num(p['v'], s)}, {p['ms']});{lab(p['v'])}"]
    if k == "meas":
        return [f'xcpExpect("{s.name}", {num(p["v"], s)}, {num(p["tol"])});']
    if k == "wait":
        return [f"testWaitForTimeout({_ctm(p['ms'])});" + (f"  // {p['why']}" if p.get("why") else "")]
    if k == "stop":
        return [f'stopMessage("{p["m"]}");']
    if k == "cyc":
        return [f"checkCycle({p['m']}, {p['lo']}, {p['hi']}, {p['n']});"]
    if k == "dtc":
        return [f'expectEvent("{p["c"]}");  // {p["txt"]}']
    if k == "man":
        return ['testWaitForTesterConfirmation("' + p["t"].replace('"', "'") + '");']
    return []


def python_script(f: Feature, tests: list[dict]) -> tuple[str, dict[str, int]]:
    L = [f'"""{f.name}: automated tests.',
         f"Generated by KARNEX AI Studio from test specification TS_{f.code} ({f.document or 'feature'}, the project",
         "databases and the HSIS). Change the specification and generate again; do not edit by hand.",
         f'Run: pytest test_{f.code.lower()}.py --bench bench.ini"""',
         "import pytest", "", "from karnex_bench import P  # bench parameters and calibration names (P.<name>)", ""]
    where: dict[str, int] = {}
    for t in tests:
        L.append("")
        where[t["id"]] = len(L) + 1
        if t["manual"]:
            L.append("@pytest.mark.manual")
        L.append(f"def test_{t['id'].lower()}(bench):")
        L.append(f'    """{t["title"]}. Requirement: {t["req"][0]}."""')
        if t.get("edited"):
            L.append("    # edited by the tester in AI Studio: run as written, the tester confirms each line")
            e = t["edited"]
            for head, tag, part in (("preconditions", "Precondition", e.get("pre") or []), ("test actions", "Action", e.get("steps") or []),
                                    ("expected results", "Check", e.get("expected") or [])):
                if part:
                    L.append(f"    # {head}")
                    L += [f"    bench.operator({(tag + ': ' + x)!r})" for x in part]
            continue
        for head, part in (("preconditions", t["pre"]), ("test actions", t["steps"]), ("expected results", t["exp"])):
            if part:
                L.append(f"    # {head}")
                for p in part:
                    L += ["    " + x for x in _py(f, p)]
        if not (t["pre"] or t["steps"] or t["exp"]):
            L.append("    pass")
    return "\n".join(L) + "\n", where


def capl_script(f: Feature, tests: list[dict]) -> tuple[str, dict[str, int]]:
    L = [f"/* {f.name}: CANoe test module.",
         f"   Generated by KARNEX AI Studio from test specification TS_{f.code}. Needs the project DBC/LDF in the",
         "   CANoe database and the KarnexIO / Cal system variables of karnex_bench.cin. */",
         "includes", "{", '  #include "karnex_bench.cin"', "}"]
    where: dict[str, int] = {}
    for t in tests:
        L.append("")
        where[t["id"]] = len(L) + 1
        L += [f"testcase {t['id']}()", "{", f'  testCaseTitle("{t["id"]}", "{t["title"]}");',
              f'  testCaseDescription("Requirement: {t["req"][0]}");']
        if t.get("edited"):
            e = t["edited"]
            L.append("  // edited by the tester in AI Studio: run as written")
            for tag, head, part in (("Pre", "Preconditions", e.get("pre") or []), ("Act", "Test actions", e.get("steps") or []),
                                    ("Exp", "Expected results", e.get("expected") or [])):
                if part:
                    L.append(f'  testStep("{tag}", "{head}");')
                    L += ['  testStep("Tester", "' + x.replace('\\', '/').replace('"', "'") + '");' for x in part]
            L.append("}")
            continue
        for tag, head, part in (("Pre", "Preconditions", t["pre"]), ("Act", "Test actions", t["steps"]), ("Exp", "Expected results", t["exp"])):
            if part:
                L.append(f'  testStep("{tag}", "{head}");')
                for p in part:
                    L += ["  " + x for x in _capl(f, p)]
        L.append("}")
    L += ["", "void MainTest()", "{"] + [f"  {t['id']}();" for t in tests] + ["}"]
    return "\n".join(L) + "\n", where


PY_LIB = '''"""Bench adapter for the generated tests (KARNEX AI Studio).

CAN through python-can (PCAN, Kvaser, Vector ...), signal coding through cantools and the project DBC
files. The LIN master, the I/O box, the power supply, UDS and XCP are left to the bench: fill in the
methods marked "bench" for yours. A step the bench cannot do yet skips its test instead of failing it.
"""
import configparser
import time

import pytest

try:
    import can
    import cantools
except ImportError:  # pragma: no cover - only on the bench PC
    can = cantools = None


class _Params(dict):
    """Bench parameters and calibration values from bench.ini [parameters] (P.PWR_tStartBtnMin)."""
    def __getattr__(self, name):
        if name not in self:
            pytest.skip(f"Set {name} in bench.ini [parameters]")
        return float(self[name])


P = _Params()


class Bench:
    def __init__(self, ini="bench.ini"):
        cfg = configparser.ConfigParser()
        cfg.optionxform = str
        cfg.read(ini)
        P.update(cfg["parameters"] if "parameters" in cfg else {})
        self.db = cantools.database.Database() if cantools else None
        self.buses = {}
        for name, sec in ((n, cfg[n]) for n in cfg.sections() if n.startswith("can")):
            self.buses[name] = can.Bus(interface=sec.get("interface", "pcan"), channel=sec.get("channel"),
                                       bitrate=sec.getint("bitrate", 500000))
            for f in sec.get("dbc", "").split(","):
                if f.strip():
                    self.db.add_dbc_file(f.strip())
        self.tasks, self.values = {}, {}
        self.io = _Stub("I/O box")
        self.psu = _Stub("power supply")
        self.uds = _Stub("UDS")
        self.xcp = _Stub("XCP")

    # ---- CAN
    def send(self, message, **signals):
        msg = self.db.get_message_by_name(message)
        self.values.setdefault(message, {s.name: (s.initial or 0) for s in msg.signals}).update(signals)
        frame = can.Message(arbitration_id=msg.frame_id, data=msg.encode(self.values[message]), is_extended_id=msg.is_extended_frame)
        if message in self.tasks:
            self.tasks[message].modify_data(frame)
        else:
            bus = next(iter(self.buses.values()))
            self.tasks[message] = bus.send_periodic(frame, (msg.cycle_time or 100) / 1000)

    def stop(self, message):
        if message in self.tasks:
            self.tasks.pop(message).stop()

    def _read(self, message, timeout_s):
        msg = self.db.get_message_by_name(message)
        end = time.monotonic() + timeout_s
        bus = next(iter(self.buses.values()))
        while time.monotonic() < end:
            frame = bus.recv(max(0.0, end - time.monotonic()))
            if frame is not None and frame.arbitration_id == msg.frame_id:
                return msg.decode(frame.data, decode_choices=False)
        return None

    def expect(self, ref, value, within_ms=500, tol=0, first_frame=False):
        message, signal = ref.split(".")
        end = time.monotonic() + within_ms / 1000
        last = None
        while time.monotonic() < end:
            got = self._read(message, end - time.monotonic())
            if got is None:
                break
            last = got[signal]
            if abs(last - value) <= tol + 1e-9:
                return
            if first_frame:
                break
        pytest.fail(f"{ref} = {last}, expected {value} within {within_ms} ms")

    def require(self, ref, value, within_ms=2000):
        try:
            self.expect(ref, value, within_ms)
        except pytest.fail.Exception as e:
            pytest.skip(f"Precondition not met: {e}")

    def expect_stays(self, ref, value, for_ms):
        message, signal = ref.split(".")
        end = time.monotonic() + for_ms / 1000
        while time.monotonic() < end:
            got = self._read(message, end - time.monotonic())
            if got is not None and got[signal] != value:
                pytest.fail(f"{ref} changed to {got[signal]}, expected {value} for {for_ms} ms")

    def expect_cycle(self, message, min_ms, max_ms, frames):
        msg = self.db.get_message_by_name(message)
        bus = next(iter(self.buses.values()))
        stamps = []
        while len(stamps) <= frames:
            frame = bus.recv(max_ms * 3 / 1000)
            if frame is None:
                pytest.fail(f"{message} stopped after {len(stamps)} frames")
            if frame.arbitration_id == msg.frame_id:
                stamps.append(frame.timestamp)
        gaps = [(b - a) * 1000 for a, b in zip(stamps, stamps[1:])]
        bad = [g for g in gaps if not min_ms <= g <= max_ms]
        assert not bad, f"{len(bad)} of {len(gaps)} gaps outside {min_ms}..{max_ms} ms (worst {max(bad, key=lambda g: abs(g - (min_ms + max_ms) / 2)):.1f} ms)"

    def wait_ms(self, ms):
        time.sleep(ms / 1000)

    def operator(self, text):
        answer = input(f"\\n[tester] {text}\\nDone? (y/n) ")
        if answer.strip().lower() != "y":
            pytest.fail(f"Tester did not confirm: {text}")

    def close(self):
        for t in self.tasks.values():
            t.stop()
        for b in self.buses.values():
            b.shutdown()


class _Stub:
    """A bench device not set up yet: the test that needs it is skipped and says why."""
    def __init__(self, what):
        self.what = what

    def __getattr__(self, name):
        def call(*a, **k):
            pytest.skip(f"{self.what} not set up on this bench ({name})")
        return call


@pytest.fixture(scope="module")
def bench(request):
    b = Bench(request.config.getoption("--bench", default="bench.ini"))
    yield b
    b.close()
'''

CONFTEST = '''from karnex_bench import bench  # noqa: F401  (the fixture)


def pytest_addoption(parser):
    parser.addoption("--bench", default="bench.ini", help="bench configuration")


def pytest_configure(config):
    config.addinivalue_line("markers", "manual: needs a tester at the bench")
'''

BENCH_INI = '''; Bench configuration for the generated tests.
[can0]
interface = pcan
channel = PCAN_USBBUS1
bitrate = 500000
dbc = VCU_Body_CAN0.dbc

[parameters]
; calibration values the tests name (P.<name>): fill in from the calibration data set
'''

CAPL_LIB = '''/* Helpers for the generated CANoe test modules (KARNEX AI Studio).
   System variables: KarnexIO::<signal> drives the I/O box, Cal::<name> holds calibration values. */
variables
{
}

void expectSignal(signal * sig, float value, dword timeoutMs)
{
  if (testWaitForSignalMatch(sig, value, timeoutMs) == 1)
    testStepPass("Exp", "%s = %g", sig.name, value);
  else
    testStepFail("Exp", "%s did not reach %g within %d ms", sig.name, value, timeoutMs);
}

void requireSignal(signal * sig, float value, dword timeoutMs)
{
  if (testWaitForSignalMatch(sig, value, timeoutMs) != 1)
    testStepFail("Pre", "Precondition %s = %g not met", sig.name, value);
}

void expectStays(signal * sig, float value, dword forMs)
{
  if (testWaitForSignalNotMatch(sig, value, forMs) == 0)
    testStepPass("Exp", "%s stayed %g", sig.name, value);
  else
    testStepFail("Exp", "%s left %g", sig.name, value);
}

void checkCycle(message * msg, dword minMs, dword maxMs, dword frames)
{
  dword chk;
  chk = ChkStart_MsgAbsCycleTimeViolation(msg, minMs, maxMs);
  testWaitForTimeout(frames * maxMs);
  if (ChkQuery_NumEvents(chk) == 0) testStepPass("Cycle", "all gaps within %d..%d ms", minMs, maxMs);
  else testStepFail("Cycle", "%d gaps outside %d..%d ms", ChkQuery_NumEvents(chk), minMs, maxMs);
  ChkControl_Destroy(chk);
}

/* Bench-specific: fill in for your I/O box, rest-bus simulation, diagnostics and XCP. */
void expectOutput(sysvar * out, int value, dword timeoutMs) { testStepFail("Exp", "expectOutput: set up the I/O box read-back"); }
void requireOutput(sysvar * out, int value, dword timeoutMs) { testStepFail("Pre", "requireOutput: set up the I/O box read-back"); }
void stopMessage(char name[]) { testStepFail("Act", "stopMessage: set up the rest-bus simulation"); }
void expectEvent(char name[]) { testStepFail("Exp", "expectEvent: set up the diagnostic read-out"); }
void xcpWrite(char name[], float value) { testStepFail("Act", "xcpWrite: set up XCP"); }
void xcpExpect(char name[], float value, float tol) { testStepFail("Exp", "xcpExpect: set up XCP"); }
'''


# ----------------------------------------------------------------------------- files

def _step_text(spec_feature: dict, p: dict) -> str:
    sig = spec_feature["signals"].get(p.get("s", ""), {})
    lab = (lambda v: f"{v} ({sig['enum'][str(v)]})" if isinstance(v, int) and str(v) in sig.get("enum", {}) else f"{v} {sig.get('unit', '')}".strip())
    k = p["k"]
    if k == "set":
        return f"Set {p['s']} [{sig.get('where', '')}] = {lab(p['v'])}" + (f", hold {p['ms']} ms" if p.get("ms") else "")
    if k == "req":
        return f"{p['s']} [{sig.get('where', '')}] == {lab(p['v'])}"
    if k == "exp":
        return f"{p['s']} [{sig.get('where', '')}] == {lab(p['v'])}" + (f" within {p['ms']} ms" if p.get("ms") else "") + (" (first frame)" if p.get("first") else "")
    if k == "stay":
        return f"{p['s']} stays {lab(p['v'])} for {p['ms']} ms"
    if k == "meas":
        return f"{p['s']} read over XCP == {lab(p['v'])} ± {p['tol']}"
    if k == "wait":
        return f"Wait {p['ms']} ms" + (f" ({p['why']})" if p.get("why") else "")
    if k == "stop":
        return f"Stop sending {p['m']}"
    if k == "cyc":
        return f"Measure {p['n']} gaps of {p['m']}"
    if k == "dtc":
        return f"Event {p['c']}: {p['txt']}"
    if k == "man":
        return f"Tester: {p['t']}"
    return ""


def xlsx(spec: dict, codes: list[str] | None = None) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = Workbook()
    wb.remove(wb.active)
    head = ["Test ID", "Type", "Title", "Requirement", "Requirement text", "Preconditions", "Test actions",
            "Expected results", "Pass criteria", "Runs", "Python test", "CAPL test case", "Result", "Comment"]
    for f in spec["features"]:
        if codes and f["code"] not in codes:
            continue
        ws = wb.create_sheet(f"TS_{f['code']}"[:31])
        ws.append([f"TS_{f['code']} · {f['name']}"])
        ws["A1"].font = Font(bold=True, size=13)
        ws.append([f"Based on {f['document'] or 'the feature'}, the project databases and the HSIS. {f['asil']}".strip()])
        ws.append([])
        ws.append(head)
        for c in ws[4]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="1F3A68")
        for t in f["tests"]:
            e = t.get("edited")
            ws.append([t["id"], t["type"], t["title"], t["req"][0], t["req"][1],
                       "\n".join(e.get("pre") or []) if e else "\n".join(_step_text(f, p) for p in t["pre"]),
                       "\n".join(f"{i}. {x}" for i, x in enumerate(e.get("steps") or [], 1)) if e else
                       "\n".join(f"{i}. {_step_text(f, p)}" for i, p in enumerate(t["steps"], 1)),
                       "\n".join(e.get("expected") or []) if e else "\n".join(_step_text(f, p) for p in t["exp"]),
                       "\n".join(t["pass"]), "needs a tester (edited)" if e else "needs a tester" if t["manual"] else "unattended",
                       f"{f['scripts']['py']['file']}::test_{t['id'].lower()}", f"{f['scripts']['capl']['file']}::{t['id']}", "", ""])
        for col, w in zip("ABCDEFGHIJKLMN", (14, 11, 36, 34, 44, 44, 52, 52, 52, 13, 34, 26, 10, 24)):
            ws.column_dimensions[col].width = w
        for row in ws.iter_rows(min_row=5):
            for c in row:
                c.alignment = Alignment(wrap_text=True, vertical="top")
        ws.freeze_panes = "B5"
    if not wb.sheetnames:
        wb.create_sheet("Tests")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def bundle(spec: dict) -> bytes:
    """Everything: one workbook with a sheet per feature, the Python tests and the CAPL modules."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("specification/test_specification.xlsx", xlsx(spec))
        for f in spec["features"]:
            z.writestr(f"specification/TS_{f['code']}.xlsx", xlsx(spec, [f["code"]]))
            z.writestr(f"python/{f['scripts']['py']['file']}", f["scripts"]["py"]["text"])
            z.writestr(f"capl/{f['scripts']['capl']['file']}", f["scripts"]["capl"]["text"])
        z.writestr("python/karnex_bench.py", PY_LIB)
        z.writestr("python/conftest.py", CONFTEST)
        z.writestr("python/bench.ini", BENCH_INI)
        z.writestr("capl/karnex_bench.cin", CAPL_LIB)
    return buf.getvalue()
