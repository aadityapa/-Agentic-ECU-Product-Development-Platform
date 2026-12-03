"""Deterministic mock AI provider.

A rule-based stand-in for the language model so the whole pipeline runs and
tests offline with no network and no key. It mimics the *shape* of model output
(statements, classifications, flags, ECU identification, clarification answers,
prefilled parameters, and a generic ECU build-out) using transparent heuristics.
Swapped for OpenAIProvider when a key is configured — the rich, domain-specific
catalogues are produced by the real model, not here.
"""
from __future__ import annotations

from app.ai import injection_guard
from app.core.ids import new_analysis_id, new_statement_id
from app.models.analysis import (
    AnalysisResult,
    Clarification,
    EcuIdentification,
    ParamSuggestion,
    RequirementClass,
    Statement,
    StatementFlag,
)
from app.models.document import ExtractedUnit
from app.models.ecu_build import (
    EcuCategory,
    EcuExpansion,
    EcuItem,
    EcuRefinement,
    L1Requirement,
    PlatformOption,
    PlatformRecommendation,
    RefineField,
    RefineSegment,
)

# --- ECU identification keyword signatures ---
ECU_SIGNATURES: dict[str, tuple[str, list[str]]] = {
    "IPC": ("Instrument cluster (IPC)", ["cluster", "speedometer", "speed", "fuel", "warning lamp", "gauge", "tell-tale", "odometer", "display"]),
    "ABS": ("ABS", ["abs", "anti-lock", "wheel speed", "brake pressure"]),
    "ESC": ("ESC", ["esc", "stability", "yaw", "traction control"]),
    "ADAS": ("ADAS", ["adas", "lane", "radar", "camera", "acc", "aeb", "object detection"]),
    "BMS": ("BMS", ["bms", "battery", "cell", "soc", "state of charge"]),
    "VCU": ("VCU", ["vcu", "vehicle control", "torque request", "drive mode"]),
    "BCM": ("BCM", ["bcm", "body control", "door", "lighting", "wiper", "window"]),
    "Gateway": ("Gateway", ["gateway", "routing", "pdur", "network bridge"]),
    "Infotainment": ("Infotainment", ["infotainment", "audio", "navigation", "hmi"]),
    "Telematics": ("Telematics", ["telematics", "tcu", "cellular", "gps", "cloud"]),
    "Airbag": ("Airbag ECU", ["airbag", "srs", "crash", "restraint", "squib"]),
    "HVAC": ("HVAC controller", ["hvac", "climate", "temperature control", "blower"]),
    "OBC": ("On-board charger", ["obc", "charger", "charging", "ac/dc"]),
}

# --- classification keyword map (first match wins, order matters) ---
CLASS_KEYWORDS: list[tuple[RequirementClass, list[str]]] = [
    (RequirementClass.COMMUNICATION, ["can", "lin", "ethernet", "flexray", "some/ip", "doip", "message", "signal", "bus"]),
    (RequirementClass.DIAGNOSTIC, ["diagnostic", "uds", "dtc", "dem", "dcm", "obd"]),
    (RequirementClass.SAFETY, ["asil", "safety goal", "functional safety", "iso 26262", "hazard"]),
    (RequirementClass.SECURITY, ["secure boot", "encryption", "authentication", "secoc", "cybersecurity", "key management"]),
    (RequirementClass.TIMING, ["ms", "microsecond", "deadline", "cycle time", "latency", "period"]),
    (RequirementClass.MEMORY, ["ram", "flash", "eeprom", "nvm", "kb", "mb", "memory"]),
    (RequirementClass.PERFORMANCE, ["mhz", "throughput", "cpu load", "performance"]),
    (RequirementClass.ENVIRONMENTAL, ["temperature", "emc", "esd", "humidity", "vibration"]),
    (RequirementClass.INTERFACE, ["adc", "pwm", "spi", "i2c", "gpio", "input", "output", "sensor", "actuator"]),
    (RequirementClass.CALIBRATION, ["calibration", "calibrate", "tuning"]),
    (RequirementClass.REGULATORY, ["regulation", "homologation", "unece", "fmvss"]),
    (RequirementClass.HARDWARE, ["microcontroller", "mcu", "soc", "connector", "pcb", "power supply"]),
    (RequirementClass.SOFTWARE, ["swc", "runnable", "task", "bsw", "mcal", "software component"]),
]

