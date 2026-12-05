"""Network databases and communication matrices in the requirement documents.

A DBC / LDF (and K-Stack's .kdbc / .kldf), or a signal / communication matrix
sheet in Excel or CSV, lists the nodes of a bus and, for every signal, which
node sends it and which nodes receive it. The engineer says which node is the
ECU being built; its Tx signals are then its outputs on the network and its Rx
signals its inputs. Nothing here guesses the direction of a signal by its name.
"""
from __future__ import annotations

import re
from pathlib import Path

from app.extract.extractor import unwrap
from app.models.ecu_select import NetworkDoc, NetworkNode, NetworkSignal
from app.services import signal_extract

MAX_SIGNALS = 4000
_IGNORE_NODES = {"vector__xxx", "", "-", "none", "n/a", "na", "all"}


def _clean_nodes(names) -> list[str]:
    out: list[str] = []
    for n in names:
        n = re.sub(r"\s+", " ", str(n or "")).strip()
        if n.lower() not in _IGNORE_NODES and n not in out:
            out.append(n)
    return out


def _summary(doc: NetworkDoc) -> NetworkDoc:
    """Tx / Rx counts per node from the signals."""
    names = _clean_nodes(doc.nodes + [s.sender for s in doc.signals] + [r for s in doc.signals for r in s.receivers])
    nodes = []
    for n in names:
        tx = sum(1 for s in doc.signals if s.sender == n)
        rx = sum(1 for s in doc.signals if n in s.receivers)
        nodes.append(NetworkNode(name=n, tx=tx, rx=rx))
    doc.nodeList = nodes
    doc.nodes = names
    return doc


# ------------------------------------------------------------------ DBC
def from_dbc(name: str, data: bytes) -> NetworkDoc | None:
    text = unwrap(data).decode("latin-1", errors="replace")
    if "BO_ " not in text and not re.search(r"^BU_\s*:", text, re.M):
        return None
    m = re.search(r"^BU_\s*:(.*)$", text, re.M)
    nodes = _clean_nodes(m.group(1).split()) if m else []
    signals: list[NetworkSignal] = []
    msg, sender = "", ""
    for line in text.splitlines():
        s = line.strip()
        mb = re.match(r"^BO_\s+(\d+)\s+(\w+)\s*:\s*\d+\s+(\S+)", s)
        if mb:
            msg, sender = mb.group(2), mb.group(3)
            continue
        ms = re.match(r"^SG_\s+(\w+)\b.*?\"[^\"]*\"\s*(.*)$", s)
        if ms and msg and len(signals) < MAX_SIGNALS:
            rec = _clean_nodes(re.split(r"[\s,]+", ms.group(2)))
            signals.append(NetworkSignal(name=ms.group(1), message=msg,
                                         sender="" if sender.lower() in _IGNORE_NODES else sender, receivers=rec))
    return _summary(NetworkDoc(document=name, kind="dbc", bus="CAN", nodes=nodes, signals=signals))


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


def from_ldf(name: str, data: bytes) -> NetworkDoc | None:
    text = unwrap(data).decode("latin-1", errors="replace")
    if "LIN_description_file" not in text and "Signals" not in text:
        return None
    nodes: list[str] = []
    m = re.search(r"Master\s*:\s*([A-Za-z_]\w*)", text)
    if m:
        nodes.append(m.group(1))
    m = re.search(r"Slaves\s*:\s*([^;]*);", text)
    if m:
        nodes += [x.strip() for x in m.group(1).split(",") if x.strip()]
    # Signals { Name: size, init, Publisher, Subscriber1, Subscriber2 ; }
    frame_of: dict[str, str] = {}
    for fm in re.finditer(r"^\s*(\w+)\s*:\s*(?:0x[0-9A-Fa-f]+|\d+)\s*,\s*\w+\s*,\s*\d+\s*\{([^}]*)\}", _block(text, "Frames"), re.M):
        for sg in re.findall(r"(\w+)\s*,\s*\d+\s*;", fm.group(2)):
            frame_of[sg] = fm.group(1)
    signals: list[NetworkSignal] = []
    for sm in re.finditer(r"^\s*(\w+)\s*:\s*\d+\s*,\s*(?:\{[^}]*\}|[^,]+)\s*,\s*([^;]+);", _block(text, "Signals"), re.M):
        parts = [x.strip() for x in sm.group(2).split(",") if x.strip()]
        if not parts or len(signals) >= MAX_SIGNALS:
            continue
        signals.append(NetworkSignal(name=sm.group(1), message=frame_of.get(sm.group(1), ""),
                                     sender=parts[0], receivers=_clean_nodes(parts[1:])))
    if not nodes and not signals:
        return None
    return _summary(NetworkDoc(document=name, kind="ldf", bus="LIN", nodes=_clean_nodes(nodes), signals=signals))


