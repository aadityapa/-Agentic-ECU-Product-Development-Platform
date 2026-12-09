"""Guided ECU flow orchestration (Stages 2-4).

Stage 2 expand → Stage 3 refine (selected internals → per-segment parameters) →
Stage 4 platform (controller + toolchain + L1 requirements). Confirmed choices
feed the Clarifications questionnaire so downstream steps stay consistent.
"""
from __future__ import annotations

import re

from app.ai.ai_service import AIProvider, get_provider
from app.models.audit import AiInteraction, AuditCategory, AuditEvent
from app.models.ecu_build import EcuExpansion, EcuRefinement, PlatformRecommendation
from app.models.project import HistoryEventKind
from app.models.questionnaire import FieldUpdate, Provenance, QuestionnaireUpdate
from app.services import history_service
from app.services.audit_service import AuditService
from app.services.project_service import ProjectService
from app.services.questionnaire_service import QuestionnaireService
from app.store.analysis_store import AnalysisStore, store as default_analysis_store
from app.store.document_store import DocumentStore, store as default_doc_store
from app.store.ecu_build_store import EcuBuildStore, store as default_ecu_store
from app.store.questionnaire_store import QuestionnaireStore


class EcuNotConfirmed(Exception):
    """Raised when a stage is requested before its prerequisite is set."""


class NoExpansion(Exception):
    """Raised when a selection is saved but no expansion exists yet."""


class NoRefinement(Exception):
    """Raised when a refinement save/platform step runs with no refinement."""


