"""Project folder, K-Stack project and pin-mapping tests."""
from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from app.data.mcu_pins import MCU_PINS, S32K144_LQFP100, S32K144_PADS
from app.generate.kstack_port import classify_signal, plan_port, port_xml
from app.models.ecu_select import (
    CanChannel, CustomEcu, HardwareSetup, IoRequirement, PinSetup,
)
from app.models.workspace import CreateWorkspaceRequest
from app.services.domain_suggest import suggest_domains
from app.services.ecu_select_service import EcuSelectService
from app.services.project_service import ProjectService
from app.services.workspace_service import WorkspaceError, WorkspaceService, folder_name
from app.store.file_store import FileStore

DBC = b'''VERSION ""
BU_: ABS Engine Gateway
BO_ 256 WheelSpeeds: 8 ABS
 SG_ WheelSpeedFL : 0|16@1+ (0.01,0) [0|655] "km/h" Engine
 SG_ WheelSpeedFR : 16|16@1+ (0.01,0) [0|655] "km/h" Engine
BO_ 512 EngineData: 8 Engine
 SG_ EngineSpeed : 0|16@1+ (0.125,0) [0|8000] "rpm" ABS
'''


@pytest.fixture()
def wired(tmp_path, monkeypatch):
    # no IDE scan of the real computer in tests
    from app.services import ide_knowledge
    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    return projects, EcuSelectService(project_service=projects), WorkspaceService(project_service=projects)


def _abs(sel):
    return next(e.no for e in sel.catalog() if "ABS ECU" in e.name)


def test_s32k144_package_table_matches_kstack_pads_and_hsis():
    pads = [p for p in S32K144_LQFP100.values() if p.startswith("PT")]
    assert len(pads) == 89 and set(pads) == set(S32K144_PADS)
    # every HSIS row that names its pad agrees with the package table
    for pin, _sig, used, _d, _dir in MCU_PINS["abs"]:
        if used.startswith("PT"):
            assert S32K144_LQFP100[int(pin)] == used


def test_classify_signals():
    assert classify_signal("IV_LF_IN", "GPIO", "Output") == ("hsOut", 1, "channel")
    assert classify_signal("WSS_RR_Freq", "FTM0_CH0", "Input") == ("wss", 4, "channel")
    assert classify_signal("CAN1-RX", "CAN1-RX", "Input") == ("can", 1, "channel")
    assert classify_signal("DI_uC_IP5", "GPIO", "Input") == ("di", 5, "channel")
    assert classify_signal("PWM_OUT_M3", "T2CCU0_3", "Output") == ("hbridge", 3, "channel")
    assert classify_signal("5V", "VDD", "Power Input")[2] == "reserved"
    assert classify_signal("MV_FB3", "PTB8", "Digital Input")[2] == "system"


def test_abs_port_plan_and_xml():
    req = IoRequirement(di=2, ai=1, wss=4, hsOut=12, can=2)
    plan = plan_port("abs", None, req)
    by = {r.signal: r for r in plan}
    assert by["CAN0-TX"].pad == "PTE5" and by["CAN0-TX"].mode == "CAN0_TX" and by["CAN0-TX"].direction == "OUT"
    assert by["CAN0-RX"].direction == "IN"
    assert by["IV_RF_IN"].pad == "PTE16" and by["IV_RF_IN"].direction == "OUT" and by["IV_RF_IN"].mode == "GPIO"
    assert by["Bat_Sense"].mode == "ADC0_SE0" and by["Bat_Sense"].modeKnown
    # K-Stack's pad list has no FTM0_CH3 on PTD1: set from the HSIS and flagged
    assert by["WSS_LF_Freq"].mode == "FTM0_CH3" and by["WSS_LF_Freq"].muxSignal == "FTM0_CH3"
    assert not by["WSS_LF_Freq"].modeKnown
    root = ET.fromstring(port_xml("abs", plan))
    pins = root.find("Containers")[1].find("Subs")
    assert len(pins) == 89
    pte5 = next(c for c in pins if c.findtext("Badge") == "PTE5")
    vals = {p.findtext("Name"): p.findtext("Value") for p in pte5.find("Params")}
    assert vals["PortPinDirection"] == "PORT_PIN_OUT" and vals["PortPinMode"] == "CAN0_TX"
    assert vals["PortPinId"] == str(S32K144_PADS["PTE5"][0])
    ptd1 = next(c for c in pins if c.findtext("Badge") == "PTD1")
    mode = next(p for p in ptd1.find("Params") if p.findtext("Name") == "PortPinMode")
    assert mode.findtext("Value") == "FTM0_CH3"
    assert [x.text for x in mode.find("EnumLiterals")] == ["GPIO", "LPSPI1_SIN", "FTM0_CH3"]


def test_unused_channels_stay_default():
    plan = plan_port("low", None, IoRequirement(di=2, hsOut=1, can=1))
    di = {r.channel: r for r in plan if r.kind == "di"}
    assert di[1].used and di[2].used and not di[3].used
    assert all(r.mode == "GPIO" and not r.muxSignal for r in plan if not r.used)
    lin = [r for r in plan if r.kind == "lin"]
    assert lin and not any(r.used for r in lin)


def test_pin_setup_drives_used_channels():
    hw = HardwareSetup(pins=[
        PinSetup(connector="X2", pin="3", kind="hsOut", boardSignal="MV_IV_LF", label="InletValveFL"),
        PinSetup(connector="X1", pin="1", kind="can", boardSignal="CAN0_L"),
    ])
    plan = plan_port("abs", hw, IoRequirement())
    by = {r.signal: r for r in plan}
    assert by["IV_LF_IN"].used and by["IV_LF_IN"].label == "InletValveFL"
    assert "X2.3" in by["IV_LF_IN"].connector
    assert not by["IV_RF_IN"].used and by["CAN0-TX"].used and not by["CAN1-TX"].used


def test_create_project_folder_kstack_and_workspace(wired, tmp_path):
    projects, sel, ws = wired
    p = projects.create("Truck ABS: Gen 2")
    sel.confirm(p.id, _abs(sel), None, None, HardwareSetup(
        canChannels=[CanChannel(name="Vehicle", bitrate="250 kbit/s")]))
    out = ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), platformId="s32ds"))
    root = Path(out.root)
    assert root.name == "Truck ABS_ Gen 2"
    for d in ("01_User_Data", "02_KStack", "03_Workspace", "04_AI_Data"):
        assert (root / d).is_dir()
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    assert kpa["DevicePartNumber"] == "S32K144" and kpa["DevicePackage"] == "LQFP100"
    assert kpa["WorkspacePath"] == str(root / "02_KStack")
    assert {"Port", "Dio", "Can", "Mcu"} <= {m["ShortName"] for m in kpa["ModuleRefs"]}
    for ref in kpa["ModuleRefs"]:
        ET.parse(root / "02_KStack" / ref["File"])
    can = (root / "02_KStack" / "Config" / "Can.xml").read_text(encoding="utf-8")
    assert "<Value>250</Value>" in can
    ide = Path(out.ideProjectPath)
    assert (ide / ".project").is_file() and (ide / "src" / "app" / "main.c").is_file()
    assert kpa["GenFolder"] == str(ide / "src" / "bsw")
    assert (root / "04_AI_Data" / "ecu_selection.json").is_file()
    assert (root / "04_AI_Data" / "pin_map.csv").is_file()
    assert {i.key for i in out.items} == {"folders", "kstack", "pinmap", "workspace", "ai"}

    out = ws.add_dbc(p.id, "Vehicle_CAN.dbc", DBC)
    out = ws.add_dbc(p.id, "Chassis_CAN.kdbc", DBC.replace(b"WheelSpeeds", b"Chassis"))
    assert [d.channel for d in out.dbcFiles] == ["CAN0", "CAN1"]
    assert out.dbcFiles[0].node == "ABS" and out.dbcFiles[0].messages == 2 and out.dbcFiles[0].signals == 3
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    assert kpa["NetworkChannels"] == {"Vehicle_CAN": "CAN0", "Chassis_CAN": "CAN1"}
    assert [f["Format"] for f in kpa["InputFiles"]] == [".dbc", ".kdbc"]
    # a .kdbc is taken even when it is not plain DBC text
    out = ws.add_dbc(p.id, "Body.kdbc", b"\x00\x01KSTACK-BINARY")
    kd = next(d for d in out.dbcFiles if d.name == "Body.kdbc")
    assert kd.kind == "dbc" and kd.channel == "CAN2" and (root / "02_KStack" / "Input" / "Body.kdbc").is_file()
    out = ws.remove_dbc(p.id, "Body.kdbc")
    assert kpa["EcuNodeName"] == "ABS" and len(kpa["InputFiles"]) == 2
    # never synced: no "Hash" (K-Stack reads a hash as "this content is synced")
    assert all(Path(f["Path"]).is_file() and "Hash" not in f and f["Status"] == "pending" for f in kpa["InputFiles"])
    assert (root / "01_User_Data" / "dbc" / "Vehicle_CAN.dbc").is_file()

    # any other file is taken too: copied to K-Stack Input, not listed in the .kpa
    out = ws.add_dbc(p.id, "System.arxml", b"<AUTOSAR/>")
    other = next(d for d in out.dbcFiles if d.name == "System.arxml")
    assert other.kind == "other" and other.channel == ""
    assert (root / "02_KStack" / "Input" / "System.arxml").is_file()
    assert (root / "01_User_Data" / "other" / "System.arxml").is_file()
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    assert len(kpa["InputFiles"]) == 2