# ------------------------------------------------------------------ matrices
_SIG = r"^(signal|signal\s*name|sig\.?\s*name|signal\s*id|signalname|pdu\s*signal)$|^signal\b"
_MSG = r"\b(message|msg|frame|pdu|can\s*id|frame\s*name|message\s*name)\b"
_TX = r"\b(transmitter|sender|sending\s*(node|ecu)|tx\s*(node|ecu)?|publisher|source\s*(node|ecu)|producer|from\s*ecu|owner)\b"
_RX = r"\b(receivers?|rx\s*(nodes?|ecus?)?|subscribers?|consumers?|destination|to\s*ecu|receiving)\b"
_BUS = r"\b(bus|network|channel|cluster)\b"
_MARK_TX = re.compile(r"^(s|t|tx|send|sender|transmit|p|pub)$", re.I)
_MARK_RX = re.compile(r"^(r|rx|rec|receive|receiver|sub)$", re.I)
_MARK_BOTH = re.compile(r"^(s\s*/\s*r|r\s*/\s*s|tx\s*/\s*rx|rx\s*/\s*tx|t\s*/\s*r|x)$", re.I)


def _matrix_head(rows: list[list[str]]):
    """(head row index, columns) of a communication matrix, or None."""
    for hi, row in enumerate(rows[:15]):
        cells = [re.sub(r"\s+", " ", c or "").strip() for c in row]
        low = [c.lower() for c in cells]
        sig = next((i for i, c in enumerate(low) if c and len(c) <= 40 and re.search(_SIG, c)), None)
        if sig is None:
            continue
        msg = next((i for i, c in enumerate(low) if i != sig and c and len(c) <= 40 and re.search(_MSG, c)), None)
        tx = next((i for i, c in enumerate(low) if i not in (sig, msg) and c and len(c) <= 40 and re.search(_TX, c)), None)
        rx = next((i for i, c in enumerate(low) if i not in (sig, msg, tx) and c and len(c) <= 40 and re.search(_RX, c)), None)
        bus = next((i for i, c in enumerate(low) if i not in (sig, msg, tx, rx) and c and len(c) <= 30 and re.search(_BUS, c)), None)
        # node columns: the head is a node name and the cells below are S / R marks
        body = rows[hi + 1:hi + 60]
        marks: dict[int, str] = {}
        for i, c in enumerate(cells):
            if i in (sig, msg, tx, rx, bus) or not c or len(c) > 30:
                continue
            vals = [(r[i] if i < len(r) else "").strip() for r in body]
            vals = [v for v in vals if v]
            if vals and sum(1 for v in vals if _MARK_TX.match(v) or _MARK_RX.match(v) or _MARK_BOTH.match(v)) / len(vals) > 0.8:
                marks[i] = c
        if tx is not None or len(marks) >= 2:
            return hi, {"sig": sig, "msg": msg, "tx": tx, "rx": rx, "bus": bus, "marks": marks}
    return None


