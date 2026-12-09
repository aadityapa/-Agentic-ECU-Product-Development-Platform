"""Software requirements (Software Design, ASPICE SWE.1) (KARNEX, 2026-12-08: "Let's implement the Software Requirement").

The software requirements of the baseline Software Design works on, one stage of their own after System specification
analysis:

* **Generated**: each requirement accepted for development and generated in System specification analysis gives one
  software requirement SWR_<code>_<nnn> (app/services/spec_analysis.py `_sw_design`): its text, the SWC, runnable and
  ports it is allocated to, the Dem events it reports, and its parent (the feature requirement and, when the
  specification names one, the system requirement).
* **Derived**: software requirements the engineer adds with no single parent (timing, diagnostics, safety mechanisms,
  start-up ...), SWR_<code>_D<nn>, each with its rationale.

Each goes Draft -> Reviewed -> Approved. Every field of a requirement can be edited (KARNEX, 2026-12-08: "Generated
requirement can be edited by user"): text, type, ASIL, verification method and criterion, priority, SWC, runnable,
period, ports and Dem events, always with a reason. An edit sends it back to Draft, keeps its trace and is kept apart
from the generated values (items[id].over), so Generate never overwrites it; Reset goes back to the generated version.
Each save is a version (items[id].versions) that can be compared. When Generate later changes a field of an edited
requirement, the requirement is Suspect with a three-way compare (generated when edited / the edit / generated now)
until the engineer keeps the edit, takes the new version or merges them. A new baseline that changes the parent
requirement makes it Suspect (back to Draft) until it is generated again. "Ask System Engineering" sends a question on
the parent requirement (spec_analysis.ask). With sign-in on, the approver types the
password again and is not the reviewer; with sign-in off, the approver types a name. Kept in
<data>/<id>/sw_requirements.json; the specification exports as Word or PDF. Never calls the AI.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import settings

FILE = "sw_requirements.json"
MAX_TEXT = 2000
STATUSES = ("draft", "reviewed", "approved")
STATUS_LABEL = {"draft": "Draft", "reviewed": "Reviewed", "approved": "Approved"}
FIELDS = ("text", "type", "asil", "verification", "criterion", "priority", "swc", "runnable", "periodMs", "ports", "dem")
FIELD_LABEL = {"text": "Requirement", "type": "Type", "asil": "ASIL", "verification": "Verification", "criterion": "Verification criterion",
               "priority": "Priority", "swc": "SWC", "runnable": "Runnable", "periodMs": "Period (ms)", "ports": "Ports", "dem": "Dem events"}
TYPES = ("Functional", "Diagnostic", "Timing", "Interface", "Safety", "Non-functional")
ASILS = ("", "QM", "ASIL A", "ASIL B", "ASIL C", "ASIL D")
VERIFICATIONS = ("Test", "Analysis", "Review", "Inspection", "Demonstration")
PRIORITIES = ("", "High", "Medium", "Low")
MAX_VERSIONS = 50


class SwReqError(ValueError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _dir(project_id: str, base: Path | None = None) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", project_id or "") or project_id in (".", ".."):
        raise SwReqError("Unknown project.")
    return Path(base or settings.data_dir) / project_id


def load(project_id: str, base: Path | None = None) -> dict:
    p = _dir(project_id, base) / FILE
    try:
        st = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
    except (OSError, ValueError):
        st = {}
    st = st if isinstance(st, dict) else {}
    st.setdefault("items", {})          # {swr id: {text?, status, reviewedBy, ..., hash}}
    st.setdefault("derived", [])        # [{id, feature, text, rationale, swc, asil, by, at}]
    st.setdefault("history", [])        # [{at, by, id, what}]
    st.setdefault("summary", {})
    return st


def _save(project_id: str, st: dict, base: Path | None = None) -> None:
    d = _dir(project_id, base)
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / (FILE + ".tmp")
    tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
    tmp.replace(d / FILE)


def _hash(*parts: str) -> str:
    return hashlib.sha256("␟".join(parts).encode("utf-8")).hexdigest()[:16]


def _log(st: dict, by: str, swr: str, what: str) -> None:
    st["history"].append({"at": _now(), "by": by[:80], "id": swr, "what": what[:300]})
    del st["history"][:-500]


# ----------------------------------------------------------------------------- the view
def _gen_values(r: dict, swr: dict) -> dict:
    """The values Generate gives a software requirement (System specification analysis)."""
    return {"text": swr["text"], "type": r.get("type", "") or "Functional", "asil": swr.get("asil", ""), "verification": "Test",
            "criterion": "", "priority": "", "swc": swr["swc"], "runnable": swr["runnable"], "periodMs": swr.get("periodMs"),
            "ports": [dict(p) for p in swr.get("ports", [])], "dem": list(swr.get("dem", []))}


def _over(item: dict) -> dict:
    over = dict(item.get("over") or {})
    if item.get("text") and "text" not in over:      # before every field could be edited only the text was kept
        over["text"] = item["text"]
    return over


def _derived_values(d: dict) -> dict:
    return {"text": d["text"], "type": d.get("type", "") or "Functional", "asil": d.get("asil", ""),
            "verification": d.get("verification", "Test"), "criterion": d.get("criterion", ""), "priority": d.get("priority", ""),
            "swc": d.get("swc", ""), "runnable": d.get("runnable", ""), "periodMs": d.get("periodMs"),
            "ports": [dict(p) for p in d.get("ports", [])], "dem": list(d.get("dem", []))}


def _conflict(item: dict, gen: dict, over: dict) -> list[dict]:
    """The fields Generate changed since the requirement was edited: [{field, base, mine, new}]."""
    basis = item.get("base") or {}
    if not over or not basis:
        return []
    return [{"field": k, "label": FIELD_LABEL[k], "base": basis.get(k), "mine": over.get(k, basis.get(k)), "new": gen[k]}
            for k in FIELDS if k in basis and basis[k] != gen[k]]


def _rows(project_id: str, st: dict, base: Path | None) -> tuple[dict, list[dict]]:
    from app.services import spec_analysis as sa
    sv = sa.view(project_id, "swdesign", base)
    rows: list[dict] = []
    for f in sv["features"]:
        for r in f["requirements"]:
            swr = (r.get("links") or {}).get("swr")
            if not swr or not sa._sent(r.get("links")):     # noqa: SLF001 — a draft waits for its confirmation there
                continue
            item = st["items"].get(swr["id"], {})
            gen = _gen_values(r, swr)
            over = {k: v for k, v in _over(item).items() if k in FIELDS}
            vals = {**gen, **over}
            conflict = _conflict(item, gen, over)
            rows.append({
                "id": swr["id"], "source": "generated", "feature": f["name"], "featureCode": f["code"], "featureShort": f.get("short", ""),
                **vals, "generated": gen, "generatedText": gen["text"], "overridden": sorted(k for k in over if over[k] != gen[k]),
                "parentKey": r["key"], "parentId": r["id"], "sysRef": r.get("sysRef", ""), "parentStatus": r.get("status", ""),
                "parentQuestion": (r.get("question") or {}).get("id", "") if (r.get("question") or {}).get("status") == "open" else "",
                "rationale": "", "code": f"{vals['swc']}.c" if vals["swc"] else "", "conflict": conflict,
                "suspect": bool(r.get("suspect")) or bool(conflict),
            })
    codes = {f["code"]: f for f in sv["features"]}
    for d in st["derived"]:
        f = codes.get(d["feature"], {})
        vals = _derived_values(d)
        rows.append({
            "id": d["id"], "source": "derived", "feature": f.get("name", d["feature"]), "featureCode": d["feature"],
            "featureShort": f.get("short", ""), **vals, "generated": None, "generatedText": "", "overridden": [],
            "parentKey": "", "parentId": "", "sysRef": "", "parentStatus": "", "parentQuestion": "", "rationale": d.get("rationale", ""),
            "code": f"{vals['swc']}.c" if vals["swc"] else "", "conflict": [], "suspect": False,
            "missingFeature": not f, "by": d.get("by", ""), "at": d.get("at", ""),
        })
    for row in rows:
        item = st["items"].get(row["id"], {})
        row["edited"] = bool(row["overridden"])
        row["versions"] = item.get("versions", [])
        h = _hash(json.dumps({k: row[k] for k in FIELDS}, sort_keys=True), row["rationale"])
        status = item.get("status", "draft")
        changed = status != "draft" and item.get("hash") not in (None, h)
        if row["suspect"] or changed:
            status = "draft"
        orphan = row["source"] == "generated" and row["parentStatus"] != "accepted"
        row.update(status=status, statusLabel=STATUS_LABEL[status], hash=h, changed=changed, orphan=orphan,
                   reviewedBy=item.get("reviewedBy", "") if status != "draft" else "",
                   reviewedAt=item.get("reviewedAt", "") if status != "draft" else "",
                   approvedBy=item.get("approvedBy", "") if status == "approved" else "",
                   approvedAt=item.get("approvedAt", "") if status == "approved" else "",
                   approvedMethod=item.get("approvedMethod", "") if status == "approved" else "")
    rows.sort(key=lambda x: (x["featureCode"], x["source"] != "generated", x["id"]))
    return sv, rows


def _summary(rows: list[dict]) -> dict:
    return {"total": len(rows), "draft": sum(r["status"] == "draft" for r in rows),
            "reviewed": sum(r["status"] == "reviewed" for r in rows), "approved": sum(r["status"] == "approved" for r in rows),
            "suspect": sum(r["suspect"] for r in rows), "derived": sum(r["source"] == "derived" for r in rows),
            "orphan": sum(r["orphan"] for r in rows)}


def view(project_id: str, base: Path | None = None) -> dict:
    from app.services import spec_analysis as sa
    st = load(project_id, base)
    sv, rows = _rows(project_id, st, base)
    summary = _summary(rows)
    if st["summary"] != summary:
        st["summary"] = summary
        _save(project_id, st, base)
    feats = []
    for f in sv["features"]:
        mine = [r for r in rows if r["featureCode"] == f["code"]]
        accepted = sum(1 for r in f["requirements"] if r.get("status") == "accepted")
        feats.append({"code": f["code"], "short": f.get("short", ""), "name": f["name"], "asil": f.get("asil", ""),
                      "signals": [sa.sw_port(x) for x in f.get("signals", [])],
                      "accepted": accepted, "notGenerated": sum(1 for r in f["requirements"] if r.get("status") == "accepted"
                                                                 and not sa._sent(r.get("links"))),  # noqa: SLF001
                      "requirements": mine})
    known = {f["code"] for f in sv["features"]}
    lost = [r for r in rows if r["featureCode"] not in known]
    if lost:
        feats.append({"code": "", "short": "", "name": "No longer a feature of this baseline", "asil": "", "signals": [], "accepted": 0,
                      "notGenerated": 0, "requirements": lost})
    return {"baselineId": sv["baselineId"], "baselineLabel": sv["baselineLabel"], "features": feats, "summary": summary,
            "empty": "" if rows else (sv.get("empty") or "No software requirement yet: accept requirements for development in "
                                      "System specification analysis and press Generate, or add a derived requirement."),
            "history": st["history"][-50:][::-1],
            "options": {"types": list(TYPES), "asils": list(ASILS), "verifications": list(VERIFICATIONS), "priorities": list(PRIORITIES)}}


def summary(project_dir: Path) -> dict:
    """The last summary kept (for the progress of Software Design)."""
    try:
        raw = json.loads((project_dir / FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    s = raw.get("summary") if isinstance(raw, dict) else None
    return s if isinstance(s, dict) else {}


# ----------------------------------------------------------------------------- changes
def _clean(text: str) -> str:
    t = re.sub(r"\s+", " ", (text or "").strip())
    if not t:
        raise SwReqError("The requirement text is empty.")
    if len(t) > MAX_TEXT:
        raise SwReqError(f"The requirement text is longer than {MAX_TEXT} characters.")
    return t


def _row(project_id: str, st: dict, swr: str, base: Path | None) -> dict:
    _, rows = _rows(project_id, st, base)
    row = next((r for r in rows if r["id"] == swr), None)
    if row is None:
        raise SwReqError(f"Unknown software requirement: {swr}")
    return row


_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def _one_line(v, limit: int) -> str:
    return re.sub(r"\s+", " ", str(v or "").strip())[:limit]


def _check(changes: dict) -> dict:
    """The edited fields, checked and cleaned."""
    out: dict = {}
    for k, v in changes.items():
        if k not in FIELDS:
            raise SwReqError(f"Unknown field: {k}")
        if k == "text":
            out[k] = _clean(v)
        elif k == "type":
            if v not in TYPES:
                raise SwReqError(f"The type is one of {', '.join(TYPES)}.")
            out[k] = v
        elif k == "asil":
            if (v or "") not in ASILS:
                raise SwReqError("The ASIL is QM or ASIL A to D.")
            out[k] = v or ""
        elif k == "verification":
            if v not in VERIFICATIONS:
                raise SwReqError(f"The verification method is one of {', '.join(VERIFICATIONS)}.")
            out[k] = v
        elif k == "priority":
            if (v or "") not in PRIORITIES:
                raise SwReqError("The priority is High, Medium or Low.")
            out[k] = v or ""
        elif k == "criterion":
            out[k] = _one_line(v, 500)
        elif k == "swc":
            if not _IDENT.fullmatch(str(v or "")):
                raise SwReqError("The SWC name is not a C identifier.")
            out[k] = str(v)[:120]
        elif k == "runnable":
            if v and not _IDENT.fullmatch(str(v)):
                raise SwReqError("The runnable name is not a C identifier.")
            out[k] = str(v or "")[:120]
        elif k == "periodMs":
            if v in (None, ""):
                out[k] = None
            else:
                try:
                    n = int(v)
                except (TypeError, ValueError):
                    raise SwReqError("The period is a whole number of milliseconds.") from None
                if not 1 <= n <= 10000:
                    raise SwReqError("The period is 1 to 10000 ms.")
                out[k] = n
        elif k == "ports":
            if not isinstance(v, list) or len(v) > 50:
                raise SwReqError("The ports are a list of at most 50.")
            ports, seen = [], set()
            for p in v:
                p = p if isinstance(p, dict) else {}
                name = str(p.get("port", "")).strip()
                if not _IDENT.fullmatch(name):
                    raise SwReqError(f"The port name {name or '(empty)'} is not a C identifier.")
                if name in seen:
                    raise SwReqError(f"The port {name} is listed twice.")
                if p.get("direction") not in ("provide", "require"):
                    raise SwReqError(f"The port {name} provides or requires.")
                seen.add(name)
                ports.append({"port": name, "direction": p["direction"], "signal": _one_line(p.get("signal"), 120),
                              "route": _one_line(p.get("route"), 200)})
            out[k] = ports
        elif k == "dem":
            if not isinstance(v, list) or len(v) > 20:
                raise SwReqError("The Dem events are a list of at most 20.")
            dem = [_one_line(x, 120) for x in v if _one_line(x, 120)]
            out[k] = list(dict.fromkeys(dem))
    return out


def _version(item: dict, by: str, what: str, reason: str, values: dict) -> None:
    vs = item.setdefault("versions", [])
    vs.append({"n": (vs[-1]["n"] + 1) if vs else 1, "at": _now(), "by": by[:80], "what": what[:120], "reason": reason[:MAX_TEXT],
               "values": {k: values[k] for k in FIELDS}})
    del vs[:-MAX_VERSIONS]


def _reason(reason: str | None) -> str:
    why = _one_line(reason, MAX_TEXT)
    if not why:
        raise SwReqError("Give the reason for the change: it is kept in the requirement's history.")
    return why


def edit(project_id: str, swr: str, changes: dict | None = None, reason: str | None = None, rationale: str | None = None,
         by: str = "", base: Path | None = None) -> dict:
    """Edit any field of a software requirement (changes: {field: value}) with a reason; it goes back to Draft. A generated
    requirement keeps the edit apart from its generated values, so Generate never overwrites it."""
    st = load(project_id, base)
    row = _row(project_id, st, swr, base)
    new = _check(changes or {})
    why = _reason(reason)
    item = st["items"].setdefault(swr, {})
    old = {k: row[k] for k in FIELDS}
    vals = {**old, **new}
    if row["source"] == "derived":
        d = next(x for x in st["derived"] if x["id"] == swr)
        new_rat = _one_line(rationale, MAX_TEXT) if rationale is not None else d.get("rationale", "")
        if rationale is not None and not new_rat:
            raise SwReqError("A derived requirement needs a rationale.")
        if vals == old and new_rat == d.get("rationale", ""):
            raise SwReqError("Nothing changed.")
        if not item.get("versions"):
            _version(item, d.get("by", ""), "Added", d.get("rationale", ""), old)
        d.update({k: vals[k] for k in FIELDS}, rationale=new_rat)
    else:
        if vals == old:
            raise SwReqError("Nothing changed.")
        gen = row["generated"]
        if not item.get("versions"):
            _version(item, "", "Generated", "", gen)
        item.pop("text", None)
        over = {k: vals[k] for k in FIELDS if vals[k] != gen[k]}
        if over:
            item["over"], item["base"] = over, dict(gen)
        else:
            item.pop("over", None)
            item.pop("base", None)
    _version(item, by, "Edited", why, vals)
    item.update(status="draft", hash=None)
    _log(st, by, swr, f"Edited ({', '.join(FIELD_LABEL[k] for k in FIELDS if vals[k] != old[k]) or 'rationale'}): {why}")
    _save(project_id, st, base)
    return view(project_id, base)


def reset(project_id: str, swr: str, reason: str | None = None, by: str = "", base: Path | None = None) -> dict:
    """Throw the edits away: the generated version again, back to Draft."""
    st = load(project_id, base)
    row = _row(project_id, st, swr, base)
    if row["source"] != "generated":
        raise SwReqError(f"{swr} is derived: it has no generated version.")
    item = st["items"].setdefault(swr, {})
    if not _over(item):
        raise SwReqError(f"{swr} is not edited.")
    for k in ("over", "base", "text"):
        item.pop(k, None)
    _version(item, by, "Reset to the generated version", _one_line(reason, MAX_TEXT), row["generated"])
    item.update(status="draft", hash=None)
    _log(st, by, swr, "Reset to the generated version: back to Draft")
    _save(project_id, st, base)
    return view(project_id, base)


def resolve(project_id: str, swr: str, choice: str, values: dict | None = None, by: str = "", base: Path | None = None) -> dict:
    """Generate changed an edited requirement: keep the edit (mine), take the new generated version (new) or merge
    (values: the merged fields). It stays in Draft for review."""
    st = load(project_id, base)
    row = _row(project_id, st, swr, base)
    if not row["conflict"]:
        raise SwReqError(f"{swr} has nothing to compare: Generate has not changed it since it was edited.")
    item = st["items"][swr]
    gen = row["generated"]
    if choice == "new":
        vals = dict(gen)
        for k in ("over", "base", "text"):
            item.pop(k, None)
        what = "Took the new generated version"
    elif choice in ("mine", "merge"):
        mine = {k: row[k] for k in FIELDS}
        vals = {**mine, **_check(values or {})} if choice == "merge" else mine
        item.pop("text", None)
        over = {k: vals[k] for k in FIELDS if vals[k] != gen[k]}
        item["over"], item["base"] = over, dict(gen)
        if not over:
            item.pop("over")
            item.pop("base")
        what = "Kept the edit over the new generated version" if choice == "mine" else "Merged the edit and the new generated version"
    else:
        raise SwReqError("Keep the edit (mine), take the new version (new) or merge.")
    _version(item, by, what, "", vals)
    item.update(status="draft", hash=None)
    _log(st, by, swr, what)
    _save(project_id, st, base)
    return view(project_id, base)


def ask_system_engineering(project_id: str, swr: str, text: str, by: str = "", base: Path | None = None) -> dict:
    """Instead of editing: a question to System Engineering on the requirement the software requirement comes from."""
    from app.services import spec_analysis as sa
    st = load(project_id, base)
    row = _row(project_id, st, swr, base)
    if row["source"] != "generated":
        raise SwReqError(f"{swr} is derived: it has no system requirement to ask about.")
    try:
        sa.ask(project_id, "swdesign", row["parentKey"], text, by, base)
    except sa.SpecError as e:
        raise SwReqError(str(e)) from e
    _log(st, by, swr, f"Asked System Engineering about {row['parentId']}")
    _save(project_id, st, base)
    return view(project_id, base)


def add_derived(project_id: str, feature: str, text: str, rationale: str, swc: str = "", asil: str = "", typ: str = "",
                by: str = "", base: Path | None = None) -> dict:
    from app.services import spec_analysis as sa
    st = load(project_id, base)
    sv = sa.view(project_id, "swdesign", base)
    f = next((x for x in sv["features"] if x["code"] == feature), None)
    if f is None:
        raise SwReqError(f"Unknown feature: {feature}")
    t = _clean(text)
    why = re.sub(r"\s+", " ", (rationale or "").strip())
    if not why:
        raise SwReqError("A derived requirement needs a rationale: why the software needs it without a system requirement.")
    used = {d["id"] for d in st["derived"]}
    n = 1
    while f"SWR_{feature}_D{n:02d}" in used:
        n += 1
    swr = f"SWR_{feature}_D{n:02d}"
    gen = next((((r.get("links") or {}).get("swr") or {}).get("swc") for r in f["requirements"] if (r.get("links") or {}).get("swr")), "")
    from app.generate.kstack_autoconfig import c_ident
    name = (swc or gen or f"{c_ident(f['name'] or feature)}_SWC").strip()
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise SwReqError("The SWC name is not a C identifier.")
    st["derived"].append({"id": swr, "feature": feature, "text": t, "rationale": why[:MAX_TEXT], "swc": name,
                          "asil": (asil or f.get("asil", ""))[:20], "type": (typ or "Functional")[:40], "by": by[:80], "at": _now()})
    st["items"][swr] = {"status": "draft"}
    _log(st, by, swr, "Derived requirement added")
    _save(project_id, st, base)
    return view(project_id, base)


def delete_derived(project_id: str, swr: str, by: str = "", base: Path | None = None) -> dict:
    st = load(project_id, base)
    row = _row(project_id, st, swr, base)
    if row["source"] != "derived":
        raise SwReqError(f"{swr} comes from a system requirement: withdraw its acceptance in System specification analysis instead.")
    if row["status"] == "approved":
        raise SwReqError(f"{swr} is approved: reopen it before deleting it.")
    st["derived"] = [d for d in st["derived"] if d["id"] != swr]
    st["items"].pop(swr, None)
    _log(st, by, swr, "Derived requirement deleted")
    _save(project_id, st, base)
    return view(project_id, base)


def _pick(rows: list[dict], ids: list[str] | None, want: tuple[str, ...]) -> list[dict]:
    if ids:
        unknown = [i for i in ids if not any(r["id"] == i for r in rows)]
        if unknown:
            raise SwReqError(f"Unknown software requirement: {unknown[0]}")
        return [r for r in rows if r["id"] in ids and r["status"] in want]
    return [r for r in rows if r["status"] in want]


def review(project_id: str, ids: list[str] | None, by: str = "", by_id: str = "", base: Path | None = None) -> dict:
    st = load(project_id, base)
    _, rows = _rows(project_id, st, base)
    picked = _pick(rows, ids, ("draft",))
    bad = next((r for r in picked if r["orphan"] or r.get("missingFeature")), None)
    if bad:
        raise SwReqError(f"{bad['id']}: its parent requirement is no longer accepted for development (or its feature is gone).")
    if not picked:
        raise SwReqError("No draft software requirement to review.")
    at = _now()
    for r in picked:
        st["items"].setdefault(r["id"], {}).update(status="reviewed", hash=r["hash"], reviewedBy=by[:80],
                                                   reviewedById=(by_id or by).lower()[:80], reviewedAt=at)
        _log(st, by, r["id"], "Reviewed")
    _save(project_id, st, base)
    return view(project_id, base)


def approve(project_id: str, ids: list[str] | None, user: dict | None = None, password: str = "", name: str = "",
            base: Path | None = None) -> dict:
    """Approve reviewed software requirements (None: every reviewed one). With sign-in on the approver types the password
    again and is not the reviewer; with sign-in off the approver types a name."""
    from app.services import auth_service as auth
    st = load(project_id, base)
    _, rows = _rows(project_id, st, base)
    picked = _pick(rows, ids, ("reviewed",))
    if not picked:
        raise SwReqError("No reviewed software requirement to approve: a requirement is reviewed before it is approved.")
    if auth.enabled():
        if not user:
            raise PermissionError("Sign in to approve software requirements.")
        try:
            auth.verify(user["username"], password or "")
        except auth.AuthError as e:
            raise PermissionError(f"The software requirements were not approved: {e}") from e
        who, who_id, method = user.get("name") or user["username"], user["username"], "password"
        own = [r["id"] for r in picked if (st["items"].get(r["id"]) or {}).get("reviewedById", "").lower() == who_id.lower()]
        if own:
            raise PermissionError(f"{own[0]} was reviewed by you: another person approves it.")
    else:
        who = (name or "").strip()[:80]
        if not who:
            raise SwReqError("Type your name to approve (sign-in is off on this studio, so no password is asked).")
        who_id, method = who.lower(), "name typed (sign-in off)"
    at = _now()
    for r in picked:
        st["items"][r["id"]].update(status="approved", approvedBy=who, approvedById=who_id, approvedAt=at, approvedMethod=method)
        _log(st, who, r["id"], "Approved")
    _save(project_id, st, base)
    return view(project_id, base)


def reopen(project_id: str, ids: list[str], by: str = "", base: Path | None = None) -> dict:
    st = load(project_id, base)
    _, rows = _rows(project_id, st, base)
    picked = _pick(rows, ids, ("reviewed", "approved"))
    if not picked:
        raise SwReqError("Nothing to reopen: the requirement is a draft already.")
    for r in picked:
        st["items"].setdefault(r["id"], {}).update(status="draft", hash=None)
        _log(st, by, r["id"], "Reopened: back to Draft")
    _save(project_id, st, base)
    return view(project_id, base)


def approved(project_id: str, base: Path | None = None) -> list[dict]:
    """The approved software requirements (for the software architecture and K-Stack)."""
    return [r for f in view(project_id, base)["features"] for r in f["requirements"] if r["status"] == "approved"]


def for_kstack(project_id: str, base: Path | None = None) -> tuple[list[dict], int]:
    """(approved software requirements, how many there are) for K-Stack's application layer (kstack_swreq.apply);
    ([], 0) when they cannot be read, so K-Stack plans from the features."""
    try:
        v = view(project_id, base)
    except Exception:   # noqa: BLE001 - K-Stack must not stop on the software requirements
        return [], 0
    rows = [r for f in v["features"] for r in f["requirements"]]
    return [r for r in rows if r["status"] == "approved"], len(rows)


# ----------------------------------------------------------------------------- export
def export(project_id: str, fmt: str, base: Path | None = None) -> tuple[bytes, str, str]:
    from app.generate import report_doc
    from app.store.file_store import store
    v = view(project_id, base)
    try:
        pname = store.load(project_id).name
    except Exception:   # noqa: BLE001 - the name is only the title
        pname = project_id
    s = v["summary"]
    blocks: list[tuple] = [
        ("title", "Software Requirements Specification"),
        ("kv", [("Project", pname), ("System Engineering baseline", v["baselineLabel"] or "Live draft (no baseline)"),
                ("Requirements", f"{s['total']} ({s['derived']} derived)"),
                ("Status", f"{s['approved']} approved, {s['reviewed']} reviewed, {s['draft']} draft"),
                ("Exported", _now().replace("T", " ").replace("Z", " UTC"))]),
        ("p", "Each software requirement traces to the feature requirement it comes from and, where the specification names "
              "one, the system requirement; a derived requirement carries its rationale. Allocation: the SWC, runnable and "
              "ports that implement it."),
    ]
    for f in v["features"]:
        if not f["requirements"]:
            continue
        blocks.append(("h", f"{f['short'] + ' · ' if f['short'] else ''}{f['code']} {f['name']}".strip()))
        rows = []
        for r in f["requirements"]:
            parent = r["parentId"] + (f" (↑ {r['sysRef']})" if r["sysRef"] else "") if r["source"] == "generated" else f"Derived: {r['rationale']}"
            alloc = " · ".join(x for x in (r["swc"], r["runnable"]) if x)
            ports = ", ".join(p["port"] for p in r["ports"]) + ("; " + "; ".join(r["dem"]) if r["dem"] else "")
            state = (r["statusLabel"] + (f" · {r['approvedBy']}" if r["status"] == "approved" else "") + (" · edited" if r["edited"] else "")
                     + (" · suspect" if r["suspect"] else ""))
            rows.append([r["id"], r["text"], parent, r["asil"] or "-", alloc, ports or "-", state])
        blocks.append(("table", ["ID", "Requirement", "Parent", "ASIL", "Allocated to", "Ports", "Status"], rows))
    data, media = report_doc.render(blocks, fmt, f"{pname} · Software Requirements Specification · {v['baselineLabel'] or 'live draft'}")
    return data, media, f"Software_Requirements_{(v['baselineLabel'] or 'draft').replace(' ', '_')}.{fmt}"