def test_engineer_edits_in_kstack_are_kept(wired, tmp_path):
    projects, sel, ws = wired
    p = projects.create("Keep")
    sel.confirm(p.id, _abs(sel))
    out = ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path)))
    port = Path(out.portXmlPath)
    port.write_text(port.read_text(encoding="utf-8").replace("PORT_PIN_LEVEL_LOW", "PORT_PIN_LEVEL_HIGH", 1),
                    encoding="utf-8")
    edited = port.read_text(encoding="utf-8")
    # the hardware changes: one valve output is no longer used
    sel.confirm(p.id, _abs(sel), IoRequirement(di=2, ai=1, wss=4, hsOut=11, can=2))
    out = ws.generate(p.id)
    assert port.read_text(encoding="utf-8") == edited
    assert (port.parent / "_proposed" / "Port.xml").is_file()
    assert any("Port.xml" in n for n in out.notes)


def test_custom_ecu_and_domain_suggestion(wired, tmp_path):
    projects, sel, ws = wired
    p = projects.create("Tipper")
    s = sel.confirm(p.id, 0, IoRequirement(di=4, hsOut=3, can=1), None, None,
                    CustomEcu(name="Tipper Control Unit", domain="Hydraulics"))
    assert s.ecuNo == 0 and s.ecuName == "Tipper Control Unit" and s.category == "Hydraulics"
    assert sel.get(p.id).custom.domain == "Hydraulics"
    out = ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path), platformId="e2studio"))
    assert Path(out.kpaPath).is_file() and out.pinsConfigured > 0
    out = ws.set_tools(p.id, r"C:\K\KstackConfigurator.exe", "csplus")
    assert out.platformLabel == "Renesas CS+" and out.kstackExe.endswith("KstackConfigurator.exe")
    r = suggest_domains("Truck ABS Gen2", sel.catalog())
    assert r.suggestions[0].domain == "Braking and vehicle dynamics"
    assert suggest_domains("Door window lifter", sel.catalog()).suggestions[0].domain == "Body control and access"
    assert suggest_domains("Project 1", sel.catalog()).suggestions == []


def test_path_check_and_names(wired, tmp_path):
    _, _, ws = wired
    assert folder_name('A/B:C?') == "A_B_C_"
    assert not ws.check("", "x").ok
    assert not ws.check("relative/path", "x").ok
    ok = ws.check(str(tmp_path / "new" / "deeper"), "Demo")
    assert ok.ok and ok.projectDir.endswith("Demo")


def test_workspace_api(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import ecu_select as sel_api, workspace as ws_api
    from app.main import app

    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    app.dependency_overrides[sel_api.get_service] = lambda: EcuSelectService(project_service=projects)
    app.dependency_overrides[ws_api.get_service] = lambda: WorkspaceService(project_service=projects)
    try:
        c = TestClient(app)
        p = projects.create("Api ABS")
        no = _abs(EcuSelectService(project_service=projects))
        assert c.post(f"/api/projects/{p.id}/ecu-select", json={"ecuNo": no}).status_code == 200
        assert c.get(f"/api/projects/{p.id}/workspace").json() is None
        opts = c.get("/api/workspace/options").json()
        assert len(opts["folders"]) == 4 and any(x["id"] == "aurix" for x in opts["platforms"])
        r = c.post(f"/api/projects/{p.id}/workspace", json={"location": str(tmp_path / "w")})
        assert r.status_code == 200, r.text
        r = c.post(f"/api/projects/{p.id}/workspace/dbc", files={"file": ("a.dbc", DBC, "text/plain")})
        assert r.status_code == 200 and r.json()["dbcFiles"][0]["channel"] == "CAN0"
        assert len(c.get(f"/api/projects/{p.id}/workspace/pinmap").json()) > 40
        exp = c.get(f"/api/projects/{p.id}/workspace/agent-expect").json()["networks"]      # what the page checks K-Stack against
        assert [(n["kind"], n["channel"], n["file"], n["fd"]) for n in exp] == [("can", "CAN0", "a.dbc", False)] and "messages" in exp[0]
        assert c.post(f"/api/projects/{p.id}/workspace", json={"location": "nope"}).status_code == 400
        d = c.post("/api/ecu-catalog/suggest-domain", json={"name": "BMS 48V"}).json()
        assert d["suggestions"][0]["domain"] == "EV and hybrid systems"
        m = c.post("/api/ecu-catalog/match", json={
            "ecuNo": 0, "requirement": {"di": 2, "can": 1}, "custom": {"name": "My ECU", "domain": "Mine"}})
        assert m.status_code == 200 and m.json()["ecu"]["category"] == "Mine"
        assert c.delete(f"/api/projects/{p.id}/workspace/dbc/a.dbc").json()["dbcFiles"] == []
    finally:
        app.dependency_overrides.clear()


def test_peripherals_reach_kstack_and_io_map(wired, tmp_path):
    from app.models.ecu_select import PeripheralSetup

    projects, sel, ws = wired
    variants = {v.id: v for v in sel.variants()}
    abs_p = {p["id"]: p for p in variants["abs"].peripherals}
    assert abs_p["spi"]["max"] == 3 and abs_p["timer"]["label"] == "FTM timers" and abs_p["i2c"]["max"] == 1
    assert {p["id"] for p in variants["low"].peripherals} >= {"spi", "i2c", "uart", "timer"}
    assert all(p["max"] is None for p in variants["high"].peripherals)

    p = projects.create("Periph")
    sel.confirm(p.id, _abs(sel), None, None, HardwareSetup(peripherals=[
        PeripheralSetup(id="spi", name="SPI", count=2),
        PeripheralSetup(id="i2c", name="I2C", count=1),
        PeripheralSetup(id="dma", name="DMA", count=1),
        PeripheralSetup(id="hsm", name="Security module", count=0),
        PeripheralSetup(name="SENT receiver", count=2, custom=True),
    ]))
    out = ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path)))
    assert {"Spi", "Dma"} <= set(out.modules) and "Hsm" not in out.modules
    dma = (Path(out.kstack) / "Config" / "Dma.xml").read_text(encoding="utf-8")
    # the module is there for the peripheral; made-up values such as "Instances" are not (K-Stack refuses them)
    assert "<ShortName>Dma</ShortName>" in dma and "Instances" not in dma and "Peripheral" not in dma
    note = next(n for n in out.notes if "complex driver" in n)
    assert "I2C" in note and "SENT receiver" in note and "SPI" not in note.split(":")[0]
    io_map = (Path(out.ideProjectPath) / "include" / "io_map.h").read_text(encoding="utf-8")
    assert "#define PERIPH_SPI_COUNT  2u" in io_map and "#define PERIPH_SENT_RECEIVER_COUNT  2u" in io_map
    data = json.loads((Path(out.aiData) / "kstack_inputs.json").read_text(encoding="utf-8"))
    assert [x["name"] for x in data["peripherals"]][:2] == ["SPI", "I2C"]


