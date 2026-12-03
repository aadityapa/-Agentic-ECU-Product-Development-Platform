"""Phase 5 — dynamic questionnaire generation and updates.

Deterministically assembles a sectioned form and prefills values from the AI
analysis, tagging each field with provenance and confidence. Values the AI
proposed (analysis.parameters) override the static defaults and are marked as
AI recommendations. Conditional fields (CAN / LIN / Ethernet detail) appear
based on the interface booleans.
"""
from __future__ import annotations

from app.models.analysis import AnalysisResult, ParamSuggestion, RequirementClass
from app.models.questionnaire import (
    FieldType,
    Provenance,
    QuestionField,
    Questionnaire,
    QuestionnaireUpdate,
    ShowIf,
)
from app.store.analysis_store import AnalysisStore, store as default_analysis_store
from app.store.questionnaire_store import (
    QuestionnaireStore,
    store as default_q_store,
)


def _detect(analysis: AnalysisResult | None, needles: list[str]) -> bool:
    if not analysis:
        return False
    corpus = " ".join(s.text.lower() for s in analysis.statements)
    return any(n in corpus for n in needles)


class QuestionnaireService:
    def __init__(
        self,
        q_store: QuestionnaireStore | None = None,
        analysis_store: AnalysisStore | None = None,
    ) -> None:
        self.qs = q_store or default_q_store
        self.analyses = analysis_store or default_analysis_store

    def get_or_generate(self, project_id: str) -> Questionnaire:
        existing = self.qs.load(project_id)
        if existing:
            return existing
        return self.generate(project_id)

    def generate(self, project_id: str) -> Questionnaire:
        analysis = self.analyses.load(project_id)
        fields: list[QuestionField] = []

        # --- ECU functions ---
        ecu = analysis.ecuIdentification if analysis else None
        fields.append(
            QuestionField(
                id="ecu.primary_function",
                section="ECU functions",
                label="Primary ECU function",
                type=FieldType.TEXT,
                value=(ecu.recommended if ecu else None),
                provenance=(
                    Provenance.AI_RECOMMENDATION if ecu and ecu.recommended
                    else Provenance.UNKNOWN
                ),
                confidence=(ecu.confidence if ecu else None),
                source="AI ECU identification" if ecu and ecu.recommended else None,
            )
        )

        # --- Communication interfaces (booleans, prefilled from analysis) ---
        has_can = _detect(analysis, ["can", "can fd"])
        has_lin = _detect(analysis, ["lin"])
        has_eth = _detect(analysis, ["ethernet", "some/ip", "doip"])
        for iid, label, present in (
            ("comm.can", "Uses CAN", has_can),
            ("comm.lin", "Uses LIN", has_lin),
            ("comm.eth", "Uses Ethernet", has_eth),
        ):
            fields.append(
                QuestionField(
                    id=iid,
                    section="Communication",
                    label=label,
                    type=FieldType.BOOLEAN,
                    value=present,
                    provenance=Provenance.SOURCE_DERIVED if present else Provenance.DEFAULT,
                    confidence=None if present else 0.5,
                    source="requirement text" if present else None,
                )
            )

        # CAN detail (conditional)
        fields += _conditional_block(
            "Communication",
            ShowIf(fieldId="comm.can", equals=True),
            [
                ("can.channels", "Number of CAN channels", FieldType.NUMBER, None),
                ("can.type", "Classical CAN or CAN FD", FieldType.SELECT, ["Classical", "CAN FD"]),
                ("can.baud", "Baud rate (kbit/s)", FieldType.NUMBER, None),
                ("can.data_baud", "Data-phase baud rate (kbit/s)", FieldType.NUMBER, None),
                ("can.nm", "Network management", FieldType.BOOLEAN, None),
                ("can.diag", "Diagnostics over CAN", FieldType.BOOLEAN, None),
                ("can.wakeup", "Wake-up support", FieldType.BOOLEAN, None),
                ("can.busoff", "Bus-off recovery required", FieldType.BOOLEAN, None),
            ],
        )
        # LIN detail (conditional)
        fields += _conditional_block(
            "Communication",
            ShowIf(fieldId="comm.lin", equals=True),
            [
                ("lin.role", "Master or slave", FieldType.SELECT, ["Master", "Slave"]),
                ("lin.channels", "Number of LIN channels", FieldType.NUMBER, None),
                ("lin.baud", "Baud rate (kbit/s)", FieldType.NUMBER, None),
                ("lin.wakeup", "Wake-up behavior", FieldType.TEXT, None),
                ("lin.diag", "Diagnostic support", FieldType.BOOLEAN, None),
            ],
        )
        # Ethernet detail (conditional)
        fields += _conditional_block(
            "Communication",
            ShowIf(fieldId="comm.eth", equals=True),
            [
                ("eth.ports", "Number of ports", FieldType.NUMBER, None),
                ("eth.speed", "Speed", FieldType.SELECT, ["100BASE-T1", "1000BASE-T1"]),
                ("eth.someip", "SOME/IP", FieldType.BOOLEAN, None),
                ("eth.doip", "DoIP", FieldType.BOOLEAN, None),
                ("eth.tsync", "Time synchronization", FieldType.BOOLEAN, None),
            ],
        )

        # --- Other major sections ---
        fields.append(_num("mem.flash_kb", "Memory", "Flash budget (KB)", analysis, RequirementClass.MEMORY))
        fields.append(_num("mem.ram_kb", "Memory", "RAM budget (KB)", analysis, RequirementClass.MEMORY))
        fields.append(
            QuestionField(
                id="os.type", section="Operating system", label="Operating system",
                type=FieldType.SELECT, options=["AUTOSAR OS", "OSEK", "FreeRTOS", "Bare-metal"],
                provenance=Provenance.DEFAULT, confidence=0.4,
            )
        )
        fields.append(
            QuestionField(
                id="safety.asil", section="Functional safety", label="Target ASIL",
                type=FieldType.SELECT, options=["QM", "A", "B", "C", "D"],
                value=("B" if _detect(analysis, ["airbag", "brake", "abs", "steering"]) else "QM"),
                provenance=Provenance.ASSUMPTION, confidence=0.4,
                source="derived from ECU class",
            )
        )
        fields.append(
            QuestionField(
                id="sec.secure_boot", section="Cybersecurity", label="Secure boot required",
                type=FieldType.BOOLEAN,
                value=_detect(analysis, ["secure boot", "authentication", "encryption"]),
                provenance=Provenance.SOURCE_DERIVED if _detect(analysis, ["secure", "encryption"]) else Provenance.DEFAULT,
            )
        )
        fields.append(
            QuestionField(
                id="diag.uds", section="Diagnostics", label="UDS diagnostics",
                type=FieldType.BOOLEAN, value=_detect(analysis, ["uds", "dtc", "diagnostic"]),
                provenance=Provenance.SOURCE_DERIVED if _detect(analysis, ["uds", "diagnostic"]) else Provenance.DEFAULT,
            )
        )

        # --- additional sections (gap-closure) ---
        fields += [
            QuestionField(id="boot.bootloader", section="Bootloader", label="Bootloader / reprogramming required",
                          type=FieldType.BOOLEAN, value=_detect(analysis, ["bootloader", "reprogram", "flash update", "ota"]),
                          provenance=Provenance.SOURCE_DERIVED if _detect(analysis, ["bootloader", "reprogram"]) else Provenance.DEFAULT),
            QuestionField(id="boot.update", section="Bootloader", label="Update strategy",
                          type=FieldType.SELECT, options=["UDS reflash", "OTA", "None"], provenance=Provenance.DEFAULT),
            QuestionField(id="power.modes", section="Power modes", label="Supported power modes",
                          type=FieldType.SELECT, options=["Run/Sleep", "Run/Sleep/Standby", "Always-on"],
                          value="Run/Sleep", provenance=Provenance.DEFAULT, confidence=0.4),
            QuestionField(id="power.wakeup", section="Wakeup & sleep", label="Wake-up sources",
                          type=FieldType.TEXT, provenance=Provenance.UNKNOWN),
            QuestionField(id="power.sleep_current_ua", section="Wakeup & sleep", label="Sleep current target (uA)",
                          type=FieldType.NUMBER, provenance=Provenance.UNKNOWN),
            QuestionField(id="tools.compiler", section="Development tools", label="Compiler",
                          type=FieldType.TEXT, provenance=Provenance.UNKNOWN),
            QuestionField(id="tools.debugger", section="Development tools", label="Debugger / probe",
                          type=FieldType.TEXT, provenance=Provenance.UNKNOWN),
            QuestionField(id="cal.required", section="Calibration", label="Calibration required",
                          type=FieldType.BOOLEAN, value=_detect(analysis, ["calibration", "calibrate", "tuning"]),
                          provenance=Provenance.SOURCE_DERIVED if _detect(analysis, ["calibration"]) else Provenance.DEFAULT),
            QuestionField(id="prod.eol", section="Production & manufacturing", label="End-of-line test needed",
                          type=FieldType.BOOLEAN, provenance=Provenance.DEFAULT),
        ]

        # AI-proposed values override the static defaults (rules 8 & 9).
        if analysis and analysis.parameters:
            _apply_parameters(fields, analysis.parameters)

        q = Questionnaire(projectId=project_id, fields=fields)
        return self.qs.save(q)

    def add_field(self, project_id: str, field: QuestionField) -> Questionnaire:
        """Phase 5.4 — add a custom field / requirement to the questionnaire."""
        q = self.get_or_generate(project_id)
        if any(f.id == field.id for f in q.fields):
            field.id = f"{field.id}_{len(q.fields)}"
        field.provenance = Provenance.USER_ENTERED
        q.fields.append(field)
        return self.qs.save(q)

    def set_field(
        self,
        project_id: str,
        field_id: str,
        section: str,
        label: str,
        value,
        provenance: Provenance = Provenance.USER_ENTERED,
    ) -> Questionnaire:
        """Create or update a single field. Used to feed clarification answers
        into the form so they persist and flow downstream."""
        q = self.get_or_generate(project_id)
        existing = next((f for f in q.fields if f.id == field_id), None)
        if existing:
            existing.value = value
            existing.provenance = provenance
            existing.label = label
        else:
            q.fields.append(
                QuestionField(
                    id=field_id, section=section, label=label,
                    type=FieldType.TEXT, value=value, provenance=provenance,
                )
            )
        return self.qs.save(q)

    def update(self, project_id: str, upd: QuestionnaireUpdate) -> Questionnaire:
        q = self.get_or_generate(project_id)
        by_id = {f.id: f for f in q.fields}
        for u in upd.updates:
            f = by_id.get(u.id)
            if not f:
                continue
            f.value = u.value
            f.provenance = u.provenance
            if u.deferred is not None:
                f.deferred = u.deferred
        return self.qs.save(q)


