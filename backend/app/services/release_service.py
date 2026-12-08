"""Software releases, each marked with the System Engineering baseline its build was made from (KARNEX, 2026-12-08:
"Every software release should be marked the baseline version").

- The *mark* is Software Design's selected baseline: "<Milestone> · SYS-BL vX.Y" with its content fingerprint; with no
  baseline the build is "No baseline" and not traceable.
- Every IDE build records the mark (``ide_workspace_service.build`` -> build summary ``baseline``) and the ECU software
  carries it: ``src/karnex/Karnex_Release.h/.c`` (const strings in flash) are written into the IDE project before each
  build.
- A release is made from a passed build whose baseline is Approved: its version is the one the build compiled in
  (``nextVersion`` when the build ran), the artifacts (hex / s19 / elf / map / bin) are copied with the baseline in their
  names and their sha256, and release notes are written (Word and PDF). A release never changes; flashes of it are
  added to its own log.

Kept in ``<data>/<project>/releases/releases.json`` and ``<data>/<project>/releases/<REL-nnn>/``.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.baseline_service import STAGE_LABEL, BaselineError, BaselineService

FOLDER = "releases"
FILE = "releases.json"
ARTIFACT_EXT = (".hex", ".s19", ".srec", ".mot", ".elf", ".map", ".bin")
DEFAULT_VERSION = "0.1.0"


class ReleaseError(ValueError):
    """Refused by the rules (409 / 400)."""


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _read(p: Path) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def slug(label: str) -> str:
    """'SYS-BL v1.2' -> 'SYS-BL-v1.2' (for file names)."""
    return re.sub(r"[^A-Za-z0-9._-]+", "-", label).strip("-") or "no-baseline"


# ----------------------------------------------------------------------------- the mark
def mark_for(project_id: str, data_dir: Path | None = None) -> dict:
    """Software Design's selected baseline as the mark of a build: {baselineId, label, milestone, milestoneId,
    fingerprint, short, status, text, traceable}."""
    svc = BaselineService(data_dir)
    try:
        state = svc.load(project_id)
        bid = svc.stage_baseline(project_id, "swdesign")
    except BaselineError:
        state, bid = None, None
    b = next((x for x in (state or {}).get("baselines", []) if x["id"] == bid), None) if bid else None
    if not b:
        return {"baselineId": "", "label": "No baseline", "milestone": "", "milestoneId": "", "fingerprint": "",
                "short": "", "status": "", "text": "No baseline", "traceable": False}
    ms = next((m for m in state["milestones"] if m["id"] == b.get("milestoneId")), {})
    fp = svc.fingerprint(project_id, b)
    return {"baselineId": b["id"], "label": b["label"], "milestone": ms.get("name", ""), "milestoneId": b.get("milestoneId", ""),
            "fingerprint": fp, "short": fp[:8], "status": b.get("status", ""),
            "text": f"{ms.get('name', '')} · {b['label']}" if ms.get("name") else b["label"], "traceable": True}


def _env_text(env: dict | None) -> str:
    """The development environment a build ran with, for the release notes."""
    if not env:
        return "not recorded (built before Development Environment Setup)"
    return " · ".join(x for x in (env.get("id") or "not saved", env.get("text") or "", f"fingerprint {env.get('short', '')}") if x)


def _c(s: str) -> str:
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def release_sources(mark: dict, sw_version: str, project: str = "") -> tuple[str, str]:
    """Karnex_Release.h and Karnex_Release.c: the baseline the software was built from, as const strings in flash."""
    h = f"""/* Karnex_Release.h - written by KARNEX AI Studio before every build; do not edit (it is overwritten).
 * The System Engineering baseline this software was built from. {'' if mark['traceable'] else 'NOT TRACEABLE: Software Design had no baseline.'}
 */
#ifndef KARNEX_RELEASE_H
#define KARNEX_RELEASE_H

#define KARNEX_SYS_BASELINE_STR  {_c(mark['label'])}
#define KARNEX_MILESTONE_STR     {_c(mark['milestone'])}
#define KARNEX_SW_VERSION_STR    {_c(sw_version)}
#define KARNEX_FINGERPRINT_STR   {_c(mark['short'])}
#define KARNEX_TRACEABLE         {1 if mark['traceable'] else 0}

extern const char KARNEX_SYS_BASELINE[];
extern const char KARNEX_MILESTONE[];
extern const char KARNEX_SW_VERSION[];
extern const char KARNEX_FINGERPRINT[];
/* "<project> <version> <milestone> <baseline> <fingerprint>" in one string (e.g. for a diagnostic read-out) */
extern const char KARNEX_RELEASE_ID[];

