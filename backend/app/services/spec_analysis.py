"""System specification analysis (KARNEX, 2026-12-08, from the approved mock-up
https://claude.ai/artifact/FD3hMb4wf8q9Wn7UUQ1MDa): one screen in Software Design and in Validation & Verification.

Per feature of the System Engineering baseline the stage works on (the live draft when the stage has none): its
signals (bus, message, cycle, pin) for the block diagram, and its requirements with the IDs the feature specification
gives them (``feature_spec.requirement_rows``; a feature without numbered requirements gets one per state transition,
marked as derived). The engineer reviews each requirement (accepted, question, not testable / not for software); a
question goes to System Engineering, which answers it either "no change" (the question closes in this baseline and the
requirement can be accepted) or "requirement changes" (it comes with the next baseline, where the requirement shows as
changed and is reviewed again). Accepted requirements get test cases (V&V: the existing test specification's tests that
verify it, else one written from the requirement) or a software requirement allocated to a SWC, runnable and ports
(Software Design). Every link is kept with a hash of the requirement's text: when the text changes in a later baseline
the review resets and the links are suspect.

Kept in ``<data>/<project>/spec_analysis.json``: {stages: {swdesign|vv: {reviews, links}}, questions, summary}.
Read-only over the baseline; never calls the AI.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings

STAGES = ("swdesign", "vv")
STAGE_LABEL = {"swdesign": "Software Design", "vv": "Validation & Verification"}
REVIEW = ("accepted", "question", "na", "answered", "")
FILE = "spec_analysis.json"
MAX_QUESTION = 2000


class SpecError(ValueError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _hash(*parts: str) -> str:
    return hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()[:16]


def _dir(project_id: str, base: Path | None = None) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", project_id or "") or project_id in (".", ".."):
        raise SpecError("Unknown project.")
    return Path(base or settings.data_dir) / project_id


def _read(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None
    except (OSError, ValueError):
        return None


# ----------------------------------------------------------------------------- what the stage reads

def _stage_inputs(project_id: str, stage: str, base: Path | None = None) -> dict:
    """The features, finalized hardware and documents of the baseline the stage works on, else of the live draft."""
    from app.services import app_blocks
    from app.services.baseline_service import BaselineService

    bs = BaselineService(base) if base else BaselineService()
    got = bs.stage_selection(project_id, stage)
    if got:
        sel, _, bid = got
        hw = sel.hardware if sel else None
        frozen = bs.applications_for(project_id, bid, hw)
        apps = frozen.applications if frozen is not None else []
        return {"baselineId": bid, "baselineLabel": bs.label(project_id, bid), "apps": apps, "hw": hw,
                "files": _frozen_documents(bs, project_id, bid)}
    from app.services.ecu_select_service import EcuSelectService
    try:
        sel = EcuSelectService().get(project_id) if not base else None
    except Exception:  # noqa: BLE001
        sel = None
    hw = sel.hardware if sel else None
    apps = app_blocks.view(project_id, hw, base=base, ecu_name=sel.ecuName if sel else "").applications
    return {"baselineId": "", "baselineLabel": "", "apps": apps, "hw": hw,
            "files": app_blocks._documents(project_id, base)}  # noqa: SLF001


def _frozen_documents(bs, project_id: str, bid: str) -> list[tuple[str, bytes]]:
    """(name, bytes) of the requirement documents the baseline kept (newest version of each name)."""
    best: dict[str, dict] = {}
    try:
        rows = bs.frozen_files(project_id, bid)
    except Exception:  # noqa: BLE001
        return []
    for r in rows:
        if r.get("kind") == "document" and r.get("available") and (r.get("version") or 1) >= (best.get(r["name"], {}).get("version") or 0):
            best[r["name"]] = r
    out = []
    for name, r in best.items():
        try:
            p, _ = bs.frozen_path(project_id, bid, r["sha256"])
            if p.stat().st_size <= 40_000_000:
                out.append((name, p.read_bytes()))
        except Exception:  # noqa: BLE001
            continue
    return out


# ----------------------------------------------------------------------------- requirements of a feature

_CAL = re.compile(r"\b[A-Z][A-Z0-9]{1,6}_[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9_]*\b")       # PWR_tStartBtnMin
_SIGNAL_LIKE = re.compile(r"\b[A-Z][A-Za-z0-9]{1,6}_[A-Z][A-Za-z0-9_]{2,}\b")          # BMS_ContactorSts
_VAGUE = re.compile(r"\b(as soon as possible|asap|quickly|fast|appropriate(?:ly)?|sufficient(?:ly)?|reasonable|"
                    r"user[- ]friendly|etc\.?|TBD|TBC|and/or)\b", re.I)


def _type_of(text: str, given: str) -> str:
    g = given.strip().lower()
    for key, label in (("safety", "Safety"), ("diag", "Diagnostic"), ("network", "Network"), ("comm", "Network"),
                       ("hardware", "Hardware"), ("hw", "Hardware"), ("function", "Functional"), ("perform", "Functional")):
        if key in g:
            return label
    t = text.lower()
    if re.search(r"\bdtc\b|diagnos|fault memory|uds\b", t):
        return "Diagnostic"
    if re.search(r"safe state|\be2e\b|\bcrc\b|alive counter|plausib", t):
        return "Safety"
    if re.search(r"\bcycl|\btimeout\b|\bmessage\b|\bframe\b|shall (send|transmit)|\bperiod", t):
        return "Network"
    if re.search(r"debounce|\bpin\b|voltage|current|short circuit|open load|wake-capable|active (high|low)", t):
        return "Hardware"
    return "Functional"


def _signals_in(text: str, names: list[str]) -> list[str]:
    return [n for n in names if re.search(rf"(?<![A-Za-z0-9_]){re.escape(n)}(?![A-Za-z0-9_])", text)]


def _notes(text: str, own: set[str], every: set[str], doc_text: str, doc: str) -> list[str]:
    """What a reviewer would ask about the requirement as written (rules, not AI)."""
    notes = []
    for p in dict.fromkeys(_CAL.findall(text)):
        if p in every:
            continue
        stated = re.search(rf"{re.escape(p)}\s*(?:\|\s*)?(?:=|:|is|of)?\s*(?:\|\s*)?-?\d", doc_text or "")
        if not stated:
            notes.append(f"{p} has no value in {doc or 'the document'}: a test or an implementation needs one.")
    for n in dict.fromkeys(_SIGNAL_LIKE.findall(text)):
        if n not in every and not _CAL.fullmatch(n) and n not in own:
            notes.append(f"Names {n}, which is not an input or output of any feature.")
    for w in dict.fromkeys(m.group(0) for m in _VAGUE.finditer(text)):
        notes.append(f'Says "{w}": not measurable as written.')
    if not re.search(r"\b(shall|must|will)\b", text, re.I):
        notes.append('Has no "shall": it reads as information, not a requirement.')
    return notes[:5]


def _derived(feature, short: str) -> list[dict]:
    """A feature without numbered requirements: one requirement per state transition it defines."""
    out = []
    for i, t in enumerate(feature.transitions, 1):
        tid = (t.get("id") or f"T{i:02d}").strip()
        cond, act = (t.get("condition") or "").strip(), (t.get("action") or "").strip()
        text = f"In {t.get('source', '')}, when {cond or 'the condition holds'}, the ECU shall " \
               f"{(act.rstrip('.') + ' and ') if act else ''}enter {t.get('target', '')}."
        out.append({"id": f"{short}-{tid}", "text": text, "asil": "", "type": "Functional", "verification": "",
                    "where": f"State transition {tid}", "derived": True})
    return out


def _sig_view(s) -> dict:
    return {"name": s.name, "via": s.via, "out": s.out, "bus": s.bus, "msg": s.msg, "msgId": s.msg_id, "node": s.node,
            "cycle": s.cycle, "timeout": s.timeout, "init": s.init, "pin": s.pin, "pinName": s.pin_name, "unit": s.unit,
            "kind": s.kind, "desc": s.desc[:240], "enum": {str(k): v for k, v in s.enum.items()},
            "lo": s.lo, "hi": s.hi, "debounce": s.debounce}


def _features(inp: dict) -> list[dict]:
    from app.generate import test_spec
    from app.services import feature_spec
    from app.services.requirement_scan import expand_archives

    hw = inp["hw"]
    apps = [a.model_dump() for a in inp["apps"]]
    signals = [s.model_dump() for s in (hw.signals if hw else [])]
    pins = [p.model_dump() for p in (hw.pins if hw else [])]
    feats = test_spec.features_from(apps, signals, pins)
    try:
        files, _ = expand_archives(list(inp["files"]))
    except Exception:  # noqa: BLE001
        files = list(inp["files"])
    by_name: dict[str, bytes] = {}
    for n, b in files:
        by_name.setdefault(n, b)
        by_name.setdefault(Path(n.split(" › ")[-1]).name, b)
    every = {n for f in feats for n in f.sigs}
    out = []
    for a, f in zip(apps, feats):
        doc = f.document or ""
        short = (re.search(r"(FS_\d+)", doc) or [None, f.code])[1]
        data = by_name.get(doc) or by_name.get(Path(doc.split(" › ")[-1]).name)
        rows, doc_text = feature_spec.requirement_rows(Path(doc.split(" › ")[-1]).name or "x.docx", data) if data else ([], "")
        derived = not rows
        if derived:
            rows = _derived(f, short)
        names = sorted(f.sigs, key=len, reverse=True)
        reqs = []
        for r in rows:
            sigs = _signals_in(r["text"], names)
            reqs.append({**r, "key": f"{f.code}:{r['id']}", "derived": bool(r.get("derived")),
                         "type": _type_of(r["text"], r.get("type", "")), "asil": r.get("asil") or "",
                         "signals": sorted(sigs, key=lambda n: (f.sigs[n].out, n)),
                         "notes": _notes(r["text"], set(f.sigs), every, doc_text, doc) if not r.get("derived") else [],
                         "hash": _hash(r["id"], r["text"])})
        out.append({"code": f.code, "short": short, "name": f.name, "document": doc, "asil": f.asil,
                    "purpose": a.get("purpose", ""), "derived": derived,
                    "states": [s.get("name", "") for s in f.states if s.get("name")],
                    "transitions": f.transitions,
                    "signals": [_sig_view(f.sigs[n]) for n in f.inputs + f.outputs],
                    "requirements": reqs, "_feature": f})
    return out


# ----------------------------------------------------------------------------- store

def _load(project_id: str, base: Path | None = None) -> dict:
    raw = _read(_dir(project_id, base) / FILE)
    st = raw if isinstance(raw, dict) else {}
    st.setdefault("stages", {})
    for s in STAGES:
        st["stages"].setdefault(s, {})
        st["stages"][s].setdefault("reviews", {})
        st["stages"][s].setdefault("links", {})
    st.setdefault("questions", [])
    st.setdefault("summary", {})
    return st


def _save(project_id: str, st: dict, base: Path | None = None) -> None:
    d = _dir(project_id, base)
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / (FILE + ".tmp")
    tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
    tmp.replace(d / FILE)


def _stage(stage: str) -> str:
    if stage not in STAGES:
        raise SpecError("The stage is swdesign or vv.")
    return stage


# ----------------------------------------------------------------------------- the view

def _state_of(req: dict, rev: dict | None, link: dict | None, question: dict | None) -> dict:
    """A requirement's review and link state against its text now."""
    rev = rev or {}
    status = rev.get("status", "")
    changed = bool(status) and rev.get("hash") not in (None, req["hash"])
    if changed:
        status = ""                    # the text changed since the review: review it again
    suspect = bool(link) and link.get("hash") != req["hash"]
    return {"status": status, "by": rev.get("by", ""), "at": rev.get("at", ""), "changed": changed,
            "suspect": suspect, "question": question}


