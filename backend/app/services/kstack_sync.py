"""Sync from K-Stack: what the engineer changed in the K-Stack workspace since the studio's last push.

The page reads the K-Stack project back through the KStack Local Agent (every container's parameters and
references, the application SWCs and their connectors) as one flat map of keys to values, and runs
K-Stack's validation. This module keeps, per project:

- the *baseline*: K-Stack's state right after the studio's last push (or the last adoption), the studio's
  own plan at that time (the pin and peripheral operations) and K-Stack's findings then;
- *keep*: K-Stack values the engineer adopted, which the next push does not send over;
- settings and a short history.

Keys of the flat map (the page builds them, ``kstackSync.ts``):

- ``<tree path>#<parameter>``   a parameter value, e.g. ``Port/PortConfigSet/.../PortPin_P10_2#PortPinMode``
- ``<tree path>#><reference>``  a reference target
- ``<tree path>#``              the container exists (value: its type)
- ``SWC/<component>#port:<name>``, ``SWC/<component>#runnable:<name>``, ``SWC/<component>#``,
  ``SWC/connector#<require>``   the application software

Nothing here writes to K-Stack: a sync only reads.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

FILE = "kstack_sync.json"
HISTORY = 30
DEFAULT_SETTINGS = {"beforePush": True, "onOpen": True, "autoAdopt": False}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ----------------------------------------------------------------- store
def load(data_dir: Path, project_id: str) -> dict:
    p = Path(data_dir) / project_id / FILE
    state: dict = {}
    if p.is_file():
        try:
            state = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            state = {}
    state.setdefault("baseline", None)
    state.setdefault("keep", {})
    state["settings"] = {**DEFAULT_SETTINGS, **(state.get("settings") or {})}
    state.setdefault("history", [])
    state.setdefault("last", None)
    return state


def save(data_dir: Path, project_id: str, state: dict) -> dict:
    d = Path(data_dir) / project_id
    d.mkdir(parents=True, exist_ok=True)
    (d / FILE).write_text(json.dumps(state, indent=1), encoding="utf-8")
    return state


def public(state: dict) -> dict:
    """What the page shows: the baseline without its (large) value map."""
    b = state.get("baseline")
    return {
        "baseline": None if not b else {k: b.get(k) for k in ("takenAt", "reason", "kstackProject")} | {
            "values": len(b.get("values") or {}), "findings": len(b.get("findings") or [])},
        "keep": state.get("keep") or {},
        "settings": state.get("settings") or dict(DEFAULT_SETTINGS),
        "history": state.get("history") or [],
        "last": state.get("last"),
    }


def _log(state: dict, kind: str, note: str, **extra: Any) -> None:
    state["history"] = ([{"at": _now(), "kind": kind, "note": note, **extra}] + list(state.get("history") or []))[:HISTORY]


# ----------------------------------------------------------------- keys
def split_key(key: str) -> tuple[str, str, str]:
    """(module, container path, field) of a key. The field is '' for the container itself."""
    path, _, field = key.partition("#")
    module = path.split("/", 1)[0]
    if field.startswith(">"):
        field = field[1:]
    return module, path, field


def kind_of(key: str) -> str:
    _, _, field = key.partition("#")
    if key.startswith("SWC/"):
        return "swc"
    if field == "":
        return "container"
    return "reference" if field.startswith(">") else "parameter"


def plan_map(operations: list[dict] | None) -> dict[str, str]:
    """The studio's plan (agent operations) as keys of the flat map: what a push would send."""
    out: dict[str, str] = {}
    for op in operations or []:
        kind, path, name = op.get("op"), op.get("path") or "", op.get("name") or ""
        if kind == "set" and path and name:
            out[f"{path}#{name}"] = "" if op.get("value") is None else str(op.get("value"))
        elif kind == "ref" and path and name:
            out[f"{path}#>{name}"] = str(op.get("target") or "")
        elif kind == "insert" and op.get("parent") and op.get("name"):
            out[f"{op['parent']}/{op['name']}#"] = str(op.get("type") or "")
    return out