#endif /* KARNEX_RELEASE_H */
"""
    rid = " ".join(x for x in (project, sw_version, mark["milestone"], mark["label"], mark["short"]) if x)
    c = f"""/* Karnex_Release.c - written by KARNEX AI Studio before every build; do not edit (it is overwritten). */
#include "Karnex_Release.h"

/* kept in the image even when nothing reads them (GCC / Clang; other compilers: reference KARNEX_RELEASE_ID once) */
#if defined(__GNUC__)
#define KARNEX_KEEP __attribute__((used))
#else
#define KARNEX_KEEP
#endif

KARNEX_KEEP const char KARNEX_SYS_BASELINE[] = KARNEX_SYS_BASELINE_STR;
KARNEX_KEEP const char KARNEX_MILESTONE[]    = KARNEX_MILESTONE_STR;
KARNEX_KEEP const char KARNEX_SW_VERSION[]   = KARNEX_SW_VERSION_STR;
KARNEX_KEEP const char KARNEX_FINGERPRINT[]  = KARNEX_FINGERPRINT_STR;
KARNEX_KEEP const char KARNEX_RELEASE_ID[]   = {_c(rid)};
"""
    return h, c


def write_release_sources(proj: Path, mark: dict, sw_version: str, project: str = "") -> list[str]:
    """Write src/karnex/Karnex_Release.h/.c into the IDE project (both the Eclipse and the CMake builds compile src/)."""
    d = Path(proj) / "src" / "karnex"
    d.mkdir(parents=True, exist_ok=True)
    h, c = release_sources(mark, sw_version, project)
    out = []
    for name, text in (("Karnex_Release.h", h), ("Karnex_Release.c", c)):
        p = d / name
        if not p.is_file() or p.read_text(encoding="utf-8", errors="replace") != text:
            p.write_text(text, encoding="utf-8", newline="\n")
        out.append(f"src/karnex/{name}")
    return out


# ----------------------------------------------------------------------------- releases
class ReleaseService:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = Path(data_dir or settings.data_dir)
        self.baselines = BaselineService(self.data_dir)

    def _dir(self, project_id: str) -> Path:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", project_id or "") or project_id in (".", ".."):
            raise ReleaseError("Unknown project.")
        return self.data_dir / project_id / FOLDER

    def load(self, project_id: str) -> dict:
        state = _read(self._dir(project_id) / FILE)
        state = state if isinstance(state, dict) else {}
        state.setdefault("nextVersion", DEFAULT_VERSION)
        state.setdefault("releases", [])
        return state

    def _save(self, project_id: str, state: dict) -> None:
        d = self._dir(project_id)
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / (FILE + ".tmp")
        tmp.write_text(json.dumps(state, indent=1), encoding="utf-8")
        tmp.replace(d / FILE)

    def set_next_version(self, project_id: str, version: str) -> dict:
        version = (version or "").strip()
        if not re.fullmatch(r"\d+\.\d+\.\d+([-.][A-Za-z0-9.]+)?", version):
            raise ReleaseError("Give the version as <major>.<minor>.<patch>, e.g. 1.2.0.")
        state = self.load(project_id)
        if any(r["version"] == version for r in state["releases"]):
            raise ReleaseError(f"Release {version} exists already: choose a new version.")
        state["nextVersion"] = version
        self._save(project_id, state)
        return state

    def next_version(self, project_id: str) -> str:
        return self.load(project_id)["nextVersion"]

    def builds(self, project_id: str) -> list[dict]:
        from app.services import ide_build
        return ide_build.history(self.data_dir, project_id)

    def build(self, project_id: str, build_id: str) -> dict | None:
        from app.services import ide_build
        return ide_build.result(self.data_dir, project_id, build_id)

    def _output_dir(self, project_id: str, build: dict) -> Path:
        """Where the build wrote its files: the IDE project's output folder of that configuration."""
        from app.services.ide_workspace_service import IdeWorkspaceService
        try:
            ctx = IdeWorkspaceService(data_dir=self.data_dir)._ctx(project_id, need_project=True)
        except Exception as e:  # noqa: BLE001 - no IDE project, an unreadable set-up, …: say so, never a 500
            raise ReleaseError("The build's files cannot be found: " + (str(e).splitlines() or [""])[0][:200]) from e
        return ctx.proj / (build.get("outputDir") or "")

    def eligibility(self, project_id: str, build: dict, state: dict | None = None) -> str:
        """'' when a release can be made from this build, else why not."""
        state = state or self.load(project_id)
        if build.get("status") != "passed":
            return "The build did not pass."
        mark = build.get("baseline") or {}
        if not mark.get("baselineId"):
            return "The build was made without a System Engineering baseline (not traceable)."
        b = next((x for x in self.baselines.load(project_id)["baselines"] if x["id"] == mark["baselineId"]), None)
        if not b or b.get("status") != "approved":
            return f"{mark.get('label', 'Its baseline')} is not approved."
        v = build.get("swVersion") or ""
        if not v:
            return "The build has no software version compiled in (it was made before releases were marked)."
        if any(r["version"] == v for r in state["releases"]):
            return f"Release {v} exists already."
        if any(r["build"]["id"] == build.get("id") for r in state["releases"]):
            return "A release was made from this build already."
        return ""

    def create(self, project_id: str, build_id: str, notes: str = "", by: str = "", out_dir: Path | None = None) -> dict:
        state = self.load(project_id)
        build = self.build(project_id, build_id)
        if not build:
            raise ReleaseError("Unknown build.")
        why = self.eligibility(project_id, build, state)
        if why:
            raise ReleaseError(why)
        mark = build["baseline"]
        version = build["swVersion"]
        nums = [int(r["id"][4:]) for r in state["releases"] if re.fullmatch(r"REL-\d+", r.get("id", ""))]
        rid = f"REL-{(max(nums) + 1) if nums else 1:03d}"
        folder = self._dir(project_id) / rid
        if folder.exists():
            raise ReleaseError(f"{rid} exists already: a release never changes.")
        src = Path(out_dir) if out_dir else self._output_dir(project_id, build)
        found = sorted(p for p in src.rglob("*") if p.is_file() and p.suffix.lower() in ARTIFACT_EXT) if src.is_dir() else []
        if not any(p.suffix.lower() in (".hex", ".s19", ".srec", ".mot", ".elf", ".bin") for p in found):
            raise ReleaseError(f"No binary (hex / s19 / elf / bin) of the build was found in {src}.")
        folder.mkdir(parents=True)
        files = []
        tag = f"_{version}_{slug(mark['label'])}"
        for p in found:
            name = f"{p.stem}{tag}{p.suffix.lower()}"
            if any(f["name"] == name for f in files):
                continue
            data = p.read_bytes()
            (folder / name).write_bytes(data)
            files.append({"name": name, "source": p.name, "kind": p.suffix.lower().lstrip("."), "size": len(data), "sha256": _sha(data)})
        prev = state["releases"][-1] if state["releases"] else None
        bstate = self.baselines.load(project_id)
        crs = [c for c in bstate["crs"] if not prev or c.get("at", "") > prev["createdAt"]]
        check = self.baselines.verify(project_id, mark["baselineId"])
        rel = {"id": rid, "version": version, "createdAt": _now(), "createdBy": (by or "")[:80], "notes": (notes or "").strip()[:4000],
               "baseline": mark, "signature": {"status": check["status"], "text": check["text"],
                                               "signers": [f"{s['signerName']} ({s['meaning']})" for s in check["signatures"]]},
               "build": {k: build.get(k) for k in ("id", "at", "status", "configuration", "toolchain", "ide", "errors", "warnings",
                                                   "seconds", "outputDir", "environment")} | {"memory": build.get("memory") or []},
               "crs": crs, "previous": prev["version"] if prev else "", "files": files}
        notes_files = []
        for fmt in ("docx", "pdf"):
            data = self.notes(project_id, rel, fmt)
            name = f"Release_Notes_{version}_{slug(mark['label'])}.{fmt}"
            (folder / name).write_bytes(data)
            notes_files.append({"name": name, "kind": fmt, "size": len(data), "sha256": _sha(data)})
        rel["notesFiles"] = notes_files
        (folder / "release.json").write_text(json.dumps(rel, indent=1), encoding="utf-8")
        state["releases"].append(rel)
        self._save(project_id, state)
        try:
            from app.models.audit import AuditCategory, AuditEvent
            from app.services.audit_service import AuditService
            AuditService(data_dir=self.data_dir).log(project_id, AuditEvent(
                actor=by or "local", role="engineer", category=AuditCategory.ARTIFACT,
                action=f"Released {version} from {mark['label']}", detail=f"{rid} · build {build_id} · {len(files)} files"))
        except Exception:  # noqa: BLE001
            pass
        return rel

    def get(self, project_id: str, release_id: str) -> dict:
        r = next((x for x in self.load(project_id)["releases"] if x["id"] == release_id), None)
        if not r:
            raise ReleaseError("Unknown release.")
        return r

    def file_path(self, project_id: str, release_id: str, name: str) -> Path:
        r = self.get(project_id, release_id)
        names = {f["name"] for f in r["files"] + r.get("notesFiles", [])}
        p = self._dir(project_id) / release_id / name
        if name not in names or not p.is_file():
            raise ReleaseError("That file is not part of this release.")
        return p

    # ---- flashes of a release (the release itself never changes; flashes are added to its own log)
    def flashes(self, project_id: str, release_id: str) -> list[dict]:
        self.get(project_id, release_id)
        v = _read(self._dir(project_id) / release_id / "flashes.json")
        return v if isinstance(v, list) else []

    def record_flash(self, project_id: str, release_id: str, job: dict, by: str = "") -> dict:
        r = self.get(project_id, release_id)
        rows = self.flashes(project_id, release_id)
        rec = {"at": _now(), "by": (by or "")[:80], "jobId": str(job.get("jobId") or job.get("id") or "")[:80],
               "state": str(job.get("state") or "")[:40], "channel": str(job.get("channel") or "")[:40],
               "release": r["version"], "baseline": r["baseline"]["label"], "milestone": r["baseline"]["milestone"],
               "fingerprint": r["baseline"]["short"]}
        rows.append(rec)
        (self._dir(project_id) / release_id / "flashes.json").write_text(json.dumps(rows, indent=1), encoding="utf-8")
        return rec

    # ---- release notes
    def notes_blocks(self, project_id: str, rel: dict) -> tuple[list, str]:
        proj = _read(self.data_dir / project_id / "project.json") or {}
        m = rel["baseline"]
        b = rel["build"]
        blocks: list = [("title", f"Release notes - {proj.get('name') or project_id} {rel['version']}"),
                        ("kv", [("Release", f"{rel['id']} · version {rel['version']}"), ("Created", f"{rel['createdAt']} by {rel.get('createdBy') or '-'}"),
                                ("System Engineering baseline", m["label"]), ("Milestone", m.get("milestone") or "-"),
                                ("Content fingerprint", m.get("fingerprint") or "-"),
                                ("Signature status", f"{rel['signature']['text']}" + (f" ({', '.join(rel['signature']['signers'])})" if rel['signature']['signers'] else "")),
                                ("Previous release", rel.get("previous") or "none")]),
                        ("h", "Notes"), ("p", rel.get("notes") or "No notes."),
                        ("h", "Build"),
                        ("kv", [("Build", b.get("id") or "-"), ("Built at", b.get("at") or "-"), ("Configuration", b.get("configuration") or "-"),
                                ("Toolchain", b.get("toolchain") or "-"), ("IDE", b.get("ide") or "-"),
                                ("Environment", _env_text(b.get("environment"))),
                                ("Errors / warnings", f"{b.get('errors', 0)} / {b.get('warnings', 0)}")])]
        mem = b.get("memory") or []
        if mem:
            blocks.append(("table", ["Memory", "Used", "Size"], [[str(x.get("name", "")), str(x.get("used", "")), str(x.get("size", ""))] for x in mem]))
        blocks += [("h", "Files"),
                   ("table", ["File", "Kind", "Size", "sha256"], [[f["name"], f["kind"], f"{f['size']:,} B", f["sha256"]] for f in rel["files"]])]
        crs = rel.get("crs") or []
        blocks += [("h", "Change requests adopted since the previous release"),
                   ("table", ["CR", "Stage", "From", "To", "Reason", "By", "When"],
                    [[c["id"], STAGE_LABEL.get(c["stage"], c["stage"]), c.get("fromLabel") or "-", c.get("toLabel", ""), c.get("reason", ""), c.get("by", ""), c.get("at", "")] for c in crs])
                   if crs else ("p", "None.")]
        blocks.append(("note", "The software carries its baseline: Karnex_Release.c holds KARNEX_SYS_BASELINE, KARNEX_MILESTONE, "
                               "KARNEX_SW_VERSION and KARNEX_FINGERPRINT (the first 8 characters of the fingerprint above)."))
        return blocks, f"{proj.get('name') or project_id} · release {rel['version']} · {m['label']}"

    def notes(self, project_id: str, rel: dict, fmt: str) -> bytes:
        from app.generate import report_doc
        blocks, footer = self.notes_blocks(project_id, rel)
        return report_doc.render(blocks, fmt, footer)[0]

    def view(self, project_id: str) -> dict:
        state = self.load(project_id)
        builds = []
        for h in self.builds(project_id)[:20]:
            full = self.build(project_id, h["id"]) or h
            row = {k: full.get(k) for k in ("id", "at", "status", "configuration", "toolchain", "ide", "errors", "warnings",
                                             "outputs", "baseline", "swVersion", "environment")}
            row["eligible"] = self.eligibility(project_id, full, state)
            builds.append(row)
        rels = []
        for r in reversed(state["releases"]):
            rels.append({**r, "flashes": self.flashes(project_id, r["id"])})
        return {"nextVersion": state["nextVersion"], "mark": mark_for(project_id, self.data_dir), "builds": builds,
                "releases": rels}

