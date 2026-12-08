"""Feature specifications: one Word document that specifies one feature of the ECU.

Such a document says, under its own headings, what the feature reads and
drives ("4.1 CAN Inputs", "4.3 Hardwired Inputs", "5.4 Internal Outputs"),
and lists its numbered requirements, faults and DTCs in tables. The document
is read the way an engineer reads it: every table belongs to the heading above
it. Nothing is taken from the file name except as a last resort for the title,
and no signal is invented: only rows of the document's own tables are used.
"""
from __future__ import annotations

import io
import re
from pathlib import Path

from app.models.applications import AppSignal, AppState, AppTransition, Application

_ASIL = ["QM", "ASIL A", "ASIL B", "ASIL C", "ASIL D"]
_REQ_ID = re.compile(r"\b[A-Z][A-Z0-9]*(?:[_-][A-Z0-9]+)*[_-]REQ[_-]?\d+\b|\bREQ[_-]\d+\b")
_GENERIC_TITLE = re.compile(r"^(feature|functional|software|system)?\s*(requirements?\s*)?specification$|^draft|^confidential", re.I)
MAX_PER_SIDE = 400


def _blocks(data: bytes):
    """("p", style, text) and ("t", rows) in the order of the document."""
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = docx.Document(io.BytesIO(data))
    for el in doc.element.body.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            p = Paragraph(el, doc)
            text = " ".join(p.text.split())
            if text:
                yield "p", (p.style.name if p.style is not None else ""), text
        elif tag == "tbl":
            rows = [[" ".join(c.text.split()) for c in r.cells] for r in Table(el, doc).rows]
            if rows:
                yield "t", "", rows


def _via(text: str) -> str:
    t = text.lower()
    if re.search(r"\blin\d*\b", t):
        return "lin"
    if re.search(r"\bcan\b|-can\b", t):
        return "can"
    if re.search(r"hard-?wired|\bpin\b|connector|\bhw\b|analog|digital|driver", t):
        return "hw"
    if re.search(r"internal|inter-feature|other .*features?", t):
        return "internal"
    return ""


def _side(text: str) -> str:
    t = text.lower()
    if re.search(r"\binputs?\b", t) and not re.search(r"\boutputs?\b", t):
        return "in"
    if re.search(r"\boutputs?\b", t) and not re.search(r"\binputs?\b", t):
        return "out"
    return ""


