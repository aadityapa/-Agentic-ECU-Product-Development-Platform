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
from tests.test_spec_analysis import proj  # noqa: F401 - the fixture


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
    comps, only = arch_from_stages.from_requirements(comps, rep, apps())
    rows_swr = [{"id": r["id"], "status": "approved" if i == 0 else "draft", "text": r.get("text", "")} for i, r in enumerate(reqs)]
    out = arch_from_stages.build(sel=sel, apps=apps(), comps=comps, channels=rows, swreq=rep, swr_rows=rows_swr,
                                         env={"ide": "AURIX Development Studio 1.10", "compiler": "TASKING VX 6.3", "kstack": "2.0.50"},
                                         baseline_label="SYS-BL v2.0", ecu_type="BCM")
    out["findings"] = only + out["findings"]
    return comps, out


def test_the_software_requirements_are_the_base_of_the_application_layer():
    # KARNEX 2026-12-09: "Software Requirement will be the base input for the Software Architecture"
    comps, out = _built()
    assert [s.name for s in out["swcs"]] == ["Front_Fog_Lamp_SWC"]              # only the SWC the requirements name
    assert any(f["text"] == "Power Window has no software requirement yet: it has no SWC in the architecture." for f in out["findings"])
    fog = next(s for s in out["swcs"] if s.name == "Front_Fog_Lamp_SWC")
    assert fog.feature == "Front Fog Lamp" and "SWR_FOG_001" in fog.description and "Dem event for DTC B1A0100" in fog.description
    assert [(r.name, r.event, r.periodMs) for r in fog.runnables] == [
        ("Front_Fog_Lamp_Init", "InitEvent", None), ("Front_Fog_Lamp_Main_10ms", "TimingEvent", 10.0),
        ("Front_Fog_Lamp_Diag_100ms", "TimingEvent", 100.0)]
    assert fog.runnables[1].description == "From SWR_FOG_001" and fog.runnables[2].description == "From SWR_FOG_002"
    ports = {p.name: p for p in fog.ports}
    assert set(ports) == {"FogSwitch", "LHFogLamp", "FogLampActive"}          # Vehicle_speed: no requirement uses it
    assert ports["FogSwitch"].direction == "required" and "IoHwAb entry DI_uC_IP1" in ports["FogSwitch"].description
    assert ports["FogSwitch"].description.endswith("from SWR_FOG_001")
    assert any("feature signal Vehicle_speed is used by no software requirement" in f["text"] for f in out["findings"])
    assert any("1 of 2 software requirements are not approved yet" in f["text"] for f in out["findings"])


def test_rte_bsw_and_mcal_follow_the_hardware_and_the_requirements():
    _c, out = _built()
    rte = {(c.fromRef, c.toRef) for c in out["rte"]}
    assert ("IoHwAb.DI_uC_IP1", "Front_Fog_Lamp_SWC.FogSwitch") in rte
    bsw = {b.name: b for b in out["bsw"]}
    assert {"EcuM", "BswM", "Os", "IoHwAb", "Com", "PduR", "CanIf", "CanSM", "CanTp", "Dcm", "Dem", "LinIf", "LinSM",
            "NvM", "MemIf", "Fee"} <= set(bsw)
    assert "WdgM" not in bsw                                                    # no ASIL feature
    assert {c.name: c.value for c in bsw["Dem"].config}["Events"] == "Dem event for DTC B1A0100"
    assert {c.name: c.value for c in bsw["Os"].config}["Cyclic tasks (ms)"] == "10, 100"
    mcal = {m.name: m for m in out["mcal"]}
    assert {"Mcu", "Port", "Dio", "Adc", "Can", "Lin", "Gpt", "Fls"} <= set(mcal) and mcal["Dio"].controller == "RL78/F15"
    assert out["controller"] == "RL78/F15" and out["ide"] == "AURIX Development Studio 1.10" and out["toolchain"] == ["TASKING VX 6.3"]
    i = out["inputs"]
    assert (i["baseline"], i["mcu"], i["can"], i["features"], i["swRequirements"]) == (
        "SYS-BL v2.0", "RL78/F15", ["Body CAN 500 kbit/s"], ["Front Fog Lamp", "Power Window"], {"total": 2, "approved": 1, "used": 2})
    assert any(f["port"] == "TurnLamp" for f in out["findings"])               # a signal not mapped to a pad is said


def test_no_software_requirement_gives_no_application_layer_and_says_how_to_get_one():
    _c, out = _built(reqs=[], can=False)
    assert out["swcs"] == [] and out["rte"] == []
    bsw = {b.name for b in out["bsw"]}
    assert "NvM" not in bsw and "LinIf" in bsw and "CanIf" not in bsw
    assert any(f["text"].startswith("No software requirement yet: confirm software designs") for f in out["findings"])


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
    assert a.swcs == [] and a.controller == "RL78/F15"              # no software requirement yet: no SWC
    assert any(f["text"].startswith("No software requirement yet") for f in a.findings)
    assert any(f["text"] == "Front Fog Lamp has no software requirement yet: it has no SWC in the architecture." for f in a.findings)
    assert a.inputs["baseline"].startswith("the live draft")
    # the engineer unticks a module and notes it: kept when it is built again
    a.bsw[0].selected, a.bsw[0].note = False, "Not on this ECU"
    svc.archs.save(a)
    b = svc.from_stages(p.id)
    assert (b.bsw[0].selected, b.bsw[0].note) == (False, "Not on this ECU")


def test_the_service_takes_the_confirmed_software_requirements_as_the_base(proj):  # noqa: F811
    """End to end: a software design confirmed in System specification analysis is the SWC of the architecture."""
    from app.services import spec_analysis as sa
    sa.view("p1", "swdesign", base=proj)
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-003"], "accepted", base=proj)
    sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    projects = ProjectService(store=FileStore(data_dir=proj))
    svc = ArchGenService(arch_store=EcuArchStore(data_dir=proj), ecu_store=EcuBuildStore(data_dir=proj), project_service=projects)
    assert svc.from_stages("p1").swcs == []                              # a draft is not in Software requirements yet
    sa.confirm_design("p1", "swdesign", ["PWR:PWR-REQ-003"], base=proj)
    a = svc.from_stages("p1")
    swc = a.swcs[0]
    assert [s.name for s in a.swcs] == ["Power_Mode_Management_SWC"] and "SWR_PWR_003" in swc.description
    assert {p.name for p in swc.ports} == {"BMS_ContactorSts", "VCU_MCU_EnaReq"}
    assert a.inputs["swRequirements"] == {"total": 1, "approved": 0, "used": 1}