def view(project_id: str, stage: str, base: Path | None = None) -> dict:
    stage = _stage(stage)
    inp = _stage_inputs(project_id, stage, base)
    feats = _features(inp)
    st = _load(project_id, base)
    sst = st["stages"][stage]
    qs = st["questions"]
    out_feats = []
    for f in feats:
        f.pop("_feature", None)
        for r in f["requirements"]:
            q = next((x for x in reversed(qs) if x["key"] == r["key"] and x["stage"] == stage and x["status"] != "withdrawn"), None)
            r.update(_state_of(r, sst["reviews"].get(r["key"]), sst["links"].get(r["key"]), q))
            r["links"] = sst["links"].get(r["key"])
        out_feats.append(f)
    summary = _summary(out_feats, qs, stage)
    if st["summary"].get(stage) != summary:
        st["summary"][stage] = summary
        _save(project_id, st, base)
    return {"stage": stage, "stageLabel": STAGE_LABEL[stage], "baselineId": inp["baselineId"],
            "baselineLabel": inp["baselineLabel"], "features": out_feats, "summary": summary,
            "questions": [q for q in qs if q["stage"] == stage]}


def _summary(feats: list[dict], qs: list[dict], stage: str) -> dict:
    reqs = [r for f in feats for r in f["requirements"]]
    reviewed = sum(1 for r in reqs if r["status"] in ("accepted", "na"))
    done = sum(1 for r in reqs if r["status"] == "na" or (r["status"] == "accepted" and r.get("links") and not r["suspect"]))
    open_q = sum(1 for q in qs if q["stage"] == stage and q["status"] == "open")
    return {"total": len(reqs), "reviewed": reviewed, "done": done, "questions": open_q,
            "linked": sum(1 for r in reqs if r.get("links") and not r["suspect"])}


