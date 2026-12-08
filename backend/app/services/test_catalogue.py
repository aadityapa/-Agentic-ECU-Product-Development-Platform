"""Test cases per System Engineering baseline and their life cycle (KARNEX, 2026-12-08: "Take the all approved test
cases from the Test Specification which are designed for the selected baseline"; then "Once Test case created w.r.t
to the requirement then Test can be reviewed --> then approved").

The test cases of a baseline are the test specification written from it (``generate/test_spec.py``; within one
baseline it is always the same, so its IDs TS_<code>_<nnn> are stable there) plus the tests System specification
analysis wrote from a requirement's own words (TS_<code>_R<nnn>, ``written``). Each test case goes

    draft -> reviewed (reviewer, time, comment) -> approved (approver confirms with the password, or the name with
             sign-in off; with sign-in on the approver is not the reviewer)

and can be sent back to draft with a comment. The tester may edit a test case's title, preconditions, actions,
expected results and pass criteria (``edits`` per baseline, with who and when and the hash of the generated test it
was edited from): the edited test is the test case from then on (review and approval apply to it; editing a reviewed or
approved test sends it back to "changed"), "Back to generated" drops the edit, and the edit moves with the test to a
newer baseline on a sync, flagged when the generated test changed under it. Reviewing keeps a frozen copy of the test (feature, kind, title,
requirement, preconditions, actions, expected results and pass criteria as text, content hash): a test whose content
no longer equals that copy shows as "changed" (draft again). When V&V moves to a newer baseline (System specification
analysis → Sync), reviewed and approved tests whose content is unchanged carry over ("carried from SYS-BL vX"); tests
of a requirement removed from the baseline are retired (kept, never taken into a suite). Test suites take only
approved, not retired, tests.

Kept in ``<data>/<project>/test_catalogue.json``: {baselines: {BL-nnn: {label, tests, written, retired}}}. Never calls
the AI.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings

FILE = "test_catalogue.json"
STATUSES = ("draft", "changed", "reviewed", "approved", "retired")


class CatalogueError(ValueError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _dir(project_id: str, base: Path | None = None) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", project_id or "") or project_id in (".", ".."):
        raise CatalogueError("Unknown project.")
    return Path(base or settings.data_dir) / project_id


def _read(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None
    except (OSError, ValueError):
        return None


def load(project_id: str, base: Path | None = None) -> dict:
    raw = _read(_dir(project_id, base) / FILE)
    st = raw if isinstance(raw, dict) else {}
    st.setdefault("baselines", {})
    return st


def _save(project_id: str, st: dict, base: Path | None = None) -> None:
    d = _dir(project_id, base)
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / (FILE + ".tmp")
    tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
    tmp.replace(d / FILE)


def _cat(st: dict, bid: str, label: str = "") -> dict:
    c = st["baselines"].setdefault(bid, {})
    c.setdefault("label", label or bid)
    c.setdefault("tests", {})
    c.setdefault("written", {})
    c.setdefault("retired", {})
    c.setdefault("edits", {})
    return c


# ----------------------------------------------------------------------------- the test cases of a baseline

def spec_for(project_id: str, baseline_id: str, base: Path | None = None) -> dict:
    """The test specification written from a baseline's frozen features, H/W signals and pins."""
    from app.generate import test_spec
    from app.services.baseline_service import BaselineService

    bs = BaselineService(base) if base else BaselineService()
    sel, _ = bs.selection_for(project_id, baseline_id)
    hw = sel.hardware if sel else None
    frozen = bs.applications_for(project_id, baseline_id, hw)
    apps = frozen.applications if frozen is not None else []
    return test_spec.specification([a.model_dump() for a in apps], [s.model_dump() for s in (hw.signals if hw else [])],
                                   [p.model_dump() for p in (hw.pins if hw else [])])


def _hashed(body: dict) -> dict:
    body["hash"] = hashlib.sha256(json.dumps({k: v for k, v in body.items() if k not in ("hash", "requirementKey", "requirementHash")},
                                             sort_keys=True).encode("utf-8")).hexdigest()[:16]
    return body


def _copy(feature: dict, t: dict) -> dict:
    """A test of the specification as text, the way a tester reads it (and a suite keeps it)."""
    from app.generate.test_spec import _step_text  # noqa: PLC2701
    return _hashed({"id": t["id"], "featureCode": feature["code"], "feature": feature["name"], "document": feature.get("document", ""),
                    "type": t["type"], "title": t["title"], "requirement": " · ".join(x for x in (t.get("req") or []) if x),
                    "manual": bool(t.get("manual")),
                    "pre": [_step_text(feature, p) for p in t.get("pre", [])],
                    "steps": [_step_text(feature, p) for p in t.get("steps", [])],
                    "expected": [_step_text(feature, p) for p in t.get("exp", [])],
                    "pass": list(t.get("pass") or []), "written": False})