def from_matrix(name: str, data: bytes) -> tuple[list[NetworkDoc], list[str]]:
    """Communication matrices in a spreadsheet: one NetworkDoc per sheet, and where its rows
    are ("sheet CAN_Messages, row 2" → "net" or "local"). A row that names a transmitter or a
    receiver is a network signal. A row that names neither is not on the bus: it is this ECU's
    own (a physical input or output, an internal variable) and stays out of the network."""
    docs: list[NetworkDoc] = []
    sheets: dict[str, str] = {}
    from app.services.package_overview import NOT_NETWORK, sheet_kinds

    kinds = sheet_kinds(name, data)
    for where, rows in signal_extract.tables_of(name, data):
        if kinds.get(where) in NOT_NETWORK:
            continue      # hardwired I/O, internal signals, DTCs...: no node to choose there
        head = _matrix_head(rows)
        if not head:
            continue
        hi, col = head
        cell = lambda r, k: (r[col[k]] if col[k] is not None and col[k] < len(r) else "").strip()  # noqa: E731
        signals: list[NetworkSignal] = []
        msg = ""
        buses: set[str] = set()
        local = 0
        for ri, r in enumerate(rows[hi + 1:], start=hi + 2):
            nm = re.sub(r"\s+", " ", cell(r, "sig"))
            if col["msg"] is not None and cell(r, "msg"):
                msg = re.sub(r"\s+", " ", cell(r, "msg"))
            if not nm or len(nm) > 160 or len(signals) >= MAX_SIGNALS:
                continue
            sender = cell(r, "tx") if col["tx"] is not None else ""
            receivers = _clean_nodes(re.split(r"\s*[,;/|\n]\s*", cell(r, "rx"))) if col["rx"] is not None else []
            for i, node in col["marks"].items():
                v = (r[i] if i < len(r) else "").strip()
                if _MARK_TX.match(v) and not sender:
                    sender = node
                elif _MARK_RX.match(v) and node not in receivers:
                    receivers.append(node)
                elif _MARK_BOTH.match(v) and node not in receivers:
                    receivers.append(node)
            if col["bus"] is not None and cell(r, "bus"):
                buses.add(cell(r, "bus").upper())
            if not sender and not receivers:
                sheets[f"{where}, row {ri}"] = "local"
                local += 1
                continue
            sheets[f"{where}, row {ri}"] = "net"
            signals.append(NetworkSignal(name=nm, message=msg, sender=sender, receivers=receivers))
        if not signals:
            for k in [k for k in sheets if k.startswith(f"{where}, row ")]:
                del sheets[k]                    # not a communication matrix after all
            continue
        label = where.replace("sheet ", "")
        bus = "LIN" if re.search(r"(?<![a-z])lin(?![a-z])", f"{label} {' '.join(buses)}", re.I) else "CAN"
        docs.append(_summary(NetworkDoc(document=name, where=label, kind="matrix", bus=bus, local=local,
                                        nodes=list(col["marks"].values()), signals=signals)))
    return docs, sheets


# ------------------------------------------------------------------ all files
def suggest(nodes: list[str], ecu_name: str) -> str:
    """The node this ECU most likely is: its short name first ("VCU" in "VCU - Vehicle Control Unit")."""
    from app.generate.kstack_hw_project import pick_node

    first = (ecu_name or "").strip().split(" ")[0] if ecu_name else ""
    abbr = first if re.fullmatch(r"[A-Z0-9]{2,8}", first or "") else None
    return pick_node(nodes, ecu_name or "", abbr)


def scan(files: list[tuple[str, bytes]], ecu_name: str = "") -> tuple[list[NetworkDoc], dict[str, list[str]]]:
    """Every network description in the files, and per document what each matrix row is."""
    docs: list[NetworkDoc] = []
    sheets: dict[str, dict[str, str]] = {}
    for name, data in files:
        ext = Path(name).suffix.lower()
        try:
            if ext in (".dbc", ".kdbc"):
                d = from_dbc(name, data)
                if d:
                    docs.append(d)
            elif ext in (".ldf", ".kldf"):
                d = from_ldf(name, data)
                if d:
                    docs.append(d)
            elif ext in (".xlsx", ".xlsm", ".csv"):
                got, where = from_matrix(name, data)
                docs += got
                if where:
                    sheets[name] = where
        except Exception:  # noqa: BLE001 - one odd file must not stop the analysis
            continue
    for d in docs:
        d.suggested = suggest(d.nodes, ecu_name)
    return docs, sheets