LDF = b'''LIN_description_file;
LIN_protocol_version = "2.1";
LIN_speed = 19.2 kbps;
Nodes {
  Master: BCM, 5 ms, 0.1 ms;
  Slaves: WiperMotor, RainSensor;
}
Signals {
  WiperSpeed: 2, 0, BCM, WiperMotor;
  RainLevel: 4, 0, RainSensor, BCM;
}
Frames {
  WiperCmd: 0x10, BCM, 2 {
    WiperSpeed, 0;
  }
  RainStatus: 0x11, RainSensor, 2 {
    RainLevel, 0;
  }
}
'''
CDD = b'''<?xml version="1.0"?><CANDELA dtdvers="8.0"><ECUDOC><ECU id="e1"><NAME><TUV xml:lang="en-US">BCM</TUV></NAME>
<DIAGCLASS id="c1"/><DIAGINST id="i1"/><DIAGINST id="i2"/><DID id="d1"/></ECU></ECUDOC></CANDELA>'''


def test_ldf_and_cdd_files(wired, tmp_path):
    projects, sel, ws = wired
    p = projects.create("Body")
    bcm = next(e.no for e in sel.catalog() if e.abbr == "BCM")
    sel.confirm(p.id, bcm)
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path)))
    ws.add_dbc(p.id, "Body.dbc", DBC)
    ws.add_dbc(p.id, "Wiper_LIN.ldf", LDF)
    out = ws.add_dbc(p.id, "BCM_Diag.cdd", CDD)
    by = {d.name: d for d in out.dbcFiles}
    assert [d.kind for d in out.dbcFiles] == ["dbc", "ldf", "cdd"]
    ldf = by["Wiper_LIN.ldf"]
    assert ldf.channel == "LIN0" and ldf.nodes == ["BCM", "WiperMotor", "RainSensor"] and ldf.node == "BCM"
    assert ldf.messages == 2 and ldf.signals == 2 and ldf.bitrate == "19.2 kbit/s"
    cdd = by["BCM_Diag.cdd"]
    assert cdd.channel == "" and cdd.services == 3 and cdd.node == "BCM"
    assert by["Body.dbc"].channel == "CAN0"
    root = Path(out.root)
    assert (root / "01_User_Data" / "ldf" / "Wiper_LIN.ldf").is_file()
    assert (root / "01_User_Data" / "cdd" / "BCM_Diag.cdd").is_file()
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    fmt = {f["Format"]: f for f in kpa["InputFiles"]}
    assert set(fmt) == {".dbc", ".ldf", ".cdd"} and fmt[".ldf"]["Channel"] == "LIN0" and fmt[".cdd"]["Kind"] == "Diag"
    assert kpa["NetworkChannels"] == {"Body": "CAN0", "Wiper_LIN": "LIN0"}
    assert {"Lin", "Dcm", "Dem"} <= {m["ShortName"] for m in kpa["ModuleRefs"]}
    assert "1 DBC file, 1 LDF file, 1 CDD file" in next(i.detail for i in out.items if i.key == "kstack")
    # a .kdd is taken as the diagnostic file even when it is not CANdela XML
    out = ws.add_dbc(p.id, "BCM.kdd", b"\x00KSTACK-DIAG")
    kdd = next(d for d in out.dbcFiles if d.name == "BCM.kdd")
    assert kdd.kind == "cdd" and kdd.channel == "" and (root / "02_KStack" / "Input" / "BCM.kdd").is_file()
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    assert {f["Format"] for f in kpa["InputFiles"] if f["Kind"] == "Diag"} == {".cdd", ".kdd"}
    with pytest.raises(WorkspaceError):
        ws.add_dbc(p.id, "bad.ldf", b"hello")
    with pytest.raises(WorkspaceError):
        ws.add_dbc(p.id, "bad.cdd", b"<xml/>")


def _abs_project(wired, tmp_path, name="Sync"):
    projects, sel, ws = wired
    p = projects.create(name)
    sel.confirm(p.id, _abs(sel))
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path)))
    return p, ws


def _later(path: Path, data: bytes) -> None:
    """Write a file and make sure its time is newer than its twin's."""
    import os, time

    path.write_bytes(data)
    t = time.time() + 5
    os.utime(path, (t, t))


def test_sync_picks_up_files_edited_added_and_deleted_on_disk(wired, tmp_path):
    p, ws = _abs_project(wired, tmp_path)
    out = ws.add_dbc(p.id, "Vehicle.dbc", DBC)
    root = Path(out.root)
    user, kin = root / "01_User_Data" / "dbc" / "Vehicle.dbc", root / "02_KStack" / "Input" / "Vehicle.dbc"

    # nothing changed: nothing to do
    _, res = ws.sync_inputs(p.id)
    assert not res.any

    # edited in 01_User_Data: copied to K-Stack Input, read again, back to pending
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    kpa["InputFiles"][0]["Status"] = "synced → CAN0"            # as K-Stack would mark it
    Path(out.kpaPath).write_text(json.dumps(kpa), encoding="utf-8")
    bigger = DBC + b'BO_ 768 Extra: 8 ABS\n SG_ X : 0|8@1+ (1,0) [0|255] "" Engine\n'
    _later(user, bigger)
    out, res = ws.sync_inputs(p.id)
    assert res.changed == ["Vehicle.dbc"] and kin.read_bytes() == bigger
    d = out.dbcFiles[0]
    assert d.messages == 3 and d.channel == "CAN0" and d.node == "ABS"
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    assert kpa["InputFiles"][0]["Status"] == "pending"
    assert "Hash" not in kpa["InputFiles"][0]                       # K-Stack sets it when it has synced

    # edited inside K-Stack Input: the newer copy wins the other way round
    _later(kin, DBC)
    out, res = ws.sync_inputs(p.id)
    assert res.changed == ["Vehicle.dbc"] and user.read_bytes() == DBC

    # dropped into the folders by hand: added on the next free channel
    (root / "02_KStack" / "Input" / "Chassis.kdbc").write_bytes(DBC)
    (root / "01_User_Data" / "ldf").mkdir(exist_ok=True)
    (root / "01_User_Data" / "ldf" / "Body.ldf").write_bytes(LDF)
    (root / "01_User_Data" / "other").mkdir(exist_ok=True)
    (root / "01_User_Data" / "other" / "Notes.arxml").write_bytes(b"<AUTOSAR/>")
    (root / "02_KStack" / "Input" / "Generated.arxml").write_bytes(b"<AUTOSAR/>")   # not an input file
    out, res = ws.sync_inputs(p.id)
    assert sorted(res.added) == ["Body.ldf", "Chassis.kdbc", "Notes.arxml"]
    by = {d.name: d for d in out.dbcFiles}
    assert by["Chassis.kdbc"].channel == "CAN1" and by["Body.ldf"].channel == "LIN0"
    assert (root / "01_User_Data" / "dbc" / "Chassis.kdbc").is_file()
    assert (root / "02_KStack" / "Input" / "Notes.arxml").is_file()
    assert "Generated.arxml" not in by

    # deleted from both places: dropped from the project
    (root / "01_User_Data" / "ldf" / "Body.ldf").unlink()
    (root / "02_KStack" / "Input" / "Body.ldf").unlink()
    out, res = ws.sync_inputs(p.id)
    assert res.removed == ["Body.ldf"] and "Body.ldf" not in {d.name for d in out.dbcFiles}
    assert out.lastSync.removed == ["Body.ldf"]

    # removed in the app: stays removed (the user copy is kept in _removed)
    out = ws.remove_dbc(p.id, "Chassis.kdbc")
    _, res = ws.sync_inputs(p.id)
    assert not res.any and (root / "01_User_Data" / "_removed" / "Chassis.kdbc").is_file()


