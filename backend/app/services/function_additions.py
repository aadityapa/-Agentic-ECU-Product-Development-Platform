"""Functions added in the wizard that the requirement documents do not specify.

Two jobs:

* ``suggest_io`` proposes the inputs and outputs of such a function. A signal
  the documents already define is taken exactly as it is defined there (same
  name, bus and description): the suggestion never overwrites document data.
  Only what the documents do not have is marked as new ("ai").
* ``updated_documents`` writes the additions down. The originals are never
  touched: a workbook gets a copy "<name>_updated.xlsx" with the new signals
  appended (highlighted) to the sheet they belong to, and every added function
  gets its own feature specification in Word, laid out so the reader of
  feature specifications reads it back.
"""
from __future__ import annotations

import io
import json
import re
from pathlib import Path

from app.models.ecu_select import FunctionIo, FunctionSignal, KnownSignal

_VIA = ("can", "lin", "hw", "internal")
_STOP = {"with", "from", "among", "into", "and", "the", "for", "requests", "request", "system", "manage", "management",
         "control", "interpret", "coordinate", "select", "enforce", "sequence", "allocate", "handling", "interface"}
key = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())  # noqa: E731
MAX_SIDE = 14


def _words(text: str) -> set[str]:
    return {w[:5] for w in re.findall(r"[a-z]{3,}", re.sub(r"([a-z])([A-Z])", r"\1 \2", text).lower()) if w not in _STOP}


def _built_in(function: str, known: list[KnownSignal]) -> FunctionIo:
    """No AI: the signals of the documents whose name or description shares a word with the function."""
    want = _words(function)
    out = FunctionIo(function=function)
    scored = sorted(((len(want & _words(f"{k.name} {k.info}")), i, k) for i, k in enumerate(known)), key=lambda x: (-x[0], x[1]))
    seen: set[tuple[str, str]] = set()
    for score, _, k in scored:
        side = out.outputs if k.dir == "out" else out.inputs
        if score and (k.dir, key(k.name)) not in seen and len(side) < 8:
            seen.add((k.dir, key(k.name)))
            side.append(FunctionSignal(name=k.name, via=k.via or "net", info=k.info, source="document"))
    return out


def _from_ai(ecu, function: str, known: list[KnownSignal]) -> FunctionIo | None:
    try:
        from app.ai.ai_service import get_provider
        from app.ai.quick import quick_chat

        prov = get_provider()
        if getattr(prov, "name", "mock") != "openai" or not hasattr(prov, "_chat"):
            return None
        listed = "\n".join(f"{k.name} [{k.via or 'net'}, {'output' if k.dir == 'out' else 'input'} of the ECU] {k.info[:90]}" for k in known[:350])
        messages = [
            {"role": "system", "content": (
                "You are an automotive ECU software architect. Reply with JSON only: "
                '{"inputs": [{"name": "", "via": "can|lin|hw|internal", "description": ""}], "outputs": [...]}. '
                "Give the inputs the named software function reads and the outputs it provides, 3 to 10 each. "
                "RULES: when a signal of the project list fits, use its name exactly as listed; do not rename or redefine listed signals. "
                "Add a new signal only when the list has nothing that fits, named in the style of the list "
                "(or Prefix_Name when the list is empty). via: can / lin for bus signals, hw for a pin of the ECU, "
                "internal for a variable exchanged with another function of the same ECU. One line of description each.")},
            {"role": "user", "content": (
                f"ECU: {ecu.name}\nDomain: {ecu.category}\nPrimary function: {ecu.primaryFunction}\n"
                f"Function: {function}\n\nSignals of the project:\n{listed or '(none)'}")},
        ]
        data = json.loads(quick_chat(prov, messages, 45))
        by = {key(k.name): k for k in known}
        out = FunctionIo(function=function, provider="openai", model=getattr(prov, "model", None))
        for side, target in (("inputs", out.inputs), ("outputs", out.outputs)):
            seen: set[str] = set()
            for row in (data.get(side) or [])[:MAX_SIDE]:
                name = re.sub(r"\s+", "_", str((row or {}).get("name", "")).strip())[:80]
                k = key(name)
                if not k or k in seen:
                    continue
                seen.add(k)
                doc = by.get(k)
                if doc:                  # the documents define it: their definition stands
                    target.append(FunctionSignal(name=doc.name, via=doc.via or "net", info=doc.info, source="document"))
                else:
                    via = str(row.get("via", "")).strip().lower()
                    target.append(FunctionSignal(name=name, via=via if via in _VIA else "internal",
                                                 info=str(row.get("description", "")).strip()[:300], source="ai"))
        return out if (out.inputs or out.outputs) else None
    except Exception:  # noqa: BLE001 — any AI failure means "use the built-in answer"
        return None


