"""Port mapping: every SWC port to its network database signal or hardware signal, with what to correct (KARNEX,
2026-12-09: "It should map the all network signals (CAN Signals, Lin Signals) to the respective Network Databse Signals
if any imbugity then should error or warning which can be corrected ... During the KSTACK SWC interface, use that
understanding and map the ports")."""
from __future__ import annotations

from app.generate import kstack_autoconfig as ac
from app.generate import port_map
from app.models.ecu_select import NetworkChoice, RequirementSignal
from app.models.workspace import DbcFile

DBC = """VERSION ""
BU_: VCU BMS CLU
BO_ 256 BMS_Sts1: 8 BMS
 SG_ BMS_HVReady : 0|1@1+ (1,0) [0|1] "" VCU,CLU
 SG_ BMS_State : 1|3@1+ (1,0) [0|7] "" VCU
BO_ 512 VCU_Sts: 8 VCU
 SG_ VCU_VehState : 0|4@1+ (1,0) [0|15] "" BMS,CLU
BO_ 600 CLU_Sts: 8 CLU
 SG_ Speed : 0|16@1+ (1,0) [0|1] "" VCU
BO_ 601 CLU_Sts2: 8 CLU
 SG_ Speed : 0|16@1+ (1,0) [0|1] "" VCU
BO_ 700 MCU_Sts: 8 MCU
 SG_ MotorTemperature : 0|8@1+ (1,0) [0|255] "" VCU
"""


def _db(tmp_path, node="VCU"):
    f = tmp_path / "Vehicle.dbc"
    f.write_text(DBC, encoding="latin-1")
    return port_map.database([DbcFile(name="Vehicle.dbc", path=str(f), channel="CAN0", node=node)], [], "VCU")


def _port(name, out=False, **kw):
    return {"Name": name, "Direction": 0 if out else 1, "InterfaceName": "", "InitValue": "0", "TypeName": "uint16", **kw}


def _comps():
    return [
        {"Name": "Pwr_SWC", "Provides": [_port("VCU_VehState", True, Via="can", Signal="VCU_VehState"),
                                         _port("PWR_Ready", True)],
         "Requires": [_port("BMS_HVReady", Via="can", Signal="BMS_HVReady"), _port("BMS_State", Via="can", Signal="BMS_State"),
                      _port("CLU_Speed", Via="can", Signal="CLU_Speed"), _port("MotorTemp", Via="can", Signal="MotorTemp"),
                      _port("Odometer", Via="can", Signal="Odometer"), _port("VCU_VehStateEcho", Via="can", Signal="VCU_VehState"),
                      _port("TCU_NM_StayAwake", Via="can", Signal="TCU_NM_StayAwake"), _port("Diag_ReadVin"),
                      _port("HW_KL30_Volt", Via="can", Signal="HW_KL30_Volt"), _port("INT_BrkPressed")],
         "Runnables": []},
        {"Name": "Int_SWC", "Provides": [_port("INT_BrkPressed", True)], "Requires": [], "Runnables": []},
    ]


HW = [RequirementSignal(id="1", name="HW_KL30_Volt", kind="ai"), RequirementSignal(id="2", name="HW_LoBeam", kind="hsOut")]
ROWS = [{"signal": "HW_KL30_Volt", "kind": "ai", "iohwab": ac.ANALOG_IN, "iohwabName": "HW_KL30_Volt", "refs": {"x": "y"},
         "status": "ok", "note": ""},
        {"signal": "HW_LoBeam", "kind": "hsOut", "iohwab": ac.DIGITAL_OUT, "iohwabName": "HW_LoBeam", "refs": {}, "status": "pending",
         "note": "Not mapped to a pad on the Pins step."}]


def _rows(rows):
    return {f"{r['swc']}.{r['port']}": r for r in rows}