def test_watcher_syncs_only_when_folders_change(wired, tmp_path, monkeypatch):
    from app.services import input_watcher
    import app.services.workspace_service as wsmod

    projects, sel, ws = wired
    monkeypatch.setattr(wsmod, "WorkspaceService", lambda *a, **k: ws)
    p, _ = _abs_project(wired, tmp_path, "Watch")
    ws.add_dbc(p.id, "Vehicle.dbc", DBC)
    ws.sync_inputs(p.id)
    assert input_watcher.check_all() == 0
    root = Path(ws.get(p.id).root)
    (root / "02_KStack" / "Input" / "Second.dbc").write_bytes(DBC)
    assert input_watcher.check_all() == 1
    assert "Second.dbc" in {d.name for d in ws.get(p.id).dbcFiles}
    assert input_watcher.check_all() == 0


def test_generate_code_runs_the_configured_kstack_command(wired, tmp_path, monkeypatch):
    import os
    import stat

    p, ws = _abs_project(wired, tmp_path, "Gen")
    monkeypatch.delenv("KSTACK_GENERATE_ARGS", raising=False)
    out = ws.generate_code(p.id)
    assert not out.lastGenerate.configured and not out.lastGenerate.ok
    assert "press Generate in K-Stack" in out.lastGenerate.message

    # a stand-in for K-Stack: writes two C files into the folder it is given
    fake = tmp_path / "fake kstack.sh"
    fake.write_text('#!/bin/sh\necho "loading $2"\nmkdir -p "$4"\necho x > "$4/Can_Cfg.c"\necho y > "$4/Port_Cfg.c"\n')
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    ws.set_tools(p.id, str(fake), "s32ds")
    monkeypatch.setenv("KSTACK_GENERATE_ARGS", "--project {kpa} --generate {gen}")
    out = ws.generate_code(p.id)
    g = out.lastGenerate
    assert g.configured and g.ok and g.returncode == 0 and g.generated == 2, g
    assert g.command[1:3] == ["--project", out.kpaPath]           # path with spaces kept whole
    assert (Path(out.genFolder) / "Can_Cfg.c").is_file() and out.genFiles == 2
    assert any("loading" in ln for ln in g.log)
    assert Path(g.logFile).is_file()

    # opening K-Stack syncs the inputs and generates first
    monkeypatch.setattr(ws, "_start", lambda argv, path, missing="": __import__(
        "app.models.workspace", fromlist=["OpenToolResult"]).OpenToolResult(ok=True, message="Started.", command=argv))
    (Path(out.root) / "02_KStack" / "Input" / "New.dbc").write_bytes(DBC)
    r = ws.open(p.id, "kstack")
    assert r.ok and "Input files updated (New.dbc)" in r.message and "generated the code" in r.message
    assert r.command == [str(fake), out.kpaPath]


def test_generate_code_through_kstack_ui_automation(wired, tmp_path, monkeypatch):
    """On Windows the app presses K-Stack's buttons: here the script is replaced."""
    from app.integration import kstack_ui
    from app.models.workspace import OpenToolResult

    p, ws = _abs_project(wired, tmp_path, "Auto UI")
    exe = tmp_path / "KstackConfigurator.exe"
    exe.write_bytes(b"MZ")
    ws.set_tools(p.id, str(exe), "s32ds")
    monkeypatch.delenv("KSTACK_GENERATE_ARGS", raising=False)
    monkeypatch.setattr(kstack_ui, "available", lambda: True)
    calls = []

    def fake_run(exe_, kpa, name, actions, tree_log, timeout=300, modules=0):
        assert actions == ["quit"] or modules == len(ws.get(p.id).modules) > 10
        calls.append((exe_, kpa, name, actions))
        gen = Path(ws.get(p.id).genFolder) / "Can"
        gen.mkdir(parents=True, exist_ok=True)
        (gen / "Can_Cfg.c").write_text("x")
        (gen / "Can_Cfg.h").write_text("y")
        step = {"sync": {"name": "Input files", "ok": True, "detail": "Sync / Update applied 1 changed database(s)."},
                "quit": {"name": "Close K-Stack", "ok": True, "detail": "Closed K-Stack."},
                "generate": {"name": "Generate code", "ok": True, "detail": "22 generated, 0 failed"}}[actions[0]]
        return {"ok": True, "generated": 22 if actions == ["generate"] else None, "failed": 0, "status": "22 generated, 0 failed",
                "steps": [{"name": "Open K-Stack", "ok": True, "detail": "Started K-Stack with the project."}, step]}

    monkeypatch.setattr(kstack_ui, "run", fake_run)
    out = ws.generate(p.id)
    assert out.automation == "ui" and out.generateConfigured
    out = ws.generate_code(p.id)
    g = out.lastGenerate
    # sync, close K-Stack, complete the configuration, open again and generate
    assert g.ok and g.method == "ui" and g.generated == 2
    assert [s["name"] for s in g.steps] == ["Open K-Stack", "Input files", "Close K-Stack", "Open K-Stack", "Generate code"]
    assert "22 modules" in g.message and out.genFiles == 2
    assert calls[0][2] == "Auto_UI" and [c[3] for c in calls] == [["sync"], ["quit"], ["generate"]]

    # "Open in K-Stack" does the same and does not start a second K-Stack
    started = []
    monkeypatch.setattr(ws, "_start", lambda *a, **k: started.append(a) or OpenToolResult(ok=True))
    r = ws.open(p.id, "kstack")
    assert r.ok and "generated the code" in r.message and started == [] and len(calls) == 6

    # a failure names the problem and where the window layout was saved
    def failing(exe_, kpa, name, actions, tree_log, timeout=300, modules=0):
        Path(tree_log).write_text("tree")
        return {"ok": False, "error": "Could not find 'Generate Code' in K-Stack's menus or tool bar.", "steps": []}

    # only some modules generated: reported as not done
    monkeypatch.setattr(kstack_ui, "run", lambda *a, **k: {
        "ok": False, "generated": 1, "failed": 0, "error": "",
        "steps": [{"name": "Generate code", "ok": False, "detail": "Only 1 of 22 modules"}]})
    g = ws.generate_code(p.id).lastGenerate
    assert not g.ok and "generated only 1 of" in g.message

    monkeypatch.setattr(kstack_ui, "run", failing)
    g = ws.generate_code(p.id).lastGenerate
    assert not g.ok and "Could not find 'Generate Code'" in g.message and "kstack_ui_tree.txt" in g.message


def test_kstack_ui_command_line():
    from app.integration import kstack_ui

    assert kstack_ui.SCRIPT.is_file()
    cmd = kstack_ui.command(r"C:\K\Kstack.exe", r"C:\P\A B\x.kpa", "x", ["sync", "generate"], 300, "t.txt", "r.json")
    assert cmd[0] == "powershell.exe" and "-File" in cmd and cmd[cmd.index("-Kpa") + 1] == r"C:\P\A B\x.kpa"
    assert cmd[cmd.index("-Actions") + 1] == "sync,generate"
    text = kstack_ui.SCRIPT.read_text(encoding="utf-8")
    # the Input Files window is never closed while K-Stack is still syncing,
    # and K-Stack's error boxes are read and reported
    sync = text[text.index("function Step-Sync"):text.index("function Test-Checked")]
    assert "-not (Get-Enabled $btn)) -and ($left -ne 0)" in sync and "Get-MessageBox" in sync
    assert "#32770" in text and "could not sync the input files" in text
    for needle in ("Sync\\s*/\\s*Update", "Select all", "Select-AllRows", "-Modules" if False else "Modules", "Generate Code", "Project Settings", "ConvertTo-Json"):
        assert needle in text


