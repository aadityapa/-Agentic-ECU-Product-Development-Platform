"""Milestones and System Engineering baselines (KARNEX, 2026-12-08, from the approved mock-up).

System Engineering stays a live draft. A *baseline* ("SYS-BL v<major>.<minor>") freezes it: a read-only copy of the
project's System Engineering inputs (hardware selection with signals, pins and channels, requirements, documents'
revisions, analysis and open points, features, network files, architecture, compliance), each with its sha256.

Rules (the engineer's):

- milestones (A-sample, B-sample, C-sample, SOP …) are an ordered list configured in Project setup;
- every baseline belongs to exactly one milestone; a milestone may hold several;
- milestones only move forward: a new baseline's milestone is the latest milestone that already has a baseline, or a
  later one; earlier milestones are closed for new baselines; versions strictly increase; a milestone that holds
  baselines cannot be deleted or moved;
- a baseline is created only when the System Engineering areas before Baseline are at 100 % (``progress.syseng_gates``),
  unless the creator writes a waiver, which is kept on the baseline;
- In review -> Approved (one in review at a time); an approved baseline never changes;
- Hardware Design, Software Design and V&V each select an approved baseline, never an older one than they have;
  each switch is a change request (CR-001 …).

Kept in ``<data>/<project>/baselines.json`` and ``<data>/<project>/baselines/<id>/`` (the frozen files).
The downstream generators read the stage's baseline through ``selection_for`` / ``stage_baseline`` /
``applications_for``; a project without baselines works as before (they return None).
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings

FILE = "baselines.json"
FOLDER = "baselines"
STORE = "_files"
MEANINGS = {"reviewed": "Reviewed", "approved": "Approved", "rejected": "Rejected"}
DEFAULT_SETTINGS = {"approverDiffers": False}   # separation of duties: the approver is not the baseline's creator            # baselines/_files/<sha256>: one read-only copy per frozen document or network file
STAGES = ("hwdesign", "swdesign", "vv")
STAGE_LABEL = {"hwdesign": "Hardware Design", "swdesign": "Software Design", "vv": "Validation & Verification"}
MILESTONE_STATUS = ("planned", "active", "closed")
DEFAULT_MILESTONES = ("A-sample", "B-sample", "C-sample", "SOP")

# the System Engineering inputs that a baseline freezes (paths relative to the project folder)
SNAP_FILES = ("ecu_selection.json", "requirements.json", "documents.json", "analysis.json", "issues.json",
              "applications.json", "architecture.json", "ecu_arch.json", "info.json", "questionnaire.json",
              "wizard_draft.json", "peripheral_settings.json", "traceability.json", "reprogramming.json")
MAX_COPY = 50 * 1024 * 1024
# which downstream stage a kind of item affects
IMPACT = {"req": ("hwdesign", "swdesign", "vv"), "sig": ("hwdesign", "swdesign", "vv"), "net": ("swdesign", "vv"),
          "fn": ("swdesign", "vv"), "board": ("hwdesign", "swdesign"), "doc": ("hwdesign", "swdesign", "vv"),
          "arch": ("swdesign",), "asil": ("hwdesign", "vv"), "chan": ("hwdesign", "swdesign", "vv"),
          "reprog": ("swdesign", "vv")}
KIND_LABEL = {"req": "Requirement", "sig": "Signal", "net": "Network file", "fn": "Feature", "board": "Board",
              "doc": "Document", "arch": "Architecture", "asil": "ASIL", "chan": "Bus channel",
              "reprog": "Reprogramming procedure"}


class BaselineError(ValueError):
    """A request the rules refuse (400)."""


class BaselineConflict(BaselineError):
    """A request that conflicts with the current state (409)."""


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _hash_obj(v: Any) -> str:
    return _sha(json.dumps(v, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8"))


def _read(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _list(v: Any) -> list:
    return v if isinstance(v, list) else []


def _dict(v: Any) -> dict:
    return v if isinstance(v, dict) else {}


def _vkey(version: str) -> tuple[int, int]:
    m = re.fullmatch(r"(\d+)\.(\d+)", version or "")
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)


def label_of(b: dict) -> str:
    return f"SYS-BL v{b.get('version', '?')}"


# ----------------------------------------------------------------------------- items (for the diff)
def items_of(folder: Path) -> dict[str, dict]:
    """The System Engineering content of a folder (the live project, or a baseline's frozen copy) as items:
    key -> {h: sha256, label, detail}. Timestamps and other bookkeeping are left out, so only real changes count."""
    d = Path(folder)
    out: dict[str, dict] = {}

    def put(key: str, value: Any, label: str, detail: str = "") -> None:
        out[key] = {"h": _hash_obj(value), "label": label, "detail": detail}

    sel = _dict(_read(d / "ecu_selection.json"))
    hw = _dict(sel.get("hardware"))
    if sel:
        board = {k: sel.get(k) for k in ("ecuNo", "ecuName", "variantId", "mcu", "mcuPackage")}
        board["crystalHz"] = hw.get("crystalHz")
        put("board", board, "Board and MCU", f"{sel.get('variantName') or sel.get('variantId') or '-'} · {sel.get('mcu') or '-'}")
    pins_by_label: dict[str, list[str]] = {}
    for p in _list(hw.get("pins")):
        if isinstance(p, dict) and (p.get("label") or "").strip():
            pins_by_label.setdefault(p["label"].strip(), []).append(f"{p.get('connector', '')}.{p.get('pin', '')}")
    left_out = set(_list(hw.get("notConsidered")))
    for s in _list(hw.get("signals")):
        if not isinstance(s, dict) or not s.get("name") or s["name"] in left_out:
            continue
        pins = sorted(pins_by_label.get(s["name"], []))
        spec = _dict(s.get("spec"))
        put(f"sig:{s['name']}", {"kind": s.get("kind"), "spec": spec, "details": s.get("details"), "pins": pins},
            s["name"], f"{s.get('kind', '')}{' · ' + ', '.join(pins) if pins else ''}{' · ' + str(spec.get('type')) if spec.get('type') else ''}")
    for i, c in enumerate(_list(hw.get("canChannels"))):
        if isinstance(c, dict):
            put(f"chan:CAN{i}", c, f"CAN{i} {c.get('name', '')}".strip(), f"{c.get('bitrate', '')}{' FD' if c.get('canFd') else ''}")
    for i, c in enumerate(_list(hw.get("linChannels"))):
        if isinstance(c, dict):
            put(f"chan:LIN{i}", c, f"LIN{i} {c.get('name', '')}".strip(), f"{c.get('role', '')} {c.get('bitrate', '')}".strip())
    fns = {f: {"name": f} for f in _list(hw.get("functions")) if isinstance(f, str)}
    apps = _dict(_read(d / "applications.json"))
    for a in _list(apps.get("applications")):
        if isinstance(a, dict) and a.get("name"):
            fns[a["name"]] = {k: v for k, v in a.items() if k not in ("id",)}
    for name, v in fns.items():
        put(f"fn:{name}", v, name)
    for r in _list(_read(d / "requirements.json")):
        if isinstance(r, dict) and r.get("id"):
            put(f"req:{r['id']}", {k: r.get(k) for k in ("title", "statement", "type", "priority", "safetyClass",
                                                          "acceptanceCriteria", "verificationMethod", "group")},
                f"{r['id']} {r.get('title', '')}".strip(), (r.get("statement") or "")[:160])
    for doc in _list(_read(d / "documents.json")):
        if isinstance(doc, dict) and doc.get("filename"):
            put(f"doc:{doc['filename']}", {"sha": doc.get("sha256"), "v": doc.get("version")}, doc["filename"],
                f"version {doc.get('version', 1)}")
    for n in _list(_read(d / "networks.json")) or _networks(d):
        if isinstance(n, dict) and n.get("name"):
            put(f"net:{n['name']}", n.get("sha256") or "", n["name"], f"{n.get('kind', '')} {n.get('channel', '')}".strip())
    arch = d / "architecture.json"
    if arch.is_file():
        put("arch", _sha(arch.read_bytes()), "System architecture")
    info = _dict(_read(d / "info.json"))
    asil = _dict(info.get("compliance")).get("asil")
    if asil:
        put("asil", asil, "ASIL target", str(asil))
    rp = reprogramming_summary(d)
    if rp["status"] != "none":
        put("reprog", rp["content"], "Reprogramming procedure", rp["text"])
    return out


def reprogramming_summary(folder: Path) -> dict:
    """The reprogramming procedure of a folder (live project or a baseline's frozen copy): {status, statusLabel, label,
    approved, text, content (what counts as a change), warning (when it is not customer-approved)}."""
    from app.services import reprogramming as rp
    raw = _dict(_read(Path(folder) / rp.FILE))
    st = raw.get("status") or "none"
    steps = _list(raw.get("steps"))
    ap = _dict(raw.get("approval"))
    label = rp.label_of(raw)
    text = {"not_required": "No reprogramming",
            "approved": f"{label} · {len(steps)} steps · customer approved by {ap.get('approver', '')}, ref. {ap.get('reference', '')}"
            }.get(st, f"{label} · {len(steps)} steps · {rp.STATUS_LABEL.get(st, st)}")
    content = {"status": st, "version": raw.get("version"), "params": raw.get("params"), "bootloader": raw.get("bootloader"),
               "steps": [{k: x.get(k) for k in rp.KFLASH_FIELDS if k != "comment"} for x in steps if isinstance(x, dict)],
               "approval": {k: ap.get(k) for k in ("decision", "approver", "reference")} if ap else None}
    warning = ""
    if st in ("draft", "sent", "change_requested"):
        warning = f"The reprogramming procedure is not customer-approved ({rp.STATUS_LABEL.get(st, st)})."
    elif st == "none":
        warning = "No reprogramming procedure is defined: K-Flash will have no sequence from the specification."
    return {"status": st, "statusLabel": rp.STATUS_LABEL.get(st, st), "label": label, "approved": st == "approved",
            "steps": len(steps), "text": text, "content": content, "warning": warning}


def _networks(project_dir: Path) -> list[dict]:
    """The project's network and diagnostic description files (the K-Stack set-up's list, and the uploaded inputs),
    with their sha256 (read from the file when it is there)."""
    out: list[dict] = []
    ws = _dict(_read(project_dir / "workspace.json"))
    for f in _list(ws.get("dbcFiles")):
        if not isinstance(f, dict) or not f.get("name"):
            continue
        sha = f.get("sha256") or ""
        p = Path(f.get("path") or "")
        try:
            if f.get("path") and p.is_file() and p.stat().st_size <= MAX_COPY:
                sha = _sha(p.read_bytes())
        except OSError:
            pass
        out.append({"name": f["name"], "kind": f.get("kind", ""), "channel": f.get("channel", ""), "sha256": sha,
                    "node": f.get("node", ""), "path": f.get("path") or ""})
    inputs = project_dir / "inputs"
    if inputs.is_dir():
        for p in sorted(inputs.iterdir()):
            if p.is_file() and "__" in p.name:
                kind = p.name.split("__", 1)[0]
                try:
                    out.append({"name": p.name.split("__", 1)[1], "kind": kind, "channel": "", "sha256": _sha(p.read_bytes()),
                                "path": str(p)})
                except OSError:
                    pass
    return out


def diff_items(old: dict[str, dict], new: dict[str, dict]) -> dict:
    added = [k for k in new if k not in old]
    removed = [k for k in old if k not in new]
    changed = [k for k in new if k in old and new[k]["h"] != old[k]["h"]]

    def row(k: str, change: str) -> dict:
        kind = k.split(":", 1)[0]
        src = new.get(k) or old.get(k) or {}
        return {"key": k, "kind": kind, "kindLabel": KIND_LABEL.get(kind, kind), "label": src.get("label", k),
                "change": change, "before": (old.get(k) or {}).get("detail", ""), "after": (new.get(k) or {}).get("detail", ""),
                "stages": list(IMPACT.get(kind, STAGES))}

    rows = [row(k, "added") for k in added] + [row(k, "changed") for k in changed] + [row(k, "removed") for k in removed]
    rows.sort(key=lambda r: (r["kind"], r["label"]))
    impact = {s: {"count": 0, "kinds": {}} for s in STAGES}
    for r in rows:
        for s in r["stages"]:
            impact[s]["count"] += 1
            impact[s]["kinds"][r["kindLabel"]] = impact[s]["kinds"].get(r["kindLabel"], 0) + 1
    return {"added": len(added), "changed": len(changed), "removed": len(removed), "items": rows, "impact": impact}


# ----------------------------------------------------------------------------- service
class BaselineService:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = Path(data_dir or settings.data_dir)

    # ---- store
    def _dir(self, project_id: str) -> Path:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", project_id or "") or project_id in (".", ".."):
            raise BaselineError("Unknown project.")
        return self.data_dir / project_id

    def load(self, project_id: str) -> dict:
        state = _dict(_read(self._dir(project_id) / FILE))
        state.setdefault("milestones", [])
        state.setdefault("baselines", [])
        state["stages"] = {s: _dict(state.get("stages")).get(s) for s in STAGES}
        state.setdefault("crs", [])
        return state

    def _save(self, project_id: str, state: dict) -> dict:
        d = self._dir(project_id)
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / (FILE + ".tmp")
        tmp.write_text(json.dumps(state, indent=1), encoding="utf-8")
        tmp.replace(d / FILE)
        return state

    def snapshot_dir(self, project_id: str, baseline_id: str) -> Path:
        if not re.fullmatch(r"BL-\d{3,}", baseline_id or ""):
            raise BaselineError("Unknown baseline.")
        return self._dir(project_id) / FOLDER / baseline_id

    # ---- milestones
    @staticmethod
    def _ordered(state: dict) -> list[dict]:
        return sorted(state["milestones"], key=lambda m: m.get("order", 0))

    @staticmethod
    def _used(state: dict) -> set[str]:
        return {b.get("milestoneId") for b in state["baselines"]}

    def _latest_used_index(self, state: dict) -> int:
        ms = self._ordered(state)
        used = self._used(state)
        idx = [i for i, m in enumerate(ms) if m["id"] in used]
        return max(idx) if idx else -1

    def milestones_view(self, state: dict) -> list[dict]:
        """Milestones in order, each with its effective status and whether it may take a new baseline."""
        ms = self._ordered(state)
        latest = self._latest_used_index(state)
        out = []
        for i, m in enumerate(ms):
            count = sum(1 for b in state["baselines"] if b.get("milestoneId") == m["id"])
            status = m.get("status") or "planned"
            if i < latest:
                status = "closed"                      # milestones only move forward
            elif i == latest and status == "planned":
                status = "active"
            out.append({**m, "status": status, "baselines": count, "order": i,
                        "open": status != "closed" and i >= latest,
                        "locked": count > 0,
                        "why": "" if status != "closed" or i >= latest else "Closed: a later milestone already has a baseline."})
        for row in out:
            if row["status"] == "closed" and not row["why"]:
                row["why"] = "Closed by the engineer."
        return out

    def add_milestone(self, project_id: str, name: str, date: str = "", status: str = "planned",
                      after: str | None = None) -> dict:
        name = (name or "").strip()[:60]
        if not name:
            raise BaselineError("Give the milestone a name.")
        self._check_date(date)
        if status not in MILESTONE_STATUS:
            raise BaselineError(f"Status is one of {', '.join(MILESTONE_STATUS)}.")
        state = self.load(project_id)
        if any(m["name"].lower() == name.lower() for m in state["milestones"]):
            raise BaselineConflict(f"There is already a milestone '{name}'.")
        ms = self._ordered(state)
        pos = len(ms)
        if after is not None:
            if after == "":
                pos = 0
            else:
                i = next((i for i, m in enumerate(ms) if m["id"] == after), None)
                if i is None:
                    raise BaselineError("Unknown milestone to insert after.")
                pos = i + 1
        if pos <= self._latest_used_index(state):
            raise BaselineConflict("A new milestone cannot go before a milestone that already has baselines.")
        new = {"id": "ms-" + uuid.uuid4().hex[:8], "name": name, "date": date, "status": status}
        ms.insert(pos, new)
        for i, m in enumerate(ms):
            m["order"] = i
        state["milestones"] = ms
        self._save(project_id, state)
        return state

    def update_milestone(self, project_id: str, milestone_id: str, name: str | None = None, date: str | None = None,
                         status: str | None = None, order: int | None = None) -> dict:
        state = self.load(project_id)
        ms = self._ordered(state)
        i = next((i for i, m in enumerate(ms) if m["id"] == milestone_id), None)
        if i is None:
            raise BaselineError("Unknown milestone.")
        m = ms[i]
        if name is not None:
            n = name.strip()[:60]
            if not n:
                raise BaselineError("Give the milestone a name.")
            if any(x["name"].lower() == n.lower() and x["id"] != milestone_id for x in ms):
                raise BaselineConflict(f"There is already a milestone '{n}'.")
            m["name"] = n
        if date is not None:
            self._check_date(date)
            m["date"] = date
        if status is not None:
            if status not in MILESTONE_STATUS:
                raise BaselineError(f"Status is one of {', '.join(MILESTONE_STATUS)}.")
            m["status"] = status
        if order is not None and order != i:
            latest = self._latest_used_index(state)
            used = self._used(state)
            if m["id"] in used:
                raise BaselineConflict(f"'{m['name']}' has baselines and cannot be moved.")
            if order <= latest:
                raise BaselineConflict("A milestone cannot be moved before a milestone that already has baselines.")
            ms.pop(i)
            ms.insert(max(0, min(order, len(ms))), m)
        for k, x in enumerate(ms):
            x["order"] = k
        state["milestones"] = ms
        self._save(project_id, state)
        return state

    def delete_milestone(self, project_id: str, milestone_id: str) -> dict:
        state = self.load(project_id)
        m = next((m for m in state["milestones"] if m["id"] == milestone_id), None)
        if not m:
            raise BaselineError("Unknown milestone.")
        if m["id"] in self._used(state):
            raise BaselineConflict(f"'{m['name']}' has baselines and cannot be deleted.")
        state["milestones"] = [x for x in self._ordered(state) if x["id"] != milestone_id]
        for k, x in enumerate(state["milestones"]):
            x["order"] = k
        self._save(project_id, state)
        return state

    def default_milestones(self, project_id: str) -> dict:
        """A-sample, B-sample, C-sample and SOP, when the project has no milestones yet."""
        state = self.load(project_id)
        if state["milestones"]:
            raise BaselineConflict("The project already has milestones.")
        state["milestones"] = [{"id": "ms-" + uuid.uuid4().hex[:8], "name": n, "date": "", "status": "planned", "order": i}
                               for i, n in enumerate(DEFAULT_MILESTONES)]
        self._save(project_id, state)
        return state

    @staticmethod
    def _check_date(date: str) -> None:
        if not date:
            return
        try:
            datetime.strptime(date, "%Y-%m-%d")
        except ValueError:
            raise BaselineError("Give the date as YYYY-MM-DD.") from None

    # ---- gates
    def gates(self, project_id: str) -> list[dict]:
        from app.services import progress
        return progress.syseng_gates(self._dir(project_id))

    # ---- baselines
    def latest(self, state: dict, approved_only: bool = False, include_rejected: bool = False) -> dict | None:
        """The highest version: approved only, or any not rejected (a rejected baseline is kept for the audit only);
        ``include_rejected`` for numbering, so a rejected baseline's version is never used again."""
        bs = [b for b in state["baselines"]
              if (not approved_only or b.get("status") == "approved") and (include_rejected or b.get("status") != "rejected")]
        return max(bs, key=lambda b: _vkey(b.get("version", ""))) if bs else None

    def next_version(self, state: dict, kind: str = "minor") -> str:
        last = self.latest(state, include_rejected=True)
        if not last:
            return "1.0"
        major, minor = _vkey(last["version"])
        return f"{major + 1}.0" if kind == "major" else f"{major}.{minor + 1}"

    def create(self, project_id: str, milestone_id: str, reason: str, kind: str = "minor", reviewer: str = "",
               waiver: str = "", by: str = "", version: str = "", by_id: str = "") -> dict:
        state = self.load(project_id)
        reason = (reason or "").strip()[:500]
        if not reason:
            raise BaselineError("Say why this baseline is taken.")
        if kind not in ("minor", "major"):
            raise BaselineError("The kind is minor or major.")
        ms = self.milestones_view(state)
        m = next((x for x in ms if x["id"] == milestone_id), None)
        if not m:
            raise BaselineError("Choose the milestone this baseline belongs to." if ms else
                                "Add the project's milestones in Project setup first.")
        if not m["open"]:
            latest_m = next((x for x in ms if x["order"] == self._latest_used_index(state)), None)
            raise BaselineConflict(
                f"'{m['name']}' is closed for new baselines: milestones only move forward"
                + (f" (the latest baseline is in '{latest_m['name']}')." if latest_m and m["order"] < latest_m["order"] else "."))
        if any(b.get("status") == "review" for b in state["baselines"]):
            raise BaselineConflict("A baseline is in review: approve or reject it before taking the next one.")
        gates = self.gates(project_id)
        failing = [g for g in gates if not g["ok"]]
        waiver = (waiver or "").strip()[:1000]
        if failing and not waiver:
            raise BaselineConflict("System Engineering is not complete: "
                                   + "; ".join(f"{g['label']} {g['percent']} % ({g['text']})" for g in failing)
                                   + ". Finish it, or give a waiver.")
        ver = self.next_version(state, kind)
        if version:
            if not re.fullmatch(r"\d+\.\d+", version):
                raise BaselineError("Give the version as <major>.<minor>.")
            last = self.latest(state, include_rejected=True)
            if last and _vkey(version) <= _vkey(last["version"]):
                raise BaselineConflict(f"The version must be higher than v{last['version']}.")
            ver = version
        nums = [int(b["id"][3:]) for b in state["baselines"] if re.fullmatch(r"BL-\d+", b.get("id", ""))]
        bid = f"BL-{(max(nums) + 1) if nums else 1:03d}"
        files, frozen = self._freeze(project_id, bid)
        items = items_of(self.snapshot_dir(project_id, bid))
        b = {"id": bid, "version": ver, "label": f"SYS-BL v{ver}", "milestoneId": milestone_id, "status": "review",
             "kind": kind, "reason": reason, "reviewer": (reviewer or "").strip()[:80], "createdBy": (by or "")[:80],
             "createdById": (by_id or "")[:80], "signatures": [],
             "createdAt": _now(), "approvedBy": "", "approvedAt": "", "comment": "",
             "waiver": waiver if failing else "", "gates": gates, "files": files, "frozen": frozen, "items": items,
             "reprogramming": {k: v for k, v in reprogramming_summary(self.snapshot_dir(project_id, bid)).items() if k != "content"}}
        state["baselines"].append(b)
        # the milestone is now the active one; planned milestones before it close (forward only)
        for x in state["milestones"]:
            if x["id"] == milestone_id and x.get("status") == "planned":
                x["status"] = "active"
        self._save(project_id, state)
        return b

    def _store_file(self, project_id: str, src: Path) -> tuple[str, int] | None:
        """Keep one read-only copy of a file per content (``baselines/_files/<sha256>``); (sha256, size) or None."""
        try:
            if not src.is_file() or src.stat().st_size > MAX_COPY:
                return None
            data = src.read_bytes()
        except OSError:
            return None
        sha = _sha(data)
        store = self._dir(project_id) / FOLDER / STORE
        store.mkdir(parents=True, exist_ok=True)
        target = store / sha
        if not target.is_file():
            tmp = store / (sha + ".tmp")
            tmp.write_bytes(data)
            tmp.replace(target)
        return sha, len(data)

    def _freeze(self, project_id: str, bid: str) -> tuple[dict[str, str], list[dict]]:
        """Copy the System Engineering inputs into the baseline's folder; also keep the requirement documents and the
        network / diagnostic files themselves. -> (file -> sha256, frozen files [{kind, name, sha256, size, ...}])."""
        src = self._dir(project_id)
        dst = self.snapshot_dir(project_id, bid)
        if dst.exists():
            shutil.rmtree(dst, ignore_errors=True)
        dst.mkdir(parents=True)
        files: dict[str, str] = {}
        frozen: list[dict] = []
        for name in SNAP_FILES:
            p = src / name
            if p.is_file():
                data = p.read_bytes()
                (dst / name).write_bytes(data)
                files[name] = _sha(data)
        # the requirement documents as imported (their untouched originals in blobs/)
        for doc in _list(_read(src / "documents.json")):
            if not isinstance(doc, dict) or not doc.get("id") or not doc.get("filename"):
                continue
            got = self._store_file(project_id, src / "blobs" / f"{doc['id']}__{doc['filename']}")
            if got:
                frozen.append({"kind": "document", "name": doc["filename"], "sha256": got[0], "size": got[1],
                               "version": doc.get("version", 1), "detail": f"version {doc.get('version', 1)}"})
        nets = _networks(src)
        if nets:
            for n in nets:
                p = Path(n.pop("path", "") or "")
                got = self._store_file(project_id, p) if str(p) not in ("", ".") else None
                if got:
                    n["sha256"], n["store"] = got[0], got[0]
                    files[f"{STORE}/{got[0]}"] = got[0]
                    frozen.append({"kind": "network", "name": n["name"], "sha256": got[0], "size": got[1],
                                   "fileKind": n.get("kind", ""), "channel": n.get("channel", ""),
                                   "detail": " ".join(x for x in (n.get("kind", "").upper(), n.get("channel", "")) if x)})
            (dst / "networks.json").write_text(json.dumps(nets, indent=1), encoding="utf-8")
            files["networks.json"] = _sha((dst / "networks.json").read_bytes())
        (dst / "frozen.json").write_text(json.dumps(frozen, indent=1), encoding="utf-8")
        return files, frozen

    def frozen_files(self, project_id: str, baseline_id: str) -> list[dict]:
        """The documents and network files a baseline froze (read-only copies), with their sha256."""
        state = self.load(project_id)
        b = next((x for x in state["baselines"] if x["id"] == baseline_id), None)
        if not b:
            raise BaselineError("Unknown baseline.")
        rows = b.get("frozen")
        if rows is None:                 # a baseline taken before the files were kept: what its folder has
            rows = _list(_read(self.snapshot_dir(project_id, baseline_id) / "frozen.json"))
        store = self._dir(project_id) / FOLDER / STORE
        return [{**r, "available": (store / r["sha256"]).is_file()} for r in rows if isinstance(r, dict) and r.get("sha256")]

    def frozen_path(self, project_id: str, baseline_id: str, sha: str) -> tuple[Path, str]:
        """The read-only copy of one frozen file of the baseline -> (path, file name). Only files of that baseline."""
        if not re.fullmatch(r"[0-9a-f]{64}", sha or ""):
            raise BaselineError("Unknown file.")
        row = next((r for r in self.frozen_files(project_id, baseline_id) if r["sha256"] == sha), None)
        p = self._dir(project_id) / FOLDER / STORE / sha
        if not row or not p.is_file():
            raise BaselineError("That file is not kept in this baseline.")
        return p, row["name"]

    def network_files(self, project_id: str, baseline_id: str) -> list[dict]:
        """The network files frozen in a baseline: [{name, kind, channel, node, path}] (path = the read-only copy)."""
        d = self.snapshot_dir(project_id, baseline_id)
        out = []
        for n in _list(_read(d / "networks.json")):
            if not isinstance(n, dict) or not n.get("name"):
                continue
            path = ""
            if n.get("store") and (self._dir(project_id) / FOLDER / STORE / n["store"]).is_file():
                path = str(self._dir(project_id) / FOLDER / STORE / n["store"])
            elif n.get("copy") and (d / n["copy"]).is_file():          # baselines of the first version
                path = str(d / n["copy"])
            out.append({"name": n["name"], "kind": n.get("kind", ""), "channel": n.get("channel", ""),
                        "node": n.get("node", ""), "path": path})
        return out

    # ---- electronic sign-off
    def settings(self, project_id: str) -> dict:
        return {**DEFAULT_SETTINGS, **_dict(self.load(project_id).get("settings"))}

    def set_settings(self, project_id: str, approver_differs: bool | None = None) -> dict:
        state = self.load(project_id)
        cur = {**DEFAULT_SETTINGS, **_dict(state.get("settings"))}
        if approver_differs is not None:
            cur["approverDiffers"] = bool(approver_differs)
        state["settings"] = cur
        self._save(project_id, state)
        return cur

    def _file_path(self, project_id: str, bid: str, key: str) -> Path:
        if key.startswith(STORE + "/"):
            return self._dir(project_id) / FOLDER / key
        return self.snapshot_dir(project_id, bid) / key

    def fingerprint(self, project_id: str, b: dict) -> str:
        """The baseline's content fingerprint, worked out again from what is on disk: the items of its frozen folder and
        the sha256 of every frozen file. A change to any frozen file changes it."""
        bid = b["id"]
        items = items_of(self.snapshot_dir(project_id, bid))
        files = {}
        for key in sorted((b.get("files") or {}).keys()):
            p = self._file_path(project_id, bid, key)
            files[key] = _sha(p.read_bytes()) if p.is_file() else "missing"
        for r in b.get("frozen") or []:
            p = self._dir(project_id) / FOLDER / STORE / r.get("sha256", "")
            files[f"{STORE}/{r.get('sha256', '')}"] = _sha(p.read_bytes()) if p.is_file() else "missing"
        return _hash_obj({"baseline": bid, "items": {k: v["h"] for k, v in sorted(items.items())}, "files": files})

    @staticmethod
    def signature_hash(bid: str, fingerprint: str, signer_id: str, meaning: str, at: str) -> str:
        return _sha(f"{bid}|{fingerprint}|{signer_id}|{meaning}|{at}".encode("utf-8"))

    @staticmethod
    def _seal(rec: dict) -> str:
        """An HMAC with the studio's own secret over the whole record: an edited record (name, time, comment) no
        longer matches. Not a certificate: whoever holds the server's secret could make one."""
        import hmac as _hmac

        from app.services import auth_service as auth
        body = json.dumps({k: v for k, v in rec.items() if k != "seal"}, sort_keys=True, ensure_ascii=False).encode("utf-8")
        return _hmac.new(auth._secret(), body, hashlib.sha256).hexdigest()

    def sign(self, project_id: str, baseline_id: str, meaning: str, user: dict | None = None, password: str = "",
             comment: str = "", name: str = "") -> dict:
        """Sign a baseline in review: Reviewed (a signature, the baseline stays in review), Approved (it becomes the
        approved baseline) or Rejected (kept for the audit, never used downstream; a reason is needed). The signer
        types their password again (with sign-in off: their name). Signatures are only ever added."""
        from app.services import auth_service as auth
        if meaning not in MEANINGS:
            raise BaselineError("The meaning is Reviewed, Approved or Rejected.")
        comment = (comment or "").strip()[:1000]
        if meaning == "rejected" and not comment:
            raise BaselineError("Give the reason for rejecting the baseline.")
        state = self.load(project_id)
        b = next((x for x in state["baselines"] if x["id"] == baseline_id), None)
        if not b:
            raise BaselineError("Unknown baseline.")
        if b.get("status") != "review":
            raise BaselineConflict(f"{b['label']} is {b.get('status')}: a signed baseline never changes.")
        if auth.enabled():
            if not user:
                raise PermissionError("Sign in to sign a baseline.")
            try:
                auth.verify(user["username"], password or "")
            except auth.AuthError as e:
                raise PermissionError(f"The signature was not made: {e}") from e
            signer_id, signer_name, role, method = user["username"], user.get("name") or user["username"], user.get("role", "engineer"), "password"
        else:
            signer_name = (name or "").strip()[:80]
            if not signer_name:
                raise BaselineError("Type your name to sign (sign-in is off on this studio, so no password is asked).")
            signer_id, role, method = signer_name.lower(), "local", "name typed (sign-in off)"
        if meaning in ("approved", "rejected"):
            if not self.may_approve(project_id, b, user):
                raise PermissionError(f"Only the named reviewer, the project's owner or the administrator signs {MEANINGS[meaning]}.")
        if meaning == "approved" and self.settings(project_id)["approverDiffers"]:
            creator = {(b.get("createdById") or "").lower(), (b.get("createdBy") or "").lower()} - {""}
            if {signer_id.lower(), signer_name.lower()} & creator:
                raise PermissionError("This project asks for an approver other than the baseline's creator.")
        at = _now()
        fp = self.fingerprint(project_id, b)
        sigs = [x for y in state["baselines"] for x in (y.get("signatures") or [])]
        rec = {"id": f"SIG-{len(sigs) + 1:03d}", "baselineId": b["id"], "label": b["label"], "signerId": signer_id,
               "signerName": signer_name, "role": role, "meaning": meaning, "comment": comment, "at": at, "method": method,
               "fingerprint": fp, "hash": self.signature_hash(b["id"], fp, signer_id, meaning, at)}
        rec["seal"] = self._seal(rec)
        b.setdefault("signatures", []).append(rec)
        if meaning == "approved":
            b.update(status="approved", approvedBy=signer_name, approvedAt=at, comment=comment)
        elif meaning == "rejected":
            b.update(status="rejected", rejectedBy=signer_name, rejectedAt=at, rejectReason=comment)
        self._save(project_id, state)
        try:
            from app.models.audit import AuditCategory, AuditEvent
            from app.services.audit_service import AuditService
            AuditService(data_dir=self.data_dir).log(project_id, AuditEvent(
                actor=signer_name, role=role, category=AuditCategory.APPROVAL,
                action=f"Signed {b['label']}: {MEANINGS[meaning]}",
                detail=f"{rec['id']} · {method} · hash {rec['hash'][:16]}…" + (f" · {comment}" if comment else "")))
        except Exception:  # noqa: BLE001 - the audit log must not lose the signature
            pass
        return rec

    def approve(self, project_id: str, baseline_id: str, user: dict | None = None, comment: str = "",
                password: str = "", name: str = "local") -> dict:
        """Approve = an Approved signature (kept for the callers of the first version)."""
        self.sign(project_id, baseline_id, "approved", user, password, comment, name)
        return next(x for x in self.load(project_id)["baselines"] if x["id"] == baseline_id)

    def verify(self, project_id: str, baseline_id: str) -> dict:
        """Each signature's hash and seal worked out again, and the content compared with what was signed."""
        state = self.load(project_id)
        b = next((x for x in state["baselines"] if x["id"] == baseline_id), None)
        if not b:
            raise BaselineError("Unknown baseline.")
        fp = self.fingerprint(project_id, b)
        rows = []
        for r in b.get("signatures") or []:
            hash_ok = r.get("hash") == self.signature_hash(b["id"], r.get("fingerprint", ""), r.get("signerId", ""),
                                                           r.get("meaning", ""), r.get("at", ""))
            seal_ok = r.get("seal") == self._seal(r)
            content_ok = r.get("fingerprint") == fp
            rows.append({"id": r.get("id"), "signerName": r.get("signerName"), "meaning": r.get("meaning"), "at": r.get("at"),
                         "hashOk": hash_ok, "sealOk": seal_ok, "contentOk": content_ok,
                         "valid": hash_ok and seal_ok and content_ok})
        status = ("unsigned" if not rows else "valid" if all(x["valid"] for x in rows)
                  else "changed" if any(not x["contentOk"] for x in rows) else "invalid")
        text = {"unsigned": "Not signed yet", "valid": "Signature valid",
                "changed": "Content changed after signing", "invalid": "A signature record was altered"}[status]
        return {"baselineId": b["id"], "fingerprint": fp, "status": status, "text": text, "signatures": rows}

    @staticmethod
    def may_approve(project_id: str, b: dict, user: dict | None) -> bool:
        from app.services import auth_service as auth
        if not auth.enabled():
            return True
        if not user:
            return False
        if user.get("role") == "admin" or auth.owners().get(project_id) == user.get("username"):
            return True
        rv = (b.get("reviewer") or "").strip().lower()
        return bool(rv) and rv in {(user.get("username") or "").lower(), (user.get("name") or "").lower()}

    # ---- compare
    def items_for(self, project_id: str, ref: str) -> dict[str, dict]:
        if ref == "draft":
            return items_of(self._dir(project_id))
        state = self.load(project_id)
        b = next((x for x in state["baselines"] if x["id"] == ref), None)
        if not b:
            raise BaselineError(f"Unknown baseline: {ref}")
        return b.get("items") or items_of(self.snapshot_dir(project_id, ref))

    def compare(self, project_id: str, a: str, b: str = "draft") -> dict:
        out = diff_items(self.items_for(project_id, a), self.items_for(project_id, b))
        state = self.load(project_id)
        name = {x["id"]: x["label"] for x in state["baselines"]}
        out.update(fromId=a, toId=b, fromLabel=name.get(a, "Live draft" if a == "draft" else a),
                   toLabel=name.get(b, "Live draft" if b == "draft" else b))
        return out

    def draft_changed(self, project_id: str, state: dict | None = None) -> dict | None:
        """What changed in the live draft since the latest baseline (None: no baseline yet)."""
        state = state or self.load(project_id)
        last = self.latest(state)
        if not last:
            return None
        d = diff_items(last.get("items") or {}, items_of(self._dir(project_id)))
        return {"since": last["id"], "label": last["label"], "added": d["added"], "changed": d["changed"],
                "removed": d["removed"], "any": bool(d["added"] or d["changed"] or d["removed"])}

    # ---- downstream stages
    def stage_baseline(self, project_id: str, stage: str) -> str | None:
        """The baseline the stage works on (Hardware Design 'hwdesign', Software Design 'swdesign', V&V 'vv'),
        or None when it has none (a project without baselines works on the live draft, as before)."""
        if stage not in STAGES:
            return None
        try:
            entry = self.load(project_id)["stages"].get(stage)
        except BaselineError:
            return None
        return (entry or {}).get("baselineId") or None

    def label(self, project_id: str, baseline_id: str) -> str:
        b = next((x for x in self.load(project_id)["baselines"] if x["id"] == baseline_id), None)
        return b["label"] if b else baseline_id

    def select_stage(self, project_id: str, stage: str, baseline_id: str, reason: str, by: str = "") -> dict:
        if stage not in STAGES:
            raise BaselineError(f"Unknown stage: {stage}")
        state = self.load(project_id)
        b = next((x for x in state["baselines"] if x["id"] == baseline_id), None)
        if not b:
            raise BaselineError("Unknown baseline.")
        if b["status"] != "approved":
            raise BaselineConflict(f"{b['label']} is not approved yet: a stage works only on an approved baseline.")
        cur_id = (state["stages"].get(stage) or {}).get("baselineId")
        cur = next((x for x in state["baselines"] if x["id"] == cur_id), None)
        if cur and cur["id"] == b["id"]:
            raise BaselineConflict(f"{STAGE_LABEL[stage]} already works on {b['label']}.")
        if cur and _vkey(b["version"]) < _vkey(cur["version"]):
            raise BaselineConflict(f"{STAGE_LABEL[stage]} works on {cur['label']} and cannot go back to {b['label']}.")
        reason = (reason or "").strip()[:500]
        if cur and not reason:
            raise BaselineError("Say why the stage moves to the newer baseline (it is recorded as a change request).")
        nums = [int(c["id"][3:]) for c in state["crs"] if re.fullmatch(r"CR-\d+", c.get("id", ""))]
        cr = {"id": f"CR-{(max(nums) + 1) if nums else 1:03d}", "stage": stage, "from": cur["id"] if cur else "",
              "fromLabel": cur["label"] if cur else "", "to": b["id"], "toLabel": b["label"],
              "reason": reason or "First baseline for this stage", "by": (by or "")[:80], "at": _now()}
        state["crs"].append(cr)
        state["stages"][stage] = {"baselineId": b["id"], "at": cr["at"], "by": cr["by"], "cr": cr["id"]}
        self._save(project_id, state)
        return cr

    def selection_for(self, project_id: str, baseline_id: str):
        """The frozen hardware selection of a baseline, and its ASIL target (None when the project information did
        not state one): (EcuSelection | None, asil | None)."""
        from app.models.ecu_select import EcuSelection
        d = self.snapshot_dir(project_id, baseline_id)
        raw = _read(d / "ecu_selection.json")
        sel = EcuSelection.model_validate(raw) if isinstance(raw, dict) else None
        asil = _dict(_dict(_read(d / "info.json")).get("compliance")).get("asil") or None
        return sel, asil

    def applications_for(self, project_id: str, baseline_id: str, hardware=None):
        """The features (application set) frozen in a baseline, enriched with the frozen hardware like the live view;
        None when the baseline kept no features."""
        from app.models.applications import ApplicationSet
        from app.services import app_blocks
        p = self.snapshot_dir(project_id, baseline_id) / "applications.json"
        if not p.is_file():
            return None
        try:
            data = ApplicationSet.model_validate_json(p.read_text(encoding="utf-8"))
        except ValueError:
            return None
        return app_blocks._enrich(data, hardware)

    def stage_selection(self, project_id: str, stage: str):
        """(EcuSelection, asil, baseline id) of the stage's baseline, or None when the stage has none."""
        bid = self.stage_baseline(project_id, stage)
        if not bid:
            return None
        sel, asil = self.selection_for(project_id, bid)
        return sel, asil, bid

    # ---- the page's view
    def view(self, project_id: str) -> dict:
        state = self.load(project_id)
        ms = self.milestones_view(state)
        mname = {m["id"]: m["name"] for m in ms}
        latest = self.latest(state)
        latest_ok = self.latest(state, approved_only=True)
        used_by: dict[str, list[str]] = {}
        for s, e in state["stages"].items():
            if e and e.get("baselineId"):
                used_by.setdefault(e["baselineId"], []).append(s)
        baselines = []
        for b in sorted(state["baselines"], key=lambda x: _vkey(x.get("version", "")), reverse=True):
            row = {k: v for k, v in b.items() if k not in ("items",)}
            row["milestone"] = mname.get(b.get("milestoneId"), "")
            row["latest"] = bool(latest and b["id"] == latest["id"])
            row["superseded"] = b.get("status") == "approved" and bool(latest_ok) and b["id"] != latest_ok["id"]
            row["signatures"] = [{k: v for k, v in x.items() if k != "seal"} for x in b.get("signatures") or []]
            row["usedBy"] = used_by.get(b["id"], [])
            row["itemCount"] = len(b.get("items") or {})
            baselines.append(row)
        stages = {}
        for s in STAGES:
            e = state["stages"].get(s) or None
            cur = next((b for b in state["baselines"] if e and b["id"] == e.get("baselineId")), None)
            newer = latest_ok if latest_ok and (not cur or _vkey(latest_ok["version"]) > _vkey(cur["version"])) else None
            stages[s] = {"label": STAGE_LABEL[s], "baselineId": cur["id"] if cur else None,
                         "baselineLabel": cur["label"] if cur else "", "milestone": mname.get(cur["milestoneId"], "") if cur else "",
                         "at": (e or {}).get("at", ""), "newer": newer["id"] if newer else None,
                         "newerLabel": newer["label"] if newer else ""}
        gates = self.gates(project_id)
        latest_used = self._latest_used_index(state)
        return {
            "milestones": ms,
            "baselines": baselines,
            "stages": stages,
            "crs": list(reversed(state["crs"])),
            "draftChangedSinceLatest": self.draft_changed(project_id, state),
            "gates": gates,
            "gatesOk": all(g["ok"] for g in gates),
            "inReview": next((b["id"] for b in state["baselines"] if b.get("status") == "review"), None),
            "nextVersion": {"minor": self.next_version(state, "minor"), "major": self.next_version(state, "major")},
            "latestMilestoneId": next((m["id"] for m in ms if m["order"] == latest_used), None),
            "settings": {**DEFAULT_SETTINGS, **_dict(state.get("settings"))},
            "reprogramming": {k: v for k, v in reprogramming_summary(self._dir(project_id)).items() if k != "content"},
        }

    def progress(self, project_id: str) -> dict:
        """Counts for the Baseline area's progress: no baseline 0; any change in the draft since the latest 50;
        the latest in review 90; the latest approved and nothing changed since 100."""
        try:
            state = self.load(project_id)
        except BaselineError:
            return {"count": 0}
        last = self.latest(state)
        if not last:
            return {"count": 0}
        changed = self.draft_changed(project_id, state) or {}
        return {"count": len(state["baselines"]), "latest": last["label"], "status": last.get("status"),
                "draftChanged": bool(changed.get("any"))}


