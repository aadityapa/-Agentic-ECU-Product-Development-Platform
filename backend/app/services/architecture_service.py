"""Phase 9 — architecture generation.

Runs only after the requirements approval gate is open (Phase 8). Assembles the
architecture proposal: AI-assisted SWC decomposition + deterministic BSW/MCAL
selection + architecture-view text + decisions/risks. Requires explicit approval
before configuration/code generation (rule 6).
"""
from __future__ import annotations

from app.ai import swc_templates
from app.models.architecture import (
    ApprovalStatus,
    ArchDecision,
    Architecture,
)
from app.models.project import HistoryEventKind
from app.services import approval, history_service
from app.services.project_service import ProjectService
from app.store.architecture_store import (
    ArchitectureStore,
    store as default_arch_store,
)
from app.store.analysis_store import AnalysisStore, store as default_analysis_store
from app.store.questionnaire_store import (
    QuestionnaireStore,
    store as default_q_store,
)
from app.store.requirement_store import RequirementStore, store as default_req_store
from app.validation import module_selection


class ArchitectureService:
    def __init__(
        self,
        arch_store: ArchitectureStore | None = None,
        req_store: RequirementStore | None = None,
        q_store: QuestionnaireStore | None = None,
        analysis_store: AnalysisStore | None = None,
        project_service: ProjectService | None = None,
    ) -> None:
        self.arch = arch_store or default_arch_store
        self.reqs = req_store or default_req_store
        self.qs = q_store or default_q_store
        self.analyses = analysis_store or default_analysis_store
        self.projects = project_service or ProjectService()

    def get(self, project_id: str) -> Architecture | None:
        return self.arch.load(project_id)

    def generate(self, project_id: str) -> Architecture:
        # Phase 8 gate: requirements must be approved first.
        approval.require_gate_open(project_id, self.reqs)

        project = self.projects.get(project_id)
        q = self.qs.load(project_id)
        analysis = self.analyses.load(project_id)
        reqs = self.reqs.load(project_id)
        req_ids = [r.id for r in reqs]

        ecu = project.ecuType or (
            analysis.ecuIdentification.recommended if analysis else None
        )
        swcs = swc_templates.propose_swcs(ecu, req_ids)
        bsw = module_selection.select_bsw(q)
        mcal = module_selection.select_mcal(q)

        arch = Architecture(
            projectId=project_id,
            systemContext=f"{ecu or 'ECU'} within the vehicle network; interfaces derived from approved requirements.",
            swBoundary="Application SWCs over RTE; BSW provides services; MCAL abstracts hardware.",
            communicationArch=_comm_text(q),
            diagnosticArch="UDS via Dcm, DTCs via Dem." if _b(q, "diag.uds") else "No diagnostics required.",
            memoryArch="NVM blocks over Fee/Fls for calibration and DTC storage.",
            modeArch="EcuM/BswM manage Run/Sleep/Wakeup states.",
            safetyArch=_safety_text(q),
            securityArch="Secure boot, SecOC, key management via Csm." if _b(q, "sec.secure_boot") else "No cybersecurity mechanisms required.",
            bootArch="Bootloader with UDS reprogramming (deferred to later phase).",
            deploymentArch="Single-core deployment; SWCs mapped to OS tasks by period.",
            swcs=swcs,
            bsw=bsw,
            mcal=mcal,
            decisions=_decisions(ecu, analysis),
            risks=_risks(analysis),
            approvalStatus=ApprovalStatus.DRAFT,
        )
        self.arch.save(arch)

        history_service.append(
            project,
            HistoryEventKind.STAGE_CHANGED,
            f"Architecture generated: {len(swcs)} SWCs, {len(bsw)} BSW, {len(mcal)} MCAL.",
        )
        # Trimmed flow: SWC/BSW/MCAL are produced inside the architecture stage,
        # so there are no separate stages to advance here.
        return arch

    def approve(self, project_id: str) -> Architecture:
        arch = self.arch.load(project_id)
        if not arch:
            raise KeyError("no architecture")
        arch.approvalStatus = ApprovalStatus.APPROVED
        for d in arch.decisions:
            d.open = False
        self.arch.save(arch)
        project = self.projects.get(project_id)
        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED, "Architecture approved."
        )
        self.projects.store.save(project)
        return arch


def _b(q, field_id: str) -> bool:
    if not q:
        return False
    f = next((x for x in q.fields if x.id == field_id), None)
    return bool(f and f.value)


def _comm_text(q) -> str:
    parts = []
    if _b(q, "comm.can"):
        parts.append("CAN via Com/PduR/CanIf/CanTp")
    if _b(q, "comm.lin"):
        parts.append("LIN via LinIf")
    if _b(q, "comm.eth"):
        parts.append("Ethernet via EthIf/TcpIp/SoAd")
    return ("; ".join(parts) + ".") if parts else "No external communication defined."


def _safety_text(q) -> str:
    f = next((x for x in q.fields if x.id == "safety.asil"), None) if q else None
    asil = f.value if f else "QM"
    if asil and asil != "QM":
        return f"ASIL {asil}: WdgM monitoring, freedom-from-interference partitioning."
    return "QM: no ASIL-specific mechanisms."


def _decisions(ecu, analysis) -> list[ArchDecision]:
    decisions = [
        ArchDecision(
            topic="ECU type",
            recommendation=ecu or "unconfirmed",
            alternatives=[a["type"] for a in (analysis.ecuIdentification.alternatives if analysis else [])],
            tradeoff="Drives SWC set and hardware class.",
            risk="Wrong type invalidates downstream selections.",
            open=ecu is None,
        ),
        ArchDecision(
            topic="Core count",
            recommendation="Single-core",
            alternatives=["Dual-core lockstep"],
            tradeoff="Lockstep needed for higher ASIL.",
            risk="May need revisit if ASIL rises.",
        ),
    ]
    return decisions


def _risks(analysis) -> list[str]:
    risks: list[str] = []
    if analysis:
        flags = analysis.flag_counts()
        if flags:
            risks.append(f"{sum(flags.values())} unresolved requirement flag(s) may change the architecture.")
        if analysis.ecuIdentification.lowConfidence:
            risks.append("ECU identification confidence is low.")
    return risks or ["No architecture-level risks flagged."]
