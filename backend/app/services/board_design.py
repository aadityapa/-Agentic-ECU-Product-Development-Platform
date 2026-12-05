"""A board proposal made from the requirements, with its HSIS document.

When no board covers what the project needs, the wizard can propose one: a
connector pinout with exactly the inputs, outputs and network channels that
were asked for, plus supply pins and a reserve. The proposal is written as an
HSIS document (Word) in the layout the HSIS reader understands, and the board
is then read back from that very document, so the two always agree.

It is a specification to hand to hardware design, not a finished design: the
electrical values are the usual 12 V figures and are marked as such.
"""
from __future__ import annotations

import io
import re

from app.models.ecu_select import IoRequirement

SIZES = (24, 32, 48, 64, 80, 94, 121)
_WHEELS = ("FL", "FR", "RL", "RR")
# kind -> (label, pins per channel, usual electrical figures)
ROWS = [
    ("di", "Digital inputs", "Switch to ground or to battery, 0–16 V, threshold about 4 V, pull-up / pull-down by assembly"),
    ("ai", "Analog inputs", "0–5 V ratiometric or resistive (NTC / potentiometer), 12-bit"),
    ("wss", "Wheel-speed inputs", "Active sensor, 7 / 14 mA current interface"),
    ("hsOut", "High-side outputs", "Switches battery to the load, about 2 A continuous, short-circuit and open-load diagnosis"),
    ("lsOut", "Low-side outputs", "Switches the load to ground, about 1 A continuous, flyback protected"),
    ("hbridge", "H-bridge outputs", "Two pins per motor, about 5 A, both directions, current sense"),
    ("pwmOut", "PWM / analog outputs", "PWM up to 1 kHz, about 1 A, usable as analog output with a filter"),
    ("can", "CAN channels", "CAN FD capable transceiver, 2 pins per channel (CAN_H, CAN_L)"),
    ("lin", "LIN channels", "LIN 2.x transceiver, master or slave by assembly"),
    ("ethernet", "Ethernet", "100BASE-T1, one pair"),
    ("flexray", "FlexRay", "One channel, BP / BM"),
    ("kline", "K-Line", "ISO 9141 single wire"),
]