# words that say which downstream stage a question or task is about
_STAGE_WORDS = {
    "hwdesign": r"hardware design|hardware architecture|circuit|schematic|pcb|layout|\bbom\b|bill of materials",
    "swdesign": r"software design|k-?stack|\bide\b|workspace|\bbuild\b|\bbsw\b|\bswc\b|mcal|autosar|flash(ing)?\b|release",
    "vv": r"\bv&v\b|validation|verification|test (bench|environment|spec)|\bbench\b|\bhil\b|canoe|veh-?sim|automation",
}
AREA_STAGE = {"hwspec": "hwdesign", "hwarch": "hwdesign", "circuit": "hwdesign", "schematic": "hwdesign", "pcb": "hwdesign", "pcblayout": "hwdesign",
              "bom": "hwdesign", "swspec": "swdesign", "kstack": "swdesign", "ide": "swdesign", "build": "swdesign", "release": "swdesign",
              "flashing": "swdesign", "testenv": "vv", "vvspec": "vv", "testspec": "vv", "swvalidation": "vv", "flash": "vv", "automation": "vv",
              "reportanalysis": "vv", "delivery": "vv"}


def stage_of(area: str | None = None, text: str = "") -> str | None:
    """The downstream stage an open area (or, failing that, a question / task) is about; None: none of them."""
    if area:
        if area in STAGES:
            return area
        if area in AREA_STAGE:
            return AREA_STAGE[area]
        if area.startswith("phase:") and area[6:] in STAGES:
            return area[6:]
    low = (text or "").lower()
    hits = [s for s, pat in _STAGE_WORDS.items() if re.search(pat, low)]
    return hits[0] if len(hits) == 1 else None


