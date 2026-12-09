"""Hardware specification (Hardware Design → System specification analysis, second step; KARNEX 2026-12-08: "create the hw
specification as same as se specification flow then user again check the all hw specification like function safety,
compliances all hw emi emc standards etc and review and freeze it then as soon as we freeze it then next tab hw architecture
tab should start").

Items:
* ``requirement``: one per HW-REQ the analysis made from an accepted system requirement (spec_analysis stage
  ``hwdesign`` links ``hwr``), traced to the system requirement and allocated to architecture elements;
* ``standard``: the automotive hardware ISO / standards checklist (functional safety ISO 26262-5, ISO 16750-1…5,
  ISO 7637-2/-3, CISPR 25, ISO 11452, ISO 10605, AEC-Q100/Q101/Q200, IEC 60529, the OEM's own specification);
* ``added``: items the engineer writes.

The engineer accepts, edits (the edited text is the item from then on), adds, or excludes an item with a reason; Freeze
(name and date, no password) is possible when every item is decided and makes version 1.0, then 1.1 … A frozen version
never changes. When the requirements change afterwards (a newer System Engineering baseline synced, a requirement accepted
or generated again) the specification shows the changes and is a draft again until the next freeze. Hardware
architecture opens once a version is frozen.

Kept in ``<data>/<project>/hw_spec.json``: {decisions: {item id: {state, text, reason, by, at}}, added: [...],
versions: [{version, at, by, items, hash}]}.
"""
from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import settings

_LOCK = threading.Lock()
FILE = "hw_spec.json"
STATES = ("accepted", "edited", "excluded")

# (id, topic, standard, item) — what a hardware specification of an automotive ECU must say
STANDARDS: list[tuple[str, str, str, str]] = [
    ("STD-FS-01", "Functional safety", "ISO 26262-5", "Hardware safety requirements derived from the technical safety concept, with their ASIL."),
    ("STD-FS-02", "Functional safety", "ISO 26262-5", "Hardware architectural metrics: single-point fault metric (SPFM) and latent fault metric (LFM) targets for the ASIL."),
    ("STD-FS-03", "Functional safety", "ISO 26262-5", "Probabilistic metric for random hardware failures (PMHF) target, FMEDA to show it."),
    ("STD-FS-04", "Functional safety", "ISO 26262-5", "Safety mechanisms and their diagnostic coverage (watchdog, supply monitoring, redundant sensing, safe state)."),
    ("STD-EL-01", "Electrical loads", "ISO 16750-2", "Supply voltage range for the system voltage (12 V / 24 V): operating, jump start, reverse polarity, load dump (pulse 5b with central clamp)."),
    ("STD-EL-02", "Electrical loads", "ISO 16750-2", "Superimposed AC, slow decrease / increase, momentary drop and reset behaviour, starting profile (crank)."),
    ("STD-EL-03", "Electrical loads", "ISO 16750-2", "Short circuit to battery and ground on every input and output; open circuit; ground offset."),
    ("STD-TR-01", "Transients", "ISO 7637-2", "Conducted transients on supply lines: pulses 1, 2a, 2b, 3a, 3b at the severity level the OEM gives."),
    ("STD-TR-02", "Transients", "ISO 7637-3", "Transients coupled onto signal and bus lines (capacitive / inductive coupling clamp)."),
    ("STD-EMC-01", "EMC emissions", "CISPR 25", "Conducted and radiated emissions limits class (e.g. class 3 or 5) per frequency band."),
    ("STD-EMC-02", "EMC immunity", "ISO 11452-2 / -4", "Radiated immunity (absorber-lined chamber) and bulk current injection levels and functional performance status."),
    ("STD-ESD-01", "ESD", "ISO 10605", "ESD contact / air discharge levels on connector pins and housing, powered and unpowered."),
    ("STD-CL-01", "Climatic", "ISO 16750-4", "Operating and storage temperature range, temperature cycling and thermal shock, humidity, salt spray."),
    ("STD-ME-01", "Mechanical", "ISO 16750-3", "Vibration profile for the mounting location (e.g. passenger compartment, engine), mechanical shock, free fall."),
    ("STD-CH-01", "Chemical", "ISO 16750-5", "Resistance to the chemical agents of the mounting location (fuel, oil, cleaning agents)."),
    ("STD-IP-01", "Enclosure", "IEC 60529 / ISO 20653", "Degree of protection (IP rating) of the housing and connector."),
    ("STD-PQ-01", "Component qualification", "AEC-Q100 / Q101 / Q200", "Every IC (Q100), discrete semiconductor (Q101) and passive (Q200) automotive qualified, at the temperature grade."),
    ("STD-OEM-01", "OEM specification", "OEM / LV 124 / GMW 3172 …", "The OEM's own electrical and environmental specification and its deviations from the ISO standards (name it here)."),
]