def test_ecu_node_is_never_the_project_name(wired, tmp_path):
    """A node that is not in the database makes K-Stack build an empty stack."""
    p, ws = _abs_project(wired, tmp_path, "abs")
    # a K-Stack database the app cannot read, plus a diagnostic file naming the ECU
    ws.add_dbc(p.id, "K_Hvac.kdbc", b"\x00KDBC")
    out = ws.add_dbc(p.id, "CCM_DIAG.kdd", CDD.replace(b">BCM<", b">CCM<"))
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    by = {Path(f["Path"]).name: f for f in kpa["InputFiles"]}
    assert by["K_Hvac.kdbc"]["Node"] == "CCM" and kpa["EcuNodeName"] == "CCM"

    # K-Stack syncs: it records its own fields and a status; the app keeps them
    kpa["InputFiles"][0].update({"Status": "synced → CAN0", "LastSynced": "2026-11-25T18:15:00", "ReceiveUndeclared": False})
    Path(out.kpaPath).write_text(json.dumps(kpa), encoding="utf-8")
    out = ws.generate(p.id)
    f = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))["InputFiles"][0]
    assert f["Status"] == "synced → CAN0" and f["LastSynced"] and f["Node"] == "CCM"

    # the engineer picks another node: that wins, and the file is pending again
    out = ws.update_dbc(p.id, "K_Hvac.kdbc", node="Gateway")
    f = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))["InputFiles"][0]
    assert f["Node"] == "Gateway" and f["Status"] == "pending"

    # without any hint the node is left for K-Stack to choose, never the project name
    p2, _ = _abs_project(wired, tmp_path, "plain")
    out = ws.add_dbc(p2.id, "X.kdbc", b"\x00KDBC")
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    assert kpa["InputFiles"][0]["Node"] == ""
    # ... and what K-Stack then chose is kept
    kpa["InputFiles"][0]["Node"] = "CCM"
    Path(out.kpaPath).write_text(json.dumps(kpa), encoding="utf-8")
    out = ws.generate(p2.id)
    assert json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))["InputFiles"][0]["Node"] == "CCM"


def test_can_and_os_configuration_k_stack_can_generate(wired, tmp_path):
    p, ws = _abs_project(wired, tmp_path, "Cfg")
    out = ws.get(p.id)
    cfg = Path(out.kstack) / "Config"
    can = ET.parse(cfg / "Can.xml").getroot()
    ctrl = can.find("Containers")[0].find("Subs")[0]
    ref = ctrl.find("Refs")[0]
    assert ref.findtext("Name") == "CanControllerDefaultBaudrate"
    assert ref.findtext("Target") == "./KSTACK/Ecuc/Can/CanConfigSet/CanController_CAN0/CanControllerBaudrateConfig_CAN0"
    assert ctrl.find("Subs")[0].findtext("ShortName") == "CanControllerBaudrateConfig_CAN0"
    os_ = ET.parse(cfg / "Os.xml").getroot()
    tasks = [c for c in os_.find("Containers") if c.findtext("DefinitionPath") == "/AUTOSAR/EcucDefs/Os/OsTask"]
    assert len(tasks) == 1 and tasks[0].findtext("ShortName").startswith("OsTask_")


def test_modules_k_stack_fills_are_left_empty_with_its_layer_names(wired, tmp_path):
    p, ws = _abs_project(wired, tmp_path, "Layers")
    out = ws.add_dbc(p.id, "Vehicle.dbc", DBC)
    cfg = Path(out.kstack) / "Config"
    for mod, layer in (("Com", "Communication"), ("PduR", "Communication"), ("CanIf", "Communication"),
                       ("Dcm", "Diagnostics"), ("EcuC", "System"), ("Os", "System"), ("Port", "MCAL")):
        root = ET.parse(cfg / f"{mod}.xml").getroot()
        assert root.findtext("Layer") == layer, mod
    for mod in ("Com", "PduR", "CanIf", "CanSM", "CanTp"):
        assert len(ET.parse(cfg / f"{mod}.xml").getroot().find("Containers")) == 0, mod
    # CAN0 has a database: its controller is left to K-Stack's Sync / Update;
    # CAN1 has none, so the wizard's settings are written for it
    names = [c.findtext("ShortName") for c in ET.parse(cfg / "Can.xml").getroot().find("Containers")[0].find("Subs")]
    assert names == ["CanController_CAN1"]


def test_sniff_nodes_from_json():
    from app.services.workspace_service import sniff_nodes

    assert sniff_nodes(b'{"Network": {"Nodes": [{"Name": "CCM"}, {"Name": "GW"}]}}') == ["CCM", "GW"]
    assert sniff_nodes(b"\x00binary") == []


def test_s32ds_project_is_importable_and_buildable(wired, tmp_path, monkeypatch):
    import shutil
    import subprocess as sp

    from app.models.workspace import OpenToolResult

    # a stand-in S32DS install with its bundled compiler and make
    root = tmp_path / "NXP" / "S32DS.3.5"
    exe = root / "eclipse" / "s32ds.exe"
    gcc = root / "S32DS" / "build_tools" / "gcc_v10.2" / "gcc-10.2-arm32-eabi" / "bin" / "arm-none-eabi-gcc.exe"
    make = root / "S32DS" / "build_tools" / "msys32" / "usr" / "bin" / "make.exe"
    for f in (exe, gcc, make):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"MZ")

    projects, sel, ws = wired
    p = projects.create("S32 abs")
    sel.confirm(p.id, _abs(sel))
    out = ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), platformId="s32ds",
                                                 platformExe=str(exe)))
    proj = Path(out.ideProjectPath)
    item = next(i for i in out.items if i.key == "workspace")
    assert "builds with the IDE's GCC" in item.detail
    ET.parse(proj / ".project")
    cproject = ET.parse(proj / ".cproject").getroot()
    builder = cproject.find(".//builder")
    assert builder.get("managedBuildOn") == "false" and builder.get("command").endswith("/make.exe")
    assert "ScannerConfigNature" in (proj / ".project").read_text()
    mk = (proj / "Makefile").read_text()
    assert "gcc-10.2-arm32-eabi/bin/" in mk and "-mcpu=cortex-m4" in mk and "-include project.mk" in mk

    # the Makefile really works: compile app + "K-Stack output" with a stand-in compiler
    if shutil.which("make") and shutil.which("gcc"):
        (proj / "src" / "bsw" / "Can").mkdir(parents=True)
        (proj / "src" / "bsw" / "Can" / "Can_Cfg.c").write_text('#include "Can_Cfg.h"\nint can_cfg = CAN_N;\n')
        (proj / "src" / "bsw" / "Can" / "Can_Cfg.h").write_text("#define CAN_N 2\n")
        fake = tmp_path / "bin"
        fake.mkdir()
        (fake / "arm-none-eabi-gcc").symlink_to(shutil.which("gcc"))
        r = sp.run(["make", f"GCC_BIN={fake}/", "MCU_FLAGS="], cwd=proj, capture_output=True, text=True)
        assert r.returncode == 0, r.stdout + r.stderr
        assert (proj / "build" / "obj" / "src_bsw_Can_Can_Cfg.o").is_file()
        assert (proj / "build" / "obj" / "src_app_main.o").is_file()
        assert "nothing was linked" in r.stdout

    # an engineer's Makefile and the IDE's .cproject are left alone on update
    (proj / "Makefile").write_text("# mine\nall:\n")
    (proj / ".cproject").write_text("<cproject/>")
    ws.generate(p.id)
    assert (proj / "Makefile").read_text().startswith("# mine") and (proj / ".cproject").read_text() == "<cproject/>"

    # Open: the project is imported into the workspace first, then the IDE starts
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        (Path(out.workspace) / ".metadata" / ".plugins" / "org.eclipse.core.resources" / ".projects" / proj.name).mkdir(parents=True)
        return sp.CompletedProcess(cmd, 0, "", "")

    import app.services.workspace_service as wsmod
    monkeypatch.setattr(wsmod.subprocess, "run", fake_run)
    monkeypatch.setenv("ECU_IDE_START_WAIT", "0.6")
    started = []

    class Stays:                                    # an IDE that keeps running
        def __init__(self, cmd, **kw):
            started.append(cmd)

        def poll(self):
            return None

    monkeypatch.setattr(wsmod.subprocess, "Popen", Stays)
    r = ws.open(p.id, "ide")
    assert "-import" in calls[0] and calls[0][-1] == str(proj) and "headlessbuild" in " ".join(calls[0])
    assert r.ok and r.command == [str(exe), "-data", out.workspace] and "was added to the workspace" in r.message
    r = ws.open(p.id, "ide")                       # second time: nothing to import
    assert len(calls) == 1 and "already in the workspace" in r.message

    # an IDE that closes at once: reported with its own log, then started plainly
    meta = Path(out.workspace) / ".metadata"
    (meta / ".log").write_text("!ENTRY org.eclipse.osgi 4 0\n!MESSAGE Workspace is locked by another process\n")
    started.clear()

    class Closes(Stays):
        def poll(self):
            return 13 if "-data" in started[-1] else None

    monkeypatch.setattr(wsmod.subprocess, "Popen", Closes)
    r = ws.open(p.id, "ide")
    assert not r.ok and "closed right after starting" in r.message
    assert "Workspace is locked by another process" in r.message and "started again without the workspace" in r.message
    assert started == [[str(exe), "-data", out.workspace], [str(exe)]]
    saved = (ws.data_dir / p.id / "ide_open.log").read_text()
    assert "exit code 13" in saved and "Workspace is locked" in saved


