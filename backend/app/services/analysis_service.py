"""Phase 4 analysis orchestration.

Gathers extracted units, runs the selected AI provider (isolated behind the
AIProvider interface), persists the result, and advances the workflow so the
Clarifications stage unlocks. The ECU type is NOT written to the project header
automatically — a low-confidence identification requires explicit user
confirmation (rule 6; "must not silently select an ECU when confidence is low").
"""
from __future__ import annotations

from app.ai import injection_guard
from app.ai.ai_service import AIProvider, get_provider
from app.models.analysis import AnalysisResult
from app.models.audit import AiInteraction, AuditCategory, AuditEvent
from app.models.project import HistoryEventKind, ProjectStatus
from app.models.questionnaire import Provenance
from app.services import history_service
from app.services.audit_service import AuditService
from app.services.project_service import ProjectService
from app.services.questionnaire_service import QuestionnaireService
from app.store.analysis_store import AnalysisStore, store as default_analysis_store
from app.store.document_store import DocumentStore, store as default_doc_store
from app.store.questionnaire_store import QuestionnaireStore


class NoRequirements(Exception):
    """Raised when analysis is requested but nothing has been imported."""


class AnalysisError(Exception):
    """Raised when the AI provider (e.g. OpenAI) fails during analysis. Carries a
    human-readable reason so the UI can show what actually went wrong."""


class AnalysisService:
    def __init__(
        self,
        provider: AIProvider | None = None,
        doc_store: DocumentStore | None = None,
        analysis_store: AnalysisStore | None = None,
        project_service: ProjectService | None = None,
        audit: AuditService | None = None,
        questionnaire: QuestionnaireService | None = None,
    ) -> None:
        self.provider = provider or get_provider()
        self.docs = doc_store or default_doc_store
        self.analyses = analysis_store or default_analysis_store
        self.projects = project_service or ProjectService()
        # Share the analysis store's data dir so audit/AI logs stay co-located
        # (and isolated per test).
        self.audit = audit or AuditService(data_dir=self.analyses.data_dir)
        # Keep the questionnaire co-located with the analysis store (per-test
        # isolation) so AI-proposed parameters prefill the same project's form.
        self.questionnaire = questionnaire or QuestionnaireService(
            q_store=QuestionnaireStore(data_dir=self.analyses.data_dir),
            analysis_store=self.analyses,
        )

    def get(self, project_id: str) -> AnalysisResult | None:
        return self.analyses.load(project_id)

    def analyze(self, project_id: str) -> AnalysisResult:
        units = self.docs.all_units(project_id)
        if not units:
            raise NoRequirements("Import or enter requirements before analyzing.")

        # Phase 20: rate-limit AI calls per project.
        self.audit.check_rate_limit(project_id)

        # mark analyzing
        project = self.projects.get(project_id)
        project.status = ProjectStatus.ANALYZING
        history_service.append(
            project, HistoryEventKind.STATUS_CHANGED, "Analysis started."
        )
        self.projects.store.save(project)

        # Phase 10/20: count prompt-injection attempts in the untrusted input.
        injection_attempts = sum(
            1 for u in units if injection_guard.has_injection_attempt(u.content)
        )
        input_chars = sum(len(u.content) for u in units)

        provider_name = getattr(self.provider, "name", "unknown")
        try:
            result = self.provider.analyze(project_id, units)
        except Exception as e:  # OpenAI auth/quota/timeout/model errors, etc.
            reason = f"{type(e).__name__}: {e}"
            # Record the failed exchange so it appears in the AI log panel.
            self.audit.log_ai(project_id, AiInteraction(
                provider=provider_name,
                operation="analyze",
                inputChars=input_chars,
                outputItems=0,
                injectionAttempts=injection_attempts,
                request=getattr(self.provider, "last_request", ""),
                response=f"ERROR — {reason}",
            ))
            project.status = ProjectStatus.ERROR
            history_service.append(
                project, HistoryEventKind.STATUS_CHANGED, f"Analysis failed: {reason}"
            )
            self.projects.store.save(project)
            raise AnalysisError(
                f"The {provider_name} analysis failed: {reason}. "
                "Check the AI log for the full request/response."
            ) from e

        self.analyses.save(result)

        # (Re)generate the questionnaire so AI-proposed parameters prefill the
        # form. generate() rebuilds and overwrites any prior questionnaire.
        self.questionnaire.generate(project_id)

        # Phase 20: log the AI interaction; Phase 21: audit the recommendation.
        self.audit.log_ai(project_id, AiInteraction(
            provider=provider_name,
            operation="analyze",
            inputChars=input_chars,
            outputItems=len(result.statements),
            injectionAttempts=injection_attempts,
            request=getattr(self.provider, "last_request", ""),
            response=getattr(self.provider, "last_response", ""),
        ))
        self.audit.log(project_id, AuditEvent(
            category=AuditCategory.AI, action="analyze",
            detail=f"{len(result.statements)} statements; ECU={result.ecuIdentification.recommended}",
        ))

        # unlock Clarifications by completing the requirements stage
        self.projects.advance_stage(project_id, "requirements")
        return result

    def save_clarifications(
        self, project_id: str, answers: dict[int, str]
    ) -> AnalysisResult | None:
        """Persist the engineer's answers to the AI's clarifying questions and
        feed each answer into the Clarifications form (user_entered), so it is
        kept and flows into downstream steps."""
        result = self.analyses.load(project_id)
        if not result:
            return None
        for idx, text in answers.items():
            if idx < 0 or idx >= len(result.clarifications):
                continue
            clar = result.clarifications[idx]
            clar.userAnswer = text
            # Feed the form: keep the answer as a user-entered field.
            self.questionnaire.set_field(
                project_id,
                field_id=f"clar.{idx}",
                section="Clarification answers",
                label=clar.question,
                value=text,
                provenance=Provenance.USER_ENTERED,
            )
        self.analyses.save(result)
        return result

    def confirm_ecu(self, project_id: str, ecu_type: str) -> AnalysisResult | None:
        """User confirms (or overrides) the ECU type — the decision gate."""
        project = self.projects.get(project_id)
        project.ecuType = ecu_type
        history_service.append(
            project,
            HistoryEventKind.STATUS_CHANGED,
            f"ECU type confirmed: {ecu_type}.",
        )
        self.projects.store.save(project)
        result = self.analyses.load(project_id)
        if result:
            result.ecuIdentification.recommended = ecu_type
            result.ecuIdentification.lowConfidence = False
            self.analyses.save(result)
        return result
