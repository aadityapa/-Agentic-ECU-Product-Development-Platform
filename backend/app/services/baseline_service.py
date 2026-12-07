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
STAGES = ("hwdesign", "swdesign", "vv")
STAGE_LABEL = {"hwdesign": "Hardware Design", "swdesign": "Software Design", "vv": "Validation & Verification"}
MILESTONE_STATUS = ("planned", "active", "closed")
DEFAULT_MILESTONES = ("A-sample", "B-sample", "C-sample", "SOP")

# the System Engineering inputs that a baseline freezes (paths relative to the project folder)
SNAP_FILES = ("ecu_selection.json", "requirements.json", "documents.json", "analysis.json", "issues.json",
              "applications.json", "architecture.json", "ecu_arch.json", "info.json", "questionnaire.json",
              "wizard_draft.json", "peripheral_settings.json", "traceability.json")
MAX_COPY = 50 * 1024 * 1024
# which downstream stage a kind of item affects
IMPACT = {"req": ("hwdesign", "swdesign", "vv"), "sig": ("hwdesign", "swdesign", "vv"), "net": ("swdesign", "vv"),
          "fn": ("swdesign", "vv"), "board": ("hwdesign", "swdesign"), "doc": ("hwdesign", "swdesign", "vv"),
          "arch": ("swdesign",), "asil": ("hwdesign", "vv"), "chan": ("hwdesign", "swdesign", "vv")}
KIND_LABEL = {"req": "Requirement", "sig": "Signal", "net": "Network file", "fn": "Feature", "board": "Board",
              "doc": "Document", "arch": "Architecture", "asil": "ASIL", "chan": "Bus channel"}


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
    return out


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
                    "path": f.get("path") or ""})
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
    def latest(self, state: dict, approved_only: bool = False) -> dict | None:
        bs = [b for b in state["baselines"] if not approved_only or b.get("status") == "approved"]
        return max(bs, key=lambda b: _vkey(b.get("version", ""))) if bs else None

    def next_version(self, state: dict, kind: str = "minor") -> str:
        last = self.latest(state)
        if not last:
            return "1.0"
        major, minor = _vkey(last["version"])
        return f"{major + 1}.0" if kind == "major" else f"{major}.{minor + 1}"

    def create(self, project_id: str, milestone_id: str, reason: str, kind: str = "minor", reviewer: str = "",
               waiver: str = "", by: str = "", version: str = "") -> dict:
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
            raise BaselineConflict("A baseline is in review: approve it before taking the next one.")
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
            last = self.latest(state)
            if last and _vkey(version) <= _vkey(last["version"]):
                raise BaselineConflict(f"The version must be higher than v{last['version']}.")
            ver = version
        nums = [int(b["id"][3:]) for b in state["baselines"] if re.fullmatch(r"BL-\d+", b.get("id", ""))]
        bid = f"BL-{(max(nums) + 1) if nums else 1:03d}"
        files = self._freeze(project_id, bid)
        items = items_of(self.snapshot_dir(project_id, bid))
        b = {"id": bid, "version": ver, "label": f"SYS-BL v{ver}", "milestoneId": milestone_id, "status": "review",
             "kind": kind, "reason": reason, "reviewer": (reviewer or "").strip()[:80], "createdBy": (by or "")[:80],
             "createdAt": _now(), "approvedBy": "", "approvedAt": "", "comment": "",
             "waiver": waiver if failing else "", "gates": gates, "files": files, "items": items}
        state["baselines"].append(b)
        # the milestone is now the active one; planned milestones before it close (forward only)
        for x in state["milestones"]:
            if x["id"] == milestone_id and x.get("status") == "planned":
                x["status"] = "active"
        self._save(project_id, state)
        return b

    def _freeze(self, project_id: str, bid: str) -> dict[str, str]:
        src = self._dir(project_id)
        dst = self.snapshot_dir(project_id, bid)
        if dst.exists():
            shutil.rmtree(dst, ignore_errors=True)
        dst.mkdir(parents=True)
        files: dict[str, str] = {}
        for name in SNAP_FILES:
            p = src / name
            if p.is_file():
                data = p.read_bytes()
                (dst / name).write_bytes(data)
                files[name] = _sha(data)
        nets = _networks(src)
        if nets:
            (dst / "networks").mkdir()
            for n in nets:
                p = Path(n.pop("path", "") or "")
                try:
                    if p.is_file() and p.stat().st_size <= MAX_COPY:
                        safe = re.sub(r"[^A-Za-z0-9._-]", "_", f"{n.get('kind', '')}__{n['name']}")
                        shutil.copyfile(p, dst / "networks" / safe)
                        n["copy"] = f"networks/{safe}"
                        files[n["copy"]] = n["sha256"]
                except OSError:
                    pass
            (dst / "networks.json").write_text(json.dumps(nets, indent=1), encoding="utf-8")
            files["networks.json"] = _sha((dst / "networks.json").read_bytes())
        return files

    def approve(self, project_id: str, baseline_id: str, user: dict | None = None, comment: str = "") -> dict:
        state = self.load(project_id)
        b = next((x for x in state["baselines"] if x["id"] == baseline_id), None)
        if not b:
            raise BaselineError("Unknown baseline.")
        if b["status"] == "approved":
            raise BaselineConflict(f"{b['label']} is approved already; an approved baseline never changes.")
        if not self.may_approve(project_id, b, user):
            raise PermissionError("Only the named reviewer, the project's owner or the administrator approves a baseline.")
        b.update(status="approved", approvedBy=((user or {}).get("name") or (user or {}).get("username") or "local")[:80],
                 approvedAt=_now(), comment=(comment or "").strip()[:500])
        self._save(project_id, state)
        return b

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