AMBIGUOUS_WORDS = ["fast", "quick", "quickly", "appropriate", "sufficient", "as needed", "reasonable", "etc", "user-friendly", "robust", "flexible"]
INCOMPLETE_MARKERS = ["tbd", "tba", "to be defined", "...", "???"]
UNIT_HINTS = ["speed", "voltage", "current", "temperature", "baud", "frequency", "torque", "pressure"]


class MockProvider:
    name = "mock"
    last_request = ""
    last_response = ""

    def analyze(self, project_id: str, units: list[ExtractedUnit]) -> AnalysisResult:
        # Record an equivalent "request" so the AI-exchange log works offline.
        self.last_request = (
            "[built-in engine — no OpenAI request is made]\n"
            + injection_guard.wrap_untrusted([u.content for u in units])
        )[:8000]

        statements: list[Statement] = []
        seen_texts: set[str] = set()

        for u in units:
            text = injection_guard.sanitize(u.content).strip()
            if not text:
                continue
            for sentence in _split_sentences(text):
                cls = _classify(sentence)
                if cls in (RequirementClass.NOTE,):
                    continue
                flags = _flags(sentence, seen_texts)
                seen_texts.add(sentence.lower())
                statements.append(
                    Statement(
                        id=new_statement_id(),
                        text=sentence,
                        docId=u.docId,
                        sourceRefs=[u.sourceRef],
                        classification=cls,
                        flags=flags,
                        suggestion=_suggest(sentence, flags),
                    )
                )

        ecu = _identify_ecu(units)
        result = AnalysisResult(
            id=new_analysis_id(),
            projectId=project_id,
            provider=self.name,
            model=None,
            ecuIdentification=ecu,
            statements=statements,
            clarifications=_clarify(ecu),
            parameters=_parameters(units),
        )
        self.last_response = result.model_dump_json(indent=2)[:8000]
        return result

    def expand_ecu(
        self,
        project_id: str,
        ecu_type: str,
        segment: str | None,
        units: list[ExtractedUnit],
    ) -> EcuExpansion:
        """Generic, transparent offline build-out. The rich, ECU-specific
        catalogue is the real model's job; this keeps the flow working with no
        key by emitting a small generic structure derived from keyword evidence."""
        corpus = " ".join(u.content.lower() for u in units)

        def has(*needles: str) -> bool:
            return any(n in corpus for n in needles)

        self.last_request = (
            f"[built-in engine — generic build-out for '{ecu_type}' "
            f"(segment: {segment or 'unspecified'})]"
        )

        comm: list[tuple] = []
        if has("can", "can fd"):
            comm.append(("CAN", None, "500 kbit/s", True, "CAN referenced in requirements"))
        if has("lin"):
            comm.append(("LIN", None, "19.2 kbit/s", True, "LIN referenced in requirements"))
        if has("ethernet", "some/ip", "doip"):
            comm.append(("Automotive Ethernet", None, "100BASE-T1", True, "Ethernet referenced"))
        if not comm:
            comm.append(("CAN", None, None, True, "Default vehicle bus"))

        asil = "B" if has("brake", "abs", "airbag", "steering", "esc") else "QM"

        specs: list[tuple[str, str, list[tuple]]] = [
            ("communication", "Communication", comm),
            ("sensors", "Sensors", [
                ("Primary input sensor", 1, None, True, "Generic sensing input"),
                ("Supply-voltage monitor", 1, None, True, "Board diagnostics"),
            ]),
            ("actuators", "Actuators", [
                ("Primary output driver", 1, None, True, "Generic actuation output"),
            ]),
            ("switches", "Switches", [
                ("Ignition / wake input", 1, None, True, "Discrete input"),
            ]),
            ("algorithms", "Algorithms", [
                ("Core control function", None, None, True, "Primary ECU function"),
                ("Diagnostic monitor", None, None, True, "Fault detection & handling"),
            ]),
            ("outputs", "Outputs", [
                ("Status indicator lamp", 1, None, True, "Driver feedback"),
            ]),
            ("features", "Features", [
                ("Optional add-on feature", None, None, False, "Segment-dependent option"),
            ]),
            ("diagnostics", "Diagnostics", [
                ("UDS diagnostics (ISO 14229)", None, None, has("uds", "dtc", "diagnostic"), "Service diagnostics"),
            ]),
            ("safety", "Functional safety", [
                (f"Target ASIL {asil}", None, None, True, "Derived from ECU function"),
            ]),
            ("security", "Cybersecurity", [
                ("Secure boot", None, None, has("secure", "encryption", "authentication"), "Boot integrity"),
            ]),
        ]

        categories = [
            EcuCategory(
                id=cid,
                label=label,
                items=[
                    EcuItem(
                        id=f"{cid}.{i}",
                        name=n, quantity=q, detail=d,
                        recommended=r, selected=r, rationale=rat,
                    )
                    for i, (n, q, d, r, rat) in enumerate(items)
                ],
            )
            for cid, label, items in specs
        ]
        exp = EcuExpansion(
            projectId=project_id, ecuType=ecu_type, segment=segment,
            provider=self.name, model=None, categories=categories,
        )
        self.last_response = exp.model_dump_json(indent=2)[:8000]
        return exp


    def refine_ecu(self, project_id, ecu_type, selected):
        """Generic offline refinement: for each segment that has selected items,
        emit the parameters an engineer must pin down. Rich, ECU-specific detail
        is the real model's job."""
        present = {str(c.get("id")) for c in (selected or [])}

        segs: list[RefineSegment] = []

        def seg(sid, label, fields):
            segs.append(RefineSegment(
                id=sid, label=label,
                fields=[RefineField(id=f"{sid}.{i}", label=l, type=t, value=v,
                                    options=(o or []), unit=u)
                        for i, (l, t, v, o, u) in enumerate(fields)]))

        if "communication" in present:
            seg("communication", "Communication", [
                ("Number of channels", "number", 1, None, None),
                ("Baud rate", "number", 500, None, "kbit/s"),
                ("Bus type", "select", "Classical CAN", ["Classical CAN", "CAN FD"], None),
            ])
        if "diagnostics" in present:
            seg("diagnostics", "Diagnostics", [
                ("Protocol", "select", "UDS", ["UDS", "OBD-II", "None"], None),
                ("DTC memory", "boolean", True, None, None),
            ])
        if "sensors" in present:
            seg("sensors", "Sensors", [
                ("Sampling rate", "number", 100, None, "Hz"),
                ("Interface", "select", "Analog", ["Analog", "Digital", "PWM", "SENT"], None),
            ])
        if "actuators" in present:
            seg("actuators", "Actuators", [
                ("Drive type", "select", "PWM", ["PWM", "H-bridge", "Relay", "Low-side"], None),
            ])
        if "switches" in present:
            seg("switches", "Switches", [
                ("Debounce time", "number", 20, None, "ms"),
            ])
        if "algorithms" in present:
            seg("algorithms", "Algorithms", [
                ("Base cycle time", "number", 10, None, "ms"),
            ])
        # architecture + safety are always relevant
        seg("architecture", "Architecture", [
            ("Operating system", "select", "AUTOSAR OS", ["AUTOSAR OS", "OSEK", "FreeRTOS", "Bare-metal"], None),
            ("Core count", "number", 2, None, None),
            ("Flash budget", "number", 1024, None, "KB"),
            ("RAM budget", "number", 128, None, "KB"),
        ])
        seg("safety", "Functional safety", [
            ("Target ASIL", "select", "B", ["QM", "A", "B", "C", "D"], None),
        ])
        if "security" in present:
            seg("security", "Cybersecurity", [
                ("Secure boot", "boolean", True, None, None),
                ("SecOC (message authentication)", "boolean", False, None, None),
            ])

        self.last_request = f"[built-in engine — generic refinement for '{ecu_type}']"
        ref = EcuRefinement(projectId=project_id, ecuType=ecu_type,
                            provider=self.name, model=None, segments=segs)
        self.last_response = ref.model_dump_json(indent=2)[:8000]
        return ref

    def recommend_platform(self, project_id, ecu_type, context):
        """Generic offline platform + L1 draft. Real, part-number-level advice is
        the model's job; this keeps the flow working with no key."""
        controllers = [
            ("Dual-core lockstep automotive MCU (ASIL-D capable)", "controller",
             "~300 MHz, HW lockstep, CAN FD/LIN, ADC/PWM", "Safety-capable general ECU controller", True),
            ("Single-core automotive MCU (cost-optimised)", "controller",
             "~120 MHz, CAN/LIN, ADC/PWM", "Lower-cost option for simpler ECUs", False),
            ("High-performance domain SoC", "controller",
             "Multi-core, Ethernet, external RAM", "For compute/comms-heavy ECUs", False),
        ]
        toolchain = [
            ("Automotive C compiler (e.g. GCC / commercial)", "compiler", "MISRA-capable", "Qualified embedded compiler", True),
            ("JTAG/DAP debug probe", "debugger", None, "On-target debug & flashing", True),
            ("AUTOSAR OS / RTOS", "os", None, "Real-time scheduling", True),
            ("ECU configuration tool", "config", None, "BSW/MCAL configuration", True),
        ]

        def opt(kind_default, tup, i):
            name, kind, detail, rat, rec = tup
            return PlatformOption(id=f"{kind}.{i}", name=name, kind=kind,
                                  detail=detail, rationale=rat, recommended=rec, selected=rec)

        l1_specs = [
            (f"The {ecu_type} shall perform its primary control function within the defined cycle time.", "functional"),
            ("The ECU shall communicate over the selected vehicle networks with the configured timing.", "communication"),
            ("The ECU shall detect, store and report faults through the diagnostic interface.", "diagnostics"),
            ("The ECU shall achieve the target functional-safety integrity level for its safety goals.", "safety"),
            ("The ECU shall enforce the required cybersecurity controls for its interfaces.", "security"),
            ("The ECU shall operate within the specified electrical and environmental limits.", "nonfunctional"),
            ("The ECU shall support the configured reprogramming/update strategy.", "functional"),
            ("The ECU shall manage power modes and defined wake-up sources.", "functional"),
            ("The ECU shall acquire all configured inputs at the required accuracy and rate.", "functional"),
            ("The ECU shall drive all configured outputs within their electrical limits.", "functional"),
        ]
        l1 = [L1Requirement(id=f"L1-{i+1:03d}", text=t, category=c) for i, (t, c) in enumerate(l1_specs)]

        self.last_request = f"[built-in engine — generic platform + L1 for '{ecu_type}']"
        plat = PlatformRecommendation(
            projectId=project_id, ecuType=ecu_type, provider=self.name, model=None,
            controllers=[opt("controller", t, i) for i, t in enumerate(controllers)],
            toolchain=[opt("other", t, i) for i, t in enumerate(toolchain)],
            l1Requirements=l1)
        self.last_response = plat.model_dump_json(indent=2)[:8000]
        return plat



