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


def read_all(files: list[tuple[str, bytes]]) -> list[Application]:
    out, revised = [], {}
    for name, data in files:
        a = read(name, data)
        if a:
            out.append(a)
            if "_FS_REV_" in name:           # a specification reviewed in the wizard: it replaces the original's interface
                revised[re.sub(r"[^a-z0-9]", "", a.name.lower())] = a
    return [a for a in out if revised.get(re.sub(r"[^a-z0-9]", "", a.name.lower()), a) is a]