# ----------------------------------------------------------------------------- review and questions

def review(project_id: str, stage: str, keys: list[str], status: str, by: str = "", base: Path | None = None) -> dict:
    stage = _stage(stage)
    if status not in ("accepted", "na", ""):
        raise SpecError("A review is accepted, na (not testable / not for software) or empty; a question is asked with its text.")
    current = {r["key"]: r for f in view(project_id, stage, base)["features"] for r in f["requirements"]}
    st = _load(project_id, base)
    for k in keys:
        r = current.get(k)
        if not r:
            raise SpecError(f"Unknown requirement: {k}")
        if r["status"] == "question" and status == "accepted":
            raise SpecError(f"{r['id']} has an open question: System Engineering answers it first (or withdraw it).")
        if status:
            st["stages"][stage]["reviews"][k] = {"status": status, "hash": r["hash"], "by": by[:80], "at": _now()}
        else:
            st["stages"][stage]["reviews"].pop(k, None)
    _save(project_id, st, base)
    return view(project_id, stage, base)


def ask(project_id: str, stage: str, key: str, text: str, by: str = "", base: Path | None = None) -> dict:
    stage = _stage(stage)
    text = (text or "").strip()
    if not text:
        raise SpecError("Write the question for System Engineering.")
    v = view(project_id, stage, base)
    r = next((r for f in v["features"] for r in f["requirements"] if r["key"] == key), None)
    feat = next((f for f in v["features"] if any(x["key"] == key for x in f["requirements"])), None)
    if not r:
        raise SpecError(f"Unknown requirement: {key}")
    st = _load(project_id, base)
    if any(q["key"] == key and q["stage"] == stage and q["status"] == "open" for q in st["questions"]):
        raise SpecError(f"{r['id']} already has an open question.")
    nums = [int(q["id"][2:]) for q in st["questions"] if re.fullmatch(r"Q-\d+", q.get("id", ""))]
    q = {"id": f"Q-{(max(nums) + 1) if nums else 1:03d}", "stage": stage, "key": key, "reqId": r["id"],
         "feature": feat["name"], "featureCode": feat["code"], "document": feat["document"], "where": r.get("where", ""),
         "requirement": r["text"], "hash": r["hash"], "baselineId": v["baselineId"], "baselineLabel": v["baselineLabel"],
         "text": text[:MAX_QUESTION], "by": by[:80], "at": _now(), "status": "open",
         "answer": "", "outcome": "", "answeredBy": "", "answeredAt": ""}
    st["questions"].append(q)
    st["stages"][stage]["reviews"][key] = {"status": "question", "hash": r["hash"], "by": by[:80], "at": q["at"]}
    _save(project_id, st, base)
    return view(project_id, stage, base)