def _pins(req: IoRequirement, names: dict[str, list[str]]) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """(function description, project signal) for connector X1 (supply, networks, inputs) and X2 (outputs)."""
    sig = lambda kind, i: (names.get(kind) or [])[i] if i < len(names.get(kind) or []) else ""  # noqa: E731
    x1: list[tuple[str, str]] = [("KL30 +B Battery supply", ""), ("KL30 +B Battery supply", ""), ("KL31 Ground", ""), ("KL31 Ground", ""),
                                  ("KL15 Ignition", "")]
    n_supply = max(1, (req.ai + 3) // 4) if req.ai else 0
    x1 += [(f"5V Sensor supply {i + 1}", "") for i in range(n_supply)]
    for i in range(req.can):
        x1 += [(f"CAN{i}_H", sig("can", i)), (f"CAN{i}_L", sig("can", i))]
    x1 += [(f"LIN{i}", sig("lin", i)) for i in range(req.lin)]
    if req.ethernet:
        x1 += [("ETH_TRX_P Ethernet", ""), ("ETH_TRX_N Ethernet", "")]
    if req.flexray:
        x1 += [("FlexRay BP", ""), ("FlexRay BM", "")]
    if req.kline:
        x1 += [("K-LINE", "")]
    x1 += [(f"DI_{i + 1:02d} Digital input", sig("di", i)) for i in range(req.di)]
    x1 += [(f"AN_IN_{i + 1:02d} Analog input", sig("ai", i)) for i in range(req.ai)]
    x1 += [(f"WSS_{_WHEELS[i] if req.wss <= 4 else i + 1} Wheel speed", sig("wss", i)) for i in range(req.wss)]
    x2: list[tuple[str, str]] = [("KL30 +B Battery supply", "Load supply"), ("KL31 Ground", "Load ground")]
    x2 += [(f"HS_OUT_{i + 1:02d} High-side output", sig("hsOut", i)) for i in range(req.hsOut)]
    x2 += [(f"LS_OUT_{i + 1:02d} Low-side output", sig("lsOut", i)) for i in range(req.lsOut)]
    for i in range(req.hbridge):
        x2 += [(f"M{i + 1}_OUT1 H-bridge", sig("hbridge", i)), (f"M{i + 1}_OUT2 H-bridge", sig("hbridge", i))]
    x2 += [(f"PWM_OUT_{i + 1:02d} PWM output", sig("pwmOut", i)) for i in range(req.pwmOut)]
    return x1, x2


def mcu_table(base_id: str, req: IoRequirement) -> tuple[list[tuple[str, str, str, str, str]], list[str]]:
    """MCU pins for the proposed board, taken over from the board it is based on (same MCU):
    (pin, signal, used as, description, direction) rows, and what could not be given an MCU pin.

    Nothing is invented: a channel gets the MCU pins the base board uses for the same kind of
    channel. Low-side outputs are renumbered from 1, and PWM outputs take the PWM pins of the
    motor drivers that are not used as H-bridges. What the base board has no pins for is reported."""
    from app.data.mcu_pins import mcu_pins_for
    from app.generate.kstack_port import classify_signal

    rows = [tuple(r) for r in mcu_pins_for(base_id)]
    if not rows:
        return [], []
    seen = [(r, *classify_signal(r[1], r[2], r[4])) for r in rows]
    chans = lambda kind: sorted({ch for _, k, ch, role in seen if k == kind and ch > 0})  # noqa: E731
    ls_rank = {ch: i + 1 for i, ch in enumerate(chans("lsOut"))}
    motors = chans("hbridge")
    free_motors = motors[req.hbridge:]
    pwm_of = {m: i + 1 for i, m in enumerate(free_motors)}
    out = []
    for r, kind, ch, role in seen:
        pin, signal, used_as, desc, direction = r
        if kind == "lsOut" and ch in ls_rank and ls_rank[ch] != ch:
            signal = re.sub(r"\d+", str(ls_rank[ch]), signal, count=1)
        elif kind == "hbridge" and ch in pwm_of and re.match(r"^PWM[_ ]OUT[_ ]M\d", signal, re.I):
            signal = f"PWM_uC_{pwm_of[ch]}"
        out.append((pin, signal, used_as, desc, direction))
    again = [classify_signal(s, u, d) for _, s, u, _, d in out]
    have = lambda kind: {ch for k, ch, _ in again if k == kind}  # noqa: E731
    labels = {k: label for k, label, _ in ROWS}
    missing = []
    for kind in ("di", "hsOut", "lsOut", "hbridge", "pwmOut", "wss", "can", "lin"):
        n, got = getattr(req, kind), have(kind)
        if not n or 0 in got and kind not in ("can", "lin"):
            continue
        want = range(n) if kind in ("can", "lin") else range(1, n + 1)
        short = [c for c in want if c not in got]
        if short:
            missing.append(f"{labels[kind]}: {len(short)} of {n} have no MCU pin on the {base_id} board's MCU pin list")
    for kind in ("ai", "kline", "flexray", "ethernet"):
        if getattr(req, kind) and not have(kind):
            missing.append(f"{labels[kind]}: no MCU pin on the base board's MCU pin list")
    return out, missing


def _fill(rows: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Up to the next connector size, with at least a tenth of the pins in reserve."""
    want = len(rows) + max(2, len(rows) // 10)
    size = next((s for s in SIZES if s >= want), want)
    return rows + [("Reserved", "")] * (size - len(rows))


def document(name: str, ecu_name: str, req: IoRequirement, mcu: str, names: dict[str, list[str]] | None = None,
             based_on: str = "", gaps: list[str] | None = None, mcu_rows: list | None = None, missing: list[str] | None = None) -> bytes:
    """The HSIS document of the proposed board."""
    import docx

    x1, x2 = _pins(req, names or {})
    has_out = len(x2) > 2
    d = docx.Document()
    d.add_paragraph(f"Hardware Software Interface Specification ‘{name}’")
    d.add_paragraph(f"Board proposal for the {ecu_name or 'ECU'}, made by KARNEX AI Studio from the requirements of the project. "
                    "Status: proposal, to be reviewed and completed by hardware design.")
    d.add_heading("1 Scope", level=1)
    d.add_paragraph("This document defines the connector interface of a board that provides every input, output and network "
                    "channel the project requires. It was written because no existing board covers the requirements"
                    + (f" (closest: {based_on}; short on: {'; '.join(gaps)})." if based_on and gaps else "."))
    d.add_paragraph(f"Microcontroller: {mcu} (taken over from the closest existing board; to be confirmed against the pin count "
                    "and the timer, ADC and communication channels below). "
                    + ("The MCU pin assignment in section 5 is taken over from that board." if mcu_rows
                       else "The MCU pin assignment is not part of this proposal."))
    d.add_heading("2 Resources", level=1)
    t = d.add_table(rows=1, cols=3)
    t.style = "Table Grid"
    for c, text in zip(t.rows[0].cells, ("Resource", "Required and provided", "Electrical interface (typical 12 V values, to be confirmed)")):
        c.text = text
    for kind, label, elec in ROWS:
        n = getattr(req, kind)
        if n:
            cells = t.add_row().cells
            cells[0].text, cells[1].text, cells[2].text = label, str(n), elec
    d.add_heading("3 Supply", level=1)
    d.add_paragraph("Nominal 12 V vehicle supply. Under-voltage: +B < 9 V. Over-voltage: +B > 16 V. KL15 wakes the board; "
                    "the 5 V sensor supplies are protected against short circuit to ground and to battery.")
    d.add_heading("4 Connector pinout", level=1)
    for cid, rows, what in (("X1", x1, "supply, networks and inputs"), ("X2", x2, "outputs")):
        if cid == "X2" and not has_out:
            continue
        rows = _fill(rows)
        d.add_paragraph(f"Connector Number: {cid} ({len(rows)} pins: {what})")
        t = d.add_table(rows=1, cols=3)
        t.style = "Table Grid"
        for c, text in zip(t.rows[0].cells, ("Pin No", "Function Description", "Signal of the project")):
            c.text = text
        for i, (fn, sig) in enumerate(rows, start=1):
            cells = t.add_row().cells
            cells[0].text, cells[1].text, cells[2].text = str(i), fn, sig
    if mcu_rows:
        d.add_heading("5 MCU pin assignment", level=1)
        d.add_paragraph(f"Taken over from {based_on or 'the base board'}, which uses the same MCU: every channel keeps the MCU pin and "
                        "pin function that board uses for the same kind of channel.")
        t = d.add_table(rows=1, cols=5)
        t.style = "Table Grid"
        for c, text in zip(t.rows[0].cells, ("Pin No", "Signal", "Used As", "Function", "Direction")):
            c.text = text
        for r in mcu_rows:
            cells = t.add_row().cells
            for c, v in zip(cells, r):
                c.text = str(v)
    d.add_heading("6 Open points" if mcu_rows else "5 Open points", level=1)
    for line in (*[f"No MCU pin yet: {m}." for m in (missing or [])],
                 "Peripheral allocation (timers, ADC channels, CAN / LIN instances) to be checked against the MCU." if mcu_rows else
                 "MCU pin assignment and peripheral allocation (timers, ADC channels, CAN / LIN instances).",
                 "Final current ratings of every output against the real loads.",
                 "Connector type and coding; EMC and protection circuits.",
                 "Reserved pins are spare positions for later signals."):
        d.add_paragraph(line, style="List Bullet")
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def design(name: str, ecu_name: str, req: IoRequirement, mcu: str = "", names: dict[str, list[str]] | None = None,
           based_on: str = "", gaps: list[str] | None = None, base_id: str = "") -> tuple[dict, str, bytes]:
    """(board, file name, HSIS document). The board is read back from the document it is described in."""
    from app.services import hsis_import

    name = (name or f"{ecu_name or 'Project'} board").strip()[:60]
    if not re.search(r"ecu|board|unit|module", name, re.I):
        name += " board"
    if not any(getattr(req, k) for k, _, _ in ROWS):
        raise hsis_import.HsisError("There are no inputs, outputs or networks to build a board from. Enter the counts first.")
    mcu = mcu.strip() or "S32K148"
    mcu_rows, missing = mcu_table(base_id, req) if base_id else ([], [])
    data = document(name, ecu_name, req, mcu, names, based_on, gaps, mcu_rows, missing)
    filename = re.sub(r"[^A-Za-z0-9]+", "_", name).strip("_") + "_HSIS.docx"
    board = hsis_import.parse(filename, data, name, mcu)
    board["tier"] = "Proposed from your requirements"
    board["mcuAssumed"] = True
    board["notes"] = [
        "Proposed by KARNEX AI Studio from the requirements of the project: a specification for hardware design, not a finished board.",
        *board["notes"][1:3],
        (f"MCU {mcu} and its pin assignment ({len(mcu_rows)} MCU pins) are taken over from {based_on or base_id}."
         if mcu_rows else f"MCU {mcu} is taken over from the closest board; it has no MCU pin assignment yet, so K-Stack's Port module stays empty."),
        *[f"No MCU pin yet: {m}." for m in missing],
        "Electrical values in the HSIS are typical 12 V figures, to be confirmed.",
    ]
    if base_id and mcu_rows:             # same MCU: the same peripherals are on offer
        from app.data.peripherals import peripherals_for

        board["peripherals"] = peripherals_for(base_id) or board["peripherals"]
    return board, filename, data
