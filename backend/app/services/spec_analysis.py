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
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings

STAGES = ("swdesign", "vv", "hwdesign")
STAGE_LABEL = {"swdesign": "Software Design", "vv": "Validation & Verification", "hwdesign": "Hardware Design"}
REVIEW = ("accepted", "question", "na", "answered", "deferred", "")
FILE = "spec_analysis.json"
MAX_QUESTION = 2000


class SpecError(ValueError):
    pass


# each review reads spec_analysis.json, changes it and writes it back: two clicks on two requirements at the same time
# must not lose one (KARNEX, 2026-12-09: each requirement's buttons work on their own)
_LOCK = threading.RLock()


def _locked(fn):
    import functools

    @functools.wraps(fn)
    def run(*a, **k):
        with _LOCK:
            return fn(*a, **k)
    return run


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
    bid = bs.stage_baseline(project_id, stage)
    if bid:
        return _inputs_for(project_id, bid, base)
    from app.services.ecu_select_service import EcuSelectService
    try:
        sel = EcuSelectService().get(project_id) if not base else None
    except Exception:  # noqa: BLE001
        sel = None
    hw = sel.hardware if sel else None
    apps = app_blocks.view(project_id, hw, base=base, ecu_name=sel.ecuName if sel else "").applications
    return {"baselineId": "", "baselineLabel": "", "apps": apps, "hw": hw,
            "files": app_blocks._documents(project_id, base), "sel": sel}  # noqa: SLF001


def _inputs_for(project_id: str, bid: str, base: Path | None = None) -> dict:
    """The features, finalized hardware and documents frozen in one baseline."""
    from app.services.baseline_service import BaselineService
    bs = BaselineService(base) if base else BaselineService()
    sel, _ = bs.selection_for(project_id, bid)
    hw = sel.hardware if sel else None
    frozen = bs.applications_for(project_id, bid, hw)
    apps = frozen.applications if frozen is not None else []
    return {"baselineId": bid, "baselineLabel": bs.label(project_id, bid), "apps": apps, "hw": hw,
            "files": _frozen_documents(bs, project_id, bid), "sel": sel}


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


# ----------------------------------------------------------------------------- a baseline's requirements, read once

# Reading a baseline's requirements opens every requirement document it froze (Word, PDF, archives) and took several
# seconds on each visit (KARNEX, 2026-12-09: "Reading the requirements" every time System specification analysis or
# Software requirements is opened). A baseline does not change, so what was read is kept: in memory and in a file per
# baseline and stage, keyed by what the baseline froze and by the code that reads it. The live draft is read each time.
_CACHE_DIR = "spec_analysis_cache"
_CACHE_V = 1
_MEM: dict[str, str] = {}
_MEM_MAX = 12


def _code_sig() -> str:
    from app.generate import test_spec
    from app.services import app_blocks, feature_spec, requirement_scan
    parts = [str(_CACHE_V)]
    for m in (__file__, feature_spec.__file__, test_spec.__file__, requirement_scan.__file__, app_blocks.__file__):
        try:
            st = Path(m).stat()
            parts.append(f"{Path(m).name}:{st.st_size}:{st.st_mtime_ns}")
        except OSError:
            parts.append(str(m))
    return "|".join(parts)


def _baseline_key(project_id: str, bid: str, stage: str, base: Path | None) -> str:
    """What the stage's requirements of the baseline depend on: its frozen features, hardware and documents (by their
    sha256, the store is content-addressed) and the code that reads them."""
    from app.services.baseline_service import BaselineService
    bs = BaselineService(base) if base else BaselineService()
    snap = bs.snapshot_dir(project_id, bid)
    parts = [str(snap), project_id, bid, stage, _code_sig()]
    for n in ("applications.json", "ecu_selection.json", "documents.json", "wizard_draft.json"):
        try:
            st = (snap / n).stat()
            parts.append(f"{n}:{st.st_size}:{st.st_mtime_ns}")
        except OSError:
            parts.append(f"{n}:-")
    try:
        parts += sorted(f"{r.get('name')}:{r.get('version')}:{r.get('sha256')}:{r.get('available')}"
                        for r in bs.frozen_files(project_id, bid) if r.get("kind") == "document")
    except Exception:  # noqa: BLE001
        parts.append("frozen:-")
    return _hash(*parts)


def _cache_file(project_id: str, bid: str, stage: str, base: Path | None) -> Path:
    return _dir(project_id, base) / _CACHE_DIR / f"{stage}-{re.sub(r'[^A-Za-z0-9_.-]', '_', bid)}.json"