def read(name: str, data: bytes) -> Application | None:
    """The feature a Word document specifies, or None when it is not a feature specification."""
    if Path(name).suffix.lower() != ".docx":
        return None
    try:
        blocks = list(_blocks(data))
    except Exception:  # noqa: BLE001
        return None
    front: list[str] = []            # paragraphs before the first heading: the title page
    h1 = h2 = ""
    seen_heading = False
    ins: dict[str, AppSignal] = {}
    outs: dict[str, AppSignal] = {}
    req_ids: set[str] = set()
    asil, dtcs = 0, 0
    purpose = ""
    states: list[AppState] = []
    transitions: list[AppTransition] = []
    for kind, style, body in blocks:
        if kind == "p":
            text = body
            is_h = style.lower().startswith("heading") or (len(text) < 90 and re.match(r"^\d+(\.\d+)*\s+[A-Z]", text) and not text.endswith("."))
            if is_h:
                seen_heading = True
                level2 = bool(re.match(r"^\d+\.\d+", text)) or style.lower() in ("heading 2", "heading 3")
                if level2:
                    h2 = text
                else:
                    h1, h2 = text, ""
            elif not seen_heading:
                front.append(text)
            else:
                if not purpose and re.search(r"purpose|functional description|introduction|scope", f"{h1} {h2}", re.I) and len(text) > 40:
                    purpose = text
                for m in re.finditer(r"ASIL\s*([A-D])\b", text):
                    asil = max(asil, _ASIL.index(f"ASIL {m.group(1)}"))
            continue
        rows = body
        head = [c.lower() for c in rows[0]]
        first = head[0] if head else ""
        where = f"{h1} / {h2}"
        # numbered requirements
        if re.search(r"req(uirement)?\.?\s*id|^id$", first) and any("requirement" in c for c in head[1:]):
            ai = next((i for i, c in enumerate(head) if "asil" in c), None)
            for r in rows[1:]:
                if r and r[0].strip():
                    req_ids.add(r[0].strip())
                    if ai is not None and ai < len(r):
                        v = r[ai].upper().replace("ASIL-", "ASIL ").strip()
                        if v in _ASIL:
                            asil = max(asil, _ASIL.index(v))
            continue
        if first == "dtc" or first.startswith("dtc "):
            dtcs += sum(1 for r in rows[1:] if r and r[0].strip())
            continue
        # the state machine: a table of states, and a table of transitions (from, to, condition, action)
        if first in ("state", "states", "mode", "state name") and len(head) >= 2 and not states:
            states = [AppState(name=r[0].strip(), description=(r[1] if len(r) > 1 else "").strip()[:400]) for r in rows[1:] if r and r[0].strip()][:60]
            continue
        fi = next((i for i, c in enumerate(head) if c in ("from", "from state", "source", "current state")), None)
        ti = next((i for i, c in enumerate(head) if c in ("to", "to state", "target", "next state")), None)
        if fi is not None and ti is not None:
            ci = next((i for i, c in enumerate(head) if re.search(r"condition|trigger|guard|event", c)), None)
            ai2 = next((i for i, c in enumerate(head) if re.search(r"action|reaction|effect", c)), None)
            ii = next((i for i, c in enumerate(head) if c in ("id", "no", "no.", "#", "transition")), None)
            get = lambda r, i: (r[i] if i is not None and i < len(r) else "").strip()  # noqa: E731
            for r in rows[1:]:
                if get(r, fi) and get(r, ti) and len(transitions) < 200:
                    transitions.append(AppTransition(id=get(r, ii), source=get(r, fi), target=get(r, ti),
                                                     condition=get(r, ci)[:400], action=get(r, ai2)[:400]))
            continue
        # signals the feature reads or drives: a table under an Inputs / Outputs heading
        if not re.search(r"signal|name|variable|port", first) or len(rows) < 2:
            continue
        col2 = head[1] if len(head) > 1 else ""
        side = _side(h2) or _side(h1) or ("in" if "source" in col2 else "out" if re.search(r"destination|target|sink", col2) else "")
        if not side:
            continue
        for r in rows[1:]:
            nm = r[0].strip() if r else ""
            if not nm or len(nm) > 120 or nm.lower() in ("none", "-", "n/a"):
                continue
            via = _via(h2) or _via(r[1] if len(r) > 1 else "") or _via(h1) or "net"
            target = ins if side == "in" else outs
            key = re.sub(r"[^a-z0-9]", "", nm.lower())
            if key and key not in target and len(target) < MAX_PER_SIDE:
                # what the signal is: its description first, then every other filled column with its head
                di = next((i for i, c in enumerate(head) if "description" in c), None)
                desc = r[di].strip() if di is not None and di < len(r) else ""
                rest = [f"{rows[0][i].split('(')[0].strip()}: {v.strip()}" for i, v in enumerate(r)
                        if i not in (0, di) and i < len(head) and v.strip() and v.strip() != "-"]
                target[key] = AppSignal(name=nm, via=via, info=" | ".join(x for x in [desc, *rest] if x)[:500])
    if not ins and not outs:
        return None
    # the title page: the last line that is not a generic "Feature Specification"
    title = next((t for t in reversed(front) if not _GENERIC_TITLE.match(t) and 4 < len(t) < 100), "")
    if not title:
        stem = re.split(r"\s›\s", name)[-1].rsplit(".", 1)[0]
        title = re.sub(r"[_\s]+", " ", stem).strip()
    if not req_ids:                  # requirements written in the text, not in a table
        for kind, _, body in blocks:
            if kind == "p":
                req_ids.update(_REQ_ID.findall(body))
    return Application(name=title, inputs=list(ins.values()), outputs=list(outs.values()), document=name, where="",
                       note="", requirements=len(req_ids), asil=_ASIL[asil] if (asil or req_ids) else "", dtcs=dtcs,
                       purpose=purpose[:600], states=states, transitions=transitions)


_HEADING = re.compile(r"^\d+(\.\d+)*\s+[A-Z]")


_SYS_REF = re.compile(r"\b(?:SYS|SYSREQ|SRS)[-_ ]?(?:REQ[-_ ]?)?\d{1,5}\b", re.I)


