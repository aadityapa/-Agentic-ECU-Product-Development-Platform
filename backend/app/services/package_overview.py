"""What a requirement package holds, counted per source and never mixed.

A workbook sheet that lists CAN signals, a sheet that shows the same signals as
a Tx/Rx matrix and a DBC file of the same bus are three views of one thing:
each is counted where it is, and a view is marked as a view instead of being
added to a total. Sheets are recognised by their own column heads, so any
workbook is read, not one known layout.
"""
from __future__ import annotations

import re
from pathlib import Path

from app.extract.extractor import unwrap
from app.models.ecu_select import NetworkDoc, OverviewItem, ScanApplication
from app.services import signal_extract

_short = lambda n: re.split(r"\s›\s", n)[-1]  # noqa: E731


def _head(rows: list[list[str]]) -> tuple[int, list[str]]:
    """The head row of a sheet: the first row with three or more filled cells."""
    for i, r in enumerate(rows[:25]):
        cells = [c.strip().lower() for c in r]
        if sum(1 for c in cells if c) >= 3:
            return i, cells
    return -1, []


def _col(head: list[str], pattern: str) -> int | None:
    return next((i for i, c in enumerate(head) if c and len(c) < 50 and re.search(pattern, c)), None)


NOT_NETWORK = ("dtc", "diag_addr", "hardwired", "internal", "lin_schedule", "traceability", "nodes", "can_messages")
NOT_WIRED = ("dtc", "diag_addr", "internal", "lin_schedule", "traceability", "nodes", "can_messages", "txrx", "lin_signals", "can_signals")


def sheet_kinds(name: str, data: bytes) -> dict[str, str]:
    """{"sheet CAN_Signals": "can_signals", ...} for the sheets whose kind is clear."""
    out: dict[str, str] = {}
    if Path(name).suffix.lower() not in (".xlsx", ".xlsm", ".csv"):
        return out                       # the tables of a Word document are read by their headings instead
    try:
        for where, rows in signal_extract.tables_of(name, data):
            hi, head = _head(rows)
            if hi >= 0:
                k = classify(where, head, rows[hi + 1:hi + 40])
                if k:
                    out[where] = k
    except Exception:  # noqa: BLE001
        pass
    return out


def classify(title: str, head: list[str], body: list[list[str]] | None = None) -> str:
    """The kind of a sheet, from its column heads (its title only breaks ties)."""
    h = " | ".join(head)
    t = title.lower()
    has = lambda p: re.search(p, h) is not None  # noqa: E731
    sig = _col(head, r"\bsignal\b|^name$|variable")
    # node columns of a Tx/Rx matrix: the cells below the head hold only S / R marks
    node_marks = 0
    for i, c in enumerate(head):
        vals = [(r[i] if i < len(r) else "").strip() for r in (body or [])]
        vals = [v for v in vals if v]
        if c and vals and all(re.fullmatch(r"(?i)s|r|t|tx|rx|s/r|r/s|x", v) for v in vals):
            node_marks += 1
    if has(r"\bdtc\b") and (has(r"severity|debounce|failure|mil\b|description")):
        return "dtc"
    if has(r"request id|response id|req\.? id.*resp|physical|functional") and has(r"\becu\b|node|address"):
        return "diag_addr"
    if has(r"\bpin\b|connector") and has(r"\bdir(ection)?\b|electrical|in/out"):
        return "hardwired"
    if has(r"producer|consumer|provided by|used by") and not has(r"\bbus\b|message|frame|start ?bit"):
        return "internal"
    if has(r"schedule|slot|delay") and has(r"frame"):
        return "lin_schedule"
    if sig is not None and has(r"feature|requirement|trace") and not has(r"start ?bit|factor|scal|length|\bdlc\b") and re.search(r"trace", t + h):
        return "traceability"
    if sig is not None and (re.search(r"(?<![a-z])lin(?![a-z])", t) or has(r"publisher|subscriber")):
        return "lin_signals"
    if sig is not None and node_marks >= 2 and not has(r"start ?bit|factor|scal"):
        return "txrx"
    if sig is not None and has(r"start ?bit|factor|scal|offset|bit ?pos|length"):
        return "can_signals"
    if sig is None and has(r"message|frame|pdu") and has(r"\bid\b|identifier") and has(r"dlc|cycle|length|period"):
        return "can_messages"
    if has(r"node|ecu") and has(r"network|bus") and has(r"address|nad|role|speed|baud|description"):
        return "nodes"
    return ""