# The AI only fills fields that were otherwise a guess — the exact ones the
# engineer sees as "Default", "Unknown" or "Assumption". Values already derived
# from the requirement text (source_derived) or entered by the user are kept.
_AI_FILLABLE = {Provenance.DEFAULT, Provenance.UNKNOWN, Provenance.ASSUMPTION}


def _apply_parameters(fields: list[QuestionField], parameters: list[ParamSuggestion]) -> None:
    """Overlay AI-proposed values onto matching fields that are currently a
    default/unknown/assumption guess, coerced to the field type. Invalid or
    out-of-range values are ignored rather than trusted."""
    by_id = {f.id: f for f in fields}
    for p in parameters:
        f = by_id.get(p.fieldId)
        if f is None or f.provenance not in _AI_FILLABLE:
            continue
        coerced = _coerce(f, p.value)
        if coerced is None and f.type is not FieldType.TEXT:
            continue
        f.value = coerced
        f.provenance = Provenance.AI_RECOMMENDATION
        f.confidence = p.confidence
        f.source = "AI suggestion"


def _coerce(field: QuestionField, value):
    if field.type is FieldType.BOOLEAN:
        if isinstance(value, bool):
            return value
        return str(value).strip().lower() in ("true", "yes", "1", "y")
    if field.type is FieldType.NUMBER:
        try:
            return float(value)
        except (TypeError, ValueError):
            return None
    if field.type is FieldType.SELECT:
        sval = str(value)
        return sval if sval in field.options else None
    return None if value is None else str(value)


def _conditional_block(section, show_if, specs):
    out = []
    for fid, label, ftype, options in specs:
        out.append(
            QuestionField(
                id=fid, section=section, label=label, type=ftype,
                options=options or [], provenance=Provenance.DEFAULT, showIf=show_if,
            )
        )
    return out


def _num(fid, section, label, analysis, cls):
    return QuestionField(
        id=fid, section=section, label=label, type=FieldType.NUMBER,
        provenance=Provenance.UNKNOWN,
        source=None,
    )
