"""AI-assisted SWC decomposition templates.

Deterministic ECU-type templates that stand in for the model's SWC proposal so
architecture generation works offline. The OpenAI provider can later replace
this with a live proposal; the shape (name/purpose/responsibilities/runnables)
is identical.
"""
from __future__ import annotations

from app.models.architecture import Runnable, Swc

# ECU-type -> list of (name, purpose, responsibilities, runnable period ms)
TEMPLATES: dict[str, list[tuple[str, str, list[str], float]]] = {
    "IPC": [
        ("DisplayManager", "Render cluster content", ["gauge rendering", "tell-tale handling"], 20),
        ("SignalProcessing", "Process vehicle signals", ["speed", "fuel level", "RPM"], 10),
        ("WarningManager", "Manage warning lamps", ["lamp priority", "chime control"], 50),
        ("CommGateway", "Route bus signals to app", ["CAN signal mapping"], 10),
    ],
    "ABS": [
        ("WheelSpeedProcessing", "Process wheel speed sensors", ["debounce", "plausibility"], 5),
        ("BrakeControl", "ABS control logic", ["slip calculation", "valve control"], 5),
        ("SafetyMonitor", "Monitor safety state", ["watchdog", "plausibility"], 10),
    ],
    "BCM": [
        ("LightingControl", "Control exterior/interior lighting", ["indicators", "headlamps"], 20),
        ("DoorModule", "Door lock/window control", ["central locking"], 50),
        ("BodyComm", "Body network communication", ["LIN master schedule"], 20),
    ],
    "BMS": [
        ("CellMonitor", "Monitor cell voltages/temps", ["balancing", "SOC estimation"], 100),
        ("ContactorControl", "Manage contactors", ["precharge", "fault handling"], 10),
        ("SafetyMonitor", "Battery safety", ["over-voltage", "over-temp"], 10),
    ],
}

DEFAULT = [
    ("ApplicationCore", "Primary ECU application logic", ["main control loop"], 10),
    ("CommGateway", "Bus signal routing", ["signal mapping"], 10),
    ("DiagnosticManager", "Diagnostics handling", ["DTC management"], 100),
]


def propose_swcs(ecu_type: str | None, requirement_ids: list[str]) -> list[Swc]:
    key = _key(ecu_type)
    specs = TEMPLATES.get(key, DEFAULT)
    swcs: list[Swc] = []
    for i, (name, purpose, resp, period) in enumerate(specs, start=1):
        swcs.append(
            Swc(
                id=f"SWC-{i:03d}",
                name=name,
                purpose=purpose,
                responsibilities=resp,
                providedInterfaces=[f"{name}_PPort"],
                requiredInterfaces=[f"{name}_RPort"],
                ports=[f"{name}_PPort", f"{name}_RPort"],
                dataElements=[r.replace(" ", "_") for r in resp],
                runnables=[Runnable(name=f"{name}_Run", trigger="periodic", period_ms=period)],
                events=[f"{name}_TimingEvent_{int(period)}ms"],
                timing=f"{period} ms cycle",
                safetyClass="QM",
                resourceEstimate="~2 KB RAM, ~8 KB flash (estimate)",
                testRequirements=[f"Verify {name} runnable executes within {period} ms"],
                requirementIds=requirement_ids[:3],
            )
        )
    return swcs


def _key(ecu_type: str | None) -> str:
    if not ecu_type:
        return "DEFAULT"
    t = ecu_type.upper()
    for k in TEMPLATES:
        if k in t:
            return k
    return "DEFAULT"