def withdraw(project_id: str, qid: str, by: str = "", base: Path | None = None) -> dict:
    st = _load(project_id, base)
    q = next((x for x in st["questions"] if x["id"] == qid), None)
    if not q:
        raise SpecError("Unknown question.")
    if q["status"] != "open":
        raise SpecError(f"{qid} is not open.")
    q.update(status="withdrawn", answeredBy=by[:80], answeredAt=_now())
    rev = st["stages"][q["stage"]]["reviews"].get(q["key"])
    if rev and rev.get("status") == "question":
        st["stages"][q["stage"]]["reviews"].pop(q["key"], None)
    _save(project_id, st, base)
    return view(project_id, q["stage"], base)


def answer(project_id: str, qid: str, text: str, outcome: str, by: str = "", base: Path | None = None) -> dict:
    """System Engineering answers. no_change: the question closes in this baseline and the requirement waits for its
    review again ("answered"). changed: the requirement changes in the live draft and comes with the next baseline,
    where its new text resets the review."""
    if outcome not in ("no_change", "changed"):
        raise SpecError("The outcome is no_change or changed.")
    text = (text or "").strip()
    if not text:
        raise SpecError("Write the answer.")
    st = _load(project_id, base)
    q = next((x for x in st["questions"] if x["id"] == qid), None)
    if not q:
        raise SpecError("Unknown question.")
    if q["status"] != "open":
        raise SpecError(f"{qid} is not open.")
    q.update(status="answered", answer=text[:MAX_QUESTION], outcome=outcome, answeredBy=by[:80], answeredAt=_now())
    rev = st["stages"][q["stage"]]["reviews"].get(q["key"])
    if rev and rev.get("status") == "question" and outcome == "no_change":
        rev.update(status="answered", at=q["answeredAt"])
    _save(project_id, st, base)
    return questions(project_id, base)


