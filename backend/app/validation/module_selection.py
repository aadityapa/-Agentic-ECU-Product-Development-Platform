"""Deterministic BSW/MCAL module selection (Phase 9.3 / 9.4).

Pure rules over the questionnaire answers — no AI. Produces the recommended
AUTOSAR BSW modules and MCAL drivers with a rationale for each.
"""
from __future__ import annotations

from app.models.architecture import Module
from app.models.questionnaire import Questionnaire


def _val(q: Questionnaire | None, field_id: str):
    if not q:
        return None
    f = next((x for x in q.fields if x.id == field_id), None)
    return f.value if f else None


def select_bsw(q: Questionnaire | None) -> list[Module]:
    mods: list[Module] = [
        Module(name="Os", category="System", rationale="AUTOSAR OS scheduling."),
        Module(name="EcuM", category="System", rationale="ECU state management."),
        Module(name="BswM", category="System", rationale="BSW mode management."),
        Module(name="SchM", category="System", rationale="Runnable scheduling."),
        Module(name="Det", category="System", rationale="Development error tracer."),
        Module(name="NvM", category="Memory", rationale="Non-volatile data storage."),
        Module(name="MemIf", category="Memory", rationale="Memory abstraction."),
        Module(name="Fee", category="Memory", rationale="Flash EEPROM emulation."),
    ]
    if _val(q, "comm.can"):
        mods += [
            Module(name="Com", category="Communication", rationale="Signal/PDU handling."),
            Module(name="PduR", category="Communication", rationale="PDU routing."),
            Module(name="CanIf", category="Communication", rationale="CAN interface abstraction."),
            Module(name="CanTp", category="Communication", rationale="CAN transport (ISO-TP)."),
            Module(name="CanNm", category="Communication", rationale="CAN network management."),
        ]
    if _val(q, "comm.lin"):
        mods += [Module(name="LinIf", category="Communication", rationale="LIN interface.")]
    if _val(q, "comm.eth"):
        mods += [
            Module(name="EthIf", category="Communication", rationale="Ethernet interface."),
            Module(name="TcpIp", category="Communication", rationale="TCP/IP stack."),
            Module(name="SoAd", category="Communication", rationale="Socket adaptor."),
        ]
        if _val(q, "eth.someip"):
            mods.append(Module(name="SomeIpXf", category="Communication", rationale="SOME/IP serialization."))
    if _val(q, "diag.uds"):
        mods += [
            Module(name="Dcm", category="Diagnostics", rationale="Diagnostic communication (UDS)."),
            Module(name="Dem", category="Diagnostics", rationale="Diagnostic event manager (DTCs)."),
        ]
    asil = _val(q, "safety.asil")
    if asil and asil != "QM":
        mods.append(Module(name="WdgM", category="Safety", rationale=f"Watchdog manager (ASIL {asil})."))
    if _val(q, "sec.secure_boot"):
        mods += [
            Module(name="Csm", category="Security", rationale="Crypto service manager."),
            Module(name="SecOC", category="Security", rationale="Secure on-board communication."),
            Module(name="KeyM", category="Security", rationale="Key management."),
        ]
    return mods


def select_mcal(q: Questionnaire | None) -> list[Module]:
    mods: list[Module] = [
        Module(name="Mcu", category="Core", rationale="Clock/reset configuration."),
        Module(name="Port", category="Core", rationale="Pin configuration."),
        Module(name="Dio", category="Core", rationale="Digital I/O."),
        Module(name="Gpt", category="Core", rationale="General purpose timers."),
        Module(name="Wdg", category="Core", rationale="Hardware watchdog."),
        Module(name="Fls", category="Memory", rationale="Internal flash driver."),
    ]
    if _val(q, "comm.can"):
        mods.append(Module(name="Can", category="Communication", rationale="CAN controller driver."))
    if _val(q, "comm.lin"):
        mods.append(Module(name="Lin", category="Communication", rationale="LIN driver."))
    if _val(q, "comm.eth"):
        mods.append(Module(name="Eth", category="Communication", rationale="Ethernet MAC driver."))
    mods += [
        Module(name="Adc", category="Analog", rationale="Analog inputs (sensors)."),
        Module(name="Pwm", category="Timer", rationale="PWM outputs (actuators)."),
        Module(name="Spi", category="Communication", rationale="SPI for external devices."),
    ]
    return mods