def aliased(plan: dict[str, str], aliases: dict[str, str] | None) -> dict[str, str]:
    """The studio's plan under K-Stack's names: the push puts AI Studio's Port pins and Dio channels on K-Stack's own
    (renamed) pins and channels, so a plan key ``Port/PortConfigSet/PortPin_X#Mode`` is K-Stack's
    ``Port/PortConfigSet/.../PortPin_P10_2#Mode``. ``aliases`` maps AI Studio's container path to K-Stack's."""
    if not aliases:
        return plan
    order = sorted(aliases, key=len, reverse=True)
    out: dict[str, str] = {}
    for key, value in plan.items():
        path, sep, field = key.partition("#")
        for a in order:
            if path == a or path.startswith(a + "/"):
                path = aliases[a] + path[len(a):]
                break
        out[f"{path}{sep}{field}"] = value
    return out


# modules a push imports again from the databases (network) and the diagnostic description: K-Stack edits there
# are replaced by the import unless they are adopted (the push then puts them back)
NETWORK_MODULES = {"Can", "CanIf", "CanNm", "CanSM", "CanTp", "CanTrcv", "Com", "ComM", "PduR", "Nm", "EcuC",
                   "Lin", "LinIf", "LinNm", "LinSM", "LinTp", "LinTrcv", "Frame"}
DIAG_MODULES = {"Dcm", "Dem"}


def reimported(kinds: list[str]) -> set[str]:
    """Modules the push imports again, from the kinds of the project's input files (dbc, ldf, cdd …)."""
    out: set[str] = set()
    if any(k in ("dbc", "ldf", "arxml") for k in kinds):
        out |= NETWORK_MODULES
    if any(k in ("cdd", "odx", "pdx") for k in kinds):
        out |= DIAG_MODULES
    return out


def keepable(key: str) -> bool:
    """What a push can put back: parameters, references, containers and SWC connectors."""
    return not key.startswith("SWC/") or key.startswith("SWC/connector#")


def finding_key(f: dict) -> str:
    return "|".join(str(f.get(k) or "").strip() for k in ("module", "path", "field", "rule")) or str(f.get("message") or "")


def _counted(findings: list[dict] | None) -> list[dict]:
    """Errors and warnings only; infos are not on the error list."""
    return [f for f in findings or [] if str(f.get("severity") or "").lower().startswith(("err", "warn"))]


def _related(change_path: str, change_field: str, f: dict) -> bool:
    """Is finding f about the container (and field) this change touched?"""
    fp = str(f.get("path") or "")
    if not fp:
        return False
    if not (fp == change_path or fp.startswith(change_path + "/") or change_path.startswith(fp + "/")):
        return False
    ff = str(f.get("field") or "")
    return not ff or not change_field or ff == change_field or fp != change_path


# ----------------------------------------------------------------- compare
def compare(state: dict, values: dict[str, str], findings: list[dict], plan_now: dict[str, str],
            imported: set[str] | None = None) -> dict:
    """K-Stack now against the baseline: the engineer's edits, the conflicts with the studio's own changes since
    the last push, and every error with its status (resolved, open, new)."""
    base = state.get("baseline") or {}
    before: dict[str, str] = base.get("values") or {}
    plan_then: dict[str, str] = base.get("plan") or {}
    imported = imported or set()
    keep: dict[str, str] = state.get("keep") or {}
    now_f, then_f = _counted(findings), _counted(base.get("findings"))
    then_keys = {finding_key(f) for f in then_f}
    now_keys = {finding_key(f) for f in now_f}
    resolved = [f for f in then_f if finding_key(f) not in now_keys]

    changes: list[dict] = []
    if base:
        for key in sorted(set(before) | set(values)):
            a, b = before.get(key), values.get(key)
            if a == b:
                continue
            module, path, field = split_key(key)
            studio_then, studio_now = plan_then.get(key), plan_now.get(key)
            studio_changed = key in plan_now and studio_now != studio_then
            conflict = studio_changed and studio_now != b
            fixes = [f for f in resolved if str(f.get("module") or "") == module and _related(path, field, f)]
            changes.append({
                "key": key, "module": module, "path": path, "field": field, "kind": kind_of(key),
                "change": "added" if a is None else "removed" if b is None else "changed",
                "before": a, "after": b,
                "studio": studio_now if key in plan_now else None,
                "conflict": conflict,
                # the next push sends this value over K-Stack's (or imports its module again), unless the edit is adopted
                "overwritten": keep.get(key) != b and ((key in plan_now and studio_now != b) or module in imported),
                "kept": keep.get(key) == b and b is not None,
                "fixes": [f.get("message") or finding_key(f) for f in fixes],
            })

    errors = ([{**f, "status": "new" if finding_key(f) not in then_keys else "open"} for f in now_f]
              + [{**f, "status": "resolved"} for f in resolved])
    order = {"new": 0, "open": 1, "resolved": 2}
    errors.sort(key=lambda f: (order[f["status"]], 0 if str(f.get("severity", "")).lower().startswith("err") else 1))
    summary = {
        "edited": len(changes),
        "conflicts": sum(1 for c in changes if c["conflict"]),
        "resolved": len(resolved),
        "open": sum(1 for f in errors if f["status"] == "open"),
        "new": sum(1 for f in errors if f["status"] == "new"),
        "overwritten": sum(1 for c in changes if c["overwritten"] and not c["conflict"]),
    }
    return {"at": _now(), "hasBaseline": bool(base), "baselineAt": base.get("takenAt"), "summary": summary,
            "changes": changes, "errors": errors}