def test_diagnostic_file_is_bound_to_a_can_bus(wired, tmp_path):
    p, ws = _abs_project(wired, tmp_path, "Diag")
    ws.add_dbc(p.id, "Vehicle.dbc", DBC)
    out = ws.add_dbc(p.id, "Diag.cdd", CDD, "CAN1")
    cdd = next(d for d in out.dbcFiles if d.kind == "cdd")
    assert cdd.channel == "CAN1"
    diag = lambda o: next(f for f in json.loads(Path(o.kpaPath).read_text(encoding="utf-8"))["InputFiles"] if f["Kind"] == "Diag")
    assert diag(out)["Channel"] == "CAN1"
    # it may share the bus of a database, and can be unbound again
    out = ws.update_dbc(p.id, "Diag.cdd", channel="CAN0")
    assert diag(out)["Channel"] == "CAN0" and next(d for d in out.dbcFiles if d.kind == "dbc").channel == "CAN0"
    out = ws.update_dbc(p.id, "Diag.cdd", channel="none")
    assert diag(out)["Channel"] == ""
    # without a choice it stays unassigned
    out = ws.add_dbc(p.id, "Other.kdd", b"\x00K")
    assert next(d for d in out.dbcFiles if d.name == "Other.kdd").channel == ""


def test_remote_browser_gets_no_host_side_folder_dialog(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import workspace as ws_api
    from app.main import app

    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    svc = WorkspaceService(project_service=projects)
    monkeypatch.setattr(WorkspaceService, "_can_browse", staticmethod(lambda: True))
    app.dependency_overrides[ws_api.get_service] = lambda: svc
    try:
        c = TestClient(app)
        assert c.get("/api/workspace/options?refresh=true").json()["canBrowse"] is True
        assert c.get("/api/workspace/options", headers={"x-forwarded-for": "127.0.0.1"}).json()["canBrowse"] is True
        remote = {"x-forwarded-for": "192.168.1.50"}
        assert c.get("/api/workspace/options", headers=remote).json()["canBrowse"] is False
        r = c.post("/api/workspace/browse", json={"initial": "", "title": "x"}, headers=remote).json()
        assert r["supported"] is False and "computer that" in r["message"]
    finally:
        app.dependency_overrides.clear()


def test_adc_has_a_hardware_unit_for_k_stack(wired, tmp_path):
    p, ws = _abs_project(wired, tmp_path, "Adc")
    out = ws.get(p.id)
    root = ET.parse(Path(out.kstack) / "Config" / "Adc.xml").getroot()
    cfg = next(c for c in root.find("Containers") if c.findtext("ShortName") == "AdcConfigSet")
    units = list(cfg.find("Subs"))
    assert units and all(u.findtext("DefinitionPath") == "/AUTOSAR/EcucDefs/Adc/AdcConfigSet/AdcHwUnit" for u in units)
    u0 = units[0]
    kinds = [s.findtext("DefinitionPath").rsplit("/", 1)[-1] for s in u0.find("Subs")]
    assert kinds.count("AdcGroup") == 1 and kinds.count("AdcChannel") >= 1
    n = next(x.findtext("Value") for x in u0.find("Params") if x.findtext("Name") == "AdcChannels")
    assert int(n) == kinds.count("AdcChannel")
    assert any(s.findtext("ShortName") == "AdcChannel_ADC0_SE0" for s in u0.find("Subs"))


def test_s32ds_import_uses_the_console_launcher_and_its_ini(tmp_path):
    ecl = tmp_path / "eclipse"
    ecl.mkdir()
    exe = ecl / "s32ds.exe"
    exe.write_text("")
    plain = WorkspaceService.import_command(str(exe), "W", "P")
    assert plain[0] == str(exe) and "--launcher.ini" not in plain and plain[-4:] == ["-data", "W", "-import", "P"]
    (ecl / "eclipsec.exe").write_text("")
    (ecl / "s32ds.ini").write_text("")
    cmd = WorkspaceService.import_command(str(exe), "W", "P")
    assert cmd[0] == str(ecl / "eclipsec.exe")
    assert cmd[cmd.index("--launcher.ini") + 1] == str(ecl / "s32ds.ini")
    assert "org.eclipse.cdt.managedbuilder.core.headlessbuild" in cmd and "-consoleLog" in cmd


def test_accepted_pin_deviations_reach_the_pin_map_and_the_project_file(wired, tmp_path, monkeypatch):
    """A signal kept on a pin whose HSIS function does not suit it: the pin keeps
    its HSIS function, the Dashboard pin map and AI_ASSISTANT.md say so."""
    from fastapi.testclient import TestClient

    from app.api import ecu_select as ecu_api
    from app.core.config import settings
    from app.main import app
    from app.models.ecu_select import HardwareSetup, PinDeviation, PinSetup
    from app.services import project_file

    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    projects, sel, ws = wired
    p = projects.create("Dev")
    abs_no = _abs(sel)
    dev = PinDeviation(signal="Oil pressure", signalKind="ai", channelKind="di", pins=["X1.5"],
                       mcu="26 HSA_SW_Input (PTE8)", level="mismatch", note="Needs an ADC.")
    hw = HardwareSetup(pins=[PinSetup(connector="X1", pin="5", kind="di", boardSignal="HSA_SW Input",
                                      label="Oil pressure", option="Active high")], deviations=[dev])
    app.dependency_overrides[ecu_api.get_service] = lambda: sel
    try:
        r = TestClient(app).post(f"/api/projects/{p.id}/ecu-select", json={"ecuNo": abs_no, "hardware": hw.model_dump()})
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 200, r.text
    saved = sel.get(p.id).hardware
    assert saved.deviations[0].signal == "Oil pressure"
    rows = [x for x in plan_port("abs", saved) if x.deviation]
    assert rows and all(x.kind == "di" for x in rows)                      # the pin keeps its HSIS function
    assert rows[0].deviation.startswith("Oil pressure (ai) on a di pin, accepted.")
    text = project_file.read(p.id)[1]
    assert "## Accepted pin deviations from the HSIS" in text and "- X1.5: Oil pressure (ai) on a di pin" in text
    # saving again without deviations removes the section, and nothing else
    project_file.set_section(p.id, project_file.DEVIATIONS, [])
    again = project_file.read(p.id)[1]
    assert "Accepted pin deviations" not in again and "## Instructions for the assistant" in again


def test_an_aurix_board_gets_an_aurix_development_studio_project_without_the_studio(tmp_path, monkeypatch):
    """The studio is not installed here: the project is written all the same, with workspace paths only."""
    from types import SimpleNamespace
    import xml.etree.ElementTree as ET

    from app.generate.ide_workspace import create_ide_project

    sel = SimpleNamespace(ecuName="VCU", variantName="Board", mcu="Infineon AURIX TC4D7XP", variantId="high", hardware=None, requirement=None)
    (tmp_path / "P" / "src" / "bsw" / "CanIf").mkdir(parents=True)
    import app.generate.ide_workspace as iw
    monkeypatch.setattr(iw, "io_map_header", lambda *a, **k: "/* io */\n")
    out = create_ide_project(tmp_path, "P", "aurix", "AURIX Development Studio", sel, [], "")
    proj = tmp_path / "P"
    assert {".project", ".cproject"} <= set(out["created"])
    p = (proj / ".project").read_text()
    assert "com.infineon.aurix.buildsystem.aurixnature" in p and "<name>P</name>" in p
    c = (proj / ".cproject").read_text()
    ET.fromstring(c.split("?>", 2)[2])                                      # well-formed
    assert 'value="tc4dx"' in c and "@" not in c.replace("&quot;", "") and "TriCore Debug (TASKING)" in c
    assert "${workspace_loc:/${ProjName}/src/bsw/CanIf}" in c and str(tmp_path) not in c and ":\\" not in c
    assert "AURIX Development Studio project" in (proj / "README.txt").read_text() and (proj / "Libraries" / "README.txt").is_file()
    # the studio owns .cproject afterwards: it is not overwritten
    (proj / ".cproject").write_text(c.replace("tc4dx", "tc4d7"))
    create_ide_project(tmp_path, "P", "aurix", "AURIX Development Studio", sel, [], "")
    assert "tc4d7" in (proj / ".cproject").read_text()


def test_an_aurix_project_is_copied_from_the_studios_own_project(tmp_path, monkeypatch):
    """With a project made by AURIX Development Studio on the computer, new projects are that project,
    renamed: its Libraries, linker script and launch come along, its build output does not."""
    from types import SimpleNamespace

    import app.generate.ide_workspace as iw

    t = tmp_path / "tpl"
    for d in ("Libraries/iLLD", "scr/01-App", "gen/Can", "TriCore Debug (GCC)", ".settings"):
        (t / d).mkdir(parents=True)
    (t / ".project").write_text("<projectDescription><name>K_OpenECU</name><nature>com.infineon.aurix.buildsystem.aurixnature</nature></projectDescription>")
    (t / ".cproject").write_text('<c><storageModule moduleId="org.eclipse.cdt.core.settings" name="TriCore Debug (GCC)"/>'
                                 '<builder buildPath="${workspace_loc:/K_OpenECU}/TriCore Debug (GCC)"/></c>')
    (t / "K_OpenECU TriCore Debug (GCC).launch").write_text("<launch project='K_OpenECU'/>")
    (t / "Lcf_Gcc_Tricore_Tc.lsl").write_text("lsl")
    (t / "Libraries" / "iLLD" / "Ifx.c").write_text("/* K_OpenECU is mentioned here and must stay */")
    (t / "gen" / "Can" / "Can_Cfg.c").write_text("old")
    (t / "scr" / "01-App" / "App.c").write_text("app")
    (t / "TriCore Debug (GCC)" / "a.o").write_text("obj")
    (t / ".settings" / "com.infineon.aurix.buildsystem.prefs").write_text("DEVICE-ID=TC4DA\n")
    monkeypatch.setenv("AURIX_TEMPLATE_DIR", str(t))
    monkeypatch.setattr(iw, "io_map_header", lambda *a, **k: "/* io */\n")
    sel = SimpleNamespace(ecuName="VCU", variantName="Board", mcu="Infineon AURIX TC4D7XP", variantId="high")
    root = tmp_path / "ws"
    assert iw.gen_folder(root, "VCU_Project", "aurix", sel.mcu) == root / "VCU_Project" / "gen"
    # what an earlier version wrote is replaced
    (root / "VCU_Project").mkdir(parents=True)
    (root / "VCU_Project" / ".project").write_text("<comment>ECU project - K-Stack output is built from src/bsw</comment>")
    out = iw.create_ide_project(root, "VCU_Project", "aurix", "AURIX Development Studio", sel, [], "")
    proj = root / "VCU_Project"
    assert "<name>VCU_Project</name>" in (proj / ".project").read_text()
    assert "${workspace_loc:/VCU_Project}/TriCore Debug (GCC)" in (proj / ".cproject").read_text()
    assert "project='VCU_Project'" in (proj / "VCU_Project TriCore Debug (GCC).launch").read_text()
    assert (proj / "Lcf_Gcc_Tricore_Tc.lsl").is_file() and (proj / ".settings" / "com.infineon.aurix.buildsystem.prefs").is_file()
    assert "K_OpenECU" in (proj / "Libraries" / "iLLD" / "Ifx.c").read_text()          # Infineon's files are copied untouched
    assert not (proj / "TriCore Debug (GCC)").exists() and not (proj / "src").exists() and not (proj / "CMakeLists.txt").exists()
    assert (proj / "scr" / "01-App" / "io_map.h").is_file() and out["managed"] and "Infineon" in out["steps"]
    # the engineer's and K-Stack's files are never overwritten on a later run
    (proj / "gen" / "Can" / "Can_Cfg.c").write_text("generated")
    (proj / ".cproject").write_text((proj / ".cproject").read_text() + "<!-- edited -->")
    iw.create_ide_project(root, "VCU_Project", "aurix", "AURIX Development Studio", sel, [], "")
    assert (proj / "gen" / "Can" / "Can_Cfg.c").read_text() == "generated" and "edited" in (proj / ".cproject").read_text()
    # without such a project the application's own AURIX files are written, and K-Stack generates into src/bsw
    monkeypatch.delenv("AURIX_TEMPLATE_DIR")
    assert iw.gen_folder(root, "X", "aurix", sel.mcu) == root / "X" / "src" / "bsw"


def test_a_network_file_is_served_for_the_kstack_agent_with_unique_message_names(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from fastapi.testclient import TestClient

    from app.api import workspace as api
    from app.main import app

    a, b = tmp_path / "A.dbc", tmp_path / "B.dbc"
    a.write_text("BO_ 2000 Diag_Req: 8 VCU\n")
    b.write_text("BO_ 2000 Diag_Req: 8 TESTER\nBO_ 5 Only: 8 VCU\n")
    files = [SimpleNamespace(name="A.dbc", kind="dbc", channel="CAN0", path=str(a)), SimpleNamespace(name="B.dbc", kind="dbc", channel="CAN1", path=str(b))]
    fake = SimpleNamespace(get=lambda pid: SimpleNamespace(dbcFiles=files))
    app.dependency_overrides[api.get_service] = lambda: fake
    monkeypatch.setenv("ECU_AUTH", "0")
    try:
        c = TestClient(app)
        assert c.get("/api/projects/p/workspace/dbc/A.dbc/content").text == "BO_ 2000 Diag_Req: 8 VCU\n"
        assert c.get("/api/projects/p/workspace/dbc/B.dbc/content").text == "BO_ 2000 Diag_Req_CAN1: 8 TESTER\nBO_ 5 Only: 8 VCU\n"
        assert c.get("/api/projects/p/workspace/dbc/none.dbc/content").status_code == 404
    finally:
        app.dependency_overrides.pop(api.get_service, None)


def test_hosted_server_keeps_the_pc_folder_and_serves_the_files(wired, tmp_path, monkeypatch):
    """On the AWS site the folder the engineer names is on their PC: the server works in its own
    storage and hands the files to the browser."""
    monkeypatch.setenv("ECU_HOSTED", "1")
    projects, sel, ws = wired
    assert ws.options(refresh=True).hosted and not ws.options().canBrowse
    assert not ws.check("ECU Projects", "VCU").ok
    chk = ws.check("D:\\00_AI_Studio\\Project\\VCU", "Pro VCU")
    assert chk.ok and chk.projectDir == "D:\\00_AI_Studio\\Project\\VCU\\" + folder_name("Pro VCU")
    p = projects.create("Pro VCU")
    no = _abs(sel)
    ecu = next(e for e in sel.catalog() if e.no == no)
    sel.confirm(p.id, no, ecu.requirement, sel.match(no, ecu.requirement).recommendedVariantId, HardwareSetup())
    made = ws.create(p.id, CreateWorkspaceRequest(location="D:\\00_AI_Studio\\Project\\VCU"))
    assert made.hosted and made.clientRoot == chk.projectDir
    assert Path(made.root).is_dir() and str(tmp_path) in made.root      # nothing outside the server's storage
    listing = ws.files(p.id)
    assert listing["clientRoot"] == chk.projectDir and listing["files"]
    first = listing["files"][0]["path"]
    assert ws.file_path(p.id, first).is_file()
    with pytest.raises(WorkspaceError):
        ws.file_path(p.id, "../../workspace.json")
    kpa = json.loads(ws.file_bytes(p.id, Path(made.kpaPath).relative_to(made.root).as_posix()))
    assert kpa["WorkspacePath"] == chk.projectDir + "\\02_KStack"            # the PC's folder, not the server's
    assert str(tmp_path) not in json.dumps(kpa)
    picked = ws.check("browser:VCU", "Pro VCU")
    assert picked.ok and picked.projectDir == "VCU\\" + folder_name("Pro VCU")
    monkeypatch.delenv("ECU_HOSTED")
    ws.options(refresh=True)


def test_target_device_becomes_the_projects_mcu_everywhere(wired, tmp_path):
    projects, sel, ws = wired
    p = projects.create("Target")
    sel.confirm(p.id, _abs(sel), None, None, HardwareSetup())
    board = sel.get(p.id).mcu
    out = ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), targetDevice="Infineon AURIX TC397XP"))
    now = sel.get(p.id)
    assert now.mcu == "Infineon AURIX TC397XP" and now.mcuOverride
    assert projects.get(p.id).setup.microcontroller == "Infineon AURIX TC397XP"
    kpa = json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))
    assert kpa["DevicePartNumber"] == "TC397XP"
    out = ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), targetDevice="Infineon AURIX TC397XP", devicePackage="BGA292"))
    assert json.loads(Path(out.kpaPath).read_text(encoding="utf-8"))["DevicePackage"] == "BGA292" and out.device["package"] == "BGA292"
    # saving the hardware again keeps it; the board's own device (or none) undoes it
    sel.confirm(p.id, _abs(sel), None, now.variantId, HardwareSetup())
    assert sel.get(p.id).mcu == "Infineon AURIX TC397XP"
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), targetDevice=board))
    assert sel.get(p.id).mcu == board and not sel.get(p.id).mcuOverride


