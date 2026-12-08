"""Software requirements (Software Design, ASPICE SWE.1) (KARNEX, 2026-12-08: "Let's implement the Software Requirement").

The software requirements of the baseline Software Design works on, one stage of their own after System specification
analysis:

* **Generated**: each requirement accepted for development and generated in System specification analysis gives one
  software requirement SWR_<code>_<nnn> (app/services/spec_analysis.py `_sw_design`): its text, the SWC, runnable and
  ports it is allocated to, the Dem events it reports, and its parent (the feature requirement and, when the
  specification names one, the system requirement).
* **Derived**: software requirements the engineer adds with no single parent (timing, diagnostics, safety mechanisms,
  start-up ...), SWR_<code>_D<nn>, each with its rationale.

Each goes Draft -> Reviewed -> Approved. Editing the text sends it back to Draft; a new baseline that changes the parent
requirement makes it Suspect (back to Draft) until it is generated again. With sign-in on, the approver types the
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
def _rows(project_id: str, st: dict, base: Path | None) -> tuple[dict, list[dict]]:
    from app.services import spec_analysis as sa
    sv = sa.view(project_id, "swdesign", base)
    rows: list[dict] = []
    for f in sv["features"]:
        for r in f["requirements"]:
            swr = (r.get("links") or {}).get("swr")
            if not swr:
                continue
            item = st["items"].get(swr["id"], {})
            text = item.get("text") or swr["text"]
            rows.append({
                "id": swr["id"], "source": "generated", "feature": f["name"], "featureCode": f["code"], "featureShort": f.get("short", ""),
                "text": text, "generatedText": swr["text"], "edited": bool(item.get("text")) and item.get("text") != swr["text"],
                "parentKey": r["key"], "parentId": r["id"], "sysRef": r.get("sysRef", ""), "parentStatus": r.get("status", ""),
                "rationale": "", "type": r.get("type", ""), "asil": swr.get("asil", ""),
                "swc": swr["swc"], "runnable": swr["runnable"], "periodMs": swr.get("periodMs"), "ports": swr.get("ports", []),
                "dem": swr.get("dem", []), "code": swr.get("code", ""), "suspect": bool(r.get("suspect")),
            })
    codes = {f["code"]: f for f in sv["features"]}
    for d in st["derived"]:
        f = codes.get(d["feature"], {})
        item = st["items"].get(d["id"], {})
        rows.append({
            "id": d["id"], "source": "derived", "feature": f.get("name", d["feature"]), "featureCode": d["feature"],
            "featureShort": f.get("short", ""), "text": d["text"], "generatedText": "", "edited": False,
            "parentKey": "", "parentId": "", "sysRef": "", "parentStatus": "", "rationale": d.get("rationale", ""),
            "type": d.get("type", ""), "asil": d.get("asil", ""), "swc": d.get("swc", ""), "runnable": "", "periodMs": None,
            "ports": [], "dem": [], "code": f"{d.get('swc', '')}.c" if d.get("swc") else "", "suspect": False,
            "missingFeature": not f, "by": d.get("by", ""), "at": d.get("at", ""),
        })
    for row in rows:
        item = st["items"].get(row["id"], {})
        h = _hash(row["text"], row["swc"], row["runnable"], row["rationale"])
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
                      "accepted": accepted, "notGenerated": sum(1 for r in f["requirements"] if r.get("status") == "accepted"
                                                                 and not (r.get("links") or {}).get("swr")),
                      "requirements": mine})
    known = {f["code"] for f in sv["features"]}
    lost = [r for r in rows if r["featureCode"] not in known]
    if lost:
        feats.append({"code": "", "short": "", "name": "No longer a feature of this baseline", "asil": "", "accepted": 0,
                      "notGenerated": 0, "requirements": lost})
    return {"baselineId": sv["baselineId"], "baselineLabel": sv["baselineLabel"], "features": feats, "summary": summary,
            "empty": "" if rows else (sv.get("empty") or "No software requirement yet: accept requirements for development in "
                                      "System specification analysis and press Generate, or add a derived requirement."),
            "history": st["history"][-50:][::-1]}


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


def edit(project_id: str, swr: str, text: str, rationale: str | None = None, by: str = "", base: Path | None = None) -> dict:
    st = load(project_id, base)
    row = _row(project_id, st, swr, base)
    t = _clean(text)
    item = st["items"].setdefault(swr, {})
    if row["source"] == "derived":
        d = next(x for x in st["derived"] if x["id"] == swr)
        d["text"] = t
        if rationale is not None:
            d["rationale"] = re.sub(r"\s+", " ", rationale.strip())[:MAX_TEXT]
    elif t == row["generatedText"]:
        item.pop("text", None)
    else:
        item["text"] = t
    item.update(status="draft", hash=None)
    _log(st, by, swr, "Text edited: back to Draft")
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
    name = (swc or gen or f"SWC_{feature[0]}{feature[1:].lower()}").strip()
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
            state = r["statusLabel"] + (f" · {r['approvedBy']}" if r["status"] == "approved" else "") + (" · suspect" if r["suspect"] else "")
            rows.append([r["id"], r["text"], parent, r["asil"] or "-", alloc, ports or "-", state])
        blocks.append(("table", ["ID", "Requirement", "Parent", "ASIL", "Allocated to", "Ports", "Status"], rows))
    data, media = report_doc.render(blocks, fmt, f"{pname} · Software Requirements Specification · {v['baselineLabel'] or 'live draft'}")
    return data, media, f"Software_Requirements_{(v['baselineLabel'] or 'draft').replace(' ', '_')}.{fmt}"
