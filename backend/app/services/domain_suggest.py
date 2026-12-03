"""Suggest the ECU domain from the project name.

Built-in scoring works offline: it compares the words of the name with the
catalogue (ECU names, abbreviations, aliases, functions) and a few everyday
words per domain. When an OpenAI provider is configured it is asked to rank
the same domain list, and its answer is placed first.
"""
from __future__ import annotations

import json
import re

from app.models.ecu_select import CatalogEcu
from app.models.workspace import DomainSuggestResult, DomainSuggestion

HINTS: dict[str, list[str]] = {
    "Braking and vehicle dynamics": ["brake", "braking", "abs", "esc", "esp", "ebs", "traction",
                                     "stability", "epb", "parking", "antilock", "anti"],
    "Body control and access": ["body", "bcm", "door", "window", "lock", "keyless", "access",
                                "wiper", "mirror", "trunk", "tailgate", "sunroof", "central"],
    "Powertrain and engine management": ["engine", "powertrain", "ecm", "ems", "transmission", "gearbox",
                                         "tcu", "fuel", "throttle", "injection", "ignition", "turbo"],
    "EV and hybrid systems": ["ev", "electric", "hybrid", "battery", "bms", "charger", "obc", "inverter",
                              "motor", "vcu", "dcdc", "charging", "hv", "traction"],
    "Steering, suspension and chassis": ["steering", "eps", "suspension", "chassis", "damper", "air",
                                         "ride", "height", "axle"],
    "Airbag and passive safety": ["airbag", "srs", "restraint", "seatbelt", "crash", "pretensioner",
                                  "occupant", "safety"],
    "ADAS and autonomous driving": ["adas", "radar", "camera", "lidar", "lane", "cruise", "acc", "parking",
                                    "autonomous", "blind", "aeb", "surround", "driver"],
    "Infotainment, connectivity and telematics": ["infotainment", "ivi", "cluster", "ipc", "display", "hmi",
                                                  "telematics", "tbox", "tcu", "audio", "radio", "navigation",
                                                  "hud", "cockpit", "dashboard", "instrument"],
    "HVAC and thermal management": ["hvac", "climate", "thermal", "ac", "heater", "cooling", "compressor",
                                    "blower", "fan", "coolant"],
    "Lighting and visibility": ["light", "lighting", "lamp", "headlamp", "headlight", "led", "tail",
                                "indicator", "beam", "fog", "ambient"],
    "Seating, comfort and convenience": ["seat", "seating", "comfort", "memory", "massage", "convenience",
                                         "heated", "ventilation"],
    "Sensors, monitoring and diagnostics": ["sensor", "tpms", "tyre", "tire", "pressure", "monitor",
                                            "monitoring", "diagnostic", "diagnostics", "obd", "rain"],
    "Security, networking and electrical distribution": ["gateway", "network", "security", "immobilizer",
                                                         "immobiliser", "pdu", "power", "distribution",
                                                         "fuse", "alarm", "router", "zonal", "zone"],
    "Engine emission and exhaust after-treatment": ["emission", "exhaust", "scr", "dpf", "adblue", "def",
                                                    "nox", "aftertreatment", "urea", "egr"],
    "Additional advanced control modules": ["trailer", "pto", "tachograph", "fleet", "special"],
}

_STOP = {"ecu", "project", "the", "a", "of", "for", "and", "new", "test", "demo", "v1", "v2",
         "module", "control", "controller", "unit", "system", "my"}


def _tokens(text: str) -> list[str]:
    parts = re.split(r"[^A-Za-z0-9]+", re.sub(r"(?<=[a-z])(?=[A-Z])", " ", text))
    return [t.lower() for t in parts if t and t.lower() not in _STOP and len(t) > 1]


def _score_ecu(tokens: list[str], ecu: CatalogEcu) -> float:
    name_words = set(_tokens(ecu.name))
    alias_words = {w for a in ecu.aliases for w in _tokens(a)}
    fn_words = set(_tokens(ecu.primaryFunction))
    abbr = (ecu.abbr or "").lower()
    score = 0.0
    for t in tokens:
        if abbr and t == abbr:
            score += 6
        elif t in name_words:
            score += 3
        elif t in alias_words:
            score += 3
        elif t in fn_words:
            score += 1
    return score


def suggest_domains(name: str, catalog: list[CatalogEcu], use_ai: bool = False) -> DomainSuggestResult:
    tokens = _tokens(name)
    by_domain: dict[str, DomainSuggestion] = {}
    if tokens:
        ecu_scores: dict[str, list[tuple[float, int, str]]] = {}
        for e in catalog:
            s = _score_ecu(tokens, e)
            if s > 0:
                ecu_scores.setdefault(e.category, []).append((s, e.no, e.abbr or e.name))
        domains = list(dict.fromkeys(e.category for e in catalog))
        for d in domains:
            hits = [t for t in tokens if t in HINTS.get(d, [])]
            ecus = sorted(ecu_scores.get(d, []), reverse=True)[:4]
            score = (ecus[0][0] if ecus else 0) + 2.5 * len(hits)
            if score <= 0:
                continue
            words = list(dict.fromkeys(hits))
            reason = (f'"{", ".join(words)}" in the name' if words
                      else f"matches {ecus[0][2]}")
            by_domain[d] = DomainSuggestion(domain=d, score=score, reason=reason,
                                            ecuNos=[no for _, no, _ in ecus])
    ranked = sorted(by_domain.values(), key=lambda s: -s.score)[:3]
    provider = "built-in"
    if use_ai and name.strip():
        ai = _ai_domains(name, list(dict.fromkeys(e.category for e in catalog)))
        if ai:
            provider = "openai"
            merged: list[DomainSuggestion] = []
            for dom, why in ai:
                base = by_domain.get(dom)
                merged.append(DomainSuggestion(domain=dom, score=(base.score if base else 0) + 10,
                                               reason=why or (base.reason if base else ""),
                                               ecuNos=base.ecuNos if base else []))
            for s in ranked:
                if all(m.domain != s.domain for m in merged):
                    merged.append(s)
            ranked = merged[:3]
    return DomainSuggestResult(name=name, suggestions=ranked, provider=provider)


def _ai_domains(name: str, domains: list[str]) -> list[tuple[str, str]] | None:
    try:
        from app.ai.ai_service import get_provider

        prov = get_provider()
        if getattr(prov, "name", "mock") != "openai" or not hasattr(prov, "_chat"):
            return None
        messages = [
            {"role": "system", "content": (
                "You are an automotive ECU systems engineer. Given a project name, pick the "
                "vehicle domains it most likely belongs to. Reply with JSON only: "
                '{"domains": [{"domain": "<exactly one of the list>", "reason": "<max 8 words>"}]}. '
                "Give 1 to 3 entries, best first. If the name says nothing, give an empty list.")},
            {"role": "user", "content": f"Project name: {name}\nDomains:\n- " + "\n- ".join(domains)},
        ]
        from app.ai.quick import quick_chat

        data = json.loads(quick_chat(prov, messages, 25))
        out = []
        for d in data.get("domains") or []:
            dom = str(d.get("domain", "")).strip()
            if dom in domains:
                out.append((dom, str(d.get("reason", "")).strip()[:80]))
        return out or None
    except Exception:  # noqa: BLE001 — fall back to the built-in ranking
        return None