def written_copy(feature: dict, req: dict, t: dict) -> dict:
    """A test written from a requirement's words by System specification analysis (already text)."""
    return {**_hashed({"id": t["id"], "featureCode": feature["code"], "feature": feature["name"], "document": feature.get("document", ""),
                       "type": t["type"], "title": t["title"], "requirement": f"{req['id']} · {req['text']}",
                       "manual": bool(t.get("manual")), "pre": list(t.get("pre") or []), "steps": list(t.get("steps") or []),
                       "expected": list(t.get("expected") or []), "pass": list(t.get("pass") or []), "written": True}),
            "requirementKey": req["key"], "requirementHash": req["hash"]}


EDIT_FIELDS = ("title", "pre", "steps", "expected", "pass")


def _rows(project_id: str, bid: str, st: dict, base: Path | None, edits: bool = True) -> list[dict]:
    spec = spec_for(project_id, bid, base)
    rows = [_copy(f, t) for f in spec.get("features", []) for t in f["tests"]]
    seen = {r["id"] for r in rows}
    rows += [w for i, w in st["baselines"].get(bid, {}).get("written", {}).items() if i not in seen]
    kept = st["baselines"].get(bid, {}).get("edits", {}) if edits else {}
    out = []
    for r in rows:
        e = kept.get(r["id"])
        if not e:
            out.append({**r, "edited": False})
            continue
        gen = r["hash"]
        body = {k: v for k, v in r.items() if k != "hash"}
        body.update({k: e[k] for k in EDIT_FIELDS if k in e})
        row = {**_hashed(body), "requirementKey": r.get("requirementKey"), "requirementHash": r.get("requirementHash")}
        row = {k: v for k, v in row.items() if v is not None}
        row.update(edited=True, editedBy=e.get("by", ""), editedAt=e.get("at", ""), generatedHash=gen,
                   generatedChanged=e.get("baseHash") != gen, editCarriedFrom=e.get("carriedFrom", ""),
                   generated={k: r.get(k) for k in EDIT_FIELDS},
                   editHistory=st["baselines"].get(bid, {}).get("history", {}).get(r["id"], []))
        out.append(row)
    return out


def _baseline(project_id: str, baseline_id: str, base: Path | None = None) -> dict:
    from app.services.baseline_service import BaselineService
    bs = BaselineService(base) if base else BaselineService()
    b = next((x for x in bs.load(project_id)["baselines"] if x["id"] == baseline_id), None)
    if not b:
        raise CatalogueError("Unknown baseline.")
    if b.get("status") != "approved":
        raise CatalogueError(f"{b['label']} is not approved: tests are approved only for an approved baseline.")
    return b


def _vv_baseline(project_id: str, base: Path | None = None) -> str | None:
    from app.services.baseline_service import BaselineService
    bs = BaselineService(base) if base else BaselineService()
    return bs.stage_baseline(project_id, "vv")


def _status(row: dict, entry: dict | None, retired: dict) -> str:
    if row["id"] in retired:
        return "retired"
    if not entry:
        return "draft"
    if entry.get("hash") != row["hash"]:
        return "changed"
    return entry.get("status") or "draft"


_KEEP = ("reviewedBy", "reviewedAt", "reviewComment", "approvedBy", "approvedAt", "approvedMethod",
         "returnedBy", "returnedAt", "returnComment", "carriedFrom")


def view(project_id: str, baseline_id: str = "", base: Path | None = None) -> dict:
    """Every test case of the baseline (default: V&V's baseline) with its state: draft, changed, reviewed, approved
    or retired. Without a baseline nothing can be reviewed or approved (tests are approved per baseline)."""
    bid = baseline_id or _vv_baseline(project_id, base)
    if not bid:
        return {"baselineId": "", "baselineLabel": "", "tests": [],
                "summary": {s: 0 for s in ("total",) + STATUSES},
                "reason": "V&V has no approved System Engineering baseline yet: tests are reviewed and approved for a baseline."}
    b = _baseline(project_id, bid, base)
    st = load(project_id, base)
    c = st["baselines"].get(bid, {})
    kept, retired = c.get("tests", {}), c.get("retired", {})
    out = []
    for r in _rows(project_id, bid, st, base):
        k = kept.get(r["id"])
        s = _status(r, k, retired)
        row = {**r, "status": s, **{f: (k or {}).get(f, "") for f in _KEEP}}
        if s == "retired":
            row["retiredReason"] = retired[r["id"]].get("reason", "")
        out.append(row)
    summ = {"total": len(out), **{s: sum(1 for r in out if r["status"] == s) for s in STATUSES},
            "edited": sum(1 for r in out if r.get("edited"))}
    return {"baselineId": bid, "baselineLabel": b["label"], "tests": out, "summary": summ, "reason": ""}