def _split_sentences(text: str) -> list[str]:
    import re

    parts = re.split(r"(?<=[.!?])\s+|\n+|\s\|\s", text)
    return [p.strip() for p in parts if len(p.strip()) >= 4]


def _classify(sentence: str) -> RequirementClass:
    low = sentence.lower()
    if any(low.startswith(h) for h in ("note:", "example:", "assumption:")):
        return RequirementClass.NOTE if low.startswith(("note:", "example:")) else RequirementClass.ASSUMPTION
    for cls, kws in CLASS_KEYWORDS:
        if any(k in low for k in kws):
            return cls
    return RequirementClass.FUNCTIONAL


def _flags(sentence: str, seen: set[str]) -> list[StatementFlag]:
    low = sentence.lower()
    flags: list[StatementFlag] = []
    if low in seen:
        flags.append(StatementFlag.DUPLICATE)
    if any(w in low for w in AMBIGUOUS_WORDS):
        flags.append(StatementFlag.AMBIGUOUS)
    if any(m in low for m in INCOMPLETE_MARKERS):
        flags.append(StatementFlag.INCOMPLETE)
    if any(h in low for h in UNIT_HINTS) and not any(c.isdigit() for c in low):
        flags.append(StatementFlag.MISSING_UNITS)
    if any(w in low for w in ("user-friendly", "robust", "reasonable")) and not any(c.isdigit() for c in low):
        flags.append(StatementFlag.UNVERIFIABLE)
    return flags