def suggest_io(ecu, function: str, known: list[KnownSignal]) -> FunctionIo:
    return _from_ai(ecu, function, known) or _built_in(function, known)


# --------------------------- updated documents ---------------------------
_GROUPS = [("can", "CAN"), ("lin", "LIN"), ("hw", "Hardwired"), ("internal", "Internal"), ("net", "Network")]
_SHEET_FOR = {"can": ("can_signals", "txrx"), "lin": ("lin_signals",), "hw": ("hardwired",), "internal": ("internal",)}
NOTE = "Added by KARNEX AI Studio"


def _safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", name).strip("_")[:60] or "Function"


_STATUS = {"document": "Existing (requirement documents)", "ai": "New (AI suggestion)",
           "reviewer": "Added by the reviewer", "changed": "Changed by the reviewer"}


def _spec(ecu_name: str, fn: FunctionIo, number: int) -> bytes:
    """A feature specification for an added or corrected function, in the layout the feature reader understands."""
    import docx

    d = docx.Document()
    d.add_paragraph("Feature Specification")
    d.add_paragraph(fn.function)
    if fn.edited:
        d.add_paragraph(f"{ecu_name} · Revised in KARNEX AI Studio by the reviewer. This document replaces the interface of the feature in "
                        f"{fn.document or 'the requirement documents'}; the original document is not changed.")
        d.add_heading("1 Purpose", level=1)
        d.add_paragraph(f"Reviewed interface of the feature {fn.function} of the {ecu_name}.")
    else:
        d.add_paragraph(f"{ecu_name} · {NOTE} (revision {number}). Signals marked 'New' are proposals to be reviewed; "
                        "signals marked 'Existing' are defined in the requirement documents and are used unchanged.")
        d.add_heading("1 Purpose", level=1)
        d.add_paragraph(f"This feature was added to the {ecu_name} in the project wizard: {fn.function}. "
                        "It is not specified in the requirement documents that were supplied; this document records its interface.")
    for hn, (title, side) in enumerate((("Inputs", fn.inputs), ("Outputs", fn.outputs)), start=2):
        d.add_heading(f"{hn} {title}", level=1)
        sub = 0
        for via, label in _GROUPS:
            rows = [s for s in side if (s.via or "net") == via]
            if not rows:
                continue
            sub += 1
            d.add_heading(f"{hn}.{sub} {label} {title}", level=2)
            t = d.add_table(rows=1, cols=3)
            t.style = "Table Grid"
            for c, text in zip(t.rows[0].cells, ("Signal", "Description", "Status")):
                c.text = text
            for s in rows:
                cells = t.add_row().cells
                cells[0].text, cells[1].text = s.name, s.info.split(" | ")[0]
                cells[2].text = _STATUS.get(s.source, _STATUS["ai"])
        if not sub:
            d.add_paragraph("None.")
    hn = 4
    if fn.states:
        d.add_heading(f"{hn} States", level=1)
        t = d.add_table(rows=1, cols=2)
        t.style = "Table Grid"
        t.rows[0].cells[0].text, t.rows[0].cells[1].text = "State", "Description"
        for st in fn.states:
            cells = t.add_row().cells
            cells[0].text, cells[1].text = str(st.get("name", "")), str(st.get("description", ""))
        hn += 1
    if fn.transitions:
        d.add_heading(f"{hn} State transitions", level=1)
        t = d.add_table(rows=1, cols=5)
        t.style = "Table Grid"
        for c, text in zip(t.rows[0].cells, ("ID", "From", "To", "Condition", "Action")):
            c.text = text
        for tr in fn.transitions:
            for c, k in zip(t.add_row().cells, ("id", "source", "target", "condition", "action")):
                c.text = str(tr.get(k, ""))
        hn += 1
    if fn.requirements:
        d.add_heading(f"{hn} Additional requirements and preconditions", level=1)
        d.add_paragraph("Added by the reviewer in KARNEX AI Studio; not part of the original requirement documents.")
        for i, line in enumerate(fn.requirements, start=1):
            d.add_paragraph(f"ADD-{i:02d}: {line}", style="List Bullet")
        hn += 1
    if fn.edited:
        d.add_heading(f"{hn} Change record", level=1)
        for line in fn.log or ["Reviewed without a recorded change."]:
            d.add_paragraph(line, style="List Bullet")
        for s in fn.removed:
            d.add_paragraph(f"Removed by the reviewer: {s.name} ({dict(_GROUPS).get(s.via, s.via)}).", style="List Bullet")
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def _new_signals(additions: list[FunctionIo]) -> list[tuple[FunctionSignal, str, str]]:
    """(signal, direction, functions) for every new signal, once."""
    seen: dict[str, list] = {}
    for fn in additions:
        for side, sigs in (("in", fn.inputs), ("out", fn.outputs)):
            for s in sigs:
                if s.source in ("document", "changed"):   # a changed signal is in the workbooks already
                    continue
                e = seen.setdefault(key(s.name), [s, side, []])
                if side == "out":
                    e[1] = "out"         # one function provides it: that is where it comes from
                if fn.function not in e[2]:
                    e[2].append(fn.function)
    return [(s, side, ", ".join(fns)) for s, side, fns in seen.values()]


