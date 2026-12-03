"""Phase 10 — controller / processor / SoC recommendation.

Deterministic scoring of the catalog against criteria derived from the ECU type,
questionnaire answers and architecture. Produces ranked recommendations with
reason, limitations, alternatives, required compiler/debugger and KStack
compatibility. The user must approve the target device (rule 6).
"""
from __future__ import annotations

from app.data.controllers import ASIL_RANK, CATALOG
from app.models.controller import (
    ControllerCriteria,
    ControllerRecommendation,
    ControllerResult,
)
from app.models.project import HistoryEventKind
from app.services import history_service
from app.services.project_service import ProjectService
from app.store.controller_store import ControllerStore, store as default_ctrl_store
from app.store.questionnaire_store import (
    QuestionnaireStore,
    store as default_q_store,
)


class ControllerService:
    def __init__(
        self,
        ctrl_store: ControllerStore | None = None,
        q_store: QuestionnaireStore | None = None,
        project_service: ProjectService | None = None,
    ) -> None:
        self.ctrl = ctrl_store or default_ctrl_store
        self.qs = q_store or default_q_store
        self.projects = project_service or ProjectService()

    def get(self, project_id: str) -> ControllerResult | None:
        return self.ctrl.load(project_id)

    def recommend(self, project_id: str) -> ControllerResult:
        project = self.projects.get(project_id)
        q = self.qs.load(project_id)
        crit = self._criteria(project.ecuType, q)

        scored: list[tuple[float, dict]] = []
        for dev in CATALOG:
            score, limits = self._score(dev, crit)
            if score <= 0:
                continue
            scored.append((score, dev))
        scored.sort(key=lambda x: x[0], reverse=True)

        recs: list[ControllerRecommendation] = []
        top_parts = [d["part"] for _s, d in scored[:4]]
        for score, dev in scored[:4]:
            _s2, limits = self._score(dev, crit)
            recs.append(
                ControllerRecommendation(
                    manufacturer=dev["manufacturer"],
                    family=dev["family"],
                    part=dev["part"],
                    score=round(score, 2),
                    features=self._features(dev),
                    reason=self._reason(dev, crit),
                    limitations=limits,
                    alternatives=[p for p in top_parts if p != dev["part"]][:3],
                    compiler=dev["compiler"],
                    debugger=dev["debugger"],
                    kstackCompatible=dev["kstack"],
                )
            )

        result = ControllerResult(projectId=project_id, criteria=crit, recommendations=recs)
        self.ctrl.save(result)
        history_service.append(
            project, HistoryEventKind.STAGE_CHANGED,
            f"Controller recommendations generated ({len(recs)}).",
        )
        self.projects.store.save(project)
        return result

    def approve(self, project_id: str, part: str) -> ControllerResult:
        result = self.ctrl.load(project_id)
        if not result:
            raise KeyError("no recommendations")
        result.approvedPart = part
        self.ctrl.save(result)
        project = self.projects.get(project_id)
        # reflect chosen microcontroller in setup
        project.setup.microcontroller = part
        history_service.append(
            project, HistoryEventKind.STATUS_CHANGED, f"Target controller approved: {part}."
        )
        self.projects.store.save(project)
        return result

    def _criteria(self, ecu_type, q) -> ControllerCriteria:
        def val(fid):
            if not q:
                return None
            f = next((x for x in q.fields if x.id == fid), None)
            return f.value if f else None

        return ControllerCriteria(
            ecuType=ecu_type,
            asil=val("safety.asil") or "QM",
            needCan=bool(val("comm.can")),
            needLin=bool(val("comm.lin")),
            needEth=bool(val("comm.eth")),
            security=bool(val("sec.secure_boot")),
            flashKb=val("mem.flash_kb"),
            ramKb=val("mem.ram_kb"),
        )

    def _score(self, dev: dict, crit: ControllerCriteria) -> tuple[float, list[str]]:
        score = 1.0
        limits: list[str] = []
        # hard-ish requirements
        if crit.needCan and not dev["can"]:
            return 0.0, ["No CAN"]
        if crit.needEth and not dev["eth"]:
            score -= 0.5
            limits.append("No Ethernet")
        if crit.needLin and not dev["lin"]:
            score -= 0.2
            limits.append("No LIN")
        if ASIL_RANK.get(dev["max_asil"], 0) < ASIL_RANK.get(crit.asil, 0):
            return 0.0, [f"Max ASIL {dev['max_asil']} < required {crit.asil}"]
        if crit.security and not dev["hsm"]:
            score -= 0.4
            limits.append("No hardware security module")
        # ECU fit bonus
        if crit.ecuType:
            if any(tag in crit.ecuType.upper() for tag in [f.upper() for f in dev["ecu_fit"]]):
                score += 0.6
        # memory headroom
        if crit.flashKb and dev["flash_kb"] < crit.flashKb:
            score -= 0.3
            limits.append("Flash below requested budget")
        # cost preference (cheaper slightly better when requirements met)
        score += (3 - dev["price_tier"]) * 0.05
        return score, limits

    def _features(self, dev: dict) -> list[str]:
        f = [f"{dev['cores']} core(s)", f"{dev['flash_kb']} KB flash", f"{dev['ram_kb']} KB RAM",
             f"ASIL {dev['max_asil']}"]
        if dev["can"]:
            f.append("CAN")
        if dev["eth"]:
            f.append("Ethernet")
        if dev["hsm"]:
            f.append("HSM")
        if dev["autosar"]:
            f.append("AUTOSAR")
        return f

    def _reason(self, dev: dict, crit: ControllerCriteria) -> str:
        bits = [f"meets ASIL {crit.asil}"]
        if crit.needCan and dev["can"]:
            bits.append("CAN available")
        if crit.needEth and dev["eth"]:
            bits.append("Ethernet available")
        if crit.security and dev["hsm"]:
            bits.append("HSM for security")
        if crit.ecuType and any(t.upper() in crit.ecuType.upper() for t in dev["ecu_fit"]):
            bits.append(f"common in {crit.ecuType} designs")
        return ", ".join(bits) + "."