def _suggest(sentence: str, flags: list[StatementFlag]) -> str | None:
    if not flags:
        return None
    tips: list[str] = []
    if StatementFlag.AMBIGUOUS in flags:
        tips.append("replace subjective wording with a measurable, testable criterion")
    if StatementFlag.INCOMPLETE in flags:
        tips.append("fill in the missing value/scope (resolve TBD)")
    if StatementFlag.MISSING_UNITS in flags:
        tips.append("state explicit units and a numeric limit or range")
    if StatementFlag.UNVERIFIABLE in flags:
        tips.append("add an objective acceptance criterion")
    if StatementFlag.DUPLICATE in flags:
        tips.append("merge with the earlier identical requirement")
    if StatementFlag.CONFLICT in flags:
        tips.append("reconcile with the conflicting requirement")
    if not tips:
        return None
    return "Suggested: " + "; ".join(tips) + "."


def _clarify(ecu: EcuIdentification) -> list[Clarification]:
    out: list[Clarification] = []
    for q in ecu.questions:
        if ecu.recommended:
            ans = f"Likely yes — evidence points to {ecu.recommended}."
            rat = "Based on the strongest keyword match in the requirements."
        else:
            ans = "Provide the primary ECU function and target vehicle domain."
            rat = "No dominant ECU signature was detected in the text."
        out.append(Clarification(question=q, suggestedAnswer=ans, rationale=rat))
    return out


