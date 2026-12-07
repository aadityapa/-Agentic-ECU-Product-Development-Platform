"""Exports of the System Engineering baselines: one baseline's report, and the milestones status report.

Both are built as report blocks (``app/generate/report_doc.py``) and written as Word (.docx) or PDF. Everything is read
from the baseline's frozen folder and its record (signatures verified at export time), never from the live draft.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from app.generate import report_doc
from app.services.baseline_service import (KIND_LABEL, MEANINGS, STAGE_LABEL, STAGES, BaselineError, BaselineService,
                                           _vkey)


def _read(p: Path) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _list(v: Any) -> list:
    return v if isinstance(v, list) else []


def _dict(v: Any) -> dict:
    return v if isinstance(v, dict) else {}


def _day(iso: str) -> str:
    return (iso or "").replace("T", " ").replace("Z", " UTC") if iso else "-"


def _status(b: dict) -> str:
    return {"review": "In review", "approved": "Approved", "rejected": "Rejected"}.get(b.get("status", ""), b.get("status", ""))


def _project(svc: BaselineService, project_id: str) -> dict:
    return _dict(_read(svc._dir(project_id) / "project.json"))


def _signature_rows(b: dict, check: dict) -> list[list[str]]:
    ok = {r["id"]: r for r in check.get("signatures", [])}
    rows = []
    for r in b.get("signatures") or []:
        v = ok.get(r.get("id"), {})
        rows.append([r.get("id", ""), r.get("signerName", ""), r.get("role", ""), MEANINGS.get(r.get("meaning", ""), r.get("meaning", "")),
                     _day(r.get("at", "")), r.get("method", ""), r.get("hash", ""),
                     "valid" if v.get("valid") else ("content changed" if v and not v.get("contentOk") else "not valid"),
                     r.get("comment", "")])
    return rows


def baseline_blocks(svc: BaselineService, project_id: str, baseline_id: str) -> tuple[list, str]:
    state = svc.load(project_id)
    b = next((x for x in state["baselines"] if x["id"] == baseline_id), None)
    if not b:
        raise BaselineError("Unknown baseline.")
    proj = _project(svc, project_id)
    ms = {m["id"]: m for m in state["milestones"]}
    m = ms.get(b.get("milestoneId"), {})
    snap = svc.snapshot_dir(project_id, baseline_id)
    sel = _dict(_read(snap / "ecu_selection.json"))
    hw = _dict(sel.get("hardware"))
    check = svc.verify(project_id, baseline_id)
    stages_on = [STAGE_LABEL[s] for s in STAGES if (state["stages"].get(s) or {}).get("baselineId") == baseline_id]

    blocks: list = [("title", f"{b['label']} - System Engineering baseline"),
                    ("kv", [("Project", proj.get("name") or project_id), ("ECU", sel.get("ecuName") or "-"),
                            ("Baseline", f"{b['id']} · {b['label']}"), ("Milestone", f"{m.get('name', '-')}" + (f" (target {m['date']})" if m.get("date") else "")),
                            ("Status", _status(b)), ("Created", f"{_day(b.get('createdAt', ''))} by {b.get('createdBy') or '-'}"),
                            ("Approved", f"{_day(b.get('approvedAt', ''))} by {b.get('approvedBy')}" if b.get("approvedAt") else "-"),
                            ("Rejected", f"{_day(b.get('rejectedAt', ''))} by {b.get('rejectedBy')}: {b.get('rejectReason', '')}" if b.get("rejectedAt") else "-"),
                            ("Reviewer named", b.get("reviewer") or "-"), ("Reason", b.get("reason") or "-"),
                            ("Waiver", b.get("waiver") or "none"), ("Stages working on it", ", ".join(stages_on) or "none"),
                            ("Content fingerprint", check["fingerprint"])])]

    # signatures
    blocks += [("h", "Electronic sign-off"),
               ("p", f"Verification at export: {check['text']}."),
               ("note", "Each signature is a password-confirmed electronic record (the signer typed their password again "
                        "when signing; with sign-in off, their name). The hash is sha256 over the baseline id, the content "
                        "fingerprint, the signer, the meaning and the time; the record is sealed with the studio's own key. "
                        "It is not a certificate-based digital signature.")]
    sig_rows = _signature_rows(b, check)
    blocks.append(("table", ["Id", "Signer", "Role", "Meaning", "Time", "Method", "Signature hash", "Check", "Comment"], sig_rows)
                  if sig_rows else ("p", "Not signed yet."))

    # contents
    items = b.get("items") or {}
    counts: dict[str, int] = {}
    for k in items:
        kind = k.split(":", 1)[0]
        counts[KIND_LABEL.get(kind, kind)] = counts.get(KIND_LABEL.get(kind, kind), 0) + 1
    blocks += [("h", "Contents"), ("table", ["Kind", "Items"], [[k, str(v)] for k, v in sorted(counts.items())] or [["-", "0"]])]

    # requirements with their source document and revision
    docs = {d.get("id"): d for d in _list(_read(snap / "documents.json")) if isinstance(d, dict)}
    by_name = {d.get("filename"): d for d in docs.values()}

    def src(ref: str) -> str:
        d = docs.get(ref) or by_name.get(ref)
        return f"{d.get('filename')} (v{d.get('version', 1)})" if d else ref
    reqs = [r for r in _list(_read(snap / "requirements.json")) if isinstance(r, dict)]
    blocks += [("h", f"Requirements ({len(reqs)})"),
               ("table", ["Id", "Requirement", "Source document (revision)"],
                [[r.get("id", ""), (r.get("title") or "") + (": " if r.get("title") and r.get("statement") else "") + (r.get("statement") or ""),
                  ", ".join(src(x) for x in _list(r.get("source"))) or "-"] for r in reqs])
               if reqs else ("p", "No requirement list was frozen.")]

    # H/W signals
    pins: dict[str, list[str]] = {}
    for p in _list(hw.get("pins")):
        if isinstance(p, dict) and (p.get("label") or "").strip():
            pins.setdefault(p["label"].strip(), []).append(f"{p.get('connector', '')}.{p.get('pin', '')}")
    left_out = set(_list(hw.get("notConsidered")))
    sigs = [x for x in _list(hw.get("signals")) if isinstance(x, dict) and x.get("name") not in left_out]
    blocks += [("h", f"H/W signals ({len(sigs)})"),
               ("table", ["Signal", "Kind", "Type", "Pins"],
                [[x.get("name", ""), x.get("kind", ""), str(_dict(x.get("spec")).get("type") or x.get("details") or ""),
                  ", ".join(sorted(pins.get(x.get("name", ""), []))) or "-"] for x in sigs])
               if sigs else ("p", "No H/W signal was frozen.")]

    # networks, diagnostics
    nets = [n for n in _list(_read(snap / "networks.json")) if isinstance(n, dict)]
    diag = [n for n in nets if n.get("kind") in ("cdd", "did", "dtc", "odx")]
    bus = [n for n in nets if n not in diag]
    chans = [[f"CAN{i}", c.get("name", ""), c.get("bitrate", ""), "CAN FD" if c.get("canFd") else "CAN"]
             for i, c in enumerate(_list(hw.get("canChannels"))) if isinstance(c, dict)]
    chans += [[f"LIN{i}", c.get("name", ""), c.get("bitrate", ""), f"LIN {c.get('role', '')}"]
              for i, c in enumerate(_list(hw.get("linChannels"))) if isinstance(c, dict)]
    blocks += [("h", "Networks"),
               ("table", ["Channel", "Name", "Bit rate", "Kind"], chans) if chans else ("p", "No bus channel was frozen."),
               ("table", ["File", "Kind", "Channel", "Node", "sha256"],
                [[n.get("name", ""), n.get("kind", "").upper(), n.get("channel", "") or "-", n.get("node", "") or "-", n.get("sha256", "")] for n in bus])
               if bus else ("p", "No network file was frozen.")]
    blocks += [("h", "Diagnostics"),
               ("table", ["File", "Kind", "sha256"], [[n.get("name", ""), n.get("kind", "").upper(), n.get("sha256", "")] for n in diag])
               if diag else ("p", "No diagnostic description (CDD / DID / DTC) was frozen.")]

    # functions
    apps = [a for a in _list(_dict(_read(snap / "applications.json")).get("applications")) if isinstance(a, dict)]
    fn_rows = [[a.get("name", ""), a.get("description", "") or a.get("summary", "") or "", str(a.get("asil", "") or "")] for a in apps]
    if not fn_rows:
        fn_rows = [[f, "", ""] for f in _list(hw.get("functions"))]
    blocks += [("h", f"Functions ({len(fn_rows)})"),
               ("table", ["Function", "Description", "ASIL"], fn_rows) if fn_rows else ("p", "No function was frozen.")]

    # board
    blocks += [("h", "Board"),
               ("kv", [("Board", sel.get("variantName") or "-"), ("Board question", sel.get("boardMode") or hw.get("boardMode") or "-"),
                       ("MCU", sel.get("mcu") or "-"), ("Package", sel.get("mcuPackage") or "-"),
                       ("Crystal", f"{hw.get('crystalHz') / 1e6:g} MHz ({hw.get('crystalSource') or 'source not given'})" if hw.get("crystalHz") else "not stated"),
                       ("Peripherals", ", ".join(f"{_dict(x).get('name') or _dict(x).get('id')} x{_dict(x).get('count', 1)}" for x in _list(hw.get("peripherals"))) or "-")])]

    # the reprogramming procedure (K-Flash's sequence)
    from app.services.reprogramming import procedure_blocks
    blocks += procedure_blocks(_dict(_read(snap / "reprogramming.json")), proj.get("name") or project_id)

    # frozen files
    frozen = svc.frozen_files(project_id, baseline_id)
    blocks += [("h", f"Frozen files ({len(frozen)})"),
               ("table", ["File", "Kind", "Detail", "Size", "sha256"],
                [[f["name"], f["kind"], f.get("detail", ""), f"{f.get('size', 0):,} B", f["sha256"]] for f in frozen])
               if frozen else ("p", "This baseline kept no copy of a document or network file.")]

    # diff against the previous baseline in the same milestone
    prev = [x for x in state["baselines"] if x.get("milestoneId") == b.get("milestoneId")
            and _vkey(x.get("version", "")) < _vkey(b.get("version", "")) and x.get("status") != "rejected"]
    if prev:
        p = max(prev, key=lambda x: _vkey(x["version"]))
        d = svc.compare(project_id, p["id"], baseline_id)
        blocks += [("h", f"Changes since {p['label']}"),
                   ("p", f"{d['added']} added · {d['changed']} changed · {d['removed']} removed."),
                   ("table", ["Stage", "Items that affect it", "By kind"],
                    [[STAGE_LABEL[s], str(d["impact"][s]["count"]), ", ".join(f"{k}: {v}" for k, v in d["impact"][s]["kinds"].items()) or "-"] for s in STAGES]),
                   ("table", ["Change", "Kind", "Item", "Before", "After"],
                    [[r["change"], r["kindLabel"], r["label"], r["before"], r["after"]] for r in d["items"]]) if d["items"] else ("p", "No differences.")]
    else:
        blocks += [("h", "Changes"), ("p", "This is the first baseline of its milestone: nothing to compare with.")]

    # software releases built from this baseline
    try:
        from app.services.release_service import ReleaseService
        rels = [r for r in ReleaseService(svc.data_dir).load(project_id)["releases"]
                if (r.get("baseline") or {}).get("baselineId") == baseline_id]
    except Exception:  # noqa: BLE001
        rels = []
    blocks += [("h", "Releases made from this baseline"),
               ("table", ["Release", "Version", "Created", "Build", "Files"],
                [[r["id"], r["version"], _day(r.get("createdAt", "")), (r.get("build") or {}).get("id", ""), str(len(r.get("files") or []))] for r in rels])
               if rels else ("p", "No software release was made from this baseline yet.")]

    # change requests
    crs = [c for c in state["crs"] if baseline_id in (c.get("from"), c.get("to"))]
    blocks += [("h", "Change requests"),
               ("table", ["Id", "Stage", "From", "To", "Reason", "By", "When"],
                [[c["id"], STAGE_LABEL.get(c["stage"], c["stage"]), c.get("fromLabel") or "-", c.get("toLabel", ""), c.get("reason", ""), c.get("by", ""), _day(c.get("at", ""))] for c in crs])
               if crs else ("p", "No change request moved a stage to or from this baseline.")]
    footer = f"{proj.get('name') or project_id} · {b['label']} · fingerprint {check['fingerprint'][:16]}… · exported {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}"
    return blocks, footer


def _days_left(d: str, today: date) -> str:
    try:
        n = (date.fromisoformat(d) - today).days
    except ValueError:
        return "no target date"
    return "due today" if n == 0 else f"{n} days left" if n > 0 else f"{-n} days overdue"


def milestones_blocks(svc: BaselineService, project_id: str, today: date | None = None) -> tuple[list, str]:
    view = svc.view(project_id)
    proj = _project(svc, project_id)
    today = today or datetime.now(timezone.utc).date()
    blocks: list = [("title", f"Milestones - {proj.get('name') or project_id}"),
                    ("note", f"Status on {today.isoformat()}. Milestones from Project setup with their System Engineering baselines.")]
    if not view["milestones"]:
        blocks.append(("p", "No milestones yet."))
    blocks.append(("table", ["#", "Milestone", "Target", "Status", "Time", "Baselines"],
                   [[str(i + 1), m["name"], m.get("date") or "-", m["status"],
                     ("closed" if m["status"] == "closed" else _days_left(m.get("date") or "", today)), str(m["baselines"])]
                    for i, m in enumerate(view["milestones"])]))
    for m in view["milestones"]:
        bls = [b for b in view["baselines"] if b.get("milestoneId") == m["id"]]
        ids = {b["id"] for b in bls}
        blocks.append(("h", f"{m['name']} ({m['status']}{', target ' + m['date'] if m.get('date') else ''})"))
        if not bls:
            blocks.append(("p", "No baseline in this milestone yet."))
            continue
        rows = []
        for b in bls:
            check = svc.verify(project_id, b["id"])
            rows.append([b["label"], _status(b) + (" · superseded" if b.get("superseded") else ""), _day(b.get("approvedAt", "")),
                         f"{len(b.get('signatures') or [])} · {check['text']}", ", ".join(STAGE_LABEL[s] for s in b.get("usedBy") or []) or "-"])
        blocks.append(("table", ["Baseline", "Status", "Approved", "Signatures", "Stages on it"], rows))
        pending = [s for s in STAGES if view["stages"][s].get("newer") in ids]
        if pending:
            blocks.append(("p", "Open: " + "; ".join(f"{STAGE_LABEL[s]} still on {view['stages'][s]['baselineLabel'] or 'the live draft'}, "
                                                     f"{view['stages'][s]['newerLabel']} not adopted" for s in pending) + "."))
        crs = [c for c in view["crs"] if c.get("to") in ids]
        if crs:
            blocks.append(("table", ["CR", "Stage", "From", "To", "Reason", "By", "When"],
                           [[c["id"], STAGE_LABEL.get(c["stage"], c["stage"]), c.get("fromLabel") or "-", c.get("toLabel", ""), c.get("reason", ""), c.get("by", ""), _day(c.get("at", ""))] for c in crs]))
    try:
        from app.services.release_service import ReleaseService
        rels = ReleaseService(svc.data_dir).load(project_id)["releases"]
    except Exception:  # noqa: BLE001
        rels = []
    blocks.append(("h", "Software releases"))
    blocks.append(("table", ["Release", "Version", "Milestone", "Baseline", "Created"],
                   [[r["id"], r["version"], (r.get("baseline") or {}).get("milestone") or "-", (r.get("baseline") or {}).get("label", ""),
                     _day(r.get("createdAt", ""))] for r in rels])
                  if rels else ("p", "No software release yet."))
    footer = f"{proj.get('name') or project_id} · milestones · exported {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}"
    return blocks, footer


def export_baseline(svc: BaselineService, project_id: str, baseline_id: str, fmt: str) -> tuple[bytes, str, str]:
    blocks, footer = baseline_blocks(svc, project_id, baseline_id)
    data, media = report_doc.render(blocks, fmt, footer)
    label = next(b["label"] for b in svc.load(project_id)["baselines"] if b["id"] == baseline_id)
    return data, media, f"{label.replace(' ', '_')}.{fmt}"


def export_milestones(svc: BaselineService, project_id: str, fmt: str) -> tuple[bytes, str, str]:
    blocks, footer = milestones_blocks(svc, project_id)
    data, media = report_doc.render(blocks, fmt, footer)
    return data, media, f"Milestones.{fmt}"