def _read_stage(project_id: str, stage: str, base: Path | None = None) -> tuple[dict, list[dict]]:
    """(the stage's inputs, its features) for the view: a baseline's are read once and kept; the inputs then hold only
    baselineId, baselineLabel and the documents' names."""
    from app.services.baseline_service import BaselineService
    bs = BaselineService(base) if base else BaselineService()
    bid = bs.stage_baseline(project_id, stage)
    if not bid:
        inp = _stage_inputs(project_id, stage, base)
        return inp, _stage_features(inp, stage)
    try:
        key = _baseline_key(project_id, bid, stage, base)
    except Exception:  # noqa: BLE001
        key = ""
    path = _cache_file(project_id, bid, stage, base)
    raw = _MEM.get(key) if key else None
    if raw is None and key:
        try:
            raw = path.read_text(encoding="utf-8") if path.is_file() else None
        except OSError:
            raw = None
    if raw is not None:
        try:
            got = json.loads(raw)
        except ValueError:
            got = None
        if isinstance(got, dict) and got.get("key") == key:
            _remember(key, raw)
            return {"baselineId": bid, "baselineLabel": got["label"], "files": got["files"]}, got["features"]
    inp = _stage_inputs(project_id, stage, base)
    feats = _stage_features(inp, stage)
    if key:
        clean = [{k: v for k, v in f.items() if k != "_feature"} for f in feats]
        raw = json.dumps({"key": key, "label": inp["baselineLabel"], "files": [[n, ""] for n, _ in inp["files"]],
                          "features": clean}, default=str)
        _remember(key, raw)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(raw, encoding="utf-8")
            tmp.replace(path)
        except OSError:
            pass
        feats = json.loads(raw)["features"]          # the same as a later visit reads
    return inp, feats


def _remember(key: str, raw: str) -> None:
    _MEM.pop(key, None)
    _MEM[key] = raw
    while len(_MEM) > _MEM_MAX:
        _MEM.pop(next(iter(_MEM)))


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


_HW_WORDS = re.compile(r"\b(pin|voltage|current|supply|battery|kl ?30|kl ?15|ground|gnd|wake|sleep|quiescent|short[- ]circuit|"
                       r"open[- ]load|overcurrent|over-?voltage|under-?voltage|reverse polarity|transient|esd|emc|emission|"
                       r"immunity|temperature|thermal|vibration|ip ?\d\d|connector|harness|transceiver|termination|"
                       r"bit ?rate|kbit|mbit|adc|pwm|driver|relay|sensor|actuator|mosfet|fuse|crystal|oscillator)\b", re.I)


def hw_related(r: dict, f) -> bool:
    """A requirement Hardware Design has to read: of a hardware, safety, network or diagnostic kind, about a hardwired
    signal, or in hardware words (pin, voltage, supply, wake, EMC, temperature …)."""
    if r.get("type") in ("Hardware", "Safety", "Network", "Diagnostic"):
        return True
    if any(f.sigs[n].via == "hw" for n in r.get("signals", []) if n in f.sigs):
        return True
    return bool(_HW_WORDS.search(r.get("text", "")))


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
            reqs.append({**r, "sysRef": r.get("sysRef", ""), "key": f"{f.code}:{r['id']}", "derived": bool(r.get("derived")),
                         "type": _type_of(r["text"], r.get("type", "")), "asil": r.get("asil") or "",
                         "signals": sorted(sigs, key=lambda n: (f.sigs[n].out, n)),
                         "notes": _notes(r["text"], set(f.sigs), every, doc_text, doc) if not r.get("derived") else [],
                         "hash": _hash(r["id"], r["text"])})
        for r in reqs:
            r["hw"] = hw_related(r, f)
            r["category"] = "document"
        out.append({"code": f.code, "short": short, "name": f.name, "document": doc, "asil": f.asil,
                    "purpose": a.get("purpose", ""), "derived": derived,
                    "states": [s.get("name", "") for s in f.states if s.get("name")],
                    "transitions": f.transitions,
                    "signals": [_sig_view(f.sigs[n]) for n in f.inputs + f.outputs],
                    "requirements": reqs, "_feature": f})
    return out


_KIND_TEXT = {"di": "digital input", "ai": "analog input", "wss": "wheel-speed input", "freq": "frequency input",
              "hsOut": "high-side output", "lsOut": "low-side output", "pwmOut": "PWM output", "hbridge": "H-bridge output",
              "do": "digital output", "other": "signal"}


