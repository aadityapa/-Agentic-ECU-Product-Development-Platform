"""Project lifecycle logic: create / open / save / rename / close / status.

Pure domain logic on top of the store. Every mutation:
  - keeps tabAvailability derived from workflow (never set by hand),
  - appends to the append-only history,
  - bumps updatedAt.
"""
from __future__ import annotations

import uuid

from app.services import auth_service
from app.core import workflow
from app.models.project import (
    HistoryEventKind,
    Project,
    ProjectSetup,
    ProjectSnapshot,
    ProjectStatus,
    ProjectSummary,
    WorkflowStageState,
)
from app.services import history_service
from app.store.file_store import FileStore, ProjectNotFound, store as default_store


class ProjectService:
    def __init__(self, store: FileStore | None = None) -> None:
        self.store = store or default_store

    # --- reads ---
    def list_projects(self) -> list[ProjectSummary]:
        items = self.store.list_summaries()
        user = auth_service.current_user.get()
        if user is None:                                      # no sign-in: everything, as before
            return items
        owners = auth_service.owners()
        if user.get("role") == "admin":                       # the administrator: everyone's, with whose it is
            names = {u["username"]: u.get("name") or u["username"] for u in auth_service.users()}
            for p in items:
                p.owner = owners.get(p.id)
                p.ownerName = names.get(p.owner) if p.owner else None
            return items
        return [p for p in items if owners.get(p.id) == user["username"]]

    def get(self, project_id: str) -> Project:
        return self.store.load(project_id)

    def open(self, project_id: str) -> Project:
        project = self.store.load(project_id)
        history_service.append(
            project, HistoryEventKind.OPENED, f"Opened project '{project.name}'."
        )
        return self.store.save(project)

    # --- writes ---
    def create(self, name: str) -> Project:
        wf = workflow.initial_workflow()
        project = Project(
            id=str(uuid.uuid4()),
            name=name,
            status=ProjectStatus.DRAFT,
            ecuType=None,
            workflow=wf,
            tabAvailability=workflow.derive_tab_availability(wf),
        )
        history_service.append(
            project, HistoryEventKind.CREATED, f"Created project '{name}'."
        )
        saved = self.store.save(project)
        user = auth_service.current_user.get()
        if user is not None:                                  # the signed-in engineer owns it
            auth_service.set_owner(saved.id, user["username"])
        return saved

    def update_setup(self, project_id: str, setup: ProjectSetup) -> Project:
        """Apply the Phase 2.1 setup form. ecuType flows through to the project
        header so the title bar reflects a known ECU immediately."""
        project = self.store.load(project_id)
        project.setup = setup
        if setup.ecuType:
            project.ecuType = setup.ecuType
        history_service.append(
            project, HistoryEventKind.SAVED, "Project setup updated."
        )
        return self.store.save(project)

    def snapshot(self, project_id: str) -> ProjectSnapshot:
        """Phase 2.2 derived snapshot. Counts real documents and analysis output;
        later steps feed in validation/requirement counts."""
        project = self.store.load(project_id)
        imported = self._count_documents(project_id)
        stmts, open_q, analyzed = self._analysis_stats(project_id)
        validation_status = self._validation_status(project_id)
        snap = self._compute_snapshot(
            project,
            imported_files=imported,
            requirement_count=stmts,
            open_questions=open_q,
            analyzed=analyzed,
            validation_status=validation_status,
        )
        from app.services import progress

        snap.progress = progress.gather(self.store.data_dir / project_id)
        return snap

    @staticmethod
    def _validation_status(project_id: str) -> str:
        try:
            from app.store.issue_store import IssueStore

            issues = IssueStore().load(project_id)
            if not issues:
                return "not_run"
            open_count = sum(
                1 for i in issues if i.resolution.action.value == "open"
            )
            return f"{open_count} open" if open_count else "resolved"
        except Exception:
            return "not_run"

    @staticmethod
    def _analysis_stats(project_id: str) -> tuple[int, int, bool]:
        try:
            from app.store.analysis_store import AnalysisStore

            result = AnalysisStore().load(project_id)
            if not result:
                return 0, 0, False
            open_q = sum(len(s.flags) for s in result.statements)
            open_q += len(result.ecuIdentification.questions)
            return len(result.statements), open_q, True
        except Exception:
            return 0, 0, False

    @staticmethod
    def _count_documents(project_id: str) -> int:
        # Lazy import keeps the document store out of the lifecycle module's
        # import graph (avoids a cycle) while still surfacing a real count.
        try:
            from app.store.document_store import DocumentStore

            return len(DocumentStore().list_documents(project_id))
        except Exception:
            return 0

    @staticmethod
    def _compute_snapshot(
        project: Project,
        imported_files: int = 0,
        requirement_count: int = 0,
        open_questions: int = 0,
        analyzed: bool = False,
        validation_status: str = "not_run",
    ) -> ProjectSnapshot:
        analysis = {
            ProjectStatus.DRAFT: "not_started",
            ProjectStatus.ANALYZING: "in_progress",
            ProjectStatus.IN_PROGRESS: "complete" if analyzed else "not_started",
            ProjectStatus.VALIDATED: "complete",
            ProjectStatus.ERROR: "error",
        }[project.status]
        latest = project.history[-1].message if project.history else None
        return ProjectSnapshot(
            importedFiles=imported_files,
            analysisStatus=analysis,
            identifiedEcu=project.ecuType,
            requirementCount=requirement_count,
            openQuestions=open_questions,
            validationStatus=validation_status,
            architectureStatus="not_started",
            generationStatus="not_started",
            buildStatus="not_started",
            testStatus="not_started",
            latestActivity=latest,
        )

    def save(self, project: Project) -> Project:
        # Re-derive availability so it can never drift from workflow state.
        project.tabAvailability = workflow.derive_tab_availability(project.workflow)
        history_service.append(project, HistoryEventKind.SAVED, "Project saved.")
        return self.store.save(project)

    def rename(self, project_id: str, name: str) -> Project:
        project = self.store.load(project_id)
        old = project.name
        project.name = name
        history_service.append(
            project, HistoryEventKind.RENAMED, f"Renamed '{old}' -> '{name}'."
        )
        return self.store.save(project)

    def set_status(self, project_id: str, status: ProjectStatus) -> Project:
        project = self.store.load(project_id)
        project.status = status
        history_service.append(
            project,
            HistoryEventKind.STATUS_CHANGED,
            f"Status changed to '{status.value}'.",
        )
        return self.store.save(project)

    def advance_stage(self, project_id: str, stage_id: str) -> Project:
        """Mark a stage done and activate the next pending stage.

        Used by later phases as engineering steps complete. Included now so the
        gating logic is exercised and tested from Phase 1.
        """
        project = self.store.load(project_id)
        found = False
        for i, stage in enumerate(project.workflow):
            if stage.id == stage_id:
                stage.state = WorkflowStageState.DONE
                found = True
                # activate the next still-pending stage
                for nxt in project.workflow[i + 1:]:
                    if nxt.state == WorkflowStageState.PENDING:
                        nxt.state = WorkflowStageState.ACTIVE
                        break
                break
        if not found:
            raise KeyError(f"Unknown stage id: {stage_id}")
        project.tabAvailability = workflow.derive_tab_availability(project.workflow)
        if project.status == ProjectStatus.DRAFT:
            project.status = ProjectStatus.IN_PROGRESS
        history_service.append(
            project,
            HistoryEventKind.STAGE_CHANGED,
            f"Stage '{stage_id}' completed.",
        )
        return self.store.save(project)

    def ensure_stage(self, project_id: str, stage_id: str) -> Project:
        """Make a stage/tab available (ACTIVE) regardless of workflow shape —
        appends the stage if an older project doesn't have it. Used to unlock the
        Build tab once the architecture is confirmed."""
        project = self.store.load(project_id)
        stage = next((s for s in project.workflow if s.id == stage_id), None)
        if stage is None:
            label = dict(workflow.STAGE_DEFS).get(stage_id, stage_id.title())
            project.workflow.append(
                WorkflowStage(id=stage_id, label=label, state=WorkflowStageState.ACTIVE)
            )
        elif stage.state == WorkflowStageState.PENDING:
            stage.state = WorkflowStageState.ACTIVE
        project.tabAvailability = workflow.derive_tab_availability(project.workflow)
        if project.status == ProjectStatus.DRAFT:
            project.status = ProjectStatus.IN_PROGRESS
        return self.store.save(project)

    def delete(self, project_id: str) -> None:
        """Permanently delete a project and all its data."""
        if not self.store.exists(project_id):
            raise ProjectNotFound(project_id)
        self.store.delete(project_id)
        auth_service.forget_project(project_id)

    def close(self, project_id: str) -> Project:
        project = self.store.load(project_id)
        history_service.append(
            project, HistoryEventKind.CLOSED, f"Closed project '{project.name}'."
        )
        return self.store.save(project)


# Re-export for convenience
__all__ = ["ProjectService", "ProjectNotFound"]
