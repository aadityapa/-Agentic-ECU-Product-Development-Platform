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
                   "functions": 0, "signals": 0, "signalsPlaced": 0, "syncedDocs": 0, "issues": 0, "answered": 0,
                   "boardMode": ""}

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
                     boardMode=str(sel.get("boardMode") or hw.get("boardMode") or ""),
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
        # System Engineering baselines: how many, the latest's state, whether the draft changed since
        "baseline": _baseline(d),
        # System specification analysis per stage (swdesign, vv): requirements, reviewed, done, open questions
        # the System Engineering stages as the studio last worked them out (api/syseng_stages.py)
        "stages": {k: v for k, v in _dict(_dict(_read(d / "syseng_stages.json")).get("stages")).items() if isinstance(v, dict)},
        "specAnalysis": {k: v for k, v in _dict(_dict(_read(d / "spec_analysis.json")).get("summary")).items()
                         if k in ("swdesign", "vv") and isinstance(v, dict)},
        # Software requirements (Software Design): total, draft, reviewed, approved
        "swRequirements": {k: v for k, v in _dict(_dict(_read(d / "sw_requirements.json")).get("summary")).items() if isinstance(v, int)},
        # Software validation: the latest suite approved for execution, its cases executed (pass, fail or blocked)
        "testSuites": _suites(d),
    }


def _suites(d: Path) -> dict:
    suites = [s for s in _list(_dict(_read(d / "test_suites" / "suites.json")).get("suites")) if isinstance(s, dict)]
    live = [s for s in suites if s.get("status") not in (None, "draft")]
    if not live:
        return {"suites": len(suites), "total": 0, "executed": 0}
    cases = [c for c in _list(live[-1].get("cases")) if isinstance(c, dict)]
    return {"suites": len(suites), "suite": str(live[-1].get("id") or ""), "status": str(live[-1].get("status") or ""),
            "total": len(cases), "executed": sum(1 for c in cases if c.get("verdict") in ("pass", "fail", "blocked"))}


def _baseline(d: Path) -> dict:
    if not (d / "baselines.json").is_file():
        return {"count": 0}
    from app.services.baseline_service import BaselineService
    try:
        return BaselineService(d.parent).progress(d.name)
    except Exception:  # noqa: BLE001 - progress never fails a page
        return {"count": 0}


# ----------------------------------------------------------------------------- System Engineering gates
# The same measures as the page's (frontend/src/components/Tabs/areaMeasures.ts) for the System Engineering areas
# before Baseline: a baseline is taken only when each is at 100 % (or with a waiver). Keep the two in step.
GATE_AREAS = (("board", "Board (Project setup)"), ("specs", "Collect system specifications"), ("analysis", "Analysis"),
              ("sync", "Sync"), ("sysconfig", "HW Signals"), ("sysarch", "System architecture"))


def _plural(n: int, one: str) -> str:
    return f"{n} {one}{'' if n == 1 else 's'}"