def questions(project_id: str, base: Path | None = None) -> dict:
    qs = _load(project_id, base)["questions"]
    return {"questions": qs, "open": sum(1 for q in qs if q["status"] == "open")}


def open_questions(project_dir: Path) -> int:
    """For the System Engineering baseline gate."""
    raw = _read(Path(project_dir) / FILE)
    qs = raw.get("questions") if isinstance(raw, dict) else None
    return sum(1 for q in qs or [] if isinstance(q, dict) and q.get("status") == "open")


# ----------------------------------------------------------------------------- generate

def _match_tests(req: dict, tests: list[dict]) -> list[dict]:
    """The existing test specification's tests that verify the requirement: its transition (by id or both states
    named), else tests of its kind that drive or check one of its outputs (or, with none, one of its signals)."""
    text = req["text"]
    words = set(re.findall(r"[A-Za-z0-9_]+", text))
    strong = []
    for t in tests:
        m = re.search(r"State transition (\S+) \((.+?) → (.+?)\)", t["req"][0] if t.get("req") else "")
        if not m:
            continue
        tid, src, tgt = m.groups()
        if tid and (tid in words or req["id"].endswith(f"-{tid}")):
            strong.append(t)
        elif src in words and tgt in words and src != tgt:
            strong.append(t)
    if strong:
        return strong[:6]
    kind = {"Functional": {"Functional"}, "Safety": {"Functional"}, "Network": {"Network"},
            "Hardware": {"Hardware"}, "Diagnostic": {"Hardware"}}.get(req["type"], {"Functional"})
    sigs = set(req["signals"])
    if not sigs:
        return []

    def used(t: dict) -> set[str]:
        return {p.get("s") for p in t["pre"] + t["steps"] + t["exp"] if p.get("s")}

    outs = {p.get("s") for t in tests for p in t["exp"] if p.get("s")} & sigs
    want = outs or sigs
    return [t for t in tests if t["type"] in kind and used(t) & want][:6]


def _test_view(spec_feature: dict, t: dict) -> dict:
    from app.generate.test_spec import _step_text  # noqa: PLC2701
    return {"id": t["id"], "title": t["title"], "type": t["type"], "manual": t["manual"],
            "pre": [_step_text(spec_feature, p) for p in t["pre"]], "steps": [_step_text(spec_feature, p) for p in t["steps"]],
            "expected": [_step_text(spec_feature, p) for p in t["exp"]], "pass": t["pass"], "fromSpec": True}


def _written_test(f: dict, r: dict, n: int) -> dict:
    """No test of the specification verifies it: one test written from the requirement's own words, for a tester."""
    m = re.split(r"\b(?:shall|must)\b", r["text"], maxsplit=1)
    cond, result = (m[0].strip(" ,"), m[1].strip(" .")) if len(m) == 2 else ("", r["text"].strip(" ."))
    cond = re.sub(r"^(the\s+\w+|it)$", "", cond, flags=re.I)
    return {"id": f"TS_{f['code']}_R{n:03d}", "title": f"{r['id']} as written", "type": "Functional" if r["type"] == "Safety" else r["type"],
            "manual": True, "pre": [f"{f['name']} active; every input at its init value"],
            "steps": [f"Tester: bring about {cond}" if cond else "Tester: bring about the situation the requirement describes"],
            "expected": [f"The ECU {result}"], "pass": [f"The ECU {result}"], "fromSpec": False}