def statuses(project_id: str, baseline_id: str, base: Path | None = None) -> dict[str, str]:
    """{test id: state} of a baseline (for coverage)."""
    if not baseline_id:
        return {}
    try:
        return {r["id"]: r["status"] for r in view(project_id, baseline_id, base)["tests"]}
    except CatalogueError:
        return {}


def _pick(v: dict, ids: list[str] | None, allowed: tuple[str, ...], what: str) -> list[dict]:
    by_id = {r["id"]: r for r in v["tests"]}
    if ids is None:
        return [r for r in v["tests"] if r["status"] in allowed]
    out = []
    for i in ids:
        r = by_id.get(i)
        if not r:
            raise CatalogueError(f"{i} is not a test case of {v['baselineLabel']}.")
        if r["status"] not in allowed:
            raise CatalogueError(f"{i} is {r['status']}: only a test case that is {' or '.join(allowed)} can be {what}.")
        out.append(r)
    return out


def _bare(r: dict) -> dict:
    return {k: x for k, x in r.items() if k not in ("status", "retiredReason", "edited", "editedBy", "editedAt",
                                                     "generatedHash", "generatedChanged", "editCarriedFrom", "generated",
                                                     "editHistory") + _KEEP}


def review(project_id: str, baseline_id: str, test_ids: list[str] | None, comment: str = "", by: str = "", by_id: str = "",
           base: Path | None = None) -> dict:
    """Mark draft (or changed) test cases reviewed; None: every draft and changed one."""
    v = view(project_id, baseline_id, base)
    if not v["baselineId"]:
        raise CatalogueError(v["reason"])
    rows = _pick(v, test_ids, ("draft", "changed"), "reviewed")
    st = load(project_id, base)
    c = _cat(st, v["baselineId"], v["baselineLabel"])
    at = _now()
    for r in rows:
        c["tests"][r["id"]] = {**_bare(r), "status": "reviewed", "reviewedBy": (by or "")[:80], "reviewedById": (by_id or by or "")[:80],
                               "reviewedAt": at, "reviewComment": (comment or "").strip()[:1000]}
    _save(project_id, st, base)
    return view(project_id, v["baselineId"], base)


def send_back(project_id: str, baseline_id: str, test_ids: list[str], comment: str, by: str = "", base: Path | None = None) -> dict:
    """A reviewed or approved test case back to draft, with the reason."""
    comment = (comment or "").strip()
    if not comment:
        raise CatalogueError("Say why the test case goes back to draft.")
    v = view(project_id, baseline_id, base)
    if not v["baselineId"]:
        raise CatalogueError(v["reason"])
    rows = _pick(v, test_ids, ("reviewed", "approved"), "sent back")
    st = load(project_id, base)
    c = _cat(st, v["baselineId"], v["baselineLabel"])
    for r in rows:
        c["tests"][r["id"]] = {**_bare(r), "status": "draft", "returnedBy": (by or "")[:80], "returnedAt": _now(),
                               "returnComment": comment[:1000]}
    _save(project_id, st, base)
    return view(project_id, v["baselineId"], base)


def approve(project_id: str, baseline_id: str, test_ids: list[str] | None, user: dict | None = None, password: str = "",
            name: str = "", base: Path | None = None) -> dict:
    """Approve reviewed test cases (None: every reviewed one). The approver types the password again (sign-in off: the
    name); with sign-in on the approver is not the reviewer."""
    from app.services import auth_service as auth
    v = view(project_id, baseline_id, base)
    if not v["baselineId"]:
        raise CatalogueError(v["reason"])
    rows = _pick(v, test_ids, ("reviewed",), "approved")
    if not rows:
        raise CatalogueError("No reviewed test case to approve: a test case is reviewed before it is approved.")
    st = load(project_id, base)
    c = _cat(st, v["baselineId"], v["baselineLabel"])
    if auth.enabled():
        if not user:
            raise PermissionError("Sign in to approve test cases.")
        try:
            auth.verify(user["username"], password or "")
        except auth.AuthError as e:
            raise PermissionError(f"The test cases were not approved: {e}") from e
        who, who_id, method = user.get("name") or user["username"], user["username"], "password"
        own = [r["id"] for r in rows if (c["tests"].get(r["id"]) or {}).get("reviewedById", "").lower() == who_id.lower()]
        if own:
            raise PermissionError(f"{own[0]} was reviewed by you: another person approves it.")
    else:
        who = (name or "").strip()[:80]
        if not who:
            raise CatalogueError("Type your name to approve (sign-in is off on this studio, so no password is asked).")
        who_id, method = who.lower(), "name typed (sign-in off)"
    at = _now()
    for r in rows:
        e = c["tests"][r["id"]]
        e.update(status="approved", approvedBy=who, approvedById=who_id, approvedAt=at, approvedMethod=method)
    _save(project_id, st, base)
    return view(project_id, v["baselineId"], base)


