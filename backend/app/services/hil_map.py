"""HIL hardware-signal mapping for the Test Environment & HIL tab (step 5).

Every hardware signal of the ECU under test (finalized H/W signals with the pins of the pin mapping)
gets the HIL channel types it needs: an ECU input is stimulated by the HIL, an ECU output is measured
with a load. A HIL channel is offered only when one of its types fits and its range covers the signal's
range (and its current the signal's load). The catalogue is app/data/hil_systems.json
(a copy in <data>/_tools/hil_systems.json wins).
"""
from __future__ import annotations

import csv
import io
import json
import re
from pathlib import Path

_FILE = Path(__file__).resolve().parent.parent / "data" / "hil_systems.json"

# what the HIL must do for an ECU signal of this kind, best first
NEEDS = {
    "ai": ["analog_stim", "resistance_stim"],
    "di": ["digital_stim"],
    "wss": ["frequency_stim"],
    "hsOut": ["digital_meas", "pwm_meas"],
    "lsOut": ["digital_meas", "pwm_meas"],
    "pwmOut": ["pwm_meas", "digital_meas"],
    "hbridge": ["pwm_meas", "digital_meas"],
    "power": ["power"],
}
_SUPPLY = re.compile(r"KL_?30|KL_?15|VBAT|UBAT|BATT|SUPPLY", re.I)
_NOT_HIL = {"can", "lin", "ethernet", "flexray", "kline"}
TYPE_LABEL = {"analog_stim": "Analog in", "resistance_stim": "Analog in (resistance)", "digital_stim": "Digital in",
              "frequency_stim": "Frequency in", "digital_meas": "Digital out", "pwm_meas": "PWM out",
              "analog_meas": "Analog measure", "power": "Power supply"}


def catalogue(data_dir: Path | None = None) -> dict:
    for f in ([Path(data_dir) / "_tools" / "hil_systems.json"] if data_dir else []) + [_FILE]:
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
    return {"systems": []}


def channels(system: dict) -> list[dict]:
    """Every channel of a system: VT2004/1 ... with the types it can take."""
    out = []
    for m in system.get("modules", []):
        for i in range(1, int(m.get("channels", 1)) + 1):
            out.append({"id": f"{m['id']}/{i}", "module": m["id"], "label": f"{m['id']} ch {i}", "types": m.get("types", [])})
    return out


def _f(v) -> float | None:
    if v is None:
        return None
    m = re.search(r"-?\d+(?:[.,]\d+)?", str(v))
    return float(m.group(0).replace(",", ".")) if m else None


def _current(sig: dict) -> float | None:
    """Load current in A from the signal's details ("2 A", "500 mA")."""
    text = " ".join(str(x) for x in (sig.get("details", ""), (sig.get("spec") or {}).get("type", ""),
                                     (sig.get("spec") or {}).get("load", ""), sig.get("option", "")))
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*(mA|A)\b", text)
    if not m:
        return None
    v = float(m.group(1).replace(",", "."))
    return v / 1000 if m.group(2) == "mA" else v


def rows(signals: list[dict], pins: list[dict]) -> list[dict]:
    """One row per hardware signal: pins, needs, range and load."""
    by_label: dict[str, list[str]] = {}
    for p in pins:
        label = (p.get("label") or "").strip()
        if label:
            by_label.setdefault(label.lower(), []).append(f"{p.get('connector', '')}.{p.get('pin', '')}".strip("."))
    out = []
    for s in signals:
        kind = s.get("kind", "")
        if kind in _NOT_HIL:
            continue
        name = s.get("name", "")
        needs = list(NEEDS.get(kind, []))
        if _SUPPLY.search(name) and kind in ("ai", "other", "power"):
            needs = ["power"] + [n for n in needs if n != "power"]
        if not needs:
            continue
        spec = s.get("spec") or {}
        lo, hi = _f(spec.get("min")), _f(spec.get("max"))
        unit = spec.get("unit", "")
        if needs[0] in ("digital_stim", "digital_meas", "pwm_meas", "power") and hi is None:
            lo, hi, unit = 0.0, None, "V"
        pin_list = by_label.get(name.lower()) or ([s["pin"]] if s.get("pin") else [])
        out.append({"signal": name, "kind": kind, "type": TYPE_LABEL.get(needs[0], needs[0]), "need": needs,
                    "pins": ", ".join(pin_list) or "not mapped", "min": lo, "max": hi, "unit": unit,
                    "load": _current(s), "device": s.get("device", "")})
    return out


