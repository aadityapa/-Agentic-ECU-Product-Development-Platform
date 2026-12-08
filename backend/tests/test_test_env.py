"""Test Environment & HIL tab: tool detection, ECUs on the bench, CANoe and VEH-SIM project files,
edited files kept on update, channels and ports, HIL mapping and the API."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.generate import bench_db, test_env
from app.services import hil_map, test_env_state, test_tools

NO_BASES = {"pf": [], "drive": [], "home": []}

DBC = '''VERSION ""

NS_ :

BS_:

BU_: ABS ESC CLU

BO_ 291 ESC_Status: 8 ESC
 SG_ ESC_Active : 0|1@1+ (1,0) [0|1] "" ABS,CLU
 SG_ ESC_Mode : 1|3@1+ (1,0) [0|7] "" ABS
 SG_ ESC_YawRate : 8|16@1- (0.01,0) [-327.68|327.67] "deg/s" ABS

BO_ 292 CLU_Info: 4 CLU
 SG_ CLU_Odo : 0|24@1+ (0.1,0) [0|1677721.5] "km" ABS

BO_ 512 ABS_Status: 8 ABS
 SG_ ABS_WheelSpeedFL : 0|16@1+ (0.01,0) [0|655.35] "km/h" ESC,CLU
 SG_ ABS_Fault : 16|2@1+ (1,0) [0|3] "" CLU

BA_DEF_ BO_ "GenMsgCycleTime" INT 0 65535;
BA_DEF_ SG_ "GenSigStartValue" INT 0 65535;
BA_DEF_ "Baudrate" INT 0 1000000;
BA_ "Baudrate" 500000;
BA_ "GenMsgCycleTime" BO_ 291 20;
BA_ "GenMsgCycleTime" BO_ 512 10;
BA_ "GenSigStartValue" SG_ 291 ESC_Mode 2;
VAL_ 291 ESC_Mode 0 "Off" 1 "Comfort" 2 "Normal" 3 "Sport" ;
VAL_ 512 ABS_Fault 0 "None" 1 "Warn" 2 "Fault" ;
'''

LDF = '''LIN_description_file;
LIN_protocol_version = "2.1";
LIN_language_version = "2.1";
LIN_speed = 19.2 kbps;
Nodes {
  Master: ABS, 5 ms, 0.1 ms ;
  Slaves: SNS ;
}
Signals {
  SNS_Level: 8, 0, SNS, ABS ;
}
Frames {
  SNS_Frame: 0x10, SNS, 2 {
    SNS_Level, 0 ;
  }
}
Schedule_tables {
  Main {
    SNS_Frame delay 20 ms ;
  }
}
'''


def _exe(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"MZ")
    return path


# ------------------------------------------------------------------ step 1: detection
def test_canoe_and_vehsim_detection_with_fake_paths(tmp_path, monkeypatch):
    monkeypatch.delenv("ECU_HOSTED", raising=False)
    canoe = tmp_path / "Vector CANoe 17"
    _exe(canoe / "Exec64" / "CANoe64.exe")
    data = tmp_path / "data"
    vreg = [{"name": "CANoe CANoe17", "version": "17.3.91", "location": str(canoe), "icon": ""}]
    res = test_tools.scan(data, registry=[], vector=vreg, bases=NO_BASES)
    tools = {t["id"]: t for t in res["tools"]}
    c = tools["canoe"]
    assert c["found"] and c["version"] == "17.3.91" and c["status"] == "ok" and c["source"] == "Vector registry"
    assert c["interfaces"] and c["license"]["state"] == "unknown"
    assert tools["vehsim"]["status"] == "missing"
    assert test_tools.blockers(res, "canoe") == []
    assert any("not installed" in b for b in test_tools.blockers(res, "vehsim"))
    # out of range: an older CANoe is found but locks the steps
    old = test_tools.scan(data, registry=[], vector=[{**vreg[0], "version": "12.0"}], bases=NO_BASES)
    assert next(t for t in old["tools"] if t["id"] == "canoe")["status"] == "old"
    assert any("older than the supported range" in b for b in test_tools.blockers(old, "canoe"))
    # VEH-SIM from an install folder
    vs = tmp_path / "Karnex" / "Karnex VBS 1.2"
    _exe(vs / "KarnexVbs.exe")
    res = test_tools.scan(data, registry=[], vector=[], bases={"pf": [str(tmp_path)], "drive": [], "home": []})
    v = next(t for t in res["tools"] if t["id"] == "vehsim")
    assert v["found"] and v["version"] == "1.2" and v["status"] == "ok"
    assert "TODO(KARNEX)" in test_tools.support()["_todo"]
    # Set path, then the saved scan is what the page reads
    monkeypatch.setattr(test_tools, "scan", lambda d, **kw: {"tools": [], "set": True})
    assert test_tools.set_path(data, "canoe", str(canoe))["set"]
    assert json.loads((data / "_tools" / "test_tool_paths.json").read_text())["canoe"] == str(canoe)
    with pytest.raises(test_tools.PathError):
        test_tools.set_path(data, "canoe", str(tmp_path / "nowhere"))


def test_hosted_site_reports_unknown(tmp_path, monkeypatch):
    monkeypatch.setenv("ECU_HOSTED", "1")
    res = test_tools.scan(tmp_path, registry=[], vector=[], bases=NO_BASES)
    assert res["hosted"] and {t["status"] for t in res["tools"]} == {"unknown"}
    assert any("hosted site" in b for b in test_tools.blockers(res, "canoe"))


# ------------------------------------------------------------------ databases
def test_dbc_and_ldf_for_the_bench():
    d = bench_db.dbc(DBC)
    assert d["bitrate"] == 500000 and d["bus"] == "CAN" and d["nodes"] == ["ABS", "ESC", "CLU"]
    esc = next(m for m in d["messages"] if m["name"] == "ESC_Status")
    assert esc["cycleMs"] == 20 and esc["sender"] == "ESC" and esc["id"] == 291
    mode = next(s for s in esc["signals"] if s["name"] == "ESC_Mode")
    assert mode["startRaw"] == 2 and mode["values"][2] == "Normal" and bench_db.control_of(mode) == "dropdown"
    active = next(s for s in esc["signals"] if s["name"] == "ESC_Active")
    assert bench_db.control_of(active) == "switch"
    yaw = next(s for s in esc["signals"] if s["name"] == "ESC_YawRate")
    assert bench_db.control_of(yaw) == "slider" and bench_db.phys_range(yaw) == (-327.68, 327.67)
    assert next(m for m in d["messages"] if m["name"] == "CLU_Info")["cycleMs"] is None
    lin = bench_db.ldf(LDF)
    assert lin["bitrate"] == 19200 and lin["master"] == "ABS" and lin["nodes"] == ["ABS", "SNS"]
    f = lin["messages"][0]
    assert f["sender"] == "SNS" and f["cycleMs"] == 20 and f["signals"][0]["startRaw"] == 0


# ------------------------------------------------------------------ the project end to end
@pytest.fixture()
def project(tmp_path, monkeypatch):
    from app.models.ecu_select import CanChannel, HardwareSetup, PinSetup, RequirementSignal
    from app.models.workspace import CreateWorkspaceRequest
    from app.services import ide_knowledge
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.delenv("ECU_HOSTED", raising=False)
    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    sel, ws = EcuSelectService(project_service=projects), WorkspaceService(project_service=projects)
    p = projects.create("Truck ABS")
    no = next(e.no for e in sel.catalog() if "ABS ECU" in e.name)
    hw = HardwareSetup(
        canChannels=[CanChannel(name="Vehicle", bitrate="500 kbit/s")],
        signals=[RequirementSignal(id="1", name="HW_KL30_Volt", kind="ai", spec={"min": "0", "max": "16", "unit": "V"}),
                 RequirementSignal(id="2", name="HW_APS1_Volt", kind="ai", spec={"min": "0", "max": "5", "unit": "V"}),
                 RequirementSignal(id="3", name="HW_BrakeSw", kind="di"),
                 RequirementSignal(id="4", name="HW_Valve_FL", kind="hsOut", details="2 A"),
                 RequirementSignal(id="5", name="HW_Pump", kind="hsOut", details="25 A"),
                 RequirementSignal(id="6", name="HW_WSS_FL", kind="wss")],
        pins=[PinSetup(connector="X1", pin="1", kind="ai", label="HW_KL30_Volt"),
              PinSetup(connector="X1", pin="2", kind="ai", label="HW_APS1_Volt"),
              PinSetup(connector="X1", pin="5", kind="hsOut", label="HW_Valve_FL")])
    sel.confirm(p.id, no, None, None, hw)
    ws.create(p.id, CreateWorkspaceRequest(location=str(tmp_path / "store"), platformId="s32ds"))
    ws.add_dbc(p.id, "Vehicle_CAN.dbc", DBC.encode("latin-1"), "CAN0")
    return p, ws


class FakeVbs:
    """A VBS client answering from a dict: tool -> result (or a VbsError)."""

    def __init__(self, answers: dict | None = None):
        self.answers, self.calls, self.via = dict(answers or {}), [], "http"

    def envelope(self, tool, arguments=None, timeout=None):
        self.calls.append((tool, arguments or {}))
        a = self.answers.get(tool, {})
        if callable(a):
            a = a(arguments or {})
        if isinstance(a, Exception):
            return a.envelope()
        return {"ok": True, "tool": tool, "result": a}

    def call(self, tool, arguments=None, timeout=None):
        env = self.envelope(tool, arguments, timeout)
        if env["ok"]:
            return env["result"]
        from app.services.vbs_client import VbsError
        e = env["error"]
        raise VbsError(e["code"], e["message"], e.get("hint", ""), tool=tool)


def _service(ws, tmp_path, tool="canoe", client=None, monkeypatch=None):
    from app.services.test_env_service import TestEnvService

    svc = TestEnvService(ws, client=client,
                         tests_provider=lambda pid, tool: {"python/test_ts_abs_001.py": b"def test_x():\n    pass\n"})
    inst = {"at": "", "hosted": False, "tools": [
        {"id": "canoe", "label": "Vector CANoe", "found": True, "status": "ok", "version": "17.3", "rangeText": "15.0 - 18.99",
         "path": "C:/CANoe64.exe", "license": {"state": "unknown"},
         "interfaces": test_tools.tool_spec("canoe")["interfaces"]},
        {"id": "vehsim", "label": "VEH-SIM", "found": True, "status": "ok", "version": "1.2", "rangeText": "1.0 - 1.99",
         "path": "C:/VehSim.exe", "license": {"state": "unknown"}, "interfaces": test_tools.tool_spec("vehsim")["interfaces"]}]}
    monkeypatch.setattr(test_tools, "installations", lambda d: inst)
    return svc, inst


def test_ecus_default_to_simulate_and_the_dut_is_real(project, tmp_path, monkeypatch):
    p, ws = project
    svc, _ = _service(ws, tmp_path, monkeypatch=monkeypatch)
    svc.set_settings(p.id, {"tool": "canoe"})
    v = svc.view(p.id)
    ecus = {e["name"]: e for e in v["ecus"]}
    assert ecus["ABS"]["dut"] and ecus["ABS"]["role"] == "real" and ecus["ABS"]["sends"] == 1
    assert ecus["ESC"]["role"] == "simulate" and ecus["CLU"]["role"] == "simulate" and ecus["ESC"]["channel"] == "CAN0"
    assert v["counts"] == {"ecus": 3, "simulated": 2, "real": 1}
    v = svc.set_settings(p.id, {"roles": {"CAN0|CLU": "real", "CAN0|ABS": "simulate"}})
    ecus = {e["name"]: e for e in v["ecus"]}
    assert ecus["CLU"]["role"] == "real" and ecus["ABS"]["role"] == "real"      # the ECU under test stays real
    from app.services.test_env_service import TestEnvError
    with pytest.raises(TestEnvError):
        svc.set_settings(p.id, {"roles": {"CAN0|ESC": "maybe"}})


def test_steps_locked_while_the_tool_is_missing(project, tmp_path, monkeypatch):
    p, ws = project
    svc, inst = _service(ws, tmp_path, monkeypatch=monkeypatch)
    inst["tools"][0].update(found=False, status="missing")
    svc.set_settings(p.id, {"tool": "canoe"})
    v = svc.view(p.id)
    assert v["locked"] and "not installed" in v["lockReasons"][0]
    from app.services.test_env_service import TestEnvError
    with pytest.raises(TestEnvError):
        svc.create(p.id)


def test_canoe_files_and_edited_files_kept_on_update(project, tmp_path, monkeypatch):
    p, ws = project
    svc, _ = _service(ws, tmp_path, monkeypatch=monkeypatch)
    svc.set_settings(p.id, {"tool": "canoe"})
    pre = svc.create(p.id, preview=True)
    assert pre["summary"].get("new") and not Path(pre["folder"]).exists()
    out = svc.create(p.id)
    root = Path(out["folder"])
    assert root.parts[-2:] == ("05_TestEnv", "CANoe")
    capl = (root / "Nodes" / "ESC.can").read_text()
    assert "message ESC_Status m_ESC_Status;" in capl and "setTimer(t_ESC_Status, 20);" in capl
    assert "m_ESC_Status.ESC_Mode = 2;" in capl and "@Bench_ESC::StopSending == 1" in capl
    assert "on sysvar_update Bench_ESC::ESC_YawRate" in capl
    clu = (root / "Nodes" / "CLU.can").read_text()
    assert "no cycle time in the database" in clu and "msTimer" not in clu
    assert not (root / "Nodes" / "ABS.can").exists()                   # the ECU under test is real
    panel = (root / "Panels" / "ESC_Panel.xvp").read_text()
    assert "TrackBarControl" in panel and "ComboBoxControl" in panel and "SwitchControl" in panel
    assert "SystemVariable;Bench_ESC::StopSending" in panel and ">Sport<" in panel
    assert "Signal;CAN0::ABS_Status::ABS_WheelSpeedFL" in (root / "Panels" / "Bench_Dashboard.xvp").read_text()
    assert 'name="Bench_ESC"' in (root / "SysVars" / "Bench.vsysvar").read_text()
    cfg = (root / "build_cfg.py").read_text()
    assert "win32com.client" in cfg and "CANoe.Application" in cfg and "SimulationSetup.Buses" in cfg
    compile(cfg, "build_cfg.py", "exec")
    bench = json.loads((root / "bench.json").read_text())
    assert bench["channels"][0]["databases"] == ["Databases/Vehicle_CAN.dbc"] and bench["channels"][0]["port"] == "CAN 1"
    assert {n["name"] for n in bench["channels"][0]["nodes"]} == {"ESC", "CLU"}
    assert (root / "Databases" / "Vehicle_CAN.dbc").is_file() and (root / "Tests" / "python" / "test_ts_abs_001.py").is_file()
    assert json.loads((root / "Analysis" / "plot_signals.json").read_text())["windows"][0]["signals"]
    assert (root / "User").is_dir()
    # the engineer edits a node and adds a file of theirs; the update keeps both
    (root / "Nodes" / "ESC.can").write_text("// mine\n")
    (root / "User" / "my.can").write_text("// mine too\n")
    svc.set_settings(p.id, {"roles": {"CAN0|CLU": "real"}})
    pre = svc.create(p.id, preview=True)
    status = {f["path"]: f["status"] for f in pre["files"]}
    assert status["Nodes/ESC.can"] == "kept" and status["Nodes/CLU.can"] == "stale" and status["bench.json"] == "changed"
    svc.create(p.id)
    assert (root / "Nodes" / "ESC.can").read_text() == "// mine\n" and (root / "User" / "my.can").read_text() == "// mine too\n"
    assert {n["name"] for n in json.loads((root / "bench.json").read_text())["channels"][0]["nodes"]} == {"ESC"}
    manifest = json.loads((root / test_env.MANIFEST).read_text())
    assert "Nodes/CLU.can" not in manifest and "User/my.can" not in manifest
    # the download is a zip of 05_TestEnv
    data, name = svc.download(p.id)
    assert name.endswith("_05_TestEnv.zip") and data[:2] == b"PK"


def test_channels_map_to_free_ports(project, tmp_path, monkeypatch):
    p, ws = project
    svc, _ = _service(ws, tmp_path, monkeypatch=monkeypatch)
    svc.set_settings(p.id, {"tool": "canoe", "interface": "vn1610"})
    ws.add_dbc(p.id, "Body_LIN.ldf", LDF.encode("latin-1"), "LIN0")
    ch = svc.channels(p.id)
    rows = {c["name"]: c for c in ch["channels"]}
    assert rows["CAN0"]["port"] == "CAN 1" and rows["CAN0"]["bitrate"] == 500000 and rows["CAN0"]["how"] == "auto"
    assert rows["LIN0"]["port"] == "" and ch["noPort"] == ["LIN0"] and "No free LIN port" in rows["LIN0"]["note"]
    assert rows["LIN0"]["kind"] == "LIN" and rows["LIN0"]["bitrate"] == 19200
    v = svc.set_settings(p.id, {"interface": "vn1630a", "ports": {"CAN0": "CH4"}})
    rows = {c["name"]: c for c in v["channels"]["channels"]}
    assert rows["CAN0"]["port"] == "CH4" and rows["CAN0"]["how"] == "manual"
    assert rows["LIN0"]["port"] == "CH3" and v["channels"]["noPort"] == []
    v = svc.set_settings(p.id, {"ports": {"CAN0": "CH9"}})
    assert {c["name"]: c for c in v["channels"]["channels"]}["CAN0"]["note"] == "CH9 cannot take this bus"


def test_hil_automap_respects_type_range_and_load(project, tmp_path, monkeypatch):
    p, ws = project
    svc, _ = _service(ws, tmp_path, monkeypatch=monkeypatch)
    v = svc.set_settings(p.id, {"tool": "canoe", "hil": False})
    assert v["hil"]["mapping"] is None and "needs a tester" in v["hil"]["note"]
    v = svc.set_settings(p.id, {"hil": True, "hilSystem": "vt"})
    m = v["hil"]["mapping"]
    rows = {r["signal"]: r for r in m["rows"]}
    assert rows["HW_KL30_Volt"]["need"][0] == "power" and rows["HW_KL30_Volt"]["pins"] == "X1.1"
    assert {o["id"].split("/")[0] for o in rows["HW_KL30_Volt"]["options"]} == {"VT7001", "VT2004"}
    assert {o["id"].split("/")[0] for o in rows["HW_BrakeSw"]["options"]} == {"VT2516"}
    assert {o["id"].split("/")[0] for o in rows["HW_Valve_FL"]["options"]} == {"VT1004"}   # 2 A: only the load module
    assert rows["HW_Pump"]["options"] == [] and rows["HW_Pump"]["status"] == "no channel"   # 25 A: nothing takes it
    assert {o["id"].split("/")[0] for o in rows["HW_WSS_FL"]["options"]} == {"VT2004"}
    m = svc.hil_automap(p.id)["mapping"]
    rows = {r["signal"]: r for r in m["rows"]}
    assert rows["HW_KL30_Volt"]["channel"].startswith("VT7001") and rows["HW_BrakeSw"]["channel"].startswith("VT2516")
    assert rows["HW_Valve_FL"]["channel"].startswith("VT1004") and rows["HW_APS1_Volt"]["channel"].startswith("VT2004")
    assert m["mapped"] == 5 and m["total"] == 6 and "HIL I/O" in rows["HW_BrakeSw"]["control"]
    # a channel of the wrong type is refused; one used twice is a conflict
    v = svc.set_settings(p.id, {"hilMap": {"HW_BrakeSw": "VT7001/2", "HW_APS1_Volt": rows["HW_KL30_Volt"]["channel"]}})
    rows = {r["signal"]: r for r in v["hil"]["mapping"]["rows"]}
    assert rows["HW_BrakeSw"]["status"] == "incompatible"
    assert "conflict" in {rows["HW_APS1_Volt"]["status"], rows["HW_KL30_Volt"]["status"]}
    data, name, media = svc.wiring_sheet(p.id, "csv")
    text = data.decode("utf-8-sig")
    assert name.endswith("_HIL_wiring.csv") and text.splitlines()[0].startswith("Signal,Type,ECU pin(s)") and "HW_Valve_FL" in text
    data, name, _ = svc.wiring_sheet(p.id, "xlsx")
    assert data[:2] == b"PK" and name.endswith(".xlsx")
    # the HIL mapping reaches the CANoe project: a HIL panel and system variables
    out = svc.create(p.id)
    root = Path(out["folder"])
    assert (root / "Panels" / "HIL_IO.xvp").is_file() and 'name="Bench_HIL"' in (root / "SysVars" / "Bench.vsysvar").read_text()


def test_hil_fits_checks_range():
    row = {"signal": "S", "need": ["analog_stim"], "min": 0.0, "max": 48.0, "unit": "V", "load": None}
    assert hil_map.fits(row, {"types": [{"type": "analog_stim", "min": 0, "max": 30, "unit": "V"}]}) is None
    assert hil_map.fits({**row, "max": 12.0}, {"types": [{"type": "analog_stim", "min": 0, "max": 30, "unit": "V"}]})


def test_vehsim_detection_through_vbs_info_and_hardware_list(project, tmp_path, monkeypatch):
    p, ws = project
    vbs = FakeVbs({"vbs_info": {"version": "2.3.1", "license": {"status": "Evaluation", "daysLeft": 12}, "widgetKinds": ["Gauge", "Slider"],
                                "appRunning": False},
                   "hardware_list": {"hardware": [{"vendor": "Vector", "device": "VN1630", "serial": "123", "channel": 1, "protocols": ["Can", "CanFd"]},
                                                  {"vendor": "Vector", "device": "VN1630", "serial": "123", "channel": 3, "protocols": ["Lin"]}]}})
    svc, _ = _service(ws, tmp_path, client=vbs, monkeypatch=monkeypatch)
    svc.set_settings(p.id, {"tool": "vehsim"})
    v = svc.view(p.id)
    # the scanned (installer) version is shown, vbs_info's beside it
    assert v["tool"]["version"] == "1.2" and v["tool"]["automationVersion"] == "2.3.1"
    assert v["tool"]["license"]["state"] == "evaluation" and not v["locked"]
    assert v["tool"]["vbs"]["widgets"] == ["Gauge", "Slider"] and v["vbs"]["route"] == "backend"
    ids = [i["id"] for i in v["channels"]["interfaces"]]
    assert ids == ["vbs:Vector:VN1630:123", "vbs:virtual"]
    row = v["channels"]["channels"][0]
    assert row["port"] == "VN1630 ch1" and row["hardware"] == {"vendor": "Vector", "device": "VN1630", "channel": 1}
    out = svc.create(p.id)
    root = Path(out["folder"])
    assert root.parts[-2:] == ("05_TestEnv", "VEH-SIM")
    args = json.loads((root / "vbs_project_create.json").read_text())
    assert args["folder"] == "." and args["networks"][0]["databases"] == ["Databases/Vehicle_CAN.dbc"]
    assert not (root / "veh_sim_project.json").exists()


def test_state_defaults(tmp_path):
    s = test_env_state.load(tmp_path, "p")
    assert s["tool"] == "vehsim" and s["hil"] is None and s["roles"] == {}
    s["roles"]["CAN0|X"] = "real"
    test_env_state.save(tmp_path, "p", s)
    assert test_env_state.load(tmp_path, "p")["roles"] == {"CAN0|X": "real"}


def test_api(project, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import test_env as api
    from app.main import app

    p, ws = project
    svc, _ = _service(ws, tmp_path, monkeypatch=monkeypatch)
    app.dependency_overrides[api.get_service] = lambda: svc
    monkeypatch.setattr(test_tools, "scan", lambda d, **kw: {"tools": [], "hosted": False, "at": "now"})
    try:
        c = TestClient(app)
        assert c.post("/api/test-env/tools/scan").json()["at"] == "now"
        assert c.get("/api/test-env/tools").status_code == 200
        r = c.put(f"/api/projects/{p.id}/test-env", json={"tool": "canoe"})
        assert r.status_code == 200 and r.json()["settings"]["tool"] == "canoe"
        assert c.put(f"/api/projects/{p.id}/test-env", json={"tool": "nope"}).status_code == 409
        assert len(c.get(f"/api/projects/{p.id}/test-env/ecus").json()["ecus"]) == 3
        assert c.get(f"/api/projects/{p.id}/test-env/channels").json()["channels"][0]["name"] == "CAN0"
        assert c.get(f"/api/projects/{p.id}/test-env/download").status_code == 409
        r = c.post(f"/api/projects/{p.id}/test-env/create", json={"preview": True})
        assert r.status_code == 200 and r.json()["preview"]
        assert c.post(f"/api/projects/{p.id}/test-env/create", json={}).json()["summary"]["new"] > 5
        assert c.get(f"/api/projects/{p.id}/test-env/download").headers["content-type"] == "application/zip"
        assert c.post(f"/api/projects/{p.id}/test-env/hil/automap").status_code == 409
        c.put(f"/api/projects/{p.id}/test-env", json={"hil": True, "hilSystem": "ni"})
        assert c.post(f"/api/projects/{p.id}/test-env/hil/automap").json()["mapping"]["mapped"] >= 1
        r = c.get(f"/api/projects/{p.id}/test-env/hil/wiring-sheet?format=csv")
        assert r.status_code == 200 and "HIL_wiring.csv" in r.headers["content-disposition"]
        assert c.get(f"/api/projects/{p.id}/test-env/hil").json()["available"] is True
        assert c.get("/api/projects/missing/test-env").status_code == 404
    finally:
        app.dependency_overrides.clear()
