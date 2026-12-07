"""What has really been done in a project, as counts, for the progress of each area (sub-stage).

The page turns these counts into one percentage per area (``frontend/src/components/Tabs/areaMeasures.ts``):
progress = coverage and implementation of the area's work in this project, never "ready to continue" flags,
defaults, the shared board catalogue or merely opening a screen. Everything is read from the project's own
files under ``<data>/<project>/``; a file that is missing or unreadable counts as nothing done. Cheap enough to
compute for every project in the My projects list.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def _read(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _dict(v: Any) -> dict:
    return v if isinstance(v, dict) else {}


def _list(v: Any) -> list:
    return v if isinstance(v, list) else []


def gather(project_dir: Path) -> dict:
    d = Path(project_dir)

    # ---- set-up: the kept draft of a project still being set up, else the saved hardware ----
    draft = _read(d / "wizard_draft.json")
    sel = _read(d / "ecu_selection.json")
    setup: dict = {"mode": "none", "steps": [], "domain": False, "ecu": False, "board": False,
                   "functions": 0, "signals": 0, "signalsPlaced": 0, "syncedDocs": 0, "issues": 0, "answered": 0}

    def _issues(items: Any) -> None:
        found = [i for i in _list(items) if isinstance(i, dict)]
        setup.update(issues=len(found), answered=sum(1 for i in found if i.get("status") == "answered"))

    if isinstance(draft, dict):
        # the documents the set-up analysed (they stay with the set-up; Create project imports them)
        # kept as one "name|size" line per document (older drafts: a list)
        synced = draft.get("syncedDocs")
        setup.update(syncedDocs=len([x for x in synced.splitlines() if x.strip()]) if isinstance(synced, str) else len(_list(synced)))
    if isinstance(sel, dict):
        # created: the saved hardware is what counts (a set-up draft left behind changes nothing)
        hw = _dict(sel.get("hardware"))
        left_out = set(_list(hw.get("notConsidered")))
        signals = [s.get("name") for s in _list(hw.get("signals")) if isinstance(s, dict) and s.get("name") not in left_out]
        labels = {(p.get("label") or "").strip() for p in _list(hw.get("pins")) if isinstance(p, dict)}
        placed = sum(1 for s in signals if s in labels)
        if not placed:
            # older projects label their pins with the board's names, not the signals': the pin step was confirmed
            # through Review (every pin confirmed or set aside), so count the pins it wired, at most one per signal
            placed = min(len(signals), len([x for x in labels if x]))
        setup.update(mode="edit", domain=bool(hw.get("domain")), ecu=True, board=bool(sel.get("variantId")),
                     functions=len(_list(hw.get("functions"))), signals=len(signals), signalsPlaced=placed)
        _issues(hw.get("issues"))
    elif isinstance(draft, dict):
        setup.update(mode="new", steps=[s for s in _list(draft.get("doneSteps")) if isinstance(s, str)],
                     domain=bool(draft.get("domain")),
                     ecu=draft.get("ecuNo") is not None or bool(draft.get("custom")))
        _issues(draft.get("issues"))

    # ---- specifications: documents imported, and which of them the analysis read ----
    docs = [x for x in _list(_read(d / "documents.json")) if isinstance(x, dict)]
    analysis = _dict(_read(d / "analysis.json"))
    statements = [s for s in _list(analysis.get("statements")) if isinstance(s, dict)]
    read_ids = {s.get("docId") for s in statements if s.get("docId")}
    analysed = 0
    if statements:
        analysed = sum(1 for x in docs if x.get("id") in read_ids) if read_ids else \
            sum(1 for x in docs if x.get("status") == "extracted")
    clar = [c for c in _list(analysis.get("clarifications")) if isinstance(c, dict)]

    # ---- open points: the validation's issues (resolved or not), else the analysis' flags ----
    issues = [i for i in _list(_read(d / "issues.json")) if isinstance(i, dict)]
    open_issues = sum(1 for i in issues if _dict(_dict(i.get("resolution"))).get("action", "open") == "open")

    # ---- K-Stack, IDE, build, test bench ----
    ws = _dict(_read(d / "workspace.json"))
    gen = _dict(ws.get("lastGenerate"))
    sync = _dict(_read(d / "kstack_sync.json"))
    ide = _dict(_read(d / "ide" / "state.json"))
    builds = [b for b in _list(_read(d / "ide" / "builds" / "history.json")) if isinstance(b, dict)]
    last = builds[0] if builds else {}
    env = _dict(_read(d / "testenv" / "state.json"))
    hwd = _dict(_read(d / "hw_design.json"))

    return {
        "setup": setup,
        "documents": {"total": len(docs), "analysed": analysed},
        "analysis": {
            "statements": len(statements),
            "flagged": sum(1 for s in statements if s.get("flags")),
            "clarifications": len(clar),
            "answered": sum(1 for c in clar if (c.get("userAnswer") or "").strip()),
            "ecuQuestions": len(_list(_dict(analysis.get("ecuIdentification")).get("questions"))),
        },
        "issues": {"total": len(issues), "open": open_issues},
        "architecture": (d / "architecture.json").is_file(),
        "kstack": {
            "created": bool(ws.get("kpaPath")),
            "pushed": bool(sync.get("baseline")),
            "generated": bool(gen.get("ok")),
        },
        "ide": {"created": bool(ws.get("ideProjectPath")) or bool(ide.get("workspaceAt"))},
        "build": {"status": str(last.get("status") or ""), "errors": int(last.get("errors") or 0)},
        "testenv": {"created": bool(_dict(env.get("createdAt")))},
        # Hardware Design: each sub-stage's state (draft | approved); empty while no design was generated
        "hwdesign": {k: str(_dict(v).get("status") or "draft") for k, v in _dict(hwd.get("stages")).items()},
    }