def approved(project_id: str, baseline_id: str, base: Path | None = None) -> list[dict]:
    """The approved, not retired test cases of a baseline (for a new suite)."""
    return [{k: x for k, x in r.items() if k != "status"} for r in view(project_id, baseline_id, base)["tests"]
            if r["status"] == "approved"]


def edits_for(project_id: str, baseline_id: str, base: Path | None = None) -> dict[str, dict]:
    """{test id: the tester's title, preconditions, actions, expected results and pass criteria} of a baseline, for the
    specification's sheets and scripts."""
    if not baseline_id:
        return {}
    return {i: {k: e[k] for k in EDIT_FIELDS if k in e}
            for i, e in load(project_id, base)["baselines"].get(baseline_id, {}).get("edits", {}).items()}


def approved_count(project_id: str, baseline_id: str, base: Path | None = None) -> int:
    """How many test cases were approved for a baseline (from the store only: cheap, for lists)."""
    c = load(project_id, base)["baselines"].get(baseline_id, {})
    return sum(1 for i, e in c.get("tests", {}).items() if e.get("status") == "approved" and i not in c.get("retired", {}))


# ----------------------------------------------------------------------------- editing a test case

def _lines(v, what: str) -> list[str]:
    if not isinstance(v, list) or len(v) > 100 or any(not isinstance(x, str) for x in v):
        raise CatalogueError(f"{what}: a list of up to 100 lines.")
    out = [x.strip()[:1000] for x in v if x.strip()]
    return out


def edit(project_id: str, baseline_id: str, test_id: str, fields: dict, by: str = "", base: Path | None = None) -> dict:
    """Save the tester's version of a test case (title, preconditions, actions, expected results, pass criteria). An
    edit equal to the generated test removes the edit."""
    v = view(project_id, baseline_id, base)
    if not v["baselineId"]:
        raise CatalogueError(v["reason"])
    bid = v["baselineId"]
    row = next((r for r in v["tests"] if r["id"] == test_id), None)
    if not row:
        raise CatalogueError(f"{test_id} is not a test case of {v['baselineLabel']}.")
    if row["status"] == "retired":
        raise CatalogueError(f"{test_id} is retired: its requirement was removed.")
    st = load(project_id, base)
    gen = next(r for r in _rows(project_id, bid, st, base, edits=False) if r["id"] == test_id)
    new = {}
    for k in EDIT_FIELDS:
        if k not in fields or fields[k] is None:
            new[k] = (st["baselines"].get(bid, {}).get("edits", {}).get(test_id) or gen).get(k, gen.get(k))
        elif k == "title":
            t = str(fields[k]).strip()[:300]
            if not t:
                raise CatalogueError("A test case needs a title.")
            new[k] = t
        else:
            new[k] = _lines(fields[k], {"pre": "Preconditions", "steps": "Test actions", "expected": "Expected results",
                                        "pass": "Pass criteria"}[k])
    if not new["steps"] or not new["expected"]:
        raise CatalogueError("A test case needs at least one action and one expected result.")
    c = _cat(st, bid, v["baselineLabel"])
    _remember(c, test_id, row, by)
    if all(new[k] == gen.get(k) for k in EDIT_FIELDS):
        c["edits"].pop(test_id, None)
    else:
        c["edits"][test_id] = {**new, "baseHash": gen["hash"], "by": (by or "")[:80], "at": _now()}
    _save(project_id, st, base)
    return view(project_id, bid, base)


def _remember(c: dict, test_id: str, row: dict, by: str) -> None:
    """The version being replaced goes into the test's edit history (newest first, 20 kept)."""
    h = c.setdefault("history", {}).setdefault(test_id, [])
    h.insert(0, {**{k: row.get(k) for k in EDIT_FIELDS}, "edited": bool(row.get("edited")),
                 "by": row.get("editedBy", "") if row.get("edited") else "generated", "at": row.get("editedAt", ""),
                 "replacedBy": (by or "")[:80], "replacedAt": _now()})
    del h[20:]


