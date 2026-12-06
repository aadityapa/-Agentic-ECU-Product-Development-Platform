"""What the requirement files ask of the K-Stack configuration, value by value.

After K-Stack has imported the networks, the page reads K-Stack's configuration back through the
agent and compares it with this: bit rates, every message this ECU sends or receives (identifier,
length, direction, cycle time) and every signal (bit position, size, byte order, sign), the LIN
speed and frames. Only what the files state is listed; a value they leave open is not invented.
"""
from __future__ import annotations

import re

_BO = re.compile(r"^BO_\s+(\d+)\s+(\w+)\s*:\s*(\d+)\s+(\w+)", re.M)
_SG = re.compile(r"^\s*SG_\s+(\w+)\s*(?:[mM]\d*\s*)?:\s*(\d+)\|(\d+)@([01])([+-])\s*\(([^,]+),([^)]+)\)\s*\[([^|]*)\|([^\]]*)\]\s*\"([^\"]*)\"\s*(.*)$", re.M)


def dbc(text: str, node: str) -> dict:
    """The messages of a CAN database that concern `node`, with what the database states about them."""
    cycle = {int(m.group(1)): int(m.group(2)) for m in re.finditer(r'^BA_\s+"GenMsgCycleTime"\s+BO_\s+(\d+)\s+(\d+)\s*;', text, re.M)}
    send = {int(m.group(1)): int(m.group(2)) for m in re.finditer(r'^BA_\s+"GenMsgSendType"\s+BO_\s+(\d+)\s+(\d+)\s*;', text, re.M)}
    kinds = re.search(r'^BA_DEF_\s+BO_\s+"GenMsgSendType"\s+ENUM\s+(.*);', text, re.M)
    send_names = re.findall(r'"([^"]*)"', kinds.group(1)) if kinds else []
    baud = re.search(r'^BA_\s+"Baudrate"\s+(\d+)\s*;', text, re.M) or re.search(r'^BA_DEF_DEF_\s+"Baudrate"\s+(\d+)\s*;', text, re.M)
    bustype = re.search(r'^BA_\s+"BusType"\s+"([^"]*)"\s*;', text, re.M)
    nodes = (re.search(r"^BU_\s*:(.*)$", text, re.M) or [None, ""])[1].split()
    out, notes = [], []
    heads = list(_BO.finditer(text))
    for i, h in enumerate(heads):
        raw, name, dlc, sender = int(h.group(1)), h.group(2), int(h.group(3)), h.group(4)
        body = text[h.end():heads[i + 1].start() if i + 1 < len(heads) else len(text)]
        body = body.split("\n\n", 1)[0] if "\n\n" in body else body
        signals, rx = [], False
        for s in _SG.finditer(body):
            receivers = [r.strip() for r in s.group(11).split(",") if r.strip()]
            rx = rx or node in receivers
            signals.append({"name": s.group(1), "start": int(s.group(2)), "size": int(s.group(3)),
                            "little": s.group(4) == "1", "signed": s.group(5) == "-", "receivers": receivers})
        tx = sender == node
        if not tx and not rx:
            continue                                    # between other nodes: not this ECU's business
        ext = bool(raw & 0x80000000)
        kind = send_names[send[raw]] if raw in send and send[raw] < len(send_names) else ""
        out.append({"id": raw & 0x1FFFFFFF, "extended": ext, "name": name, "dlc": dlc, "tx": tx,
                    "cycleMs": cycle.get(raw), "sendType": kind,
                    # as a receiver only the signals addressed to this ECU are its own
                    "signals": [{k: v for k, v in s.items() if k != "receivers"} for s in signals if tx or node in s["receivers"]]})
    if node and node not in nodes:
        notes.append(f"Node {node} is not in the node list of the database ({', '.join(nodes) or 'none'}).")
    if not out and heads:
        notes.append(f"No message of the database is sent or received by {node or 'this ECU'}.")
    if not heads:
        notes.append("No message could be read from the database, so which CAN messages belong to this ECU is not known.")
    return {"bitrate": int(baud.group(1)) if baud else None, "busType": bustype.group(1) if bustype else "",
            "messages": out, "notes": notes,
            # what the page needs to tell a PDU K-Stack added from one it could not place
            "readable": bool(heads), "nodeListed": bool(node) and node in nodes,
            "ids": sorted({int(h.group(1)) & 0x1FFFFFFF for h in heads})}


def ldf(text: str, node: str) -> dict:
    """The speed and the frames of a LIN description that concern `node`."""
    sp = re.search(r"LIN_speed\s*=\s*([\d.]+)\s*kbps", text)
    b = re.search(r"^\s*Frames\s*\{", text, re.M)
    frames = []
    if b:
        depth, i = 1, b.end()
        while i < len(text) and depth:
            depth += {"{": 1, "}": -1}.get(text[i], 0)
            i += 1
        block = text[b.end():i - 1]
        master = (re.search(r"Master\s*:\s*([A-Za-z_]\w*)", text) or [None, ""])[1]
        for m in re.finditer(r"^\s*([A-Za-z_]\w*)\s*:\s*(0x[0-9A-Fa-f]+|\d+)\s*,\s*([A-Za-z_]\w*)\s*,\s*(\d+)\s*\{", block, re.M):
            frames.append({"name": m.group(1), "id": int(m.group(2), 0), "publisher": m.group(3), "length": int(m.group(4)),
                           "tx": m.group(3) == node, "master": master == node})
    return {"bitrate": int(round(float(sp.group(1)) * 1000)) if sp else None, "frames": frames, "notes": []}