def _hw_facts(inp: dict) -> dict | None:
    """The hardware the baseline itself holds, as requirements Hardware Design reviews (KARNEX, 2026-12-08: "not giving all
    requirements related to hw … i need all in list"): every finalized H/W signal, every CAN / LIN channel, the board /
    MCU / crystal and the features' ASIL. Read even when the baseline holds no requirement documents (one taken while the
    project was being set up)."""
    hw, sel = inp.get("hw"), inp.get("sel")
    reqs: list[dict] = []
    sigs: list[dict] = []

    def add(rid: str, text: str, typ: str, source: str, signals: list[str] | None = None, asil: str = "") -> None:
        reqs.append({"id": rid, "text": text, "asil": asil, "type": typ, "verification": "", "where": source, "derived": False,
                     "sysRef": "", "key": f"HWF:{rid}", "signals": signals or [], "notes": [], "hash": _hash(rid, text),
                     "hw": True, "category": source})

    pins = {}
    for p in (hw.pins if hw else []):
        if p.label:
            pins[p.label] = f"{p.connector}.{p.pin}".strip(".")
    for x in (hw.signals if hw else []):
        sp = x.spec or {}
        out = x.kind in ("hsOut", "lsOut", "pwmOut", "hbridge", "do") or (x.direction or "").lower().startswith("out")
        pin = pins.get(x.name) or x.pin
        parts = [f"{x.name} is a {_KIND_TEXT.get(x.kind, x.kind)}"]
        if sp.get("type") or x.details:
            parts.append(sp.get("type") or x.details)
        rng = " to ".join(v for v in (sp.get("min", ""), sp.get("max", "")) if v)
        if rng:
            parts.append(f"range {rng} {sp.get('unit', '')}".strip())
        if sp.get("sampling"):
            parts.append(f"sampling / debounce {sp['sampling']}")
        if sp.get("init"):
            parts.append(f"initial {sp['init']}")
        if pin:
            parts.append(f"on pin {pin}")
        if x.device:
            parts.append(f"wired to {x.device}{' (' + x.option + ')' if x.option else ''}")
        if sp.get("description"):
            parts.append(sp["description"])
        add(f"SIG-{x.name}", "; ".join(parts) + ".", "Hardware", "signal", [x.name])
        sigs.append({"name": x.name, "via": "hw", "out": out, "bus": "", "msg": "", "msgId": "", "node": "", "cycle": None,
                     "timeout": None, "init": sp.get("init", ""), "pin": pin, "pinName": "", "unit": sp.get("unit", ""),
                     "kind": x.kind, "desc": (sp.get("description") or x.details or "")[:240], "enum": {}, "lo": None, "hi": None,
                     "debounce": None})
    for c in (hw.canChannels if hw else []):
        add(f"NET-{_safe_id(c.name or 'CAN')}", f"CAN channel {c.name or 'CAN'}: {c.bitrate}{', CAN FD' if c.canFd else ''}, "
            f"{'120 Ω termination fitted in this ECU' if c.terminated else 'no termination in this ECU'}, protocol {c.protocol}.",
            "Network", "network")
    for c in (hw.linChannels if hw else []):
        add(f"NET-{_safe_id(c.name or 'LIN')}", f"LIN channel {c.name or 'LIN'}: {c.role}, {c.bitrate}, {c.nodes} nodes "
            f"({'master pull-up 1 kΩ in this ECU' if c.role.lower().startswith('master') else 'slave'}).", "Network", "network")
    if sel is not None:
        board = getattr(sel, "variantName", "") or ""
        mcu = getattr(sel, "mcu", "") or ""
        xtal = float(getattr(hw, "crystalHz", 0) or 0) if hw else 0
        if board or mcu:
            add("BRD-01", f"The ECU is built on {board or 'a board decided in Hardware Design'}"
                f"{' with the ' + mcu + ' MCU' if mcu else ''}{f', crystal {xtal / 1e6:g} MHz' if xtal else ''}.", "Hardware", "board")
    best = ""
    for a in inp.get("apps") or []:
        m = re.search(r"\b([ABCD])\b", str(getattr(a, "asil", "") or "").upper().replace("ASIL", ""))
        if m and m.group(1) > best:
            best = m.group(1)
    if best:
        add("SAF-ASIL", f"The highest ASIL of the ECU's features is ASIL {best}: the hardware meets ISO 26262-5 for it.",
            "Safety", "safety", asil=f"ASIL {best}")
    if not reqs:
        return None
    return {"code": "HWF", "short": "HW", "name": "Hardware of the baseline (signals, networks, board, safety)", "document": "",
            "asil": f"ASIL {best}" if best else "", "purpose": "What the baseline holds about the hardware itself: the finalized "
            "H/W signals with their pins, the CAN / LIN channels, the board and MCU, and the ASIL.", "derived": False,
            "states": [], "transitions": [], "signals": sigs, "requirements": reqs}