def keep_edit(project_id: str, baseline_id: str, test_id: str, by: str = "", base: Path | None = None) -> dict:
    """The generated test changed under the edit: keep the edit as it is (the change is acknowledged)."""
    v = view(project_id, baseline_id, base)
    if not v["baselineId"]:
        raise CatalogueError(v["reason"])
    row = next((r for r in v["tests"] if r["id"] == test_id), None)
    st = load(project_id, base)
    e = st["baselines"].get(v["baselineId"], {}).get("edits", {}).get(test_id)
    if not row or not e:
        raise CatalogueError(f"{test_id} has no edit.")
    e.update(baseHash=row["generatedHash"], keptBy=(by or "")[:80], keptAt=_now())
    _save(project_id, st, base)
    return view(project_id, v["baselineId"], base)


def revert(project_id: str, baseline_id: str, test_id: str, base: Path | None = None) -> dict:
    """Back to the generated test case (the edit is dropped)."""
    v = view(project_id, baseline_id, base)
    if not v["baselineId"]:
        raise CatalogueError(v["reason"])
    st = load(project_id, base)
    if test_id not in st["baselines"].get(v["baselineId"], {}).get("edits", {}):
        raise CatalogueError(f"{test_id} has no edit.")
    row = next(r for r in v["tests"] if r["id"] == test_id)
    _remember(_cat(st, v["baselineId"]), test_id, row, "")
    st["baselines"][v["baselineId"]]["edits"].pop(test_id)
    _save(project_id, st, base)
    return view(project_id, v["baselineId"], base)


# ----------------------------------------------------------------------------- moving to a newer baseline

def add_written(project_id: str, baseline_id: str, tests: list[dict], base: Path | None = None) -> None:
    """Tests System specification analysis wrote from a requirement (draft until reviewed)."""
    if not baseline_id or not tests:
        return
    st = load(project_id, base)
    c = _cat(st, baseline_id)
    for t in tests:
        c["written"][t["id"]] = t
    _save(project_id, st, base)


def carry_over(project_id: str, from_bid: str, to_bid: str, to_label: str, from_label: str, req_hashes: dict[str, str],
               base: Path | None = None) -> int:
    """Reviewed and approved test cases of the earlier baseline whose content is unchanged in the newer one keep their
    state there ("carried from …"); written tests come along while their requirement is unchanged. Returns how many."""
    st = load(project_id, base)
    old = st["baselines"].get(from_bid)
    if not old:
        return 0
    c = _cat(st, to_bid, to_label)
    for i, w in old.get("written", {}).items():
        if req_hashes.get(w.get("requirementKey", "")) == w.get("requirementHash") and i not in c["written"]:
            c["written"][i] = w
    _save(project_id, st, base)
    # the tester's edits move with their test case (flagged in the view when the generated test changed under them)
    gen_ids = {r["id"] for r in _rows(project_id, to_bid, load(project_id, base), base, edits=False)}
    st = load(project_id, base)
    c = _cat(st, to_bid, to_label)
    for i, e in old.get("edits", {}).items():
        if i in gen_ids and i not in c["edits"] and i not in old.get("retired", {}):
            c["edits"][i] = {**e, "carriedFrom": from_label}
            if i in old.get("history", {}):
                c.setdefault("history", {})[i] = list(old["history"][i])
    _save(project_id, st, base)
    rows = {r["id"]: r for r in _rows(project_id, to_bid, load(project_id, base), base)}
    st = load(project_id, base)
    c = _cat(st, to_bid, to_label)
    n = 0
    for i, e in old.get("tests", {}).items():
        r = rows.get(i)
        if not r or i in c["tests"] or e.get("status") not in ("reviewed", "approved") or e.get("hash") != r["hash"]:
            continue
        if i in old.get("retired", {}):
            continue
        c["tests"][i] = {**e, "carriedFrom": from_label}
        n += 1
    _save(project_id, st, base)
    return n


def retire(project_id: str, baseline_id: str, test_ids: list[str], reason: str, by: str = "", base: Path | None = None) -> None:
    """Test cases of a requirement removed from the baseline: kept, never taken into a suite."""
    if not baseline_id or not test_ids:
        return
    st = load(project_id, base)
    c = _cat(st, baseline_id)
    for i in test_ids:
        c["retired"][i] = {"reason": reason[:300], "by": (by or "")[:80], "at": _now()}
    _save(project_id, st, base)
