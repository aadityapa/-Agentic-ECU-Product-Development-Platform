"""Hardware architecture: the engineer's decision on every point (KARNEX 2026-12-08: "In hw architecture also every point
user acceptance needed like accept or include likewise").

Each point of the architecture (an element, an interface, a power mode, the chosen MCU and each alternative of the trade
study, a design decision, a budget, a safety measure) is Accepted, Included (an alternative or an optional point the
engineer takes in) or Excluded with a reason. Accepting an alternative of the trade study accepts it as evaluated and not
chosen (KARNEX, 2026-12-09: "all accepts for each steps"), so every point can be accepted in one go. A decision keeps a hash of the point as it read: when the design is
generated again and the point changed, it is to decide again. Approving the architecture needs every point decided.
Kept in ``<data>/<project>/hw_arch_decisions.json``.
"""
from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import settings

_LOCK = threading.Lock()
FILE = "hw_arch_decisions.json"
DECISIONS = ("accept", "include", "exclude")


class HwArchError(ValueError):
    pass


def _h(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def points(d) -> list[dict]:
    """Every point of the architecture to decide on. kind "item" (accept / exclude) or "option" (include / exclude)."""
    out = []

    def add(pid: str, section: str, text: str, kind: str = "item") -> None:
        out.append({"id": pid, "section": section, "text": text, "kind": kind, "hash": _h(text)})

    for e in d.elements:
        add(e.id, "Elements", f"{e.name}: {e.responsibility}")
    for i in d.interfaces:
        add(i.id, "Interfaces", f"{i.between} — {i.characteristics}")
    for m in d.modes:
        add(f"MODE-{m.mode}", "Power modes", f"{m.mode}: {m.supplies}; {m.current}; {m.entry}")
    for c in d.mcuStudy.candidates:
        add(f"MCU-{c.part}", "MCU trade study", f"{c.part} ({c.vendor}) score {c.total}{': ' + c.notes if c.notes else ''}",
            "item" if c.chosen else "option")
    for n, t in enumerate(d.decisions, 1):
        add(f"DEC-{n:02d}", "Design decisions", t)
    for b in d.budgets:
        add(f"BUD-{b.resource}", "Budgets", f"{b.resource}: {b.used} of {b.available} ({b.reservePct} % reserve){' — ' + b.note if b.note else ''}")
    for n, s in enumerate(d.safety, 1):
        add(f"SAF-{n:02d}", "Safety", f"{s.topic}: {s.measure} ({s.standard})")
    return out


class HwArchService:
    def __init__(self, data_dir: Path | None = None):
        self.data_dir = Path(data_dir or settings.data_dir)

    def _file(self, project_id: str) -> Path:
        return self.data_dir / project_id / FILE

    def _load(self, project_id: str) -> dict:
        try:
            return dict(json.loads(self._file(project_id).read_text(encoding="utf-8")) or {})
        except (OSError, ValueError):
            return {}

    def _save(self, project_id: str, st: dict) -> None:
        with _LOCK:
            f = self._file(project_id)
            f.parent.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(st, indent=1, ensure_ascii=False), encoding="utf-8")
            tmp.replace(f)

    def view(self, project_id: str, design) -> dict:
        if not design:
            return {"points": [], "undecided": 0, "decided": 0, "sections": {}, "open": []}
        st = self._load(project_id)
        pts = points(design)
        for p in pts:
            dcs = st.get(p["id"])
            if dcs and dcs.get("hash") == p["hash"]:
                p["decision"] = dcs
            else:
                p["decision"] = None
                p["changed"] = bool(dcs)
        und = sum(1 for p in pts if not p["decision"])
        sections: dict[str, dict] = {}
        for p in pts:
            sec = sections.setdefault(p["section"], {"total": 0, "decided": 0, "open": []})
            sec["total"] += 1
            if p["decision"]:
                sec["decided"] += 1
            else:
                sec["open"].append(p["id"])
        return {"points": pts, "undecided": und, "decided": len(pts) - und, "sections": sections,
                "open": [p["id"] for p in pts if not p["decision"]]}

    def decide(self, project_id: str, design, ids: list[str], decision: str, reason: str = "", by: str = "") -> dict:
        if not design:
            raise HwArchError("No hardware architecture yet.")
        if decision not in DECISIONS + ("",):
            raise HwArchError("Accept, include or exclude (with a reason).")
        if decision == "exclude" and not reason.strip():
            raise HwArchError("Say why the point is excluded.")
        pts = {p["id"]: p for p in points(design)}
        st = self._load(project_id)
        for pid in ids:
            p = pts.get(pid)
            if not p:
                raise HwArchError(f"Unknown point: {pid}")
            if decision == "include" and p["kind"] != "option":
                raise HwArchError(f"{pid} is part of the architecture: accept it or exclude it.")
            if not decision:
                st.pop(pid, None)
            else:
                st[pid] = {"decision": decision, "reason": reason.strip()[:500] if decision == "exclude" else "",
                           "hash": p["hash"], "by": by[:80], "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        self._save(project_id, st)
        return self.view(project_id, design)