_LABEL = {
    "dtc": ("Diagnostics", "DTC definitions"), "diag_addr": ("Diagnostics", "Diagnostic addressing entries"),
    "hardwired": ("Hardware", "Hardwired I/O rows"), "internal": ("Software", "Internal signals"),
    "lin_schedule": ("Network", "LIN schedule slots"), "traceability": ("Features", "Signal-to-feature traceability rows"),
    "txrx": ("Network", "Tx/Rx matrix rows"), "lin_signals": ("Network", "LIN signal rows"),
    "can_signals": ("Network", "CAN signal rows"), "can_messages": ("Network", "CAN messages"),
    "nodes": ("Network", "Network / node entries"),
}
_VIEW = {"txrx": "a view of the signals above: not added to any total",
         "traceability": "a view linking signals to features: not added to any total"}


def _diag_xml(data: bytes) -> list[tuple[str, int]]:
    """DTCs, services and sessions of a diagnostic description (CANdela-style .cdd / .kdd, ODX)."""
    import xml.etree.ElementTree as ET

    try:
        root = ET.fromstring(data.lstrip(b"\xef\xbb\xbf"))
    except ET.ParseError:
        return []
    tags: dict[str, list] = {}
    for el in root.iter():
        tags.setdefault(str(el.tag).split("}")[-1].upper(), []).append(el)
    uniq = lambda els, *keys: len({next((e.get(k) for k in keys if e.get(k)), None) or (e.text or "").strip() or id(e) for e in els})  # noqa: E731
    out: list[tuple[str, int]] = []
    dtc = tags.get("KNXDTC") or tags.get("DTC") or []
    if dtc:
        out.append(("DTC definitions", uniq(dtc, "code", "hex", "ID", "id")))
    services = tags.get("DIAG-SERVICE") or tags.get("KNXMODEL") or tags.get("DIAGINST") or []
    if services:
        out.append(("Diagnostic services and instances", len(services)))
    sessions = tags.get("KNXSESSION") or tags.get("SESSION") or []
    if sessions:
        out.append(("Diagnostic sessions", uniq(sessions, "name", "value")))
    dids = [e for e in tags.get("KNXMODEL", []) if e.get("isDid") == "1"] or tags.get("DID") or []
    if dids:
        out.append(("Data identifiers (DIDs)", uniq(dids, "identifier", "ID", "id")))
    return out


_DIAG_TABLES = [(r"^did\b|data identifier", "Data identifiers (DIDs)"), (r"^rid\b|routine (id|identifier)", "Routines (RIDs)"),
                (r"^sid\b|service (id|identifier)", "UDS services"), (r"^session\b", "Diagnostic sessions"),
                (r"^dtc\b", "DTC definitions")]


def _doc_tables(name: str, data: bytes) -> list[tuple[str, int]]:
    """Diagnostic tables of a Word document that is not a feature specification (a UDS specification):
    a table is counted by the head of its first column. The same DID in two tables is one DID."""
    from app.services import feature_spec

    if feature_spec.read(name, data) is not None:
        return []                        # a feature's own DTC table is counted with the feature
    seen: dict[str, set[str]] = {}
    try:
        for kind, _, rows in feature_spec._blocks(data):  # noqa: SLF001
            if kind != "t" or len(rows) < 2:
                continue
            first = rows[0][0].strip().lower()
            label = next((lab for pat, lab in _DIAG_TABLES if re.search(pat, first)), None)
            if label:
                seen.setdefault(label, set()).update(r[0].strip() for r in rows[1:] if r and r[0].strip())
    except Exception:  # noqa: BLE001
        return []
    return [(label, len(ids)) for label, ids in seen.items() if ids]


