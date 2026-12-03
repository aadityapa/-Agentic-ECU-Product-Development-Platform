"""P3 — SWC codegen produces complete RTE-wrapper code (not stubs)."""
from __future__ import annotations

from pathlib import Path
import tempfile

from app.generate.arch_artifacts import generate_all
from app.models.ecu_arch import (
    EcuArchitecture, Swc, Runnable, PortInterface, PimVariable,
)


def _arch():
    swc = Swc(
        id="swc.0", name="SpeedSwc", feature="Speed", selected=True,
        ports=[
            PortInterface(name="In", kind="sender-receiver", direction="required", elements=["Signal"]),
            PortInterface(name="Out", kind="sender-receiver", direction="provided", elements=["Status"]),
        ],
        pim=[PimVariable(name="state", type="uint16", init="0")],
        runnables=[
            # no explicit AI code -> must be synthesized from ports, not a TODO
            Runnable(name="Speed_Main", event="TimingEvent", periodMs=10.0,
                     logic="Compute speed", code=""),
        ],
    )
    return EcuArchitecture(projectId="p1", ecuType="IPC", controller="S32K344", swcs=[swc])


def test_swc_code_uses_rte_wrappers_no_todo():
    d = Path(tempfile.mkdtemp())
    _ws, arts = generate_all(_arch(), d)
    code_art = next(a for a in arts if a.kind == "swc_code")
    code = (d / "generated" / code_art.path).read_text() if not Path(code_art.path).is_absolute() else Path(code_art.path).read_text()
    assert "Rte_Read_In_Signal" in code       # reads via wrapper
    assert "Rte_Write_Out_Status" in code      # writes via wrapper
    assert "Rte_Pim_state" in code             # PIM via wrapper
    assert "TODO" not in code                  # complete, not a stub


def test_rte_header_generated():
    d = Path(tempfile.mkdtemp())
    _ws, arts = generate_all(_arch(), d)
    hdr = next(a for a in arts if a.kind == "rte_header")
    text = Path(hdr.path).read_text() if Path(hdr.path).is_absolute() else (d / "generated" / hdr.path).read_text()
    assert "RTE_SPEEDSWC_H" in text
    assert "Rte_Read_In_Signal(uint16 *value)" in text
