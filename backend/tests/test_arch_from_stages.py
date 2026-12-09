"""Software architecture from the earlier stages, no AI (KARNEX, 2026-12-09: "This architecture should be take all the
inputs from the stages")."""
from __future__ import annotations

from app.generate import arch_from_stages
from app.generate import kstack_autoconfig as ac
from app.generate import kstack_swreq
from app.models.applications import ApplicationSet
from app.models.ecu_select import CanChannel, LinChannel
from app.services.arch_gen_service import ArchGenService
from app.services.project_service import ProjectService
from app.store.ecu_arch_store import EcuArchStore
from app.store.ecu_build_store import EcuBuildStore
from app.store.file_store import FileStore

from tests.test_kstack_autoconfig import PLAN, apps, selection
from tests.test_kstack_swreq import req


def _built(reqs=None, can=True):
    sel = selection()
    sel.hardware.canChannels = [CanChannel(name="Body CAN", bitrate="500 kbit/s")] if can else []
    sel.hardware.linChannels = [LinChannel(name="LIN1")]
    rows = ac.channel_plan(sel, PLAN)
    comps, _i, findings = ac.components(apps(), sel, rows)
    reqs = reqs if reqs is not None else [
        req("SWR_FOG_001", "Front_Fog_Lamp_SWC", "Front_Fog_Lamp_Main_10ms", 10,
            [("FogSwitch", "require", "IoHwAb input"), ("LHFogLamp", "require", "IoHwAb output")]),
        {**req("SWR_FOG_002", "Front_Fog_Lamp_SWC", "Front_Fog_Lamp_Diag_100ms", 100, [("FogLampActive", "provide", "to another SWC")],
               ["Dem event for DTC B1A0100"]), "text": "The lamp state shall be kept in NvM over a reset."},
    ]
    comps, rep = kstack_swreq.apply(comps, reqs, len(reqs))
    rows_swr = [{"id": r["id"], "status": "approved", "text": r.get("text", "")} for r in reqs]
    return comps, arch_from_stages.build(sel=sel, apps=apps(), comps=comps, channels=rows, swreq=rep, swr_rows=rows_swr,
                                         env={"ide": "AURIX Development Studio 1.10", "compiler": "TASKING VX 6.3", "kstack": "2.0.50"},
                                         baseline_label="SYS-BL v2.0", ecu_type="BCM")


def test_the_application_layer_is_the_one_k_stack_makes_from_the_software_requirements():
    comps, out = _built()
    assert [s.name for s in out["swcs"]] == [c["Name"] for c in comps]          # the same SWCs, names as in K-Stack
    fog = next(s for s in out["swcs"] if s.name == "Front_Fog_Lamp_SWC")
    assert fog.feature == "Front Fog Lamp" and "SWR_FOG_001" in fog.description and "Dem event for DTC B1A0100" in fog.description
    assert [(r.name, r.event, r.periodMs) for r in fog.runnables] == [
        ("Front_Fog_Lamp_Init", "InitEvent", None), ("Front_Fog_Lamp_Main_10ms", "TimingEvent", 10.0),
        ("Front_Fog_Lamp_Diag_100ms", "TimingEvent", 100.0)]
    ports = {p.name: p for p in fog.ports}
    assert ports["FogSwitch"].direction == "required" and "IoHwAb entry DI_uC_IP1" in ports["FogSwitch"].description
    pw = next(s for s in out["swcs"] if s.name == "Power_Window_SWC")
    assert "no approved software requirement yet" in pw.description


def test_rte_bsw_and_mcal_follow_the_hardware_and_the_requirements():
    _c, out = _built()
    rte = {(c.fromRef, c.toRef) for c in out["rte"]}
    assert ("IoHwAb.DI_uC_IP1", "Front_Fog_Lamp_SWC.FogSwitch") in rte
    assert ("Front_Fog_Lamp_SWC.FogLampActive", "Power_Window_SWC.FogLampActive") in rte          # feature to feature
    assert any(f.startswith("Com.") and t == "Front_Fog_Lamp_SWC.Vehicle_speed" for f, t in rte)    # a CAN signal
    bsw = {b.name: b for b in out["bsw"]}
    assert {"EcuM", "BswM", "Os", "IoHwAb", "Com", "PduR", "CanIf", "CanSM", "CanTp", "Dcm", "Dem", "LinIf", "LinSM",
            "NvM", "MemIf", "Fee"} <= set(bsw)
    assert "WdgM" not in bsw                                                    # no ASIL feature
    assert {c.name: c.value for c in bsw["Dem"].config}["Events"] == "Dem event for DTC B1A0100"
    assert {c.name: c.value for c in bsw["Os"].config}["Cyclic tasks (ms)"] == "5, 10, 100"   # Power Window samples at 5 ms
    mcal = {m.name: m for m in out["mcal"]}
    assert {"Mcu", "Port", "Dio", "Adc", "Can", "Lin", "Gpt", "Fls"} <= set(mcal) and mcal["Dio"].controller == "RL78/F15"
    assert out["controller"] == "RL78/F15" and out["ide"] == "AURIX Development Studio 1.10" and out["toolchain"] == ["TASKING VX 6.3"]
    i = out["inputs"]
    assert (i["baseline"], i["mcu"], i["can"], i["features"], i["swRequirements"]) == (
        "SYS-BL v2.0", "RL78/F15", ["Body CAN 500 kbit/s"], ["Front Fog Lamp", "Power Window"], {"total": 2, "approved": 2, "used": 2})
    assert any(f["port"] == "TurnLamp" for f in out["findings"])               # a signal not mapped to a pad is said


def test_no_requirement_and_no_bus_still_gives_the_feature_plan():
    _c, out = _built(reqs=[], can=False)
    bsw = {b.name for b in out["bsw"]}
    assert "NvM" not in bsw and "LinIf" in bsw
    assert "CanIf" in bsw          # no CAN channel stated, but a feature reads a CAN signal: CAN is still needed
    assert any("No software requirement" in f["text"] for f in out["findings"])


def test_the_service_builds_it_without_ai_and_keeps_the_engineers_ticks(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    svc = ArchGenService(arch_store=EcuArchStore(data_dir=data), ecu_store=EcuBuildStore(data_dir=data), project_service=projects)
    p = projects.create("BCM")
    sel = selection()
    sel.projectId = p.id
    (data / p.id).mkdir(parents=True, exist_ok=True)
    (data / p.id / "ecu_selection.json").write_text(sel.model_dump_json(), encoding="utf-8")
    (data / p.id / "applications.json").write_text(ApplicationSet(applications=apps(), edited=True).model_dump_json(), encoding="utf-8")
    a = svc.from_stages(p.id)
    assert a.source == "stages" and a.provider == "stages" and not a.queries and a.queriesResolved
    assert {s.name for s in a.swcs} == {"Front_Fog_Lamp_SWC", "Power_Window_SWC"} and a.controller == "RL78/F15"
    assert a.inputs["baseline"].startswith("the live draft")
    # the engineer unticks a module and notes it: kept when it is built again
    a.bsw[0].selected, a.bsw[0].note = False, "Not on this ECU"
    svc.archs.save(a)
    b = svc.from_stages(p.id)
    assert (b.bsw[0].selected, b.bsw[0].note) == (False, "Not on this ECU")
