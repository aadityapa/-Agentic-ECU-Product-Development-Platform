"""Phase 6 validation orchestration.

Runs the deterministic rules, merges with any prior resolutions (so re-running
does not discard user decisions), and drives the one-issue-at-a-time workflow.
An issue may be ignored only with a justification or an explicit accepted-risk.
"""
from __future__ import annotations

from app.models.issue import (
    ResolutionAction,
    ResolveRequest,
    Severity,
    SEVERITY_ORDER,
    ValidationIssue,
    stamp,
)
from app.models.project import HistoryEventKind, ProjectStatus
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.analysis_store import AnalysisStore, store as default_analysis_store
from app.store.issue_store import IssueStore, store as default_issue_store
from app.store.questionnaire_store import (
    QuestionnaireStore,
    store as default_q_store,
)
from app.validation import rules


class IgnoreNeedsJustification(Exception):
    pass


class ValidationService:
    def __init__(
        self,
        issue_store: IssueStore | None = None,
        analysis_store: AnalysisStore | None = None,
        q_store: QuestionnaireStore | None = None,
        project_service: ProjectService | None = None,
    ) -> None:
        self.issues = issue_store or default_issue_store
        self.analyses = analysis_store or default_analysis_store
        self.qs = q_store or default_q_store
        self.projects = project_service or ProjectService()

    def validate(self, project_id: str) -> list[ValidationIssue]:
        project = self.projects.get(project_id)
        analysis = self.analyses.load(project_id)
        questionnaire = self.qs.load(project_id)

        fresh = rules.run_all(project, analysis, questionnaire)

        # merge: preserve resolutions from prior identical issues
        prior = {i.id: i for i in self.issues.load(project_id)}
        for issue in fresh:
            if issue.id in prior and prior[issue.id].resolved:
                issue.resolution = prior[issue.id].resolution

        self.issues.save(project_id, fresh)

        history_service.append(
            project,
            HistoryEventKind.STATUS_CHANGED,
            f"Validation run: {len(fresh)} issue(s).",
        )
        self.projects.store.save(project)
        return self._sorted(fresh)

    def list_issues(self, project_id: str) -> list[ValidationIssue]:
        return self._sorted(self.issues.load(project_id))

    def next_open(self, project_id: str) -> ValidationIssue | None:
        return next((i for i in self.list_issues(project_id) if not i.resolved), None)

    def resolve(
        self, project_id: str, issue_id: str, req: ResolveRequest
    ) -> ValidationIssue:
        issues = self.issues.load(project_id)
        target = next((i for i in issues if i.id == issue_id), None)
        if not target:
            raise KeyError(issue_id)

        if req.action in (ResolutionAction.IGNORED, ResolutionAction.ACCEPTED_RISK):
            if not (req.justification and req.justification.strip()):
                raise IgnoreNeedsJustification(
                    "Ignoring an issue requires a justification or accepted risk."
                )

        target.resolution.action = req.action
        target.resolution.justification = req.justification
        target.resolution.response = req.response
        target.resolution.by = req.by
        stamp(target.resolution)

        self.issues.save(project_id, issues)

        # if nothing open remains, mark the project validated
        if not any(not i.resolved for i in issues):
            project = self.projects.get(project_id)
            project.status = ProjectStatus.VALIDATED
            history_service.append(
                project, HistoryEventKind.STATUS_CHANGED, "All issues resolved."
            )
            self.projects.store.save(project)

        return target

    def accepted_risks(self, project_id: str) -> list[ValidationIssue]:
        return [
            i
            for i in self.issues.load(project_id)
            if i.resolution.action
            in (ResolutionAction.IGNORED, ResolutionAction.ACCEPTED_RISK)
        ]

    @staticmethod
    def _sorted(issues: list[ValidationIssue]) -> list[ValidationIssue]:
        # unresolved first, then by severity
        return sorted(
            issues,
            key=lambda i: (i.resolved, SEVERITY_ORDER.get(i.severity, 9)),
        )
