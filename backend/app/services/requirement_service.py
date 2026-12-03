"""Phase 7 — structured requirement generation.

Deterministically assembles formal requirements from analysed statements:
maps each statement's class to a group (System / Hardware / Software), assigns a
unique ID, and fills the quality fields. Traceability back to the source
statement (and thus the original document) is preserved on every requirement.

Manually edited requirements are never overwritten by regeneration — a
regenerate keeps user-approved/edited requirements and only adds new ones for
statements not yet represented (rule 8: never overwrite manual work).
"""
from __future__ import annotations

from app.core.ids import req_id
from app.models.analysis import RequirementClass, Statement
from app.models.project import HistoryEventKind
from app.models.requirement import (
    ApprovalStatus,
    ApproveRequest,
    ChangeEntry,
    Priority,
    ReqGroup,
    ReqType,
    Requirement,
    RequirementPatch,
)
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.analysis_store import AnalysisStore, store as default_analysis_store
from app.store.requirement_store import (
    RequirementStore,
    store as default_req_store,
)

CLASS_GROUP = {
    RequirementClass.HARDWARE: ReqGroup.HARDWARE,
    RequirementClass.MEMORY: ReqGroup.HARDWARE,
    RequirementClass.ENVIRONMENTAL: ReqGroup.HARDWARE,
    RequirementClass.INTERFACE: ReqGroup.HARDWARE,
    RequirementClass.SOFTWARE: ReqGroup.SOFTWARE,
    RequirementClass.COMMUNICATION: ReqGroup.SOFTWARE,
    RequirementClass.DIAGNOSTIC: ReqGroup.SOFTWARE,
    RequirementClass.TIMING: ReqGroup.SOFTWARE,
    RequirementClass.CALIBRATION: ReqGroup.SOFTWARE,
    RequirementClass.SAFETY: ReqGroup.SOFTWARE,
    RequirementClass.SECURITY: ReqGroup.SOFTWARE,
}

CLASS_TYPE = {
    RequirementClass.COMMUNICATION: ReqType.COMMUNICATION,
    RequirementClass.DIAGNOSTIC: ReqType.DIAGNOSTIC,
    RequirementClass.SAFETY: ReqType.SAFETY,
    RequirementClass.SECURITY: ReqType.SECURITY,
    RequirementClass.INTERFACE: ReqType.INTERFACE,
    RequirementClass.PERFORMANCE: ReqType.PERFORMANCE,
    RequirementClass.TIMING: ReqType.PERFORMANCE,
    RequirementClass.NONFUNCTIONAL: ReqType.NONFUNCTIONAL,
}


class NoAnalysis(Exception):
    pass


class RequirementService:
    def __init__(
        self,
        req_store: RequirementStore | None = None,
        analysis_store: AnalysisStore | None = None,
        project_service: ProjectService | None = None,
    ) -> None:
        self.reqs = req_store or default_req_store
        self.analyses = analysis_store or default_analysis_store
        self.projects = project_service or ProjectService()

    def list(self, project_id: str) -> list[Requirement]:
        return self.reqs.load(project_id)

    def generate(self, project_id: str) -> list[Requirement]:
        analysis = self.analyses.load(project_id)
        if not analysis:
            raise NoAnalysis("Run analysis before generating requirements.")

        existing = self.reqs.load(project_id)
        # Never overwrite manual work: keep requirements already derived, keyed
        # by their source statement id.
        covered = {r.sourceStatementId for r in existing if r.sourceStatementId}
        counters: dict[ReqGroup, int] = {g: 0 for g in ReqGroup}
        for r in existing:
            counters[r.group] = max(counters[r.group], _index_of(r.id))

        new_reqs: list[Requirement] = list(existing)
        for stmt in analysis.statements:
            if stmt.id in covered:
                continue
            group = CLASS_GROUP.get(stmt.classification, ReqGroup.SYSTEM)
            counters[group] += 1
            new_reqs.append(_build(stmt, group, counters[group]))

        self.reqs.save(project_id, new_reqs)

        project = self.projects.get(project_id)
        history_service.append(
            project,
            HistoryEventKind.STAGE_CHANGED,
            f"Generated {len(new_reqs)} structured requirement(s).",
        )
        # unlock the follow-on stages (HW/SW are folded into these)
        for stage in ("clarifications", "architecture"):
            try:
                self.projects.advance_stage(project_id, stage)
            except Exception:
                pass
        return new_reqs

    def patch(self, project_id: str, req_id_: str, patch: RequirementPatch) -> Requirement:
        reqs = self.reqs.load(project_id)
        target = next((r for r in reqs if r.id == req_id_), None)
        if not target:
            raise KeyError(req_id_)
        changes = []
        for field in ("title", "statement", "priority", "rationale", "acceptanceCriteria", "safetyClass"):
            val = getattr(patch, field)
            if val is not None:
                setattr(target, field, val)
                changes.append(field)
        if changes:
            target.edited = True
            target.changeHistory.append(ChangeEntry(change=f"Edited: {', '.join(changes)}"))
        self.reqs.save(project_id, reqs)
        return target

    def add_comment(self, project_id: str, req_id_: str, text: str, by: str | None) -> Requirement:
        from app.models.requirement import Comment

        reqs = self.reqs.load(project_id)
        target = next((r for r in reqs if r.id == req_id_), None)
        if not target:
            raise KeyError(req_id_)
        target.comments.append(Comment(text=text, by=by))
        self.reqs.save(project_id, reqs)
        return target

    def approve(self, project_id: str, req: ApproveRequest) -> list[Requirement]:
        reqs = self.reqs.load(project_id)
        ids = set(req.ids) if req.ids else {r.id for r in reqs}
        for r in reqs:
            if r.id in ids:
                r.approvalStatus = ApprovalStatus.APPROVED
                r.changeHistory.append(ChangeEntry(change="Approved", by=req.by))
        self.reqs.save(project_id, reqs)
        return reqs


def _index_of(rid: str) -> int:
    try:
        return int(rid.rsplit("-", 1)[-1])
    except ValueError:
        return 0


def _build(stmt: Statement, group: ReqGroup, index: int) -> Requirement:
    words = stmt.text.split()
    title = " ".join(words[:6]) + ("…" if len(words) > 6 else "")
    rtype = CLASS_TYPE.get(stmt.classification, ReqType.FUNCTIONAL)
    priority = Priority.HIGH if stmt.classification in (
        RequirementClass.SAFETY, RequirementClass.SECURITY
    ) else Priority.MEDIUM
    source = [
        _ref_str(s) for s in stmt.sourceRefs
    ] or ["manual/derived"]
    return Requirement(
        id=req_id(group.value, index),
        group=group,
        title=title or f"Requirement {index}",
        statement=stmt.text,
        type=rtype,
        priority=priority,
        rationale=f"Derived from source requirement (class: {stmt.classification.value}).",
        source=source,
        assumptions=[],
        safetyClass="QM",
        securityRelevant=stmt.classification == RequirementClass.SECURITY,
        verificationMethod="Test",
        acceptanceCriteria="",
        approvalStatus=ApprovalStatus.DRAFT,
        sourceStatementId=stmt.id,
        changeHistory=[ChangeEntry(change="Generated from analysis")],
    )


def _ref_str(ref) -> str:
    if ref.sheet:
        return f"{ref.sheet}:{ref.row}"
    if ref.page:
        return f"p.{ref.page}"
    if ref.row:
        return f"row {ref.row}"
    if ref.paragraph:
        return f"¶{ref.paragraph}"
    return "source"