def test_every_network_port_is_mapped_to_its_database_signal_or_says_why_not(tmp_path):
    comps = _comps()
    rows, findings = port_map.apply(comps, _db(tmp_path), HW, ROWS)
    r = _rows(rows)
    # the user's example: BMS_HVReady is a received signal of BMS_Sts1 in the DBC
    assert r["Pwr_SWC.BMS_HVReady"]["status"] == "ok" and r["Pwr_SWC.BMS_HVReady"]["target"] == "CAN CAN0 · BMS_Sts1.BMS_HVReady (Vehicle.dbc, received)"
    hv = next(p for p in comps[0]["Requires"] if p["Name"] == "BMS_HVReady")
    assert (hv["Via"], hv["ComSignal"], hv["ComMessage"], hv["Channel"], hv["Database"]) == ("can", "BMS_HVReady", "BMS_Sts1", "CAN0", "Vehicle.dbc")
    assert r["Pwr_SWC.VCU_VehState"]["status"] == "ok"                       # sent by this ECU, written by the port
    # sender + signal name: CLU sends Speed in two messages: ambiguous, both offered
    assert r["Pwr_SWC.CLU_Speed"]["status"] == "ambiguous" and r["Pwr_SWC.CLU_Speed"]["level"] == "warning"
    assert {c["key"] for c in r["Pwr_SWC.CLU_Speed"]["candidates"]} == {"Vehicle.dbc|CLU_Sts|Speed", "Vehicle.dbc|CLU_Sts2|Speed"}
    assert "ComSignal" not in next(p for p in comps[0]["Requires"] if p["Name"] == "CLU_Speed")
    # only a similar name: a guess to confirm, not mapped
    assert r["Pwr_SWC.MotorTemp"]["status"] == "check" and "MotorTemperature" in r["Pwr_SWC.MotorTemp"]["note"]
    assert r["Pwr_SWC.Odometer"]["status"] == "missing" and r["Pwr_SWC.Odometer"]["level"] == "error"
    # reads a signal this ECU sends
    assert r["Pwr_SWC.VCU_VehStateEcho"]["status"] == "direction" and "sent by this ECU" in r["Pwr_SWC.VCU_VehStateEcho"]["note"]
    # Dcm and CanNm, not Com
    assert (r["Pwr_SWC.TCU_NM_StayAwake"]["kind"], r["Pwr_SWC.Diag_ReadVin"]["kind"]) == ("nm", "diagnostic")
    assert r["Pwr_SWC.Diag_ReadVin"]["level"] == "warning"                   # no CDD in the project
    # a port named after a finalized hardware signal is that signal: an IoHwAb client port
    hw = next(p for p in comps[0]["Requires"] if p["Name"] == "HW_KL30_Volt")
    assert (hw["IoHwAb"], hw["InterfaceName"], hw["TypeName"]) == ("HW_KL30_Volt", "IoHwAb_AnalogInput", "sint32") and "Via" not in hw
    assert r["Pwr_SWC.HW_KL30_Volt"]["kind"] == "hardware" and r["Pwr_SWC.HW_KL30_Volt"]["target"] == "IoHwAb · HW_KL30_Volt (HW_KL30_Volt)"
    assert r["Pwr_SWC.INT_BrkPressed"]["target"] == "Int_SWC.INT_BrkPressed"
    assert {f["port"] for f in findings if f["level"] == "error"} == {"Odometer", "VCU_VehStateEcho"}
    s = port_map.summary(rows, _db(tmp_path))
    assert (s["ports"], s["errors"], s["sources"][0]["node"]) == (13, 2, "VCU")


def test_the_engineers_choice_wins_and_is_kept(tmp_path):
    data = tmp_path / "data"
    port_map.save_choice(data, "p1", "Pwr_SWC.CLU_Speed", {"kind": "network", "key": "Vehicle.dbc|CLU_Sts2|Speed"}, by="Asha")
    port_map.save_choice(data, "p1", "Pwr_SWC.Odometer", {"kind": "feature"}, by="Asha")
    port_map.save_choice(data, "p1", "Int_SWC.INT_BrkPressed", {"kind": "hardware", "signal": "HW_LoBeam"}, by="Asha")
    comps = _comps()
    rows, _f = port_map.apply(comps, _db(tmp_path), HW, ROWS, port_map.load_choices(data, "p1"))
    r = _rows(rows)
    assert r["Pwr_SWC.CLU_Speed"]["status"] == "chosen" and "CLU_Sts2.Speed" in r["Pwr_SWC.CLU_Speed"]["target"]
    assert next(p for p in comps[0]["Requires"] if p["Name"] == "CLU_Speed")["ComMessage"] == "CLU_Sts2"
    assert r["Pwr_SWC.Odometer"]["status"] == "chosen" and "Via" not in next(p for p in comps[0]["Requires"] if p["Name"] == "Odometer")
    # a hardware signal without its IoHwAb entry: said, the port stays a sender-receiver port marked wired
    assert r["Int_SWC.INT_BrkPressed"]["level"] == "warning" and "Pins step" in r["Int_SWC.INT_BrkPressed"]["note"]
    port_map.save_choice(data, "p1", "Pwr_SWC.CLU_Speed", None)
    assert "Pwr_SWC.CLU_Speed" not in port_map.load_choices(data, "p1")


def test_an_output_mapped_to_a_wired_signal_becomes_an_iohwab_client_port():
    comps = [{"Name": "Lgt_SWC", "Provides": [_port("HW_KL30_Volt", True)], "Requires": [], "Runnables": []},
             {"Name": "Lamp_SWC", "Provides": [_port("LoBeamCmd", True)], "Requires": [], "Runnables": []}]
    rows, _f = port_map.apply(comps, {"signals": [], "sources": []}, HW, ROWS,
                              {"Lamp_SWC.LoBeamCmd": {"kind": "hardware", "signal": "HW_KL30_Volt"}})
    r = _rows(rows)
    assert r["Lgt_SWC.HW_KL30_Volt"]["status"] == "direction"               # an input of the ECU written by a port
    assert comps[1]["Provides"] == [] and comps[1]["Requires"][0]["IoHwAb"] == "HW_KL30_Volt"   # client ports are require ports