def _safe_id(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", name).strip("_") or "X"


def _stage_features(inp: dict, stage: str) -> list[dict]:
    feats = _features(inp)
    if stage != "hwdesign":
        return feats
    out = []
    facts = _hw_facts(inp)
    if facts:
        out.append(facts)
    for f in feats:
        keep = [r for r in f["requirements"] if r.get("hw")]
        if keep:
            out.append({**f, "requirements": keep, "otherRequirements": len(f["requirements"]) - len(keep)})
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
        st["stages"][s].setdefault("basis", None)       # {baselineId, label, at, by}: the baseline the stage's work is on
        st["stages"][s].setdefault("delta", None)       # the changes found at the last sync to a newer baseline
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
        raise SpecError("The stage is swdesign, vv or hwdesign.")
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


def _coverage(r: dict, tests: dict[str, str]) -> None:
    """V&V: a requirement's test cases and their state in the baseline's test catalogue. covered = at least one
    approved test case; else, once accepted, it is pending (no test, or its tests still draft / in review)."""
    ids = [t["id"] for t in (r.get("links") or {}).get("tests", [])] if r.get("links") and not r["suspect"] else []
    r["testStates"] = {i: tests.get(i, "draft") for i in ids}
    if r["status"] == "na":
        r["coverage"] = "na"
    elif r["status"] == "deferred":
        r["coverage"] = "deferred"
    elif r["status"] != "accepted":
        r["coverage"] = ""
    elif any(s == "approved" for s in r["testStates"].values()):
        r["coverage"] = "covered"
    elif not ids:
        r["coverage"] = "no_tests"
    elif any(s == "reviewed" for s in r["testStates"].values()):
        r["coverage"] = "in_review"
    else:
        r["coverage"] = "draft"


@_locked
def view(project_id: str, stage: str, base: Path | None = None) -> dict:
    stage = _stage(stage)
    inp, feats = _read_stage(project_id, stage, base)
    st = _load(project_id, base)
    sst = st["stages"][stage]
    if inp["baselineId"] and not sst.get("basis"):
        # the stage's first baseline: its work is on it from now on (nothing earlier to compare with)
        sst["basis"] = {"baselineId": inp["baselineId"], "label": inp["baselineLabel"], "at": _now(), "by": ""}
        _save(project_id, st, base)
    qs = st["questions"]
    tests = {}
    if stage == "vv" and inp["baselineId"]:
        from app.services import test_catalogue
        tests = test_catalogue.statuses(project_id, inp["baselineId"], base)
    out_feats = []
    for f in feats:
        f.pop("_feature", None)
        for r in f["requirements"]:
            q = next((x for x in reversed(qs) if x["key"] == r["key"] and x["stage"] == stage and x["status"] != "withdrawn"), None)
            r.update(_state_of(r, sst["reviews"].get(r["key"]), sst["links"].get(r["key"]), q))
            r["links"] = sst["links"].get(r["key"])
            if stage == "vv":
                _coverage(r, tests)
        out_feats.append(f)
    summary = _summary(out_feats, qs, stage)
    if st["summary"].get(stage) != summary:
        st["summary"][stage] = summary
        _save(project_id, st, base)
    basis = sst.get("basis") or {}
    delta = sst.get("delta")
    first = bool(delta) and (bool(delta.get("first")) or (bool(delta["items"]) and not delta.get("unchanged")
                                                           and all(i["kind"] == "added" for i in delta["items"])))
    if delta and first:
        # the earlier baseline held no requirement: no change to accept, every requirement is reviewed as it is
        delta = {**delta, "items": [], "first": True}
    # the register: each requirement shows what the last sync changed in it; removed ones are kept, marked removed
    changes = {i["key"]: i for i in (delta or {}).get("items", []) if i["kind"] != "removed"}
    here = set()
    for f in out_feats:
        for r in f["requirements"]:
            here.add(r["key"])
            c = changes.get(r["key"])
            r["change"] = ({"kind": c["kind"], "fromLabel": delta["fromLabel"], "toLabel": delta["toLabel"], "diff": c["diff"],
                            "status": c["status"], "by": c.get("by", "")} if c else None)
    retired = {k: dict(v) for k, v in (sst.get("retired") or {}).items()}
    for i in (delta or {}).get("items", []):                # a sync made before the register kept them
        if i["kind"] == "removed" and i["key"] not in retired:
            retired[i["key"]] = {"key": i["key"], "id": i["id"], "text": i["oldText"], "feature": i["feature"], "featureCode": i["featureCode"],
                                 "sysRef": "", "lastStatus": "", "removedIn": delta["toLabel"], "removedInId": delta["toId"],
                                 "lastIn": delta["fromLabel"], "at": delta.get("at", ""), "accepted": i["status"] == "accepted"}
    retired_list = sorted((v for k, v in retired.items() if k not in here), key=lambda v: (v["featureCode"], v["id"]))
    if stage == "hwdesign":
        docs = [f for f in out_feats if f["code"] != "HWF"]
        empty = _why_empty(project_id, inp, docs, base)
        if empty and any(f["code"] == "HWF" for f in out_feats):
            empty = ("No requirement document could be read, so the list holds what the baseline itself states about the "
                     "hardware (signals, networks, board, safety). " + empty)
    else:
        empty = _why_empty(project_id, inp, out_feats, base)
    return {"empty": empty, "stage": stage, "stageLabel": STAGE_LABEL[stage], "baselineId": inp["baselineId"],
            "baselineLabel": inp["baselineLabel"], "features": out_feats, "summary": summary,
            "questions": [q for q in qs if q["stage"] == stage],
            "sync": {"basisId": basis.get("baselineId", ""), "basisLabel": basis.get("label", ""),
                     "behind": bool(inp["baselineId"]) and basis.get("baselineId") not in (None, "", inp["baselineId"])},
            "delta": {**delta, "first": first, "open": sum(1 for i in delta["items"] if i["status"] == "open")} if delta else None,
            "retired": retired_list}


def _why_empty(project_id: str, inp: dict, feats: list[dict], base: Path | None) -> str:
    """Why nothing (or only derived requirements) can be listed, in words; empty when the baseline gave requirements."""
    if any(not r.get("derived") for f in feats for r in f["requirements"]):
        return ""
    label = inp.get("baselineLabel") or "The live draft"
    bid = inp.get("baselineId")
    snap = None
    if bid:
        from app.services.baseline_service import BaselineService
        try:
            snap = (BaselineService(base) if base else BaselineService()).snapshot_dir(project_id, bid)
        except Exception:  # noqa: BLE001
            snap = None
    setup_only = bool(snap) and (snap / "wizard_draft.json").is_file() and not (snap / "documents.json").is_file()
    if setup_only:
        return (f"{label} was taken while the project was still being set up: its specification files and features were "
                "then kept in the set-up only, so the baseline holds no requirement documents to read. Create the project "
                "(K-Stack → Review → Create project), take a new baseline in System Engineering → Baseline and select it here.")
    if not inp.get("files"):
        return (f"{label} holds no requirement documents (the specification files are imported in System Engineering → "
                "Collect system specifications); a baseline taken before the documents were frozen has none either.")
    if not feats:
        return (f"{label} holds requirement documents but no features: run Analysis and Sync in System Engineering, then "
                "take a new baseline.")
    return (f"No numbered requirements were found in {label}'s feature specifications (a \"Req ID | Requirement\" table, "
            "or paragraphs that start with an ID such as PWR-REQ-001): one requirement per state transition is shown instead.")


def _summary(feats: list[dict], qs: list[dict], stage: str) -> dict:
    # Software Design counts a software design once it is confirmed (sent to Software requirements)
    def linked(r: dict) -> bool:
        return bool(r.get("links")) and not r["suspect"] and (stage != "swdesign" or _sent(r["links"]))
    reqs = [r for f in feats for r in f["requirements"]]
    reviewed = sum(1 for r in reqs if r["status"] in ("accepted", "na"))
    open_q = sum(1 for q in qs if q["stage"] == stage and q["status"] == "open")
    deferred = sum(1 for r in reqs if r["status"] == "deferred")
    out = {"total": len(reqs), "reviewed": reviewed + deferred, "questions": open_q, "deferred": deferred,
           "linked": sum(1 for r in reqs if linked(r)),
           # where every requirement of the baseline stands in its review (KARNEX, 2026-12-08: "show that pending for
           # Review, Accepted"): pending = not reviewed yet, or answered and waiting for its review again
           "review": {"pending": sum(1 for r in reqs if r["status"] in ("", "answered")),
                      "accepted": sum(1 for r in reqs if r["status"] == "accepted"),
                      "question": sum(1 for r in reqs if r["status"] == "question"),
                      "na": sum(1 for r in reqs if r["status"] == "na"), "deferred": deferred}}
    if stage == "vv":
        # done = covered by an approved test case, or not testable
        testable = sum(1 for r in reqs if r["status"] == "accepted")
        covered = sum(1 for r in reqs if r.get("coverage") == "covered")
        out.update(done=covered + deferred + sum(1 for r in reqs if r["status"] == "na"), testable=testable, covered=covered,
                   pending=testable - covered, coverage=round(100 * covered / testable) if testable else 0)
    else:
        out["done"] = sum(1 for r in reqs if r["status"] in ("na", "deferred") or (r["status"] == "accepted" and linked(r)))
    return out


# ----------------------------------------------------------------------------- sync to a newer baseline

def _words(a: str, b: str) -> list[dict]:
    """Word-level difference: [{t: same | del | add, s}]."""
    import difflib
    wa, wb = a.split(), b.split()
    out = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=wa, b=wb, autojunk=False).get_opcodes():
        if op == "equal":
            out.append({"t": "same", "s": " ".join(wa[i1:i2])})
        else:
            if i2 > i1:
                out.append({"t": "del", "s": " ".join(wa[i1:i2])})
            if j2 > j1:
                out.append({"t": "add", "s": " ".join(wb[j1:j2])})
    return out