class EcuBuildService:
    def __init__(
        self,
        provider: AIProvider | None = None,
        doc_store: DocumentStore | None = None,
        ecu_store: EcuBuildStore | None = None,
        analysis_store: AnalysisStore | None = None,
        project_service: ProjectService | None = None,
        audit: AuditService | None = None,
        questionnaire: QuestionnaireService | None = None,
    ) -> None:
        self.provider = provider or get_provider()
        self.docs = doc_store or default_doc_store
        self.ecus = ecu_store or default_ecu_store
        self.analyses = analysis_store or default_analysis_store
        self.projects = project_service or ProjectService()
        self.audit = audit or AuditService(data_dir=self.ecus.data_dir)
        self.questionnaire = questionnaire or QuestionnaireService(
            q_store=QuestionnaireStore(data_dir=self.ecus.data_dir),
            analysis_store=self.analyses,
        )

    # ------------------------------ Stage 2 ------------------------------
    def get(self, project_id: str) -> EcuExpansion | None:
        return self.ecus.load(project_id)

    def expand(self, project_id: str, details: str | None = None) -> EcuExpansion:
        project = self.projects.get(project_id)
        ecu_type = project.ecuType
        if not ecu_type:
            raise EcuNotConfirmed("The project has no ECU type yet: it comes from the ECU chosen when the project was set up (Project Configuration).")

        segment = project.setup.vehicleSegment if project.setup else None
        units = list(self.docs.all_units(project_id))
        if details and details.strip():
            from app.models.document import ExtractedUnit, SourceRef

            units.append(ExtractedUnit(
                id="manual-ecu-details", docId="manual", kind="text",
                sourceRef=SourceRef(), content=details.strip()))

        brief = self._board_brief(project_id)
        if brief:
            from app.models.document import ExtractedUnit, SourceRef

            units.append(ExtractedUnit(
                id="karnex-board", docId="manual", kind="text",
                sourceRef=SourceRef(), content=brief))

        exp, prov = self._call("expand_ecu", project_id, ecu_type, segment, units)
        self.ecus.save(exp)
        self._log(project_id, "expand_ecu",
                  sum(len(u.content) for u in units),
                  sum(len(c.items) for c in exp.categories),
                  f"{ecu_type}: {len(exp.categories)} categories", prov)
        return exp

    def save_selection(self, project_id: str, selections: dict, confirm: bool = False) -> EcuExpansion:
        exp = self.ecus.load(project_id)
        if not exp:
            raise NoExpansion("Build the ECU internals before saving selections.")

        for cat in exp.categories:
            csel = selections.get(cat.id)
            if not csel:
                continue
            if "manualNote" in csel:
                cat.manualNote = str(csel.get("manualNote") or "")
            items_sel = csel.get("items") or {}
            for item in cat.items:
                isel = items_sel.get(item.id)
                if not isel:
                    continue
                if "selected" in isel:
                    item.selected = bool(isel["selected"])
                if "quantity" in isel:
                    item.quantity = _int_or_none(isel["quantity"])
                if "detail" in isel:
                    item.detail = (str(isel["detail"]).strip() or None) if isel["detail"] is not None else None

        exp.confirmed = bool(confirm)
        self.ecus.save(exp)
        if confirm:
            self._feed_from_expansion(project_id, exp)
            self._history(project_id, "ECU internal build-out confirmed.")
            self.audit.log(project_id, AuditEvent(
                category=AuditCategory.DECISION, action="confirm_ecu_build",
                detail=f"{sum(1 for c in exp.categories for i in c.items if i.selected)} elements selected"))
        return exp

    # ------------------------------ Stage 3 ------------------------------
    def get_refinement(self, project_id: str) -> EcuRefinement | None:
        return self.ecus.load_refinement(project_id)

    def refine(self, project_id: str) -> EcuRefinement:
        exp = self.ecus.load(project_id)
        if not exp:
            raise NoExpansion("Build and confirm the ECU internals before refining.")
        ecu_type = exp.ecuType
        selected = [
            {"id": c.id, "label": c.label,
             "items": [
                 {"name": i.name, "quantity": i.quantity, "detail": i.detail}
                 for i in c.items if i.selected
             ]}
            for c in exp.categories if any(i.selected for i in c.items)
        ]
        ref, prov = self._call("refine_ecu", project_id, ecu_type, selected)
        self.ecus.save_refinement(ref)
        self._log(project_id, "refine_ecu", len(str(selected)),
                  sum(len(s.fields) for s in ref.segments),
                  f"{ecu_type}: {len(ref.segments)} segments", prov)
        return ref

    def save_refinement(self, project_id: str, segments: dict, confirm: bool = False) -> EcuRefinement:
        ref = self.ecus.load_refinement(project_id)
        if not ref:
            raise NoRefinement("Refine the ECU before saving segment answers.")
        for seg in ref.segments:
            ssel = segments.get(seg.id)
            if not ssel:
                continue
            if "manualNote" in ssel:
                seg.manualNote = str(ssel.get("manualNote") or "")
            fvals = ssel.get("fields") or {}
            for field in seg.fields:
                if field.id in fvals:
                    field.value = fvals[field.id]
        ref.confirmed = bool(confirm)
        self.ecus.save_refinement(ref)
        if confirm:
            self._feed_from_refinement(project_id, ref)
            self._history(project_id, "ECU refinement confirmed.")
        return ref

    # ------------------------------ Stage 4 ------------------------------
    def get_platform(self, project_id: str) -> PlatformRecommendation | None:
        return self.ecus.load_platform(project_id)

    def recommend_platform(self, project_id: str) -> PlatformRecommendation:
        exp = self.ecus.load(project_id)
        ref = self.ecus.load_refinement(project_id)
        if not ref:
            raise NoRefinement("Confirm the ECU refinement before recommending a platform.")
        ecu_type = ref.ecuType
        context = {
            "ecuType": ecu_type,
            "internals": [
                {"category": c.label,
                 "items": [
                     {"name": i.name, "quantity": i.quantity, "detail": i.detail}
                     for i in c.items if i.selected
                 ]}
                for c in (exp.categories if exp else []) if any(i.selected for i in c.items)
            ],
            "refined": [
                {"segment": s.label,
                 "fields": [{"label": f.label, "value": f.value, "unit": f.unit} for f in s.fields],
                 "note": s.manualNote}
                for s in ref.segments
            ],
        }
        brief = self._board_brief(project_id)
        if brief:
            context["targetHardware"] = brief
        plat, prov = self._call("recommend_platform", project_id, ecu_type, context)
        self._pin_karnex_controller(project_id, plat)
        self.ecus.save_platform(plat)
        self._log(project_id, "recommend_platform", len(str(context)),
                  len(plat.controllers) + len(plat.toolchain) + len(plat.l1Requirements),
                  f"{ecu_type}: {len(plat.l1Requirements)} L1 requirements", prov)
        return plat

    def save_platform(self, project_id: str, selections: dict, confirm: bool = False) -> PlatformRecommendation:
        plat = self.ecus.load_platform(project_id)
        if not plat:
            raise NoRefinement("Generate the platform recommendation first.")
        opts = {o.id: o for o in (plat.controllers + plat.toolchain)}
        for oid, sel in (selections.get("options") or {}).items():
            o = opts.get(oid)
            if o and "selected" in sel:
                o.selected = bool(sel["selected"])
        if "manualNote" in selections:
            plat.manualNote = str(selections.get("manualNote") or "")
        l1 = selections.get("l1")
        if l1 is not None:
            from app.models.ecu_build import L1Requirement
            rebuilt: list[L1Requirement] = []
            for i, r in enumerate(l1):
                text = str(r.get("text", "") or "").strip()
                if not text:
                    continue
                rid = str(r.get("id") or f"L1-{i + 1:03d}")
                rebuilt.append(L1Requirement(id=rid, text=text, category=(r.get("category") or None)))
            plat.l1Requirements = rebuilt
        plat.confirmed = bool(confirm)
        self.ecus.save_platform(plat)
        if confirm:
            self._history(project_id, "Platform + L1 requirements confirmed.")
            # Classification is complete → unlock the Architecture tab/stage.
            try:
                self.projects.advance_stage(project_id, "clarifications")
            except Exception:
                pass
            self.audit.log(project_id, AuditEvent(
                category=AuditCategory.DECISION, action="confirm_platform",
                detail=f"{len(plat.l1Requirements)} L1 requirements"))
        return plat

    # ------------------------------ helpers ------------------------------
    def _selection(self, project_id: str):
        """The ECU-catalogue / Karnex variant choice, if the engineer made one."""
        try:
            from app.services.ecu_select_service import EcuSelectService
            return EcuSelectService(project_service=self.projects,
                                    data_dir=self.ecus.data_dir)
        except Exception:  # noqa: BLE001
            return None

    def _board_brief(self, project_id: str) -> str | None:
        svc = self._selection(project_id)
        try:
            return svc.board_brief(project_id) if svc else None
        except Exception:  # noqa: BLE001
            return None

    def _pin_karnex_controller(self, project_id: str, plat: PlatformRecommendation) -> None:
        """When a Karnex board was selected its MCU is the controller: put it
        first and selected, and leave the AI's other controllers as unselected
        alternatives."""
        svc = self._selection(project_id)
        try:
            sel = svc.get(project_id) if svc else None
        except Exception:  # noqa: BLE001
            sel = None
        if not sel:
            return
        from app.models.ecu_build import PlatformOption
        for c in plat.controllers:
            c.selected = False
            c.recommended = False
        plat.controllers = [c for c in plat.controllers if c.id != "karnex-board"]
        plat.controllers.insert(0, PlatformOption(
            id="karnex-board", name=sel.mcu, kind="controller",
            detail=sel.variantName,
            rationale=f"MCU of the selected Karnex board for {sel.ecuName}.",
            recommended=True, selected=True))

    def _call(self, method: str, *args):
        """Resilience: call an AI method on the configured provider, but if that
        provider is missing the method (e.g. a corrupted/partial provider file),
        fall back to the deterministic built-in engine instead of hard-failing
        with a 502. Returns (result, effective_provider) so logging reflects
        whichever engine actually ran."""
        prov = self.provider
        if not hasattr(prov, method):
            from app.ai.mock_provider import MockProvider
            prov = MockProvider()
        return getattr(prov, method)(*args), prov

    def _log(self, project_id, op, in_chars, out_items, detail, prov=None) -> None:
        prov = prov or self.provider
        self.audit.log_ai(project_id, AiInteraction(
            provider=getattr(prov, "name", "unknown"), operation=op,
            inputChars=in_chars, outputItems=out_items,
            request=getattr(prov, "last_request", ""),
            response=getattr(prov, "last_response", "")))
        self.audit.log(project_id, AuditEvent(
            category=AuditCategory.AI, action=op, detail=detail))

    def _history(self, project_id, msg) -> None:
        project = self.projects.get(project_id)
        history_service.append(project, HistoryEventKind.STATUS_CHANGED, msg)
        self.projects.store.save(project)

    def _feed_from_expansion(self, project_id: str, exp: EcuExpansion) -> None:
        def names(cat_id: str) -> list[str]:
            cat = next((c for c in exp.categories if c.id == cat_id), None)
            return [i.name.lower() for i in cat.items if i.selected] if cat else []

        updates: list[FieldUpdate] = []

        def flag(fid: str, present: bool) -> None:
            updates.append(FieldUpdate(id=fid, value=present, provenance=Provenance.USER_ENTERED))

        comm = names("communication")
        if comm:
            flag("comm.can", any("can" in n for n in comm))
            flag("comm.lin", any("lin" in n for n in comm))
            flag("comm.eth", any("ethernet" in n or "some/ip" in n or "doip" in n for n in comm))
        for n in names("safety"):
            m = re.search(r"asil\s*([qabcd]+)", n)
            if m and m.group(1).upper() in {"QM", "A", "B", "C", "D"}:
                updates.append(FieldUpdate(id="safety.asil", value=m.group(1).upper(), provenance=Provenance.USER_ENTERED))
                break
        diag = names("diagnostics")
        if diag:
            flag("diag.uds", any("uds" in n or "diagnostic" in n for n in diag))
        sec = names("security")
        if sec:
            flag("sec.secure_boot", any("secure boot" in n for n in sec))
        if updates:
            self.questionnaire.update(project_id, QuestionnaireUpdate(updates=updates))

    def _feed_from_refinement(self, project_id: str, ref: EcuRefinement) -> None:
        """Map refined architecture/safety values onto the questionnaire."""
        updates: list[FieldUpdate] = []
        for seg in ref.segments:
            for f in seg.fields:
                lbl = f.label.lower()
                if seg.id == "architecture" and "operating system" in lbl and f.value:
                    updates.append(FieldUpdate(id="os.type", value=str(f.value), provenance=Provenance.USER_ENTERED))
                elif seg.id == "architecture" and lbl.startswith("flash") and f.value is not None:
                    updates.append(FieldUpdate(id="mem.flash_kb", value=f.value, provenance=Provenance.USER_ENTERED))
                elif seg.id == "architecture" and lbl.startswith("ram") and f.value is not None:
                    updates.append(FieldUpdate(id="mem.ram_kb", value=f.value, provenance=Provenance.USER_ENTERED))
                elif seg.id == "safety" and "asil" in lbl and f.value:
                    updates.append(FieldUpdate(id="safety.asil", value=str(f.value), provenance=Provenance.USER_ENTERED))
        if updates:
            self.questionnaire.update(project_id, QuestionnaireUpdate(updates=updates))


def _int_or_none(v):
    try:
        if v is None or isinstance(v, bool):
            return None
        return int(v)
    except (TypeError, ValueError):
        return None
