"""Phase 18 — safety & cybersecurity governance.

Derives an initial ISO 26262 / ISO 21434 information set from the analysis and
questionnaire so engineers have a starting point. Always assist-only: certified
is forced False and a disclaimer is attached (spec: must not certify).
"""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.governance import (
    Governance,
    SafetyGoal,
    SafetyGovernance,
    SecurityGovernance,
    ThreatEntry,
)
from app.models.project import HistoryEventKind
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.analysis_store import AnalysisStore, store as default_analysis_store
from app.store.questionnaire_store import QuestionnaireStore, store as default_q_store


class GovernanceService:
    def __init__(
        self,
        analysis_store: AnalysisStore | None = None,
        q_store: QuestionnaireStore | None = None,
        project_service: ProjectService | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self.analyses = analysis_store or default_analysis_store
        self.qs = q_store or default_q_store
        self.projects = project_service or ProjectService()
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "governance.json"

    def get(self, project_id: str) -> Governance | None:
        path = self._path(project_id)
        if not path.is_file():
            return None
        return Governance.model_validate(json.loads(path.read_text(encoding="utf-8")))

    def generate(self, project_id: str) -> Governance:
        project = self.projects.get(project_id)
        q = self.qs.load(project_id)
        analysis = self.analyses.load(project_id)
        ecu = project.ecuType or (analysis.ecuIdentification.recommended if analysis else "ECU")

        asil = _qval(q, "safety.asil") or "QM"
        safety = SafetyGovernance(
            itemDefinition=f"{ecu} providing its defined vehicle functions.",
            hazards=_hazards(ecu),
            asil=asil,
            safetyGoals=[SafetyGoal(id="SG-01", text=f"Avoid unintended {ecu} behaviour.", asil=asil)],
            functionalSafetyRequirements=["Detect and react to internal faults within FTTI."],
            technicalSafetyRequirements=["Watchdog supervision of the main loop."],
            safetyMechanisms=["WdgM", "Program-flow monitoring"] if asil != "QM" else [],
            freedomFromInterference="Memory/timing partitioning between QM and ASIL software." if asil != "QM" else "",
            verificationStatus="open",
        )

        sec_needed = bool(_qval(q, "sec.secure_boot"))
        security = SecurityGovernance(
            assets=["Firmware", "Calibration data", "Diagnostic access", "Keys"],
            threats=[
                ThreatEntry(id="TH-01", asset="Firmware", threat="Unauthorised reflash", stride="Tampering"),
                ThreatEntry(id="TH-02", asset="Diagnostic access", threat="Unauthorised UDS session", stride="Elevation"),
            ],
            attackSurfaces=["CAN bus", "Diagnostic port", "Debug interface"],
            securityRequirements=["Authenticate reprogramming", "Protect debug port"],
            secureBoot=sec_needed,
            secureFlashing=sec_needed,
            keyManagement="HSM-backed key storage" if sec_needed else "",
            debugProtection=sec_needed,
        )

        gov = Governance(projectId=project_id, safety=safety, security=security, certified=False)
        self._path(project_id).write_text(gov.model_dump_json(indent=2), encoding="utf-8")

        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"Safety/security governance drafted (ASIL {asil}); assist-only.",
        )
        self.projects.store.save(project)  # persist history before advancing
        for stage in ("safety", "security"):
            try:
                self.projects.advance_stage(project_id, stage)
            except Exception:
                pass
        return gov


def _qval(q, fid):
    if not q:
        return None
    f = next((x for x in q.fields if x.id == fid), None)
    return f.value if f else None


def _hazards(ecu: str) -> list[str]:
    e = (ecu or "").upper()
    if "ABS" in e or "BRAKE" in e:
        return ["Loss of braking", "Unintended braking"]
    if "AIRBAG" in e or "SRS" in e:
        return ["Inadvertent deployment", "Failure to deploy"]
    if "IPC" in e or "CLUSTER" in e:
        return ["Display of incorrect speed", "Missing warning indication"]
    return ["Unintended function", "Loss of function"]
