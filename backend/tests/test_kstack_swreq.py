"""K-Stack's application layer from the approved software requirements (KARNEX, 2026-12-08: "Fix the GAP that AI Studio
should read the SWE requirement and based on it update the KSTACK Application layer and runnables and port interfaces")."""
from __future__ import annotations

import json

import pytest

from app.generate import kstack_autoconfig as ac
from app.generate import kstack_swreq
from app.generate.kstack_hw_project import build_kstack_project
from app.services import spec_analysis as sa
from app.services import sw_requirements as swr

from tests.test_kstack_autoconfig import PLAN, apps, selection
from tests.test_spec_analysis import proj  # noqa: F401 - the fixture


def plan():
    return ac.components(apps(), selection(), ac.channel_plan(selection(), PLAN))[0]


def req(id_, swc, runnable, period, ports, dem=()):
    return {"id": id_, "swc": swc, "runnable": runnable, "periodMs": period, "dem": list(dem),
            "ports": [{"port": n, "direction": d, "signal": n, "route": r} for n, d, r in ports]}


def test_no_approved_requirement_leaves_the_feature_plan():
    comps = plan()
    got, rep = kstack_swreq.apply(comps, [], 4)
    assert got is comps and rep["used"] == 0 and "No software requirement is approved yet" in rep["note"]


def test_requirements_set_runnables_and_ports_and_keep_the_iohwab_plan():
    comps = plan()
    fog = [
        req("SWR_FOG_001", "Front_Fog_Lamp_SWC", "Front_Fog_Lamp_Main_10ms", 10,
            [("FogSwitch", "require", "IoHwAb input"), ("LHFogLamp", "require", "IoHwAb output")]),
        req("SWR_FOG_002", "Front_Fog_Lamp_SWC", "Front_Fog_Lamp_Diag_100ms", 100,
            [("FogLampFault", "provide", "to another SWC (RTE)")], ["Dem event for DTC B1A0100"]),
        req("SWR_FOG_003", "Front_Fog_Lamp_SWC", "Front_Fog_Lamp_Main_10ms", 20, [("Vehicle_speed", "require", "Com Rx · 0x1A0")]),
    ]
    got, rep = kstack_swreq.apply(comps, fog, 5)
    f = next(c for c in got if c["Name"] == "Front_Fog_Lamp_SWC")
    assert [(r["Symbol"], r["EventText"], r["MinimumStartInterval"]) for r in f["Runnables"]] == [
        ("Front_Fog_Lamp_Init", "InitEvent", "0 s"), ("Front_Fog_Lamp_Main_10ms", "TimingEvent", "0.01 s"),
        ("Front_Fog_Lamp_Diag_100ms", "TimingEvent", "0.1 s")]
    req_ports = {p["Name"]: p for p in f["Requires"]}
    assert req_ports["FogSwitch"]["InterfaceName"] == "IoHwAb_DigitalInput" and req_ports["FogSwitch"]["IoHwAb"] == "DI_uC_IP1"
    assert req_ports["Vehicle_speed"]["Via"] == "can"                     # the feature plan's network port, kept
    new = next(p for p in f["Provides"] if p["Name"] == "FogLampFault")
    assert (new["Direction"], new["InterfaceName"], new["TypeName"]) == (0, "", "uint8")
    texts = [x["text"] for x in rep["findings"]]
    assert any("Front_Fog_Lamp_Main_10ms has periods 10 ms, 20 ms" in t for t in texts)
    assert any(x["port"] == "FogLampActive" and x["level"] == "info" for x in rep["findings"])   # untraced, kept
    s = rep["swcs"][0]
    assert s["swc"] == "Front_Fog_Lamp_SWC" and not s["added"] and s["dem"] == ["Dem event for DTC B1A0100"]
    assert {r["name"]: r["requirements"] for r in s["runnables"]}["Front_Fog_Lamp_Main_10ms"] == ["SWR_FOG_001", "SWR_FOG_003"]
    # the other feature has no approved requirement: as planned
    assert next(c for c in got if c["Name"] == "Power_Window_SWC") == next(c for c in comps if c["Name"] == "Power_Window_SWC")


def test_a_port_moved_to_a_new_swc_leaves_the_feature_swc():
    comps = plan()
    got, rep = kstack_swreq.apply(comps, [req("SWR_FOG_001", "FogDiag_SWC", "FogDiag_100ms", 100, [("FogSwitch", "require", "IoHwAb input")]),
                                          {**req("SWR_X", "1bad", "", None, []), "swc": "1bad"}], 2)
    by = {c["Name"]: c for c in got}
    assert "FogSwitch" not in {p["Name"] for p in by["Front_Fog_Lamp_SWC"]["Requires"]}
    assert by["FogDiag_SWC"]["Requires"][0]["IoHwAb"] == "DI_uC_IP1" and rep["swcs"][0]["added"]
    assert [r["Symbol"] for r in by["FogDiag_SWC"]["Runnables"]] == ["FogDiag_Init", "FogDiag_100ms"]
    assert any("SWR_X names no valid SWC" in f["text"] for f in rep["findings"])


def test_the_kpa_takes_the_application_layer_from_the_requirements(tmp_path):
    reqs = [req("SWR_FOG_001", "Front_Fog_Lamp_SWC", "Front_Fog_Lamp_Main_20ms", 20, [("FogSwitch", "require", "IoHwAb input")])]
    res = build_kstack_project(tmp_path / "K", "Body ECU", selection(), PLAN, [], tmp_path / "g", apps(),
                               swc_plan=lambda comps, findings: kstack_swreq.apply(comps, reqs, 1))
    comp = {c["Name"]: c for c in json.loads(res["kpa"].read_text(encoding="utf-8"))["Composition"]["Components"]}
    assert [r["Symbol"] for r in comp["Front_Fog_Lamp_SWC"]["Runnables"]] == ["Front_Fog_Lamp_Init", "Front_Fog_Lamp_Main_20ms"]
    assert any("Application layer from 1 approved software requirement" in n for n in res["notes"])


def test_only_approved_software_requirements_reach_k_stack_and_their_names_match_its_plan(proj, monkeypatch):  # noqa: F811
    sa.view("p1", "swdesign", base=proj)
    sa.review("p1", "swdesign", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], "accepted", base=proj)
    sa.generate("p1", "swdesign", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], base=proj)
    sa.confirm_design("p1", "swdesign", ["PWR:PWR-REQ-003", "PWR:PWR-REQ-001"], base=proj)
    assert swr.for_kstack("p1", proj) == ([], 2)
    monkeypatch.setenv("ECU_AUTH", "0")
    swr.review("p1", ["SWR_PWR_003"], "Asha", base=proj)
    swr.approve("p1", ["SWR_PWR_003"], name="Ravi", base=proj)
    approved, total = swr.for_kstack("p1", proj)
    assert [r["id"] for r in approved] == ["SWR_PWR_003"] and total == 2
    r = approved[0]
    assert r["swc"] == f"{ac.c_ident('Power Mode Management')}_SWC"            # the SWC K-Stack's plan makes for the feature
    assert {p["port"] for p in r["ports"]} == {"BMS_ContactorSts", "VCU_MCU_EnaReq"}


@pytest.mark.parametrize("bad", ["x"])
def test_for_kstack_never_fails(bad):
    assert swr.for_kstack("../" + bad) == ([], 0)