def _flat(feats: list[dict]) -> dict[str, dict]:
    return {r["key"]: {**r, "feature": f["name"], "featureCode": f["code"]} for f in feats for r in f["requirements"]}


@_locked
def sync(project_id: str, stage: str, by: str = "", base: Path | None = None) -> dict:
    """The stage moved to a newer baseline: compare its requirements with the baseline the work was on, keep the
    changes to accept, and (V&V) carry the unchanged reviewed / approved test cases over."""
    stage = _stage(stage)
    inp = _stage_inputs(project_id, stage, base)
    if not inp["baselineId"]:
        raise SpecError("The stage works on the live draft: choose an approved baseline first.")
    st = _load(project_id, base)
    sst = st["stages"][stage]
    basis = sst.get("basis") or {}
    if basis.get("baselineId") == inp["baselineId"]:
        raise SpecError(f"The analysis is already on {inp['baselineLabel']}.")
    new = _flat([{k: v for k, v in f.items() if k != "_feature"} for f in _stage_features(inp, stage)])
    old = {}
    if basis.get("baselineId"):
        old = _flat([{k: v for k, v in f.items() if k != "_feature"} for f in _stage_features(_inputs_for(project_id, basis["baselineId"], base), stage)])
    links = sst["links"]
    items = []
    for k, r in new.items():
        o = old.get(k)
        if not o:
            items.append({"key": k, "id": r["id"], "feature": r["feature"], "featureCode": r["featureCode"], "kind": "added",
                          "oldText": "", "newText": r["text"], "diff": [{"t": "add", "s": r["text"]}], "tests": []})
        elif o["hash"] != r["hash"]:
            items.append({"key": k, "id": r["id"], "feature": r["feature"], "featureCode": r["featureCode"], "kind": "changed",
                          "oldText": o["text"], "newText": r["text"], "diff": _words(o["text"], r["text"]),
                          "tests": [t["id"] for t in (links.get(k) or {}).get("tests", [])]})
    for k, o in old.items():
        if k not in new:
            items.append({"key": k, "id": o["id"], "feature": o["feature"], "featureCode": o["featureCode"], "kind": "removed",
                          "oldText": o["text"], "newText": "", "diff": [{"t": "del", "s": o["text"]}],
                          "tests": [t["id"] for t in (links.get(k) or {}).get("tests", [])]})
    first = not old            # the earlier baseline held no requirement: nothing to compare, a first analysis
    if first:
        items = []
    for i in items:
        i.update(status="open", by="", at="")
    # the register keeps every requirement it ever listed: one a baseline removes stays, marked removed
    retired = sst.setdefault("retired", {})
    for k in list(retired):
        if k in new:
            retired.pop(k)                     # back in this baseline
    for i in items:
        if i["kind"] == "removed":
            o = old[i["key"]]
            retired[i["key"]] = {"key": i["key"], "id": o["id"], "text": o["text"], "feature": o["feature"], "featureCode": o["featureCode"],
                                 "sysRef": o.get("sysRef", ""), "lastStatus": (sst["reviews"].get(i["key"]) or {}).get("status", ""),
                                 "removedIn": inp["baselineLabel"], "removedInId": inp["baselineId"], "lastIn": basis.get("label", ""),
                                 "at": _now(), "accepted": False}
    carried = 0
    if stage == "vv" and basis.get("baselineId"):
        from app.services import test_catalogue
        carried = test_catalogue.carry_over(project_id, basis["baselineId"], inp["baselineId"], inp["baselineLabel"],
                                            basis.get("label", ""), {k: r["hash"] for k, r in new.items()}, base)
    sst["delta"] = {"fromId": basis.get("baselineId", ""), "fromLabel": basis.get("label", ""), "toId": inp["baselineId"],
                    "toLabel": inp["baselineLabel"], "at": _now(), "by": by[:80], "items": items, "first": first,
                    "unchanged": sum(1 for k in new if k in old and old[k]["hash"] == new[k]["hash"]), "carried": carried}
    sst["basis"] = {"baselineId": inp["baselineId"], "label": inp["baselineLabel"], "at": _now(), "by": by[:80]}
    _save(project_id, st, base)
    return view(project_id, stage, base)