def measures(data: dict, workflow: list | None = None) -> dict[str, tuple[int, int, str]]:
    """(done, total, text) of the System Engineering areas, from ``gather``'s counts and the project's workflow."""
    s = _dict(data.get("setup"))
    mode = s.get("mode") or "none"
    steps = _list(s.get("steps"))
    ecu = True if mode == "edit" else bool(s.get("ecu"))
    out: dict[str, tuple[int, int, str]] = {}

    # the board question of Project setup ("Is the hardware board already fixed?", 2026-12-08): answered "decide"
    # (Hardware Design picks or designs it), or fixed with a board chosen; "" = an older project, counted as fixed
    bm = str(s.get("boardMode") or "")
    if mode == "edit":
        ok = bm == "decide" or bool(s.get("board"))
        text = ("Board left to Hardware Design" if bm == "decide" else "Board fixed and chosen") if ok else "Board fixed, but none chosen yet"
    else:
        ok = "board" in steps
        text = "Board question answered" if ok else "Board question not answered yet"
    out["board"] = (int(ok), 1, text)

    docs = _dict(data.get("documents"))
    synced = int(s.get("syncedDocs") or 0)
    if int(docs.get("total") or 0) > 0:
        n, t = int(docs.get("analysed") or 0), int(docs.get("total") or 0)
        out["specs"] = (n, t, f"{n} of {_plural(t, 'specification file')} analysed")
    elif (mode == "edit" or "reqs" in steps) and synced > 0:
        out["specs"] = (synced, synced, f"{_plural(synced, 'specification file')} analysed in the set-up")
    else:
        out["specs"] = (0, 1, "No specification imported yet")

    a, iss = _dict(data.get("analysis")), _dict(data.get("issues"))
    analysed = int(a.get("statements") or 0) > 0 or ((mode == "edit" or "reqs" in steps) and synced > 0)
    it = int(iss.get("total") or 0)
    op_t, op_d = (it, it - int(iss.get("open") or 0)) if it > 0 else (int(a.get("flagged") or 0), 0)
    fns = int(s.get("functions") or 0) > 0 if mode == "edit" else "fns" in steps
    io = True if mode == "edit" else "io" in steps
    eq = int(a.get("ecuQuestions") or 0)
    total = 1 + int(a.get("clarifications") or 0) + op_t + eq + int(s.get("issues") or 0) + 2
    done = int(analysed) + int(a.get("answered") or 0) + op_d + (eq if ecu else 0) + int(s.get("answered") or 0) + int(fns) + int(io)
    out["analysis"] = (done, total, "Not analysed yet" if not analysed and done == 0 else
                       "No open points" if done >= total else f"{done} of {total} points closed")

    if mode == "edit":
        sig, placed = int(s.get("signals") or 0), int(s.get("signalsPlaced") or 0)
        out["sysconfig"] = (1 + (placed if sig else 1), 1 + (sig or 1),
                            f"{placed} of {_plural(sig, 'signal')} on pins · networks confirmed" if sig else "Networks and pins confirmed")
    else:
        n = sum(1 for x in ("net", "pins") if x in steps)
        out["sysconfig"] = (n, 2, "Networks and pins confirmed" if n == 2 else "Networks and pins not confirmed yet" if not n
                            else f"{'Networks' if 'net' in steps else 'Pins'} confirmed")

    made = bool(data.get("architecture"))
    accepted = any(isinstance(w, dict) and w.get("id") == "architecture" and w.get("state") == "done" for w in workflow or [])
    out["sysarch"] = (int(made) + int(accepted), 2, "Architecture produced and accepted" if accepted else
                      "Architecture produced, not accepted yet" if made else "No architecture yet")
    # Sync has no count of its own before the stages; a project that never opened them counts it as its analysis
    out["sync"] = out["analysis"]

    # the System Engineering stages (KARNEX, 2026-12-08): once the studio has worked them out, they are the measure
    # (a change upstream sends every later stage back to 0 %; areaMeasures.ts reads the same)
    for key, st in _dict(data.get("stages")).items():
        if key in out and isinstance(st, dict):
            total = int(st.get("total") or 0)
            out[key] = (min(int(st.get("done") or 0), total), total, str(st.get("text") or ""))
    return out


def syseng_gates(project_dir: Path) -> list[dict]:
    """The gate for a System Engineering baseline: each area before Baseline at 100 %."""
    d = Path(project_dir)
    project = _dict(_read(d / "project.json"))
    data = gather(d)
    m = measures(data, _list(project.get("workflow")))
    rows = []
    for key, label in GATE_AREAS:
        done, total, text = m[key]
        pct = 0 if total <= 0 else round(min(1.0, done / total) * 100)
        rows.append({"area": key, "label": label, "percent": pct, "ok": pct >= 100, "text": text})
    # questions Software Design and V&V raised on the requirements (System specification analysis) answered
    from app.services.spec_analysis import open_questions
    q = open_questions(d)
    rows.append({"area": "questions", "label": "Questions from Software Design and V&V", "percent": 0 if q else 100,
                 "ok": not q, "text": f"{_plural(q, 'question')} open" if q else "No open question"})
    return rows
