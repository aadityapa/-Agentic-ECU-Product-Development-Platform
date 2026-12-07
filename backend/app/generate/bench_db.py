"""The network databases as the test bench needs them (Test Environment & HIL tab).

network_scan.py lists nodes and which node sends which signal; a simulated ECU also needs, per message,
its identifier, length and cycle time, and per signal its layout, scaling, range, start value and value
table. This reads them from a DBC (or K-Stack's gzip-compressed .kdbc) and an LDF. Only what the file
states is returned: a value the file leaves open stays None.
"""
from __future__ import annotations

import re

from app.extract.extractor import unwrap

_BO = re.compile(r"^BO_\s+(\d+)\s+(\w+)\s*:\s*(\d+)\s+(\w+)", re.M)
_SG = re.compile(r"^\s*SG_\s+(\w+)\s*(?:[mM]\d*\s*)?:\s*(\d+)\|(\d+)@([01])([+-])\s*\(([^,]+),([^)]+)\)\s*"
                 r"\[([^|]*)\|([^\]]*)\]\s*\"([^\"]*)\"\s*(.*)$", re.M)
_IGNORE = {"vector__xxx", "", "-", "none"}

FD_DLC = {9: 12, 10: 16, 11: 20, 12: 24, 13: 32, 14: 48, 15: 64}


def _num(text: str) -> float | None:
    try:
        return float(text)
    except (TypeError, ValueError):
        return None


def _int_or_float(v: float | None):
    if v is None:
        return None
    return int(v) if float(v).is_integer() else v


def text_of(data: bytes | str) -> str:
    if isinstance(data, str):
        return data
    return unwrap(data).decode("latin-1", errors="replace")


# ------------------------------------------------------------------ DBC
def dbc(data: bytes | str) -> dict:
    """{bus, fd, bitrate, nodes, messages[{id, extended, name, dlc, length, sender, cycleMs, signals[...]}]}"""
    text = text_of(data)
    cycle = {int(m.group(1)): int(m.group(2))
             for m in re.finditer(r'^BA_\s+"GenMsgCycleTime"\s+BO_\s+(\d+)\s+(\d+)\s*;', text, re.M)}
    cycle_def = re.search(r'^BA_DEF_DEF_\s+"GenMsgCycleTime"\s+(\d+)\s*;', text, re.M)
    start = {(int(m.group(1)), m.group(2)): _num(m.group(3))
             for m in re.finditer(r'^BA_\s+"GenSigStartValue"\s+SG_\s+(\d+)\s+(\w+)\s+([-\d.eE+]+)\s*;', text, re.M)}
    fd_msgs = {int(m.group(1)) for m in re.finditer(r'^BA_\s+"VFrameFormat"\s+BO_\s+(\d+)\s+(1[45])\s*;', text, re.M)}
    values: dict[tuple[int, str], dict[int, str]] = {}
    for m in re.finditer(r'^VAL_\s+(\d+)\s+(\w+)\s+(.*?);\s*$', text, re.M):
        pairs = re.findall(r'(-?\d+)\s+"([^"]*)"', m.group(3))
        values[(int(m.group(1)), m.group(2))] = {int(k): v for k, v in pairs}
    baud = re.search(r'^BA_\s+"Baudrate"\s+(\d+)\s*;', text, re.M) or re.search(r'^BA_DEF_DEF_\s+"Baudrate"\s+(\d+)\s*;', text, re.M)
    fd_baud = re.search(r'^BA_\s+"BaudrateCANFD"\s+(\d+)\s*;', text, re.M) or re.search(r'^BA_DEF_DEF_\s+"BaudrateCANFD"\s+(\d+)\s*;', text, re.M)
    bustype = re.search(r'^BA_\s+"BusType"\s+"([^"]*)"\s*;', text, re.M)
    nodes_m = re.search(r"^BU_\s*:(.*)$", text, re.M)
    nodes = [n for n in (nodes_m.group(1).split() if nodes_m else []) if n.lower() not in _IGNORE]
    messages = []
    heads = list(_BO.finditer(text))
    for i, h in enumerate(heads):
        raw, name, dlc, sender = int(h.group(1)), h.group(2), int(h.group(3)), h.group(4)
        if name.startswith("VECTOR__INDEPENDENT_SIG_MSG"):
            continue
        body = text[h.end():heads[i + 1].start() if i + 1 < len(heads) else len(text)]
        body = body.split("\n\n", 1)[0] if "\n\n" in body else body
        sigs = []
        for s in _SG.finditer(body):
            sname = s.group(1)
            factor, offset = _num(s.group(6)) or 1.0, _num(s.group(7)) or 0.0
            lo, hi = _num(s.group(8)), _num(s.group(9))
            size = int(s.group(3))
            if lo == hi == 0:                 # [0|0] in a DBC: no range stated
                lo = hi = None
            raw_start = start.get((raw, sname))
            sigs.append({
                "name": sname, "start": int(s.group(2)), "size": size, "little": s.group(4) == "1",
                "signed": s.group(5) == "-", "factor": _int_or_float(factor), "offset": _int_or_float(offset),
                "min": _int_or_float(lo), "max": _int_or_float(hi), "unit": s.group(10),
                "receivers": [r.strip() for r in s.group(11).split(",") if r.strip() and r.strip().lower() not in _IGNORE],
                "startRaw": _int_or_float(raw_start),
                "startPhys": _int_or_float(round(raw_start * factor + offset, 6)) if raw_start is not None else None,
                "values": values.get((raw, sname), {}),
            })
        ext = bool(raw & 0x80000000)
        messages.append({
            "id": raw & 0x1FFFFFFF, "rawId": raw, "extended": ext, "name": name, "dlc": dlc,
            "length": FD_DLC.get(dlc, dlc) if dlc > 8 or raw in fd_msgs else dlc,
            "fd": raw in fd_msgs or dlc > 8,
            "sender": "" if sender.lower() in _IGNORE else sender,
            "cycleMs": cycle.get(raw, int(cycle_def.group(1)) if cycle_def and int(cycle_def.group(1)) > 0 else None),
            "signals": sigs,
        })
    fd = bool(fd_msgs) or any(m["fd"] for m in messages) or bool(bustype and "fd" in bustype.group(1).lower())
    for m in messages:
        for n in [m["sender"], *[r for s in m["signals"] for r in s["receivers"]]]:
            if n and n not in nodes:
                nodes.append(n)
    return {"bus": "CAN FD" if fd else "CAN", "fd": fd,
            "bitrate": int(baud.group(1)) if baud else None,
            "dataBitrate": int(fd_baud.group(1)) if fd_baud else None,
            "nodes": nodes, "messages": messages}