@_locked
def accept_changes(project_id: str, stage: str, keys: list[str] | None, by: str = "", base: Path | None = None) -> dict:
    """The tester accepts changes of the last sync (None: every open one). An added or changed requirement is accepted
    as it is now (pending test specification until a test case of it is approved); a removed one retires its tests."""
    stage = _stage(stage)
    st = _load(project_id, base)
    delta = st["stages"][stage].get("delta")
    if not delta:
        raise SpecError("There is no change to accept: sync to a newer baseline first.")
    items = [i for i in delta["items"] if i["status"] == "open" and (keys is None or i["key"] in keys)]
    if keys is not None and len(items) != len(set(keys)):
        raise SpecError("A change was not found, or was accepted already.")
    current = {r["key"]: r for f in view(project_id, stage, base)["features"] for r in f["requirements"]}
    st = _load(project_id, base)
    sst = st["stages"][stage]
    at = _now()
    retire = []
    for it in items:
        if it["kind"] != "removed":
            r = current.get(it["key"])
            if r and r["status"] == "question":
                if keys is not None:
                    raise SpecError(f"{it['id']} has an open question: System Engineering answers it first (or withdraw it).")
                continue
            if r:
                sst["reviews"][it["key"]] = {"status": "accepted", "hash": r["hash"], "by": by[:80], "at": at}
        else:
            retire += it["tests"]
            if it["key"] in sst.get("retired", {}):
                sst["retired"][it["key"]].update(accepted=True, acceptedBy=by[:80], acceptedAt=at)
        d = next(x for x in sst["delta"]["items"] if x["key"] == it["key"])
        d.update(status="accepted", by=by[:80], at=at)
    _save(project_id, st, base)
    if stage == "vv" and retire:
        from app.services import test_catalogue
        test_catalogue.retire(project_id, delta["toId"], retire, f"Requirement removed in {delta['toLabel']}", by, base)
    return view(project_id, stage, base)


# ----------------------------------------------------------------------------- review and questions

@_locked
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
        if r["status"] == "deferred":
            raise SpecError(f"{r['id']} is deferred: it is not supported in this baseline and is decided in a future release.")
        if status:
            st["stages"][stage]["reviews"][k] = {"status": status, "hash": r["hash"], "by": by[:80], "at": _now()}
        else:
            st["stages"][stage]["reviews"].pop(k, None)
        # reviewing a requirement the last sync added or changed is accepting that change
        for i in (st["stages"][stage].get("delta") or {}).get("items", []):
            if i["key"] == k and i["kind"] != "removed" and i["status"] == "open" and status:
                i.update(status="accepted", by=by[:80], at=_now())
    _save(project_id, st, base)
    return view(project_id, stage, base)