def _hosted_project(wired, location, name="Proj VCU"):
    projects, sel, ws = wired
    p = projects.create(name)
    no = _abs(sel)
    ecu = next(e for e in sel.catalog() if e.no == no)
    sel.confirm(p.id, no, ecu.requirement, sel.match(no, ecu.requirement).recommendedVariantId, HardwareSetup())
    return p, ws.create(p.id, CreateWorkspaceRequest(location=location))


def test_kstack_on_the_pc_works_in_the_projects_own_folder(wired, monkeypatch):
    """Hosted site: K-Stack on the engineer's PC gets the project's own 02_KStack as its place, by
    full path, and a later save to the PC leaves that folder to K-Stack."""
    monkeypatch.setenv("ECU_HOSTED", "1")
    _, _, ws = wired
    p, made = _hosted_project(wired, "D:\\00_AI_Studio\\Project\\VCU")
    root = "D:\\00_AI_Studio\\Project\\VCU\\" + folder_name("Proj VCU")
    place = ws.kstack_place(p.id)
    assert place["possible"] and place["clientRoot"] == root
    assert place["workspace"] == root + "\\02_KStack"
    assert place["kpa"] == root + "\\02_KStack\\" + Path(made.kpaPath).name
    assert place["input"] == root + "\\02_KStack\\Input" and place["config"] == root + "\\02_KStack\\Config"
    assert place["gen"].startswith(root + "\\03_Workspace\\")                 # the IDE project builds the code from there
    assert place["rel"]["kpa"] == "02_KStack/" + Path(made.kpaPath).name     # for the browser, inside the project folder
    assert (Path(made.root) / place["rel"]["kpa"]).is_file()

    # until K-Stack works there, everything is saved; afterwards 02_KStack is K-Stack's
    listing = ws.files(p.id)
    assert listing["skip"] == [] and any(f["path"].startswith("02_KStack/") for f in listing["files"])
    assert ws.set_kstack_on_pc(p.id, True).kstackOnPc
    assert ws.files(p.id)["skip"] == ["02_KStack/"]
    assert not ws.set_kstack_on_pc(p.id, False).kstackOnPc and ws.files(p.id)["skip"] == []


