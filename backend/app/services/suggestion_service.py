"""P9 — per-field AI suggestion service.

Any field in the UI can ask the AI to propose a value. When a real provider is
configured the suggestion comes from the model; otherwise a deterministic
heuristic keyed on the field name and the project context keeps it working
offline. The user always accepts or overrides — suggestions never auto-apply.
"""
from __future__ import annotations

import json
from typing import Any

from app.ai.ai_service import get_provider
from app.models.suggestion import FieldSuggestion
from app.services.project_service import ProjectService
from app.store.controller_store import store as ctrl_store

# Deterministic fallbacks keyed by a normalized field id. Each entry:
# (value, rationale, [alternatives]). ECU-type-aware entries are handled below.
_STATIC: dict[str, tuple[str, str, list[str]]] = {
    "developmentstandard": ("ISO 26262", "Automotive functional-safety standard for E/E systems.", ["ASPICE", "AUTOSAR", "None"]),
    "confidentiality": ("Internal", "Default handling for pre-release ECU projects.", ["Public", "Confidential", "Restricted"]),
    "targetos": ("AUTOSAR Classic (OSEK)", "Standard RTOS for deeply-embedded ECUs.", ["AUTOSAR Adaptive", "FreeRTOS", "Bare-metal"]),
    "compiler": ("GCC (arm-none-eabi)", "Widely supported free ARM toolchain.", ["IAR", "Keil ARMCC", "Tasking", "Green Hills"]),
    "ide": ("Eclipse CDT", "Portable, works with most vendor plugins.", ["Keil uVision", "IAR EWARM", "STM32CubeIDE", "S32 Design Studio", "VS Code"]),
    "simulationtool": ("Vector CANoe", "Industry-standard restbus simulation.", ["dSPACE", "ETAS", "Typhoon HIL"]),
    "vehiclesegment": ("Passenger car", "Most common target segment.", ["Commercial vehicle", "Two-wheeler", "Off-highway"]),
}

# Controller suggestions per ECU type (from the recommendation catalogue spirit).
_MCU_BY_ECU: dict[str, tuple[str, str]] = {
    "IPC": ("NXP S32K344", "Cortex-M7 with CAN-FD and display-friendly memory."),
    "ABS": ("Infineon TC275TP", "Safety-oriented multicore for brake control (ASIL-D)."),
    "BMS": ("NXP S32K344", "CAN-FD + ASIL-B, good for battery management."),
    "ADAS": ("Infineon TC387QP", "High-performance multicore for sensor fusion."),
    "BCM": ("NXP S32K148", "Rich I/O and LIN for body control."),
}


class SuggestionService:
    def __init__(self, project_service: ProjectService | None = None) -> None:
        self.projects = project_service or ProjectService()

    def suggest(
        self, project_id: str, field: str, label: str = "",
        current_value: str = "", context: dict[str, Any] | None = None,
    ) -> FieldSuggestion:
        project = self.projects.get(project_id)
        ecu_type = (project.ecuType or project.setup.ecuType or "").upper()
        ctx = {
            "ecuType": ecu_type,
            "customer": project.setup.customer,
            "vehiclePlatform": project.setup.vehiclePlatform,
            "microcontroller": project.setup.microcontroller,
            "field": field,
            "label": label,
            "currentValue": current_value,
            **(context or {}),
        }

        provider = get_provider()
        if getattr(provider, "name", "mock") == "openai":
            ai = self._ask_model(provider, field, label, ctx)
            if ai is not None:
                return ai
        return self._heuristic(field, label, ecu_type, ctx, provider_name=getattr(provider, "name", "mock"))

    # ---- model path (reuses the OpenAI provider's private chat) ----
    def _ask_model(self, provider, field, label, ctx) -> FieldSuggestion | None:
        try:
            messages = [
                {"role": "system", "content": (
                    "You suggest a single best value for one field of an automotive "
                    "ECU engineering form. Reply as JSON: "
                    '{"value": str, "rationale": str, "confidence": 0..1, "alternatives": [str]}. '
                    "Be concrete and standards-aware. Do not invent unsafe requirements."
                )},
                {"role": "user", "content": json.dumps(
                    {"field": field, "label": label, "context": ctx}, ensure_ascii=False)[:6000]},
            ]
            raw = provider._chat(messages)  # noqa: SLF001 (same pattern as arch_ai)
            data = json.loads(raw) if isinstance(raw, str) else raw
            return FieldSuggestion(
                field=field,
                value=str(data.get("value", "")),
                rationale=str(data.get("rationale", "")),
                confidence=float(data.get("confidence", 0.6) or 0.6),
                alternatives=[str(a) for a in (data.get("alternatives") or [])][:6],
                provider="openai",
            )
        except Exception:
            return None

    # ---- deterministic fallback ----
    def _heuristic(self, field, label, ecu_type, ctx, provider_name) -> FieldSuggestion:
        key = "".join(ch for ch in field.lower() if ch.isalnum())

        if key in ("microcontroller", "controller", "mcu", "part"):
            mcu, why = _MCU_BY_ECU.get(ecu_type, ("NXP S32K344", "General-purpose automotive Cortex-M with CAN-FD and ASIL-B."))
            alts = [v[0] for k, v in _MCU_BY_ECU.items() if v[0] != mcu]
            return FieldSuggestion(field=field, value=mcu, rationale=why,
                                   confidence=0.7 if ecu_type in _MCU_BY_ECU else 0.5,
                                   alternatives=list(dict.fromkeys(alts))[:4], provider=provider_name)

        if key in ("ecuname", "name") and ecu_type:
            plat = ctx.get("vehiclePlatform") or "Vehicle"
            return FieldSuggestion(field=field, value=f"{plat} {ecu_type}",
                                   rationale="Derived from platform and identified ECU type.",
                                   confidence=0.6, provider=provider_name)

        if key in ("description", "ecudescription") and ecu_type:
            return FieldSuggestion(
                field=field,
                value=f"{ecu_type} electronic control unit responsible for its domain functions, "
                      f"interfacing over the vehicle network and meeting applicable safety goals.",
                rationale="Template description scoped to the identified ECU type.",
                confidence=0.5, provider=provider_name)

        if key in _STATIC:
            v, why, alts = _STATIC[key]
            return FieldSuggestion(field=field, value=v, rationale=why,
                                   confidence=0.55, alternatives=alts, provider=provider_name)

        # Generic fallback
        return FieldSuggestion(
            field=field, value=ctx.get("currentValue") or "",
            rationale=("No specific heuristic for this field; connect an AI provider "
                       "for a tailored suggestion."),
            confidence=0.2, provider=provider_name)