def _parameters(units: list[ExtractedUnit]) -> list[ParamSuggestion]:
    corpus = " ".join(u.content.lower() for u in units)

    def has(*needles: str) -> bool:
        return any(n in corpus for n in needles)

    out: list[ParamSuggestion] = []

    def add(fid: str, value, conf: float, why: str) -> None:
        out.append(ParamSuggestion(fieldId=fid, value=value, confidence=conf, rationale=why))

    if has("can", "can fd"):
        add("comm.can", True, 0.7, "CAN mentioned in requirements")
    if has("lin"):
        add("comm.lin", True, 0.65, "LIN mentioned in requirements")
    if has("ethernet", "some/ip", "doip"):
        add("comm.eth", True, 0.6, "Automotive Ethernet mentioned")
    if has("brake", "abs", "esc", "airbag", "steering"):
        add("safety.asil", "B", 0.5, "Chassis/restraint function implies elevated ASIL")
    if has("secure boot", "encryption", "authentication", "secoc"):
        add("sec.secure_boot", True, 0.6, "Security controls referenced")
    if has("uds", "dtc", "diagnostic"):
        add("diag.uds", True, 0.65, "UDS/diagnostics referenced")
    if has("calibration", "calibrate", "tuning"):
        add("cal.required", True, 0.7, "Calibration referenced")
    if has("bootloader", "reprogram", "flash update", "ota"):
        add("boot.bootloader", True, 0.6, "Reprogramming/bootloader referenced")
    return out


def _identify_ecu(units: list[ExtractedUnit]) -> EcuIdentification:
    corpus = " ".join(u.content.lower() for u in units)
    scores: dict[str, int] = {}
    for key, (_label, kws) in ECU_SIGNATURES.items():
        score = sum(corpus.count(k) for k in kws)
        if score:
            scores[key] = score

    if not scores:
        return EcuIdentification(
            recommended=None,
            confidence=0.0,
            evidence=[],
            alternatives=[],
            questions=["What is the primary function of this ECU?"],
            lowConfidence=True,
        )

    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    total = sum(scores.values())
    top_key, top_score = ranked[0]
    confidence = round(top_score / total, 2)

    label = ECU_SIGNATURES[top_key][0]
    matched = [k for k in ECU_SIGNATURES[top_key][1] if k in corpus][:4]
    evidence = [f"mentions '{m}'" for m in matched]
    alternatives = [
        {"type": ECU_SIGNATURES[k][0], "confidence": round(s / total, 2)}
        for k, s in ranked[1:4]
    ]
    low = confidence < 0.6
    questions = (
        [f"Confidence is {int(confidence*100)}%. Confirm this is a {label}?"]
        if low
        else []
    )
    return EcuIdentification(
        recommended=label,
        confidence=confidence,
        evidence=evidence,
        alternatives=alternatives,
        questions=questions,
        lowConfidence=low,
    )