def _append(ws, head_row: int, head: list[str], sig: FunctionSignal, side: str, fns: str, note_col: int, fill) -> None:
    col = lambda p: next((i for i, c in enumerate(head) if c and len(c) < 50 and re.search(p, c)), None)  # noqa: E731
    r = ws.max_row + 1
    put = lambda i, v: i is not None and ws.cell(row=r, column=i + 1, value=v)  # noqa: E731
    put(col(r"\bsignal\b|^name$|variable") if col(r"\bsignal\b|^name$|variable") is not None else 0, sig.name)
    put(col(r"descr|comment|remark|meaning"), sig.info)
    d = col(r"\bdir(ection)?\b|in/out|\bi/o\b")
    if d is not None:
        put(d, {"in": "Input" if sig.via == "hw" else "Rx", "out": "Output" if sig.via == "hw" else "Tx"}[side])
    put(col(r"producer|provided by"), fns if side == "out" else None)
    put(col(r"consumer|used by"), fns if side == "in" else None)
    how = "added by the reviewer" if sig.source == "reviewer" else "AI suggestion, to be reviewed"
    ws.cell(row=r, column=note_col, value=f"{NOTE}: new {'input' if side == 'in' else 'output'} of {fns} ({how})")
    for c in range(1, note_col + 1):
        ws.cell(row=r, column=c).fill = fill


def _workbook(name: str, data: bytes, new: list[tuple[FunctionSignal, str, str]], homeless: bool) -> tuple[bytes, int, list] | None:
    """A copy of the workbook with the new signals appended to the sheets they belong to."""
    import openpyxl
    from openpyxl.styles import PatternFill

    from app.services import package_overview

    kinds = package_overview.sheet_kinds(name, data)
    wb = openpyxl.load_workbook(io.BytesIO(data), keep_vba=name.lower().endswith(".xlsm"))
    fill = PatternFill("solid", fgColor="FFF2CC")
    placed, rest = 0, []
    for sig, side, fns in new:
        want = _SHEET_FOR.get(sig.via, ())
        ws = next((w for w in wb.worksheets if kinds.get(f"sheet {w.title}") in want), None)
        if ws is None:
            rest.append((sig, side, fns))
            continue
        rows = [["" if v is None else str(v).strip() for v in r] for r in ws.iter_rows(min_row=1, max_row=min(ws.max_row, 25), values_only=True)]
        hi, head = package_overview._head(rows)  # noqa: SLF001
        note_col = next((i + 1 for i, c in enumerate(head) if c == "change note"), None)
        if note_col is None:
            note_col = len(head) + 1
            ws.cell(row=hi + 1, column=note_col, value="Change note")
            head = [*head, "change note"]
        _append(ws, hi + 1, head[:note_col - 1], sig, side, fns, note_col, fill)
        placed += 1
    if homeless and rest:                # no sheet of that kind anywhere: one sheet for them in this copy
        ws = wb.create_sheet("Added_Signals")
        ws.append(["Signal", "Type", "Direction", "Description", "Function", "Change note"])
        for sig, side, fns in rest:
            ws.append([sig.name, dict(_GROUPS).get(sig.via, sig.via), "Input" if side == "in" else "Output", sig.info, fns,
                       f"{NOTE} (AI suggestion, to be reviewed)"])
            for c in range(1, 7):
                ws.cell(row=ws.max_row, column=c).fill = fill
        placed += len(rest)
        rest = []
    if not placed:
        return None
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue(), placed, rest


