"""Phase 19 — traceability and change management.

Assembles the bidirectional chain
  source → statement → requirement → SWC → code file → test case → result
from the persisted stores, and answers impact-analysis queries ("if this
requirement changes, what is affected?"). Read-only aggregation; no AI.
"""
from __future__ import annotations

from pathlib import Path

from app.core.config import settings
from app.models.codegen import CodeGenResult
from app.models.testing import TestSuite
from app.models.traceability import ImpactReport, TraceLink, TraceMatrix
from app.store.architecture_store import ArchitectureStore, store as default_arch_store
from app.store.requirement_store import RequirementStore, store as default_req_store


class TraceabilityService:
    def __init__(
        self,
        req_store: RequirementStore | None = None,
        arch_store: ArchitectureStore | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self.reqs = req_store or default_req_store
        self.arch = arch_store or default_arch_store
        self.data_dir = data_dir or settings.data_dir

    def _code(self, project_id: str) -> CodeGenResult | None:
        import json

        path = self.data_dir / project_id / "code" / "manifest.json"
        if not path.is_file():
            return None
        return CodeGenResult.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def _tests(self, project_id: str) -> TestSuite | None:
        import json

        path = self.data_dir / project_id / "tests.json"
        if not path.is_file():
            return None
        return TestSuite.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def matrix(self, project_id: str) -> TraceMatrix:
        reqs = self.reqs.load(project_id)
        arch = self.arch.load(project_id)
        code = self._code(project_id)
        tests = self._tests(project_id)

        swcs_by_req: dict[str, list[str]] = {}
        files_by_req: dict[str, list[str]] = {}
        if arch:
            for s in arch.swcs:
                for rid in s.requirementIds:
                    swcs_by_req.setdefault(rid, []).append(s.name)
        if code:
            for f in code.files:
                for rid in f.requirementIds:
                    files_by_req.setdefault(rid, []).append(f.path)

        tests_by_req: dict[str, list[str]] = {}
        status_by_req: dict[str, str] = {}
        if tests:
            for c in tests.cases:
                for rid in c.relatedRequirementIds:
                    tests_by_req.setdefault(rid, []).append(c.id)
                    # worst-case rollup: fail > not_run > pass
                    prev = status_by_req.get(rid)
                    status_by_req[rid] = _rollup(prev, c.status.value)

        links = [
            TraceLink(
                requirementId=r.id,
                group=r.group.value,
                approval=r.approvalStatus.value,
                sourceStatementId=r.sourceStatementId,
                sourceRefs=r.source,
                swcs=swcs_by_req.get(r.id, []),
                codeFiles=files_by_req.get(r.id, []),
                testCases=tests_by_req.get(r.id, []),
                testStatus=status_by_req.get(r.id, "not_run"),
            )
            for r in reqs
        ]
        return TraceMatrix(projectId=project_id, links=links)

    def impact(self, project_id: str, requirement_id: str) -> ImpactReport:
        matrix = self.matrix(project_id)
        link = next((l for l in matrix.links if l.requirementId == requirement_id), None)
        if not link:
            return ImpactReport(projectId=project_id, requirementId=requirement_id,
                                note="Requirement not found.")
        return ImpactReport(
            projectId=project_id,
            requirementId=requirement_id,
            affectedSwcs=link.swcs,
            affectedCodeFiles=link.codeFiles,
            affectedTests=link.testCases,
            note="Regenerate only these artifacts; keep other versions available.",
        )


def _rollup(prev: str | None, cur: str) -> str:
    order = {"fail": 0, "blocked": 1, "not_run": 2, "pass": 3}
    if prev is None:
        return cur
    return prev if order.get(prev, 9) <= order.get(cur, 9) else cur