def baseline_context(project_id: str, stage: str | None = None, data_dir: Path | None = None) -> str:
    """For the project chat and the AI agent: which baseline each downstream stage works on, and - when the question is
    about one stage that has a baseline - that the answer must use its frozen System Engineering data. '' without
    baselines."""
    svc = BaselineService(data_dir)
    try:
        state = svc.load(project_id)
    except BaselineError:
        return ""
    if not state["baselines"]:
        return ""
    label = {b["id"]: b["label"] for b in state["baselines"]}
    lines = ["System Engineering baselines (a baseline is a frozen, read-only copy of System Engineering; the live "
             "System Engineering is the draft):"]
    for s in STAGES:
        bid = (state["stages"].get(s) or {}).get("baselineId")
        lines.append(f"- {STAGE_LABEL[s]} works on {label.get(bid, bid)}." if bid else
                     f"- {STAGE_LABEL[s]} has no baseline selected: it works on the live draft.")
    last = svc.latest(state)
    if last:
        ch = svc.draft_changed(project_id, state) or {}
        lines.append(f"Latest baseline: {last['label']} ({'approved' if last.get('status') == 'approved' else 'in review'})"
                     + ("; the live draft has changed since." if ch.get("any") else "; the live draft is the same."))
    bid = (state["stages"].get(stage) or {}).get("baselineId") if stage else None
    if bid:
        sel, asil = svc.selection_for(project_id, bid)
        lines.append(f"This question is about {STAGE_LABEL[stage]}, which works on {label.get(bid, bid)}. Use that "
                     f"baseline's frozen data, not the live draft. Its frozen files are in studio_data:{FOLDER}/{bid}/ "
                     f"(ecu_selection.json, requirements.json, applications.json, networks.json …). Changes to System "
                     f"Engineering itself still go to the live draft files, never into {FOLDER}/.")
        if sel is not None:
            hw = sel.hardware
            lines.append(f"Frozen in {label.get(bid, bid)}: ECU {sel.ecuName}, board {sel.variantName or '-'}, MCU {sel.mcu or '-'}"
                         + (f", ASIL {asil}" if asil else "") + f"; {len(hw.signals)} H/W signals, "
                         f"{len(hw.canChannels)} CAN, {len(hw.linChannels)} LIN.")
            if hw.signals:
                lines.append("Frozen H/W signals: " + ", ".join(
                    f"{x.name} ({x.kind})" for x in hw.signals[:60]) + ".")
    return "\n".join(lines)


class StageSelections:
    """An EcuSelectService that reads a downstream stage's baseline instead of the live draft when the stage has one
    (``get``); everything else (catalogue, writes) goes to the live service unchanged."""

    def __init__(self, live, stage: str, baselines: BaselineService | None = None) -> None:
        self._live = live
        self._stage = stage
        self._baselines = baselines or BaselineService(getattr(live, "data_dir", None))

    def __getattr__(self, name: str):
        return getattr(self._live, name)

    def baseline(self, project_id: str) -> str | None:
        return self._baselines.stage_baseline(project_id, self._stage)

    def get(self, project_id: str):
        try:
            got = self._baselines.stage_selection(project_id, self._stage)
        except (BaselineError, ValueError):
            got = None
        if got and got[0] is not None:
            return got[0]
        return self._live.get(project_id)
