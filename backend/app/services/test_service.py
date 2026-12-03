"""Phase 17 — test generation, execution recording and coverage.

Generates requirement-based test cases (plus timing/safety/security kinds where
applicable), lets results be recorded with evidence, and computes coverage over
requirements, SWCs and interfaces. Pure orchestration; no AI.
"""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.project import HistoryEventKind, ProjectStatus
from app.models.testing import (
    Coverage,
    RecordResultRequest,
    TestCase,
    TestKind,
    TestStatus,
    TestSuite,
)
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.architecture_store import ArchitectureStore, store as default_arch_store
from app.store.requirement_store import RequirementStore, store as default_req_store


class TestService:
    def __init__(
        self,
        req_store: RequirementStore | None = None,
        arch_store: ArchitectureStore | None = None,
        project_service: ProjectService | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self.reqs = req_store or default_req_store
        self.arch = arch_store or default_arch_store
        self.projects = project_service or ProjectService()
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "tests.json"

    def get(self, project_id: str) -> TestSuite | None:
        path = self._path(project_id)
        if not path.is_file():
            return None
        return TestSuite.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def generate(self, project_id: str) -> TestSuite:
        reqs = [r for r in self.reqs.load(project_id) if r.approvalStatus.value == "approved"]
        existing = self.get(project_id)
        prior = {c.id: c for c in existing.cases} if existing else {}

        cases: list[TestCase] = []
        for i, r in enumerate(reqs, start=1):
            tid = f"TC-{i:04d}"
            kind = _kind_for(r.type.value)
            keep = prior.get(tid)
            cases.append(
                TestCase(
                    id=tid,
                    kind=kind,
                    title=f"Verify {r.title}",
                    relatedRequirementIds=[r.id],
                    preconditions="ECU initialised.",
                    inputs=r.statement,
                    steps=["Set up preconditions", "Apply inputs", "Observe outputs"],
                    expected=r.acceptanceCriteria or "Behaviour matches requirement.",
                    # preserve recorded results across regeneration
                    actual=keep.actual if keep else "",
                    status=keep.status if keep else TestStatus.NOT_RUN,
                    evidence=keep.evidence if keep else "",
                    environment=keep.environment if keep else "",
                )
            )

        suite = TestSuite(projectId=project_id, cases=cases, coverage=self._coverage(project_id, cases))
        self._save(suite)
        project = self.projects.get(project_id)
        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED, f"Generated {len(cases)} test case(s)."
        )
        self.projects.store.save(project)  # persist history before advancing
        try:
            self.projects.advance_stage(project_id, "testing")
        except Exception:
            pass
        return suite

    def record(self, project_id: str, case_id: str, req: RecordResultRequest) -> TestSuite:
        suite = self.get(project_id)
        if not suite:
            raise KeyError("no suite")
        case = next((c for c in suite.cases if c.id == case_id), None)
        if not case:
            raise KeyError(case_id)
        case.status = req.status
        case.actual = req.actual
        case.evidence = req.evidence
        case.environment = req.environment
        suite.coverage = self._coverage(project_id, suite.cases)
        self._save(suite)

        # if all pass, mark project validated-through-test
        if suite.cases and all(c.status == TestStatus.PASS for c in suite.cases):
            project = self.projects.get(project_id)
            project.status = ProjectStatus.VALIDATED
            history_service.append(project, HistoryEventKind.STATUS_CHANGED, "All tests passed.")
            self.projects.store.save(project)
        return suite

    def _coverage(self, project_id: str, cases: list[TestCase]) -> Coverage:
        reqs = [r for r in self.reqs.load(project_id) if r.approvalStatus.value == "approved"]
        arch = self.arch.load(project_id)
        covered_reqs = {rid for c in cases for rid in c.relatedRequirementIds if c.status == TestStatus.PASS}
        total_reqs = {r.id for r in reqs}
        req_cov = _pct(len(covered_reqs & total_reqs), len(total_reqs))

        swc_cov = fn_cov = iface_cov = 0.0
        if arch:
            swc_reqs = {rid for s in arch.swcs for rid in s.requirementIds}
            swc_cov = _pct(len(covered_reqs & swc_reqs), len(swc_reqs))
            funcs = [run.name for s in arch.swcs for run in s.runnables]
            fn_cov = _pct(len(covered_reqs), max(len(funcs), 1)) if funcs else 0.0
            ifaces = [i for s in arch.swcs for i in s.providedInterfaces + s.requiredInterfaces]
            iface_cov = _pct(len(covered_reqs), max(len(ifaces), 1)) if ifaces else 0.0
        return Coverage(requirements=req_cov, functions=min(fn_cov, 100.0),
                        swcs=swc_cov, interfaces=min(iface_cov, 100.0))

    def _save(self, suite: TestSuite) -> None:
        self._path(suite.projectId).write_text(suite.model_dump_json(indent=2), encoding="utf-8")


def _kind_for(req_type: str) -> TestKind:
    return {
        "communication": TestKind.COMMUNICATION,
        "diagnostic": TestKind.DIAGNOSTIC,
        "performance": TestKind.TIMING,
        "safety": TestKind.SAFETY,
        "security": TestKind.SECURITY,
    }.get(req_type, TestKind.REQUIREMENT)


def _pct(n: int, d: int) -> float:
    return round(100.0 * n / d, 1) if d else 0.0