def _general(ecu_name: str, lines: list[str]) -> bytes:
    import docx

    d = docx.Document()
    d.add_paragraph(f"{ecu_name}: additional requirements")
    d.add_paragraph("Requirements and preconditions for the whole ECU, entered by the reviewer in KARNEX AI Studio. "
                    "They are not part of the original requirement documents.")
    d.add_heading("1 Additional requirements and preconditions", level=1)
    for i, line in enumerate(lines, start=1):
        d.add_paragraph(f"ECU-ADD-{i:02d}: {line}", style="List Bullet")
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def updated_documents(ecu_name: str, files: list[tuple[str, bytes]], additions: list[FunctionIo],
                      general: list[str] | None = None) -> list[tuple[str, str, str, bytes]]:
    """(name, based on, note, content) of the documents to add next to the originals."""
    out: list[tuple[str, str, str, bytes]] = []
    general = [g.strip()[:2000] for g in (general or []) if g.strip()][:200]
    if general:
        out.append((f"{_safe(ecu_name)}_Additional_Requirements.docx", "",
                    f"{len(general)} requirement{'s' if len(general) != 1 else ''} for the whole ECU, added by the reviewer.", _general(ecu_name, general)))
    additions = [a for a in additions if a.inputs or a.outputs or a.edited or a.requirements]
    add_no = rev_no = 0
    for fn in additions:
        new = sum(1 for s in [*fn.inputs, *fn.outputs] if s.source in ("ai", "reviewer"))
        if fn.edited:
            rev_no += 1
            out.append((f"{_safe(ecu_name)}_FS_REV_{rev_no:02d}_{_safe(fn.function)}.docx", fn.document,
                        f"Reviewed feature specification: {len(fn.log)} change(s) by the reviewer. It replaces the interface of this feature; the original is unchanged.",
                        _spec(ecu_name, fn, 1)))
            continue
        add_no += 1
        out.append((f"{_safe(ecu_name)}_FS_ADD_{add_no:02d}_{_safe(fn.function)}.docx", "",
                    f"New feature specification: {len(fn.inputs)} inputs, {len(fn.outputs)} outputs, {new} of them new signals.",
                    _spec(ecu_name, fn, 1)))
    new = _new_signals(additions)
    books = [(n, d) for n, d in files if Path(n).suffix.lower() in (".xlsx", ".xlsm")]
    left = new
    for bi, (name, data) in enumerate(books):
        if not left:
            break
        try:
            done = _workbook(name, data, left, homeless=False)
        except Exception:  # noqa: BLE001 — a workbook that cannot be rewritten is left alone
            done = None
        if done:
            content, placed, left = done
            short = re.split(r"\s›\s", name)[-1]
            p = Path(short)
            out.append((f"{p.stem}_updated{p.suffix}", name, f"Copy of the original with {placed} new signal row{'s' if placed != 1 else ''} appended and highlighted.", content))
    if left:                             # signals no sheet takes: a workbook of their own
        import openpyxl

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Added_Signals"
        ws.append(["Signal", "Type", "Direction", "Description", "Function", "Change note"])
        for sig, side, fns in left:
            ws.append([sig.name, dict(_GROUPS).get(sig.via, sig.via), "Input" if side == "in" else "Output", sig.info, fns,
                       f"{NOTE} (AI suggestion, to be reviewed)"])
        buf = io.BytesIO()
        wb.save(buf)
        out.append((f"{_safe(ecu_name)}_Added_Signals.xlsx", "", f"{len(left)} new signal{'s' if len(left) != 1 else ''} that no sheet of the original workbooks takes.", buf.getvalue()))
    return out