def _sw_design(f: dict, r: dict, n: int) -> dict:
    sig = {s["name"]: s for s in f["signals"]}
    swc = f"SWC_{f['code'][0]}{f['code'][1:].lower()}"
    outs = [sig[x] for x in r["signals"] if sig[x]["out"]]
    cycles = [s["cycle"] for s in outs if s.get("cycle")]
    period = 100 if r["type"] == "Diagnostic" else (min(cycles) if cycles else 10)
    runnable = f"Run_{f['code'][0]}{f['code'][1:].lower()}{'Diag' if r['type'] == 'Diagnostic' else ''}_{period}ms"

    def route(s: dict) -> str:
        if s["via"] in ("can", "lin", "net"):
            where = " ".join(x for x in (s.get("msgId", ""), s.get("msg", "")) if x) or s["name"]
            return f"Com {'Tx' if s['out'] else 'Rx'} · {where}" + (f" ({s['bus']})" if s.get("bus") else "")
        if s["via"] == "hw":
            return f"IoHwAb {'output' if s['out'] else 'input'}" + (f" · pin {s['pin']}" if s.get("pin") else "")
        return "to another SWC (RTE)" if s["out"] else "from another SWC (RTE)"

    ports = [{"port": ("P_" if sig[x]["out"] else "R_") + x, "direction": "provide" if sig[x]["out"] else "require",
              "signal": x, "route": route(sig[x])} for x in r["signals"]]
    dtcs = sorted(set(re.findall(r"\b[PCBU][0-9A-F]{4}(?:[0-9A-F]{2})?\b", r["text"])))
    return {"id": f"SWR_{f['code']}_{n:03d}", "text": r["text"], "swc": swc, "runnable": runnable, "periodMs": period,
            "ports": ports, "dem": [f"Dem event for DTC {d}" for d in dtcs], "asil": r.get("asil") or f.get("asil", ""),
            "code": f"{swc}.c"}


def generate(project_id: str, stage: str, keys: list[str], by: str = "", base: Path | None = None) -> dict:
    from app.generate import test_spec

    stage = _stage(stage)
    inp = _stage_inputs(project_id, stage, base)
    feats = _features(inp)
    st = _load(project_id, base)
    sst = st["stages"][stage]
    spec = None
    if stage == "vv":
        hw = inp["hw"]
        spec = test_spec.specification([a.model_dump() for a in inp["apps"]], [s.model_dump() for s in (hw.signals if hw else [])],
                                       [p.model_dump() for p in (hw.pins if hw else [])])
    found = set()
    for f in feats:
        sf = next((x for x in (spec or {}).get("features", []) if x["code"] == f["code"]), None)
        for n, r in enumerate(f["requirements"], 1):
            if r["key"] not in keys:
                continue
            found.add(r["key"])
            rev = sst["reviews"].get(r["key"]) or {}
            if rev.get("status") != "accepted" or rev.get("hash") != r["hash"]:
                raise SpecError(f"Accept {r['id']} first: only accepted requirements get {'test cases' if stage == 'vv' else 'a software design'}.")
            if stage == "vv":
                tests = [_test_view(sf, t) for t in _match_tests(r, sf["tests"] if sf else [])] or [_written_test(f, r, n)]
                sst["links"][r["key"]] = {"tests": tests, "hash": r["hash"], "by": by[:80], "at": _now(),
                                          "baselineId": inp["baselineId"]}
            else:
                sst["links"][r["key"]] = {"swr": _sw_design(f, r, n), "hash": r["hash"], "by": by[:80], "at": _now(),
                                          "baselineId": inp["baselineId"]}
    missing = [k for k in keys if k not in found]
    if missing:
        raise SpecError(f"Unknown requirement: {missing[0]}")
    _save(project_id, st, base)
    return view(project_id, stage, base)