def build(files: list[tuple[str, bytes]], apps: list[ScanApplication], networks: list[NetworkDoc]) -> list[OverviewItem]:
    out: list[OverviewItem] = []
    add = lambda g, l, v, s="", n="": out.append(OverviewItem(group=g, label=l, value=int(v), source=s, note=n))  # noqa: E731
    specs = [a for a in apps if a.requirements or a.purpose]
    if specs:
        add("Features", "Feature specifications", len(specs), f"{len(specs)} documents")
        add("Features", "Numbered requirements", sum(a.requirements for a in specs), "requirement tables of the specifications")
        worst = max((a.asil for a in specs if a.asil), key=lambda x: ["", "QM", "ASIL A", "ASIL B", "ASIL C", "ASIL D"].index(x), default="")
        if worst:
            out.append(OverviewItem(group="Features", label=f"Highest ASIL stated: {worst}", value=sum(1 for a in specs if a.asil == worst),
                                    source="features at that level"))
    seen_books: set[str] = set()
    for name, data in files:
        ext = Path(name).suffix.lower()
        short = _short(name)
        try:
            if ext in (".xlsx", ".xlsm", ".csv"):
                if short in seen_books:              # the same workbook again inside a package
                    continue
                seen_books.add(short)
                for where, rows in signal_extract.tables_of(name, data):
                    hi, head = _head(rows)
                    if hi < 0:
                        continue
                    kind = classify(where, head, rows[hi + 1:hi + 40])
                    if not kind:
                        continue
                    body = [r for r in rows[hi + 1:] if any(c.strip() for c in r)]
                    sheet = where.replace("sheet ", "")
                    group, label = _LABEL[kind]
                    add(group, label, len(body), f"{short}, {sheet}", _VIEW.get(kind, ""))
                    if kind == "hardwired":
                        d = _col(head, r"^dir(ection)?$|in/out|^i/o$")
                        e = _col(head, r"electrical|type")
                        val = lambda r, i: (r[i] if i is not None and i < len(r) else "").strip().lower()  # noqa: E731
                        ins = [r for r in body if re.match(r"in", val(r, d))]
                        outs = [r for r in body if re.match(r"out", val(r, d))]
                        if ins or outs:
                            add("Hardware", "Hardwired inputs", len(ins), f"{short}, {sheet}")
                            add("Hardware", "Hardwired outputs", len(outs), f"{short}, {sheet}")
                            if e is not None:
                                add("Hardware", "of the inputs: analog", sum(1 for r in ins if re.search(r"analog|adc|volt|ntc|ratiometric", val(r, e))), f"{short}, {sheet}", "by electrical type")
                                add("Hardware", "of the inputs: digital", sum(1 for r in ins if re.search(r"digital|switch|active|pull|logic|frequency|pwm|hall", val(r, e)) and not re.search(r"analog", val(r, e))), f"{short}, {sheet}", "by electrical type")
                    if kind == "can_signals":
                        b = _col(head, r"^bus$|network|channel")
                        if b is not None:
                            per: dict[str, int] = {}
                            for r in body:
                                k = (r[b] if b < len(r) else "").strip()
                                if k:
                                    per[k] = per.get(k, 0) + 1
                            for k, v in per.items():
                                add("Network", f"CAN signal rows on {k}", v, f"{short}, {sheet}")
            elif ext in (".kdd", ".cdd", ".odx", ".pdx") or (ext == ".xml" and re.search(rb"<(CANDELA|ODX|DIAG-LAYER)", data[:4000])):
                for label, n in _diag_xml(unwrap(data)):
                    add("Diagnostics", label, n, short)
            elif ext == ".docx":
                for label, n in _doc_tables(name, data):
                    add("Diagnostics", label, n, short)
            elif ext in (".dbc", ".kdbc"):
                text = unwrap(data).decode("latin-1", errors="replace")
                add("Network", "DBC messages", len(re.findall(r"^BO_ \d+ ", text, re.M)), short)
                add("Network", "DBC signals", len(re.findall(r"^\s*SG_ \w+", text, re.M)), short, "the same bus may also be in the workbook: not added to it")
            elif ext in (".ldf", ".kldf"):
                d = next((n for n in networks if n.document == name), None)
                if d:
                    add("Network", "LDF signals", len(d.signals), short, "the same bus may also be in the workbook: not added to it")
        except Exception:  # noqa: BLE001 - one odd file must not stop the overview
            continue
    # signals named in more than one source are one signal
    uniq = {re.sub(r"[^a-z0-9]", "", s.name.lower()) for d in networks for s in d.signals}
    if len(networks) > 1 and uniq:
        add("Network", "Different network signal names across all sources", len(uniq), f"{len(networks)} network descriptions",
            "each name counted once, however many files list it")
    return out
