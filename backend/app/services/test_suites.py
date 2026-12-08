"""Software validation: test suites run on a released software (KARNEX, 2026-12-08).

A suite is made for one System Engineering baseline and one software release built from it (chosen in either order:
a baseline lists the releases built on it, a release names its baseline). It takes every test case approved for that
baseline in the test catalogue (``test_catalogue``) as a frozen copy. Life cycle:

    draft -> approved (for execution) -> in_execution -> completed

Approving is a confirmation like a baseline signature: the approver types their password again (with sign-in off,
their name). Once approved the test list never changes. Per test case the tester records the verdict (pass, fail,
blocked, not_run), evidence (text: observed values, log reference) and attachments (files). Every verdict change is
kept in the case's history. The suite is completed when every case has a verdict other than not_run, or when the
tester marks it complete.

Kept in ``<data>/<project>/test_suites/suites.json``; attachments in
``<data>/<project>/test_suites/<SUITE-nnn>/<test id>/<file>``. Never calls the AI.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services import test_catalogue as cat

FOLDER = "test_suites"
FILE = "suites.json"
VERDICTS = ("pass", "fail", "blocked", "not_run")
MAX_EVIDENCE = 4000
MAX_ATTACHMENT = 25 * 1024 * 1024
BINARY_KINDS = ("hex", "s19", "srec", "mot", "elf", "bin")


class SuiteError(ValueError):
    pass


class SuiteConflict(SuiteError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _read(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None
    except (OSError, ValueError):
        return None


def safe_name(name: str) -> str:
    base = re.split(r"[\\/]", name or "")[-1].strip()
    base = re.sub(r'[<>:"|?*\x00-\x1f]', "_", base)
    if base in ("", ".", "..") or base.startswith("."):
        raise SuiteError("That file name cannot be used.")
    return base[:160]


class TestSuiteService:
    __test__ = False

    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = Path(data_dir or settings.data_dir)

    # ---- store
    def _dir(self, project_id: str) -> Path:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", project_id or "") or project_id in (".", ".."):
            raise SuiteError("Unknown project.")
        return self.data_dir / project_id / FOLDER

    def load(self, project_id: str) -> dict:
        raw = _read(self._dir(project_id) / FILE)
        st = raw if isinstance(raw, dict) else {}
        st.setdefault("suites", [])
        return st

    def _save(self, project_id: str, st: dict) -> None:
        d = self._dir(project_id)
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / (FILE + ".tmp")
        tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
        tmp.replace(d / FILE)

    def _get(self, st: dict, suite_id: str) -> dict:
        s = next((x for x in st["suites"] if x["id"] == suite_id), None)
        if not s:
            raise SuiteError("Unknown test suite.")
        return s

    # ---- what can be chosen
    def _baselines(self, project_id: str) -> tuple[dict, list[dict]]:
        from app.services.baseline_service import BaselineService
        state = BaselineService(self.data_dir).load(project_id)
        ms = {m["id"]: m.get("name", "") for m in state["milestones"]}
        rows = [{"id": b["id"], "label": b["label"], "version": b.get("version", ""), "milestone": ms.get(b.get("milestoneId"), ""),
                 "approvedTests": cat.approved_count(project_id, b["id"], self.data_dir)}
                for b in state["baselines"] if b.get("status") == "approved"]
        return state, rows

    def _releases(self, project_id: str) -> list[dict]:
        from app.services.release_service import ReleaseService
        out = []
        for r in ReleaseService(self.data_dir).load(project_id)["releases"]:
            m = r.get("baseline") or {}
            binary = next((f for f in r.get("files", []) if f.get("kind") in BINARY_KINDS), None)
            out.append({"id": r["id"], "version": r.get("version", ""), "baselineId": m.get("baselineId", ""),
                        "baselineLabel": m.get("label", ""), "milestone": m.get("milestone", ""), "createdAt": r.get("createdAt", ""),
                        "binary": {"name": binary["name"], "sha256": binary["sha256"]} if binary else None})
        return out

    def options(self, project_id: str) -> dict:
        """Approved baselines (with how many tests are approved for each) and the releases with the baseline each was
        built from, so the page can offer either order."""
        _, baselines = self._baselines(project_id)
        return {"baselines": baselines, "releases": self._releases(project_id)}

    # ---- view
    @staticmethod
    def summary(s: dict) -> dict:
        cases = s.get("cases", [])
        n = {v: sum(1 for c in cases if c.get("verdict") == v) for v in VERDICTS}
        executed = n["pass"] + n["fail"] + n["blocked"]
        return {"total": len(cases), "executed": executed, **n, "open": len(cases) - executed}

    def view(self, project_id: str) -> dict:
        st = self.load(project_id)
        suites = [{**s, "summary": self.summary(s)} for s in reversed(st["suites"])]
        return {"suites": suites, **self.options(project_id)}

    def get(self, project_id: str, suite_id: str) -> dict:
        s = self._get(self.load(project_id), suite_id)
        return {**s, "summary": self.summary(s)}

    # ---- create
    def create(self, project_id: str, baseline_id: str = "", release_id: str = "", name: str = "", by: str = "") -> dict:
        _, baselines = self._baselines(project_id)
        releases = self._releases(project_id)
        rel = next((r for r in releases if r["id"] == release_id), None) if release_id else None
        if release_id and not rel:
            raise SuiteError("Unknown software release.")
        if rel and not rel["baselineId"]:
            raise SuiteError(f"Release {rel['version']} was built without a baseline: it cannot be validated against one.")
        if rel and baseline_id and rel["baselineId"] != baseline_id:
            raise SuiteError(f"Release {rel['version']} was built from {rel['baselineLabel']}, not from the baseline chosen.")
        baseline_id = baseline_id or (rel or {}).get("baselineId", "")
        if not baseline_id:
            raise SuiteError("Choose the baseline and the released software.")
        b = next((x for x in baselines if x["id"] == baseline_id), None)
        if not b:
            raise SuiteError("That baseline is not approved: a suite is made only for an approved baseline.")
        if not rel:
            raise SuiteError(f"Choose the released software built from {b['label']}.")
        tests = cat.approved(project_id, baseline_id, self.data_dir)
        if not tests:
            raise SuiteError(f"No test case is approved for {b['label']}: approve the test cases in Test specification first.")
        st = self.load(project_id)
        nums = [int(x["id"][6:]) for x in st["suites"] if re.fullmatch(r"SUITE-\d+", x.get("id", ""))]
        sid = f"SUITE-{(max(nums) + 1) if nums else 1:03d}"
        at = _now()
        s = {"id": sid, "name": (name or "").strip()[:120] or f"Validation of {rel['version']} on {b['label']}",
             "baselineId": b["id"], "baselineLabel": b["label"], "milestone": b["milestone"],
             "releaseId": rel["id"], "version": rel["version"], "binary": rel["binary"],
             "status": "draft", "createdBy": (by or "")[:80], "createdAt": at, "approval": None,
             "completedAt": "", "completedBy": "", "manualComplete": False,
             "cases": [{**t, "verdict": "not_run", "evidence": "", "attachments": [], "by": "", "at": "", "history": []}
                       for t in tests]}
        st["suites"].append(s)
        self._save(project_id, st)
        self._audit(project_id, by, f"Created {sid}", f"{len(tests)} test cases · {b['label']} · release {rel['version']}")
        return {**s, "summary": self.summary(s)}

    def delete(self, project_id: str, suite_id: str) -> dict:
        st = self.load(project_id)
        s = self._get(st, suite_id)
        if s["status"] != "draft":
            raise SuiteConflict(f"{suite_id} is approved for execution: it is kept.")
        st["suites"] = [x for x in st["suites"] if x["id"] != suite_id]
        self._save(project_id, st)
        return self.view(project_id)

    # ---- approval
    def approve(self, project_id: str, suite_id: str, user: dict | None = None, password: str = "", name: str = "",
                comment: str = "") -> dict:
        from app.services import auth_service as auth
        st = self.load(project_id)
        s = self._get(st, suite_id)
        if s["status"] != "draft":
            raise SuiteConflict(f"{suite_id} is already approved for execution.")
        if auth.enabled():
            if not user:
                raise PermissionError("Sign in to approve a test suite.")
            try:
                auth.verify(user["username"], password or "")
            except auth.AuthError as e:
                raise PermissionError(f"The suite was not approved: {e}") from e
            who, method = user.get("name") or user["username"], "password"
        else:
            who = (name or "").strip()[:80]
            if not who:
                raise SuiteError("Type your name to approve (sign-in is off on this studio, so no password is asked).")
            method = "name typed (sign-in off)"
        s["status"] = "approved"
        s["approval"] = {"by": who, "at": _now(), "method": method, "comment": (comment or "").strip()[:1000]}
        self._save(project_id, st)
        self._audit(project_id, who, f"Approved {suite_id} for execution", f"{len(s['cases'])} test cases · {method}")
        return {**s, "summary": self.summary(s)}

    # ---- execution
    def _executable(self, s: dict) -> None:
        if s["status"] == "draft":
            raise SuiteConflict(f"{s['id']} is not approved for execution yet: verdicts are recorded after approval.")

    def _case(self, s: dict, test_id: str) -> dict:
        c = next((x for x in s["cases"] if x["id"] == test_id), None)
        if not c:
            raise SuiteError(f"{test_id} is not in {s['id']}.")
        return c

    def _status(self, s: dict, by: str = "") -> None:
        done = all(c.get("verdict") in ("pass", "fail", "blocked") for c in s["cases"])
        if done or s.get("manualComplete"):
            if s["status"] != "completed":
                s["status"], s["completedAt"], s["completedBy"] = "completed", _now(), (by or "")[:80]
        else:
            s["status"], s["completedAt"], s["completedBy"] = "in_execution", "", ""

    def record(self, project_id: str, suite_id: str, test_id: str, verdict: str | None = None, evidence: str | None = None,
               by: str = "") -> dict:
        st = self.load(project_id)
        s = self._get(st, suite_id)
        self._executable(s)
        c = self._case(s, test_id)
        if verdict is not None and verdict not in VERDICTS:
            raise SuiteError("The verdict is pass, fail, blocked or not_run.")
        at = _now()
        if verdict is not None and verdict != c["verdict"]:
            c["history"].append({"from": c["verdict"], "to": verdict, "by": (by or "")[:80], "at": at})
            c["verdict"] = verdict
        if evidence is not None:
            c["evidence"] = evidence.strip()[:MAX_EVIDENCE]
        c["by"], c["at"] = (by or "")[:80], at
        self._status(s, by)
        self._save(project_id, st)
        return {**s, "summary": self.summary(s)}

    def complete(self, project_id: str, suite_id: str, by: str = "") -> dict:
        st = self.load(project_id)
        s = self._get(st, suite_id)
        self._executable(s)
        s["manualComplete"] = True
        self._status(s, by)
        self._save(project_id, st)
        sm = self.summary(s)
        self._audit(project_id, by, f"Completed {suite_id}",
                    f"{sm['pass']} pass · {sm['fail']} fail · {sm['blocked']} blocked · {sm['not_run']} not run")
        return {**s, "summary": sm}

    def reopen(self, project_id: str, suite_id: str, by: str = "") -> dict:
        st = self.load(project_id)
        s = self._get(st, suite_id)
        self._executable(s)
        s["manualComplete"] = False
        self._status(s, by)
        self._save(project_id, st)
        return {**s, "summary": self.summary(s)}

    # ---- attachments
    def _case_dir(self, project_id: str, suite_id: str, test_id: str) -> Path:
        if not re.fullmatch(r"SUITE-\d+", suite_id) or not re.fullmatch(r"[A-Za-z0-9_.-]+", test_id) or test_id in (".", ".."):
            raise SuiteError("Unknown test case.")
        return self._dir(project_id) / suite_id / test_id

    def attach(self, project_id: str, suite_id: str, test_id: str, filename: str, data: bytes, by: str = "") -> dict:
        import hashlib
        if len(data) > MAX_ATTACHMENT:
            raise SuiteError("An attachment is at most 25 MB.")
        st = self.load(project_id)
        s = self._get(st, suite_id)
        self._executable(s)
        c = self._case(s, test_id)
        name = safe_name(filename)
        d = self._case_dir(project_id, suite_id, test_id)
        d.mkdir(parents=True, exist_ok=True)
        stem, dot, ext = name.rpartition(".")
        final, n = name, 2
        while (d / final).exists():
            final = f"{stem}_{n}.{ext}" if dot else f"{name}_{n}"
            n += 1
        (d / final).write_bytes(data)
        c["attachments"].append({"name": final, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                                 "by": (by or "")[:80], "at": _now()})
        self._save(project_id, st)
        return {**s, "summary": self.summary(s)}

    def attachment_path(self, project_id: str, suite_id: str, test_id: str, name: str) -> Path:
        s = self._get(self.load(project_id), suite_id)
        c = self._case(s, test_id)
        if name not in {a["name"] for a in c["attachments"]}:
            raise SuiteError("That file is not attached to this test case.")
        p = self._case_dir(project_id, suite_id, test_id) / name
        if not p.is_file():
            raise SuiteError("The attached file is missing on the server.")
        return p

    def remove_attachment(self, project_id: str, suite_id: str, test_id: str, name: str, by: str = "") -> dict:
        st = self.load(project_id)
        s = self._get(st, suite_id)
        self._executable(s)
        c = self._case(s, test_id)
        if name not in {a["name"] for a in c["attachments"]}:
            raise SuiteError("That file is not attached to this test case.")
        c["attachments"] = [a for a in c["attachments"] if a["name"] != name]
        c["history"].append({"removed": name, "by": (by or "")[:80], "at": _now()})
        p = self._case_dir(project_id, suite_id, test_id) / name
        if p.is_file():
            p.unlink()
        self._save(project_id, st)
        return {**s, "summary": self.summary(s)}

    def _audit(self, project_id: str, actor: str, action: str, detail: str) -> None:
        try:
            from app.models.audit import AuditCategory, AuditEvent
            from app.services.audit_service import AuditService
            AuditService(data_dir=self.data_dir).log(project_id, AuditEvent(
                actor=actor or "local", role="engineer", category=AuditCategory.APPROVAL, action=action, detail=detail))
        except Exception:  # noqa: BLE001 - the audit log never stops the work
            pass