def record_sync(state: dict, result: dict) -> dict:
    s = result["summary"]
    state["last"] = {"at": result["at"], "summary": s}
    _log(state, "sync", f"{s['edited']} edit(s) in K-Stack" + (f", {s['conflicts']} conflict(s)" if s["conflicts"] else ""),
         **s)
    return state


def adopt(state: dict, values: dict[str, str], findings: list[dict], plan_now: dict[str, str],
          choices: dict[str, str]) -> tuple[dict, dict]:
    """The engineer's decisions: "kstack" keeps K-Stack's value (the next push leaves it), "studio" lets the studio's
    value win at the next push, "later" leaves the edit undecided (it shows again at the next sync). What is decided
    becomes the new baseline."""
    base = state.get("baseline") or {}
    before: dict[str, str] = dict(base.get("values") or {})
    plan_then: dict[str, str] = dict(base.get("plan") or {})
    keep: dict[str, str] = dict(state.get("keep") or {})
    took = gave = later = 0
    new_values = dict(values)
    for key, choice in choices.items():
        if choice == "kstack":
            took += 1
            if key in values and keepable(key):
                keep[key] = values[key]              # the push leaves it, and puts it back after its imports
            elif key not in values:
                keep.pop(key, None)                  # removed in K-Stack: nothing to keep
            if key in plan_now:
                plan_then[key] = plan_now[key]
        elif choice == "studio":
            gave += 1
            keep.pop(key, None)
            if key in plan_now:
                plan_then[key] = plan_now[key]
        else:
            later += 1
    # undecided edits stay as they were in the baseline, so the next sync shows them again
    for key in set(before) | set(values):
        if key in choices and choices[key] in ("kstack", "studio"):
            continue
        if before.get(key) != values.get(key):
            if key in before:
                new_values[key] = before[key]
            else:
                new_values.pop(key, None)
    state["keep"] = keep
    state["baseline"] = {"takenAt": _now(), "reason": "adopt", "kstackProject": base.get("kstackProject"),
                         "values": new_values, "plan": plan_then, "findings": findings}
    _log(state, "adopt", f"{took} K-Stack edit(s) adopted" + (f", {gave} left to the studio" if gave else "")
         + (f", {later} for later" if later else ""), adopted=took, studio=gave, later=later)
    return state, {"adopted": took, "studio": gave, "later": later, "keep": len(keep)}


def record_push(state: dict, values: dict[str, str], findings: list[dict], plan_now: dict[str, str],
                kstack_project: str | None, aliases: dict[str, str] | None = None) -> dict:
    """After a push: K-Stack as the studio left it is the new baseline. Adopted values stay kept while K-Stack
    still has them."""
    keep = {k: v for k, v in (state.get("keep") or {}).items() if values.get(k) == v}
    dropped = len(state.get("keep") or {}) - len(keep)
    state["keep"] = keep
    if aliases is not None:
        state["aliases"] = dict(aliases)
    state["baseline"] = {"takenAt": _now(), "reason": "push", "kstackProject": kstack_project,
                         "values": dict(values), "plan": plan_now, "findings": findings}
    state["last"] = None
    _log(state, "push", "Baseline set after the push" + (f"; {dropped} kept value(s) no longer in K-Stack" if dropped else ""),
         values=len(values))
    return state