@_locked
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


@_locked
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


@_locked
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
    elif outcome == "changed":
        # the requirement must change: not supported in this baseline, decided in a future release; a later baseline
        # with its new text brings it back for review (the review's hash no longer matches)
        st["stages"][q["stage"]]["reviews"][q["key"]] = {"status": "deferred", "hash": q["hash"], "by": by[:80],
                                                         "at": q["answeredAt"], "question": q["id"]}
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


def sw_port(s: dict) -> dict:
    """The SWC port a feature signal gives (named as K-Stack's plan names it: the signal as a C identifier; provide for an
    output, require for an input) and its BSW route."""
    if s["via"] in ("can", "lin", "net"):
        where = " ".join(x for x in (s.get("msgId", ""), s.get("msg", "")) if x) or s["name"]
        route = f"Com {'Tx' if s['out'] else 'Rx'} · {where}" + (f" ({s['bus']})" if s.get("bus") else "")
    elif s["via"] == "hw":
        route = f"IoHwAb {'output' if s['out'] else 'input'}" + (f" · pin {s['pin']}" if s.get("pin") else "")
    else:
        route = "to another SWC (RTE)" if s["out"] else "from another SWC (RTE)"
    from app.generate.kstack_autoconfig import c_ident
    return {"port": c_ident(s["name"]), "direction": "provide" if s["out"] else "require",
            "signal": s["name"], "route": route}


def _sw_design(f: dict, r: dict, n: int) -> dict:
    sig = {s["name"]: s for s in f["signals"]}
    from app.generate.kstack_autoconfig import c_ident
    base = c_ident(f["name"] or f["code"])
    swc = f"{base}_SWC"                    # the SWC K-Stack's plan makes for the feature (kstack_autoconfig.components)
    outs = [sig[x] for x in r["signals"] if sig[x]["out"]]
    cycles = [s["cycle"] for s in outs if s.get("cycle")]
    period = 100 if r["type"] == "Diagnostic" else (min(cycles) if cycles else 10)
    runnable = f"{base}_{'Diag' if r['type'] == 'Diagnostic' else 'Main'}_{period}ms"

    ports = [sw_port(sig[x]) for x in r["signals"]]
    dtcs = sorted(set(re.findall(r"\b[PCBU][0-9A-F]{4}(?:[0-9A-F]{2})?\b", r["text"])))
    return {"id": f"SWR_{f['code']}_{n:03d}", "text": r["text"], "swc": swc, "runnable": runnable, "periodMs": period,
            "ports": ports, "dem": [f"Dem event for DTC {d}" for d in dtcs], "asil": r.get("asil") or f.get("asil", ""),
            "code": f"{swc}.c"}


def _hw_design(f: dict, r: dict, n: int, design) -> dict:
    """The hardware requirement made from an accepted system requirement, allocated to the hardware architecture's
    elements, interfaces and pins (the hardware twin of _sw_design)."""
    sig = {s["name"]: s for s in f["signals"]}
    circuits = {c.signal: c for c in (design.circuits if design else [])}
    els = {e.id: e for e in (design.elements if design else [])}
    ifs = {i.id: i for i in (design.interfaces if design else [])}
    group_el = {}
    for e in (design.elements if design else []):
        group_el.setdefault(e.group, e.id)
    alloc: list[dict] = []
    for name in r["signals"]:
        s = sig.get(name) or {}
        wired = circuits.get(name)
        if s.get("via") == "hw" or (wired and wired.kind not in ("can", "lin")):     # the design's circuit says it is wired
            c = circuits.get(name)
            alloc.append({"signal": name, "element": c.element if c else group_el.get("output" if s.get("out") else "input", ""),
                          "interface": f"IF-{name}" if f"IF-{name}" in ifs else "", "pin": s.get("pin", ""),
                          "circuit": c.block if c else "", "what": f"{'Output' if s.get('out') else 'Input'} {name}"})
        elif s.get("via") in ("can", "lin", "net"):
            bus = s.get("bus") or ""
            iface = next((i.id for i in ifs.values() if bus and bus.replace(" ", "_") in i.id), "")
            alloc.append({"signal": name, "element": group_el.get("network", ""), "interface": iface, "pin": "",
                          "circuit": circuits[bus].block if bus in circuits else "", "what": f"{bus} network transceiver" if bus else "Network transceiver"})
    if not alloc:
        grp = {"Safety": "mcu", "Diagnostic": "mcu", "Network": "network"}.get(r["type"], "power" if _HW_WORDS.search(r["text"]) else "mcu")
        alloc.append({"signal": "", "element": group_el.get(grp, ""), "interface": "", "pin": "", "circuit": "",
                      "what": {"mcu": "MCU and its monitoring", "network": "Network interface", "power": "Power supply"}[grp]})
    for a in alloc:
        a["elementName"] = els[a["element"]].name if a["element"] in els else ""
    return {"id": f"HW-REQ-{f['code']}-{n:03d}", "text": r["text"], "type": r["type"], "asil": r.get("asil") or f.get("asil", ""),
            "sysRef": r.get("sysRef", "") or r["id"], "allocation": alloc,
            "designDoc": design.docId if design else "",
            "note": "" if design else "No hardware architecture yet: the elements are filled in once it is designed."}