class HwSpecError(ValueError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _h(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


class HwSpecService:
    def __init__(self, data_dir: Path | None = None):
        self.data_dir = Path(data_dir or settings.data_dir)

    # ------------------------------------------------------------ store
    def _file(self, project_id: str) -> Path:
        return self.data_dir / project_id / FILE

    def _load(self, project_id: str) -> dict:
        try:
            r = json.loads(self._file(project_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            r = {}
        return {"decisions": dict(r.get("decisions") or {}), "added": list(r.get("added") or []),
                "versions": list(r.get("versions") or [])}

    def _save(self, project_id: str, st: dict) -> None:
        with _LOCK:
            f = self._file(project_id)
            f.parent.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(st, indent=1, ensure_ascii=False), encoding="utf-8")
            tmp.replace(f)

    # ------------------------------------------------------------ items
    def _analysis(self, project_id: str) -> dict:
        from app.services import spec_analysis
        return spec_analysis.view(project_id, "hwdesign", self.data_dir if self.data_dir != Path(settings.data_dir) else None)

    def _asil(self, project_id: str) -> str:
        from app.services.hw_design import _asil_of
        try:
            return _asil_of(project_id, self.data_dir)[0]
        except Exception:  # noqa: BLE001
            return "QM"

    def items(self, project_id: str, analysis: dict | None = None) -> list[dict]:
        """Every item with its generated text and source (before the engineer's decisions)."""
        from app.services import spec_analysis
        v = analysis or self._analysis(project_id)
        design = self._design(project_id)
        decided = self._load(project_id)["decisions"]
        out = []
        # the hardware requirements of the system requirements accepted in System specification analysis (KARNEX,
        # 2026-12-09: "hw requirement need to show or generate which one accepted in last page"), shown in Hardware
        # architecture's section 1 with the standards; one the engineer decided here before stays listed
        for f in v["features"]:
            for n, r in enumerate(f["requirements"], 1):
                link = r.get("links") or {}
                w = link.get("hwr") if link and not r.get("suspect") else None
                w = w or spec_analysis._hw_design(f, r, n, design)  # noqa: SLF001
                if r.get("status") != "accepted" and w["id"] not in decided:
                    continue
                out.append({"id": w["id"], "kind": "requirement", "topic": f"{f['short']} · {f['name']}", "standard": "",
                            "text": w["text"], "source": f"{r['id']}" + (f" (↑ {r['sysRef']})" if r.get("sysRef") else ""),
                            "category": r.get("category", "document"), "key": r["key"], "analysis": r.get("status", ""),
                            "question": (r.get("question") or {}).get("id", "") if r.get("status") == "question" else "",
                            "allocation": w.get("allocation", []), "asil": w.get("asil", ""), "type": w.get("type", ""),
                            "hash": _h(w["text"] + r["hash"])})
        asil = self._asil(project_id)
        for sid, topic, std, text in STANDARDS:
            note = ""
            if sid.startswith("STD-FS") and asil == "QM":
                note = "The project's ASIL target is QM: exclude with that reason, or keep it if a safety goal asks for it."
            out.append({"id": sid, "kind": "standard", "topic": topic, "standard": std, "text": text, "source": std,
                        "allocation": [], "asil": asil if sid.startswith("STD-FS") else "", "type": "Standard",
                        "note": note, "hash": _h(text)})
        st = self._load(project_id)
        for a in st["added"]:
            out.append({**a, "kind": "added", "allocation": [], "hash": _h(a["text"])})
        return out

    def view(self, project_id: str) -> dict:
        analysis = self._analysis(project_id)
        st = self._load(project_id)
        items = self.items(project_id, analysis)
        for it in items:
            d = st["decisions"].get(it["id"])
            if d and d.get("hash") != it["hash"] and it["kind"] != "added":
                it.update(state="", changed=True, decided=None)          # the generated text changed: decide again
            else:
                it.update(state=(d or {}).get("state", ""), changed=False, decided=d)
            if it["state"] == "edited":
                it["generated"], it["text"] = it["text"], d.get("text", it["text"])
            if it["state"] == "excluded":
                it["reason"] = d.get("reason", "")
            if not d and it["kind"] == "requirement" and it.get("analysis") == "accepted":
                it.update(state="accepted", auto=True)       # accepted on the analysis page: taken as accepted here
            if not d and it["kind"] == "requirement" and it.get("analysis") in ("na", "deferred"):
                # decided in the analysis above: not for hardware, or deferred by System Engineering
                it.update(state="excluded", reason="Not for hardware (analysis)" if it["analysis"] == "na"
                          else "Deferred by System Engineering: decided in a future release")
        last = st["versions"][-1] if st["versions"] else None
        current = self._content(items)
        frozen = bool(last) and last["hash"] == _h(current)
        changes = []
        if last and not frozen:
            before = {i["id"]: i for i in last["items"]}
            now = {i["id"]: i for i in items}
            for k, i in now.items():
                b = before.get(k)
                if not b:
                    changes.append({"id": k, "kind": "added", "text": i["text"]})
                elif b["text"] != i["text"] or b.get("state") != i["state"]:
                    changes.append({"id": k, "kind": "changed", "text": i["text"], "was": b["text"]})
            for k, b in before.items():
                if k not in now:
                    changes.append({"id": k, "kind": "removed", "text": b["text"]})
        undecided = [i["id"] for i in items if not i["state"]]
        reqs = [i for i in items if i["kind"] in ("requirement", "added")]
        live_reqs = sum(1 for i in reqs if i["state"] in ("accepted", "edited"))
        return {"baselineLabel": analysis.get("baselineLabel", ""), "items": items,
                "counts": {"total": len(items), "requirements": len(reqs), "undecided": len(undecided),
                           "accepted": sum(1 for i in items if i["state"] in ("accepted", "edited")),
                           "excluded": sum(1 for i in items if i["state"] == "excluded")},
                "frozen": frozen, "version": last["version"] if last else "", "frozenAt": last["at"] if last else "",
                "frozenBy": last["by"] if last else "", "changes": changes,
                "canFreeze": not undecided and live_reqs > 0 and not frozen,
                "openIds": undecided,
                "why": ("" if frozen else
                        "No hardware requirement yet: accept the hardware-related requirements in System specification "
                        "analysis (or Add item)." if not reqs else
                        f"Decide every item first: {len(undecided)} not decided yet ({', '.join(undecided[:5])}"
                        f"{' …' if len(undecided) > 5 else ''})." if undecided else
                        "Freeze needs at least one hardware requirement that is not excluded." if not live_reqs else ""),
                "versions": [{k: v for k, v in x.items() if k != "items"} for x in reversed(st["versions"])],
                "asil": self._asil(project_id)}

    @staticmethod
    def _content(items: list[dict]) -> str:
        return json.dumps([[i["id"], i["text"], i["state"], i.get("reason", "")] for i in items], ensure_ascii=False)

    # ------------------------------------------------------------ decisions
    def decide(self, project_id: str, ids: list[str], state: str, text: str = "", reason: str = "", by: str = "") -> dict:
        if state not in STATES + ("",):
            raise HwSpecError("Accept, edit, exclude (with a reason) or clear.")
        items = {i["id"]: i for i in self.items(project_id)}
        st = self._load(project_id)
        for iid in ids:
            it = items.get(iid)
            if not it:
                raise HwSpecError(f"Unknown item: {iid}")
            if state == "excluded" and not reason.strip():
                raise HwSpecError("Say why the item is excluded.")
            if state == "edited" and not text.strip():
                raise HwSpecError("Write the item's text.")
            if it["kind"] == "requirement" and state in ("accepted", "edited") and it.get("analysis") == "question":
                raise HwSpecError(f"{it['source']} has an open question to System Engineering: it is answered first (or withdraw it).")
            if not state:
                st["decisions"].pop(iid, None)
                continue
            st["decisions"][iid] = {"state": state, "hash": it["hash"], "text": text.strip()[:2000] if state == "edited" else "",
                                    "reason": reason.strip()[:500] if state == "excluded" else "", "by": by[:80], "at": _now()}
        self._save(project_id, st)
        # the system requirement's review follows the decision in the list: accepted (with its hardware requirement made and
        # allocated) or not for hardware
        from app.services import spec_analysis as sa
        keys = [items[i]["key"] for i in ids if items[i]["kind"] == "requirement" and items[i].get("analysis") not in ("deferred",)]
        if keys:
            base = self.data_dir if self.data_dir != Path(settings.data_dir) else None
            if state in ("accepted", "edited"):
                sa.review(project_id, "hwdesign", keys, "accepted", by, base=base)
                sa.generate(project_id, "hwdesign", keys, by, base=base)
            elif state == "excluded":
                sa.review(project_id, "hwdesign", keys, "na", by, base=base)
            else:
                sa.review(project_id, "hwdesign", keys, "", by, base=base)
        return self.view(project_id)

    def _design(self, project_id: str):
        from app.services.hw_design import HwDesignService
        try:
            return HwDesignService(self.data_dir).get(project_id)
        except Exception:  # noqa: BLE001
            return None

    def add(self, project_id: str, topic: str, text: str, standard: str = "", by: str = "") -> dict:
        if not text.strip():
            raise HwSpecError("Write the item's text.")
        st = self._load(project_id)
        n = max([int(a["id"].split("-")[-1]) for a in st["added"]] or [0]) + 1
        iid = f"HW-ADD-{n:03d}"
        st["added"].append({"id": iid, "topic": (topic or "Added").strip()[:80], "standard": standard.strip()[:80],
                            "text": text.strip()[:2000], "source": f"added by {by or 'the engineer'}", "type": "Added", "asil": ""})
        st["decisions"][iid] = {"state": "accepted", "hash": _h(text.strip()[:2000]), "text": "", "reason": "", "by": by[:80], "at": _now()}
        self._save(project_id, st)
        return self.view(project_id)

    def remove(self, project_id: str, iid: str) -> dict:
        st = self._load(project_id)
        if not any(a["id"] == iid for a in st["added"]):
            raise HwSpecError("Only items you added can be removed; exclude the others with a reason.")
        st["added"] = [a for a in st["added"] if a["id"] != iid]
        st["decisions"].pop(iid, None)
        self._save(project_id, st)
        return self.view(project_id)

    def freeze(self, project_id: str, by: str = "") -> dict:
        v = self.view(project_id)
        if v["frozen"]:
            raise HwSpecError(f"Version {v['version']} is frozen and nothing changed since.")
        if not v["canFreeze"]:
            raise HwSpecError(v["why"] or "The specification cannot be frozen yet.")
        st = self._load(project_id)
        last = st["versions"][-1]["version"] if st["versions"] else ""
        if not last:
            ver = "1.0"
        else:
            major, minor = last.split(".")
            ver = f"{major}.{int(minor) + 1}"
        content = self._content(v["items"])
        st["versions"].append({"version": ver, "at": _now(), "by": (by or "")[:80], "hash": _h(content),
                               "baselineLabel": v["baselineLabel"], "counts": v["counts"],
                               "items": [{k: i.get(k) for k in ("id", "kind", "topic", "standard", "text", "source", "allocation",
                                                                 "asil", "state", "reason")} for i in v["items"]]})
        self._save(project_id, st)
        return self.view(project_id)

    def frozen(self, project_id: str) -> dict | None:
        """The latest frozen version as Hardware architecture reads it, with whether it is still current."""
        st = self._load(project_id)
        if not st["versions"]:
            return None
        last = st["versions"][-1]
        try:
            current = self.view(project_id)["frozen"]
        except Exception:  # noqa: BLE001
            current = True
        return {"version": last["version"], "at": last["at"], "by": last["by"], "current": current,
                "requirements": [i for i in last["items"] if i["kind"] != "standard" and i["state"] != "excluded"],
                "standards": [i for i in last["items"] if i["kind"] == "standard"]}