def test_no_database_is_an_error_and_a_matrix_is_not_one_kstack_can_import(tmp_path):
    comps = _comps()
    _rows_, findings = port_map.apply(comps, port_map.database([], [], "VCU"), HW, ROWS)
    assert any(f["level"] == "error" and f["text"].startswith("No CAN / LIN database (DBC / LDF) in the project") for f in findings)
    matrix = port_map.database([], [NetworkChoice(document="VCU_Spec.xlsx", where="CAN_Messages", node="VCU", rx=["BMS_HVReady"])], "VCU")
    assert matrix["signals"][0]["importable"] is False
    rows, findings = port_map.apply(_comps(), matrix, HW, ROWS)
    assert _rows(rows)["Pwr_SWC.BMS_HVReady"]["status"] == "ok"
    assert any("K-Stack imports a DBC / LDF only" in f["text"] for f in findings)


def test_a_feature_port_the_database_has_is_a_network_signal(tmp_path):
    comps = [{"Name": "A_SWC", "Provides": [], "Requires": [_port("BMS_State")], "Runnables": []}]
    rows, _f = port_map.apply(comps, _db(tmp_path), [], [])
    assert rows[0]["kind"] == "network" and comps[0]["Requires"][0]["ComSignal"] == "BMS_State"


def test_the_kstack_plan_carries_the_mapping(tmp_path):
    """The .kpa keeps only K-Stack's port keys; the IoHwAb interface a mapped port uses is added."""
    comps = _comps()
    port_map.apply(comps, _db(tmp_path), HW, ROWS)
    comp, _owned = ac.merge_composition({}, comps, [], {}, [])
    assert any(i["Name"] == "IoHwAb_AnalogInput" for i in comp["Interfaces"])
    kpa_ports = [p for c in comp["Components"] for k in ("Provides", "Requires") for p in c[k]]
    assert all(set(p) <= set(ac.KPA_PORT_KEYS) for p in kpa_ports)


def test_kstack_plan_and_the_architecture_service_use_the_mapping(tmp_path, monkeypatch):
    """End to end: the DBC given to K-Stack is the database; K-Stack's plan carries the database signal of each network
    port; the engineer's correction on the architecture page reaches K-Stack's plan."""
    from app.models.applications import AppSignal, Application, ApplicationSet
    from app.models.workspace import CreateWorkspaceRequest
    from app.services import ide_knowledge
    from app.services.arch_gen_service import ArchGenService
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.ecu_arch_store import EcuArchStore
    from app.store.ecu_build_store import EcuBuildStore
    from app.store.file_store import FileStore
    from tests.test_workspace import DBC as ABS_DBC

    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    sel, ws = EcuSelectService(project_service=projects), WorkspaceService(project_service=projects)
    p = projects.create("ABS")
    sel.confirm(p.id, next(e.no for e in sel.catalog() if "ABS ECU" in e.name))
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store")))
    out = ws.add_dbc(p.id, "Vehicle.dbc", ABS_DBC)
    assert out.dbcFiles[0].node == "ABS"
    (data / p.id / "applications.json").write_text(ApplicationSet(applications=[Application(
        id="a", name="Traction", inputs=[AppSignal(name="EngineSpeed", via="can"), AppSignal(name="Engine_Spd", via="can")],
        outputs=[AppSignal(name="WheelSpeedFL", via="can")])], edited=True).model_dump_json(), encoding="utf-8")
    plan = ws.autoconfig(p.id)
    ports = {x["Name"]: x for c in plan["components"] for k in ("Provides", "Requires") for x in c[k]}
    assert (ports["EngineSpeed"]["ComSignal"], ports["EngineSpeed"]["ComMessage"], ports["EngineSpeed"]["Channel"]) == ("EngineSpeed", "EngineData", "CAN0")
    assert ports["WheelSpeedFL"]["ComMessage"] == "WheelSpeeds"                  # sent by ABS
    assert "ComSignal" not in ports["Engine_Spd"] and plan["swRequirements"]["portMap"]["errors"] == 0
    assert any(f["port"] == "Engine_Spd" for f in plan["findings"])            # a guess to confirm
    # the engineer confirms it on the architecture page: K-Stack's plan takes it
    svc = ArchGenService(arch_store=EcuArchStore(data_dir=data), ecu_store=EcuBuildStore(data_dir=data), project_service=projects)
    signals = svc.port_signals(p.id)
    key = next(s["key"] for s in signals["network"] if s["label"].startswith("CAN CAN0 · EngineData.EngineSpeed"))
    a = svc.choose_port(p.id, "Traction_SWC", "Engine_Spd", {"kind": "network", "key": key}, by="Asha")
    assert a.source == "stages" and a.portSummary["sources"][0]["document"] == "Vehicle.dbc"
    ports = {x["Name"]: x for c in ws.autoconfig(p.id)["components"] for k in ("Provides", "Requires") for x in c[k]}
    assert ports["Engine_Spd"]["ComSignal"] == "EngineSpeed"