@_locked
def generate(project_id: str, stage: str, keys: list[str], by: str = "", base: Path | None = None) -> dict:
    from app.generate import test_spec

    stage = _stage(stage)
    if stage == "vv":
        inp = _stage_inputs(project_id, stage, base)        # the test specification needs the features themselves
        feats = _stage_features(inp, stage)
    else:
        inp, feats = _read_stage(project_id, stage, base)   # what was read of the baseline is enough
    st = _load(project_id, base)
    sst = st["stages"][stage]
    spec = None
    design = None
    if stage == "hwdesign":
        from app.services.hw_design import HwDesignService
        try:
            design = (HwDesignService(base) if base else HwDesignService()).get(project_id)
        except Exception:  # noqa: BLE001
            design = None
    if stage == "vv":
        hw = inp["hw"]
        spec = test_spec.specification([a.model_dump() for a in inp["apps"]], [s.model_dump() for s in (hw.signals if hw else [])],
                                       [p.model_dump() for p in (hw.pins if hw else [])])
    found = set()
    written: list[tuple] = []
    for f in feats:
        sf = next((x for x in (spec or {}).get("features", []) if x["code"] == f["code"]), None)
        for n, r in enumerate(f["requirements"], 1):
            if r["key"] not in keys:
                continue
            found.add(r["key"])
            rev = sst["reviews"].get(r["key"]) or {}
            if rev.get("status") != "accepted" or rev.get("hash") != r["hash"]:
                raise SpecError(f"Accept {r['id']} first: only accepted requirements get "
                                f"{ {'vv': 'test cases', 'hwdesign': 'a hardware requirement'}.get(stage, 'a software design')}.")
            if stage == "vv":
                tests = [_test_view(sf, t) for t in _match_tests(r, sf["tests"] if sf else [])] or [_written_test(f, r, n)]
                written += [(f, r, t) for t in tests if not t["fromSpec"]]
                sst["links"][r["key"]] = {"tests": tests, "hash": r["hash"], "by": by[:80], "at": _now(),
                                          "baselineId": inp["baselineId"]}
            elif stage == "hwdesign":
                sst["links"][r["key"]] = {"hwr": _hw_design(f, r, n, design), "hash": r["hash"], "by": by[:80], "at": _now(),
                                          "baselineId": inp["baselineId"]}
            else:
                # a draft the engineer confirms before it goes to Software requirements (KARNEX, 2026-12-09: "it should
                # show the software design requirement once user confirm then it should pushed to the Software
                # Requirement section"); generated again, one already sent stays sent (its changes show there)
                old = sst["links"].get(r["key"]) or {}
                sent = _sent(old)
                sst["links"][r["key"]] = {"swr": _sw_design(f, r, n), "hash": r["hash"], "by": by[:80], "at": _now(),
                                          "baselineId": inp["baselineId"], "confirmed": sent,
                                          "confirmedBy": old.get("confirmedBy", "") if sent else "",
                                          "confirmedAt": old.get("confirmedAt", "") if sent else ""}
    missing = [k for k in keys if k not in found]
    if missing:
        raise SpecError(f"Unknown requirement: {missing[0]}")
    _save(project_id, st, base)
    if written and inp["baselineId"]:
        from app.services import test_catalogue
        test_catalogue.add_written(project_id, inp["baselineId"], [test_catalogue.written_copy(f, r, t) for f, r, t in written], base)
    return view(project_id, stage, base)


def _sent(link: dict | None) -> bool:
    """A software design is in Software requirements once confirmed; one generated before confirming existed is."""
    return bool(link) and bool(link.get("swr")) and link.get("confirmed", True) is not False


@_locked
def confirm_design(project_id: str, stage: str, keys: list[str], by: str = "", base: Path | None = None) -> dict:
    """Software Design: the engineer confirms the generated software design of accepted requirements, which sends it to
    Software requirements, linked to the system requirement it comes from (KARNEX, 2026-12-09)."""
    stage = _stage(stage)
    if stage != "swdesign":
        raise SpecError("Only Software Design sends its design to Software requirements.")
    current = {r["key"]: r for f in view(project_id, stage, base)["features"] for r in f["requirements"]}
    st = _load(project_id, base)
    links = st["stages"][stage]["links"]
    for k in keys:
        r = current.get(k)
        if not r:
            raise SpecError(f"Unknown requirement: {k}")
        link = links.get(k) or {}
        if not link.get("swr"):
            raise SpecError(f"Generate the software design of {r['id']} first.")
        if r["status"] != "accepted":
            raise SpecError(f"Accept {r['id']} first: only an accepted requirement goes to Software requirements.")
        if r["suspect"]:
            raise SpecError(f"{r['id']} changed since its software design was generated: generate it again first.")
        link.update(confirmed=True, confirmedBy=by[:80], confirmedAt=_now())
    _save(project_id, st, base)
    return view(project_id, stage, base)