def test_kstack_place_needs_the_full_path_of_a_folder_chosen_with_browse(wired, monkeypatch):
    monkeypatch.setenv("ECU_HOSTED", "1")
    _, _, ws = wired
    p, made = _hosted_project(wired, "browser:VCU")
    assert made.clientRoot == "VCU\\" + folder_name("Proj VCU")
    ask = ws.kstack_place(p.id)
    assert not ask["possible"] and ask["reason"] == "path" and ask["folder"] == "VCU"
    with pytest.raises(WorkspaceError):                      # not a full path
        ws.kstack_place(p.id, "Project\\VCU")
    with pytest.raises(WorkspaceError):                      # a full path, but to another folder than the one chosen
        ws.kstack_place(p.id, "D:\\00_AI_Studio\\Other")
    place = ws.kstack_place(p.id, "D:\\00_AI_Studio\\Project\\VCU\\")
    root = "D:\\00_AI_Studio\\Project\\VCU\\" + folder_name("Proj VCU")
    assert place["possible"] and place["clientRoot"] == root and place["workspace"] == root + "\\02_KStack"
    # the project folder's own path is taken as it is
    assert ws.kstack_place(p.id, root)["clientRoot"] == root
    # nothing is kept before K-Stack has found the project there: a wrong path can be corrected
    assert ws.get(p.id).clientRoot == made.clientRoot and not ws.kstack_place(p.id)["possible"]
    assert ws.kstack_place(p.id, "E:\\Typo\\VCU")["clientRoot"] == "E:\\Typo\\VCU\\" + folder_name("Proj VCU")
    after = ws.set_kstack_on_pc(p.id, True, "D:\\00_AI_Studio\\Project\\VCU")
    assert after.kstackOnPc and after.clientRoot == root                      # kept now: asked once
    assert ws.kstack_place(p.id)["possible"]
    # the saved K-Stack set-up names the real folder too
    kpa = json.loads(ws.file_bytes(p.id, place["rel"]["kpa"]))
    assert kpa["WorkspacePath"] == root + "\\02_KStack"
    # and if the folder was moved, the new path replaces it
    assert ws.kstack_place(p.id, "F:\\Moved\\VCU")["clientRoot"] == "F:\\Moved\\VCU\\" + folder_name("Proj VCU")
    assert ws.set_kstack_on_pc(p.id, False, "F:\\Moved\\VCU").clientRoot == root      # only a place K-Stack works in is kept


def test_kstack_place_is_for_the_hosted_site(wired, tmp_path):
    projects, sel, ws = wired
    p = projects.create("Local")
    sel.confirm(p.id, _abs(sel), None, None, HardwareSetup())
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store")))
    out = ws.kstack_place(p.id)
    assert not out["possible"] and out["reason"] == "local"
    assert ws.files(p.id)["skip"] == []