def fits(row: dict, channel: dict) -> dict | None:
    """The channel type that takes this signal, or None. Range: the channel covers the signal's min..max
    (when the units agree); load: the channel's current covers the signal's."""
    for need in row["need"]:
        for t in channel.get("types", []):
            if t["type"] != need:
                continue
            same_unit = not row.get("unit") or not t.get("unit") or row["unit"].strip().lower() == t["unit"].strip().lower()
            if same_unit:
                if row.get("max") is not None and t.get("max") is not None and row["max"] > t["max"]:
                    continue
                if row.get("min") is not None and t.get("min") is not None and row["min"] < t["min"]:
                    continue
            if row.get("load") is not None and t.get("maxCurrent") is not None and row["load"] > t["maxCurrent"]:
                continue
            return t
    return None


def view(signals: list[dict], pins: list[dict], system: dict | None, chosen: dict[str, str]) -> dict:
    """The mapping table: per row the compatible channels, the chosen one, the linked panel control and a status."""
    chans = channels(system) if system else []
    table = rows(signals, pins)
    used: dict[str, str] = {}
    for r in table:
        ch_id = chosen.get(r["signal"], "")
        opts = [{"id": c["id"], "label": c["label"], "type": fits(r, c)["type"]} for c in chans if fits(r, c)]
        r["options"] = sorted(opts, key=lambda o: r["need"].index(o["type"]))      # the best-suited type first
        valid = next((o for o in r["options"] if o["id"] == ch_id), None)
        if ch_id and valid and ch_id not in used:
            r["channel"], r["channelType"] = ch_id, valid["type"]
            used[ch_id] = r["signal"]
            r["status"] = "mapped"
        elif ch_id and ch_id in used:
            r["channel"], r["channelType"], r["status"] = "", "", "conflict"
            r["note"] = f"{ch_id} is already used by {used[ch_id]}"
        elif ch_id:
            r["channel"], r["channelType"], r["status"] = "", "", "incompatible"
            r["note"] = f"{ch_id} does not fit this signal's type or range"
        else:
            r["channel"], r["channelType"] = "", ""
            r["status"] = "unmapped" if r["options"] else "no channel"
            if not r["options"]:
                r["note"] = "No channel of this system fits the type and range"
        stim = r["need"][0] in ("analog_stim", "digital_stim", "frequency_stim", "resistance_stim", "power")
        r["control"] = f"HIL I/O: {r['signal']} ({'slider' if r['need'][0] in ('analog_stim', 'frequency_stim', 'resistance_stim', 'power') else 'switch' if stim else 'display'})" \
            if r["channel"] else ""
    mapped = sum(1 for r in table if r["status"] == "mapped")
    return {"rows": table, "mapped": mapped, "total": len(table), "system": (system or {}).get("id", ""),
            "systemLabel": (system or {}).get("label", "")}


def automap(signals: list[dict], pins: list[dict], system: dict, chosen: dict[str, str]) -> dict[str, str]:
    """Keeps every valid choice, then gives each unmapped signal the first free compatible channel
    (the most constrained signals first)."""
    v = view(signals, pins, system, chosen)
    out = {r["signal"]: r["channel"] for r in v["rows"] if r["status"] == "mapped"}
    used = set(out.values())
    for r in sorted((r for r in v["rows"] if r["status"] != "mapped"), key=lambda r: len(r["options"])):
        free = next((o for o in r["options"] if o["id"] not in used), None)
        if free:
            out[r["signal"]] = free["id"]
            used.add(free["id"])
    return out


HEADERS = ["Signal", "Type", "ECU pin(s)", "Range", "Load", "HIL channel", "Channel type", "Panel control", "Status"]


def _rng(r: dict) -> str:
    lo, hi = r.get("min"), r.get("max")
    if lo is None and hi is None:
        return ""

    def g(x) -> str:
        return "" if x is None else f"{x:g}"
    return f"{g(lo)} .. {g(hi)} {r.get('unit', '')}".strip()


def sheet_rows(v: dict) -> list[list[str]]:
    return [[r["signal"], r["type"], r["pins"], _rng(r), f"{r['load']:g} A" if r.get("load") is not None else "",
             r["channel"], TYPE_LABEL.get(r.get("channelType", ""), r.get("channelType", "")), r["control"], r["status"]]
            for r in v["rows"]]


def wiring_csv(v: dict) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(HEADERS)
    w.writerows(sheet_rows(v))
    return buf.getvalue().encode("utf-8-sig")


def wiring_xlsx(v: dict, title: str) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    ws = wb.active
    ws.title = "Wiring"
    ws.append([f"{title}: {v['systemLabel']} wiring ({v['mapped']} of {v['total']} mapped)"])
    ws["A1"].font = Font(bold=True)
    ws.append(HEADERS)
    for c in ws[2]:
        c.font = Font(bold=True)
    for row in sheet_rows(v):
        ws.append(row)
    for col, width in zip("ABCDEFGHI", (28, 18, 16, 18, 8, 14, 18, 34, 12)):
        ws.column_dimensions[col].width = width
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