def _sys_ref(text: str) -> str:
    """A system requirement the text names itself ("… (SYS-REQ-012)"), else empty."""
    m = _SYS_REF.search(text or "")
    return m.group(0) if m else ""


def requirement_rows(name: str, data: bytes, limit: int = 600) -> tuple[list[dict], str]:
    """The numbered requirements a feature specification states, in the document's order, and the document's text:
    ([{id, text, asil, type, verification, where}], text). A requirement table (Req ID | Requirement | ... | ASIL)
    first; else paragraphs that start with or carry a requirement ID. Nothing is invented: only the document's rows."""
    if Path(name).suffix.lower() != ".docx":
        return [], ""
    try:
        blocks = list(_blocks(data))
    except Exception:  # noqa: BLE001
        return [], ""
    rows_out: list[dict] = []
    seen: set[str] = set()
    h1 = h2 = ""
    text_parts: list[str] = []
    paras: list[tuple[str, str]] = []
    for kind, style, body in blocks:
        if kind == "p":
            text_parts.append(body)
            if style.lower().startswith("heading") or (len(body) < 90 and _HEADING.match(body) and not body.endswith(".")):
                if re.match(r"^\d+\.\d+", body) or style.lower() in ("heading 2", "heading 3"):
                    h2 = body
                else:
                    h1, h2 = body, ""
            else:
                paras.append((body, h2 or h1))
            continue
        rows = body
        text_parts.extend(" | ".join(r) for r in rows)
        head = [c.lower().strip() for c in rows[0]]
        first = head[0] if head else ""
        if not (re.search(r"req(uirement)?\.?\s*id|^id$", first) and any("requirement" in c or "description" in c for c in head[1:])):
            continue
        ti = next((i for i, c in enumerate(head) if i and "requirement" in c and "id" not in c.split()), None)
        if ti is None:
            ti = next((i for i, c in enumerate(head) if i and ("requirement" in c or "description" in c)), 1)
        col = lambda *keys: next((i for i, c in enumerate(head) if i and i != ti and any(k in c for k in keys)), None)  # noqa: E731
        ai, yi, vi = col("asil"), col("type", "category", "class"), col("verification", "method")
        si = col("system req", "sys req", "sys-req", "parent", "derived from", "source req", "trace", "upstream")
        get = lambda r, i: (r[i] if i is not None and i < len(r) else "").strip()  # noqa: E731
        for r in rows[1:]:
            rid, txt = get(r, 0), get(r, ti)
            if not rid or not txt or rid in seen or len(rid) > 40:
                continue
            seen.add(rid)
            asil = get(r, ai).upper().replace("ASIL-", "ASIL ")
            rows_out.append({"id": rid, "text": txt[:1500], "asil": asil if asil in _ASIL else "", "type": get(r, yi)[:40],
                             "verification": get(r, vi)[:60], "where": h2 or h1,
                             "sysRef": get(r, si)[:80] or _sys_ref(txt)})
            if len(rows_out) >= limit:
                break
    if not rows_out:                 # requirements written in the text: "PWR-REQ-001: The VCU shall ..."
        for body, where in paras:
            m = _REQ_ID.search(body)
            if not m or m.group(0) in seen or m.start() > 12:
                continue
            txt = body[m.end():].lstrip(" :.-–—\t")
            if len(txt) < 8:
                continue
            seen.add(m.group(0))
            a = re.search(r"ASIL\s*([A-D])\b", txt)
            rows_out.append({"id": m.group(0), "text": txt[:1500], "asil": f"ASIL {a.group(1)}" if a else "", "type": "",
                             "verification": "", "where": where, "sysRef": _sys_ref(txt)})
            if len(rows_out) >= limit:
                break
    return rows_out, "\n".join(text_parts)


def read_all(files: list[tuple[str, bytes]]) -> list[Application]:
    out, revised = [], {}
    for name, data in files:
        a = read(name, data)
        if a:
            out.append(a)
            if "_FS_REV_" in name:           # a specification reviewed in the wizard: it replaces the original's interface
                revised[re.sub(r"[^a-z0-9]", "", a.name.lower())] = a
    return [a for a in out if revised.get(re.sub(r"[^a-z0-9]", "", a.name.lower()), a) is a]