# ------------------------------------------------------------------ LDF
def _block(text: str, head: str) -> str:
    b = re.search(r"^\s*" + head + r"\s*\{", text, re.M)
    if not b:
        return ""
    depth, i = 1, b.end()
    while i < len(text) and depth:
        depth += {"{": 1, "}": -1}.get(text[i], 0)
        i += 1
    return text[b.end():i - 1]


def ldf(data: bytes | str) -> dict:
    """{bus: LIN, bitrate, master, nodes, messages[...]} with frames as messages (cycle from the first
    schedule table that names the frame)."""
    text = text_of(data)
    sp = re.search(r"LIN_speed\s*=\s*([\d.]+)\s*kbps", text)
    nodes_b = _block(text, "Nodes")
    master = (re.search(r"Master\s*:\s*([A-Za-z_]\w*)", nodes_b) or [None, ""])[1]
    slaves_m = re.search(r"Slaves\s*:\s*([^;]*);", nodes_b)
    slaves = [s.strip() for s in slaves_m.group(1).split(",") if s.strip()] if slaves_m else []
    sig_info: dict[str, dict] = {}
    for m in re.finditer(r"^\s*([A-Za-z_]\w*)\s*:\s*(\d+)\s*,\s*(\{[^}]*\}|-?\w+)\s*,\s*([A-Za-z_]\w*)\s*((?:,\s*[A-Za-z_]\w*\s*)*);",
                         _block(text, "Signals"), re.M):
        init = m.group(3)
        sig_info[m.group(1)] = {"size": int(m.group(2)), "init": _num(init.strip("{} ").split(",")[0]) if init else None,
                                "publisher": m.group(4),
                                "receivers": [r.strip() for r in m.group(5).split(",") if r.strip()]}
    # encodings: physical and logical values
    enc: dict[str, dict] = {}
    enc_b = _block(text, "Signal_encoding_types")
    for m in re.finditer(r"^\s*([A-Za-z_]\w*)\s*\{(.*?)\}", enc_b, re.M | re.S):
        body = m.group(2)
        logical = {int(k, 0): v for k, v in re.findall(r"logical_value\s*,\s*(0x[0-9A-Fa-f]+|\d+)\s*,\s*\"([^\"]*)\"", body)}
        phys = re.search(r"physical_value\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)(?:\s*,\s*\"([^\"]*)\")?", body)
        enc[m.group(1)] = {"values": logical,
                           "phys": (int(phys.group(1)), int(phys.group(2)), float(phys.group(3)), float(phys.group(4)), phys.group(5) or "") if phys else None}
    rep_b = _block(text, "Signal_representation")
    sig_enc: dict[str, str] = {}
    for m in re.finditer(r"^\s*([A-Za-z_]\w*)\s*:\s*([^;]*);", rep_b, re.M):
        for s in m.group(2).split(","):
            sig_enc[s.strip()] = m.group(1)
    # schedule: delay of each frame in the first table that has it
    delay: dict[str, float] = {}
    for m in re.finditer(r"^\s*([A-Za-z_]\w*)\s+delay\s+([\d.]+)\s*ms\s*;", _block(text, "Schedule_tables"), re.M):
        delay.setdefault(m.group(1), float(m.group(2)))
    frames_b = _block(text, "Frames")
    messages = []
    for m in re.finditer(r"^\s*([A-Za-z_]\w*)\s*:\s*(0x[0-9A-Fa-f]+|\d+)\s*,\s*([A-Za-z_]\w*)\s*,\s*(\d+)\s*\{(.*?)\}", frames_b, re.M | re.S):
        sigs = []
        for sm in re.finditer(r"([A-Za-z_]\w*)\s*,\s*(\d+)\s*;", m.group(5)):
            info = sig_info.get(sm.group(1), {})
            e = enc.get(sig_enc.get(sm.group(1), ""), {})
            ph = e.get("phys")
            factor, offset = (ph[2], ph[3]) if ph else (1, 0)
            lo = ph[0] * factor + offset if ph else None
            hi = ph[1] * factor + offset if ph else None
            init = info.get("init")
            sigs.append({"name": sm.group(1), "start": int(sm.group(2)), "size": info.get("size", 1), "little": True,
                         "signed": False, "factor": _int_or_float(factor), "offset": _int_or_float(offset),
                         "min": _int_or_float(lo), "max": _int_or_float(hi), "unit": ph[4] if ph else "",
                         "receivers": info.get("receivers", []),
                         "startRaw": _int_or_float(init),
                         "startPhys": _int_or_float(round(init * factor + offset, 6)) if init is not None else None,
                         "values": e.get("values", {})})
        d = delay.get(m.group(1))
        messages.append({"id": int(m.group(2), 0), "rawId": int(m.group(2), 0), "extended": False, "name": m.group(1),
                         "dlc": int(m.group(4)), "length": int(m.group(4)), "fd": False, "sender": m.group(3),
                         "cycleMs": _int_or_float(d) if d is not None else None, "signals": sigs})
    nodes = [n for n in [master, *slaves] if n]
    for msg in messages:
        if msg["sender"] and msg["sender"] not in nodes:
            nodes.append(msg["sender"])
    return {"bus": "LIN", "fd": False, "bitrate": int(round(float(sp.group(1)) * 1000)) if sp else None,
            "dataBitrate": None, "master": master, "nodes": nodes, "messages": messages}


def read(kind: str, data: bytes | str) -> dict:
    return ldf(data) if kind == "ldf" else dbc(data)


# ------------------------------------------------------------------ helpers for the generators
def control_of(sig: dict) -> str:
    """How a panel offers a signal: dropdown (value table), switch (one bit or two named values), slider."""
    vals = sig.get("values") or {}
    if vals and len(vals) > 2:
        return "dropdown"
    if sig.get("size") == 1 or (vals and len(vals) <= 2):
        return "switch"
    return "slider"


def phys_range(sig: dict) -> tuple[float, float]:
    """The physical range: the file's [min|max], else what the raw size allows."""
    if sig.get("min") is not None and sig.get("max") is not None and sig["max"] > sig["min"]:
        return float(sig["min"]), float(sig["max"])
    size = int(sig.get("size") or 1)
    f, o = float(sig.get("factor") or 1), float(sig.get("offset") or 0)
    lo_raw, hi_raw = (-(1 << (size - 1)), (1 << (size - 1)) - 1) if sig.get("signed") else (0, (1 << min(size, 52)) - 1)
    a, b = lo_raw * f + o, hi_raw * f + o
    return (min(a, b), max(a, b))
