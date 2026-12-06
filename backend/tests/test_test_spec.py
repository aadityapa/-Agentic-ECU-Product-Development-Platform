"""Test specification and scripts per feature (generate/test_spec.py, api/test_spec.py)."""
from __future__ import annotations

import io
import zipfile

from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.generate import test_spec as ts
from app.main import app

# From the VCU 2W project (VCU2W_FS_01_PWR, its signal table and databases), shortened.
PWR = {
    "name": "Power Mode, Wake-up and Shutdown Management",
    "document": "VCU2W_FS_01_PWR_Power_Mode_Wakeup_Shutdown.docx",
    "asil": "ASIL B", "requirements": 25,
    "inputs": [
        {"name": "SKM_WakeReq", "via": "can", "info": "[0=Off, 1=On] E2E protected. | Source: SKM / Body-CAN / 0x420 SKM_Sts | Data type: Enum (uint1) | Range: 0 .. 1 | Resolution: 1 | Cycle / timeout: 100 ms / 300 ms | Init: 0"},
        {"name": "BMS_ContactorSts", "via": "can", "info": "Main contactor status [0=Open, 1=Precharging, 2=Closed, 3=Welded] E2E protected. | Source: BMS / PT-CAN / 0x2A0 BMS_Sts1 | Data type: Enum (uint2) | Range: 0 .. 3 | Resolution: 1 | Cycle / timeout: 20 ms / 100 ms | Init: 0"},
        {"name": "BMS_HVReady", "via": "can", "info": "HV bus available [0=Off, 1=On] E2E protected. | Source: BMS / PT-CAN / 0x2A0 BMS_Sts1 | Data type: Enum (uint1) | Range: 0 .. 1 | Resolution: 1 | Cycle / timeout: 20 ms / 100 ms | Init: 0"},
        {"name": "MCU_State", "via": "can", "info": "MCU state [0=Init, 1=Standby, 2=Ready, 3=Running, 4=Fault, 5=Discharge, 6=Shutdown] E2E protected. | Source: MCU / PT-CAN / 0x1A0 MCU_Sts1 | Data type: Enum (uint3) | Range: 0 .. 7 | Resolution: 1 | Cycle / timeout: 10 ms / 50 ms | Init: 0"},
        {"name": "RSW_StartSw", "via": "lin", "info": "Start / READY push button [0=Off, 1=On] | Source: RSW / LIN1 / 0x11 RSW_Frm | Data type: Enum (uint1) | Range: 0 .. 1 | Resolution: 1 | Cycle / timeout: 40 ms schedule / 3 missing resp. | Init: 0"},
        {"name": "HW_KL30_Volt", "via": "hw", "info": "Permanent 12 V supply voltage. Diagnosis: Range check 6..18 V | Source: Hardwired pin X1.01 (input) | Data type: Analog (divider 1:8, 12-bit ADC) | Range: 0 .. 32 | Resolution: 0.01 | Unit: V | Cycle / timeout: 10 ms"},
        {"name": "HW_KL15_In", "via": "hw", "info": "Ignition (KL15) from smart key relay. | Source: Hardwired pin X1.02 (input) | Data type: Digital, active high, wake-capable | Range: 0 .. 1 | Resolution: 1 | Cycle / timeout: 10 ms, debounce 20 ms | Init: 0"},
        {"name": "IMM_Unlocked", "via": "internal", "info": "Immobilizer released | Source: VCU internal - from VCU_IMM | Data type: boolean | Range: 0 .. 1"},
        {"name": "INT_BrkPressed", "via": "internal", "info": "Any brake switch pressed | Source: VCU internal - from VCU_INT | Data type: boolean | Range: 0 .. 1"},
    ],
    "outputs": [
        {"name": "VCU_VehState", "via": "can", "info": "Vehicle state [0=SLEEP, 1=STANDBY, 2=PRE_READY, 3=READY, 4=DRIVE, 5=CHARGING, 6=LIMP_HOME, 7=FAULT, 8=POWER_DOWN, 9=OTA_UPDATE] | Destination: PT-CAN / 0x0D0 VCU_VehSts -> MCU, BMS | Data type: Enum (uint4) | Range: 0 .. 15 | Resolution: 1 | Cycle: 20 ms (Cyclic) | Init: 0"},
        {"name": "VCU_HVReq", "via": "can", "info": "HV contactor request to BMS [0=OpenContactors, 1=CloseContactors, 2=EmergencyOpen] E2E protected. | Destination: PT-CAN / 0x0B0 VCU_BmsCmd -> BMS | Data type: Enum (uint2) | Range: 0 .. 3 | Resolution: 1 | Cycle: 50 ms (Cyclic) | Init: 0"},
        {"name": "VCU_MCU_EnaReq", "via": "can", "info": "Inverter power stage enable request [0=Disable, 1=Enable, 3=Invalid] | Destination: PT-CAN / 0x0A0 VCU_TrqCmd -> MCU | Data type: Enum (uint2) | Range: 0 .. 3 | Resolution: 1 | Cycle: 10 ms (Cyclic) | Init: 0"},
        {"name": "HW_MainRelay", "via": "hw", "info": "Main (power-hold) relay. Diagnosis: Open load / short via driver status | Destination: Hardwired pin X2.01 (output) | Data type: Low-side driver 1 A | Range: 0 .. 1 | Resolution: 1 | Cycle: 10 ms | Init: 0"},
    ],
    "states": [{"name": n, "description": ""} for n in ("SLEEP", "STANDBY", "PRE_READY", "READY", "FAULT")],
    "transitions": [
        {"id": "T01", "source": "SLEEP", "target": "STANDBY", "condition": "Any valid wake source (KL15, SKM_WakeReq, NM PDU)", "action": "Close HW_MainRelay, start CanNm"},
        {"id": "T02", "source": "STANDBY", "target": "PRE_READY", "condition": "KL15=On AND IMM_Unlocked AND INT_BrkPressed AND RSW_StartSw >= PWR_tStartBtnMin", "action": "VCU_HVReq=CloseContactors, DC/DC enable"},
        {"id": "T03", "source": "PRE_READY", "target": "READY", "condition": "BMS_ContactorSts=Closed AND BMS_HVReady AND MCU_State=Ready within timeouts", "action": "VCU_MCU_EnaReq=Enable"},
        {"id": "T04", "source": "PRE_READY", "target": "FAULT", "condition": "Timeout PWR_tHVCloseTimeout or PWR_tMCUReadyTimeout", "action": "Open contactors, set DTC P1A0392"},
    ],
}
SIGNALS = [{"id": "s1", "name": "HW_KL15_In", "kind": "di", "spec": {"type": "Digital, active high", "init": "0"}}]
PINS = [{"connector": "X1", "pin": "5", "kind": "di", "boardSignal": "KL15 Ignition", "label": "HW_KL15_In", "option": ""}]


def _feature():
    return ts.specification([PWR], SIGNALS, PINS)["features"][0]


def _by(tests, rid):
    return next(t for t in tests if t["req"][0].endswith(rid) or rid in t["req"][0])


def test_parse_info_reads_message_cycle_timeout_and_values():
    s = ts.parse_info("BMS_ContactorSts", "can", PWR["inputs"][1]["info"], False)
    assert (s.msg, s.msg_id, s.bus, s.cycle, s.timeout, s.init) == ("BMS_Sts1", "0x2A0", "PT-CAN", 20, 100, "0")
    assert s.enum[2] == "Closed"
    hw = ts.parse_info("HW_KL15_In", "hw", PWR["inputs"][6]["info"], False)
    assert hw.pin == "X1.02" and hw.debounce == 20


def test_one_specification_per_feature_with_its_code():
    f = _feature()
    assert f["code"] == "PWR" and all(t["id"].startswith("TS_PWR_") for t in f["tests"])
    assert {t["type"] for t in f["tests"]} == {"Functional", "Network", "Hardware"}


def test_transition_uses_real_signals_and_values():
    t = next(t for t in _feature()["tests"] if "T03" in t["req"][0])
    assert {"k": "req", "s": "VCU_VehState", "v": 2} in t["pre"]                      # PRE_READY
    sets = {(p["s"], p["v"]) for p in t["steps"] if p["k"] == "set"}
    assert sets == {("BMS_ContactorSts", 2), ("BMS_HVReady", 1), ("MCU_State", 2)}     # Closed, On, Ready
    assert "VCU_VehSts.VCU_VehState == 3 (READY) within 100 ms" in t["pass"]
    assert "VCU_TrqCmd.VCU_MCU_EnaReq == 1 (Enable) within 100 ms" in t["pass"]
    assert t["req"][0] == "FS_01 · State transition T03 (PRE_READY → READY)"


def test_wake_source_list_and_interlocks_held_by_other_features():
    tests = _feature()["tests"]
    t1 = next(t for t in tests if "T01" in t["req"][0])
    assert t1["steps"] == [{"k": "set", "s": "HW_KL15_In", "v": 1}]
    assert any(p["s"] == "HW_MainRelay" and p["v"] == 1 for p in t1["exp"] if p["k"] == "exp")
    t2 = next(t for t in tests if "T02" in t["req"][0])
    assert any(p["k"] == "man" and p["t"].startswith("Make IMM_Unlocked") for p in t2["pre"])      # precondition, not an action
    assert {"k": "set", "s": "RSW_StartSw", "v": 1, "ms": "PWR_tStartBtnMin + 100"} in t2["steps"]


def test_timeout_transition_waits_on_the_calibration_and_reads_the_dtc():
    t = next(t for t in _feature()["tests"] if "T04" in t["req"][0])
    assert t["steps"][0]["k"] == "wait" and t["steps"][0]["ms"] == "PWR_tHVCloseTimeout + 100"
    assert any(p["k"] == "dtc" and p["c"] == "P1A0392" for p in t["exp"])


def test_network_cycle_init_and_timeout_tests():
    tests = _feature()["tests"]
    cyc = next(t for t in tests if t["title"] == "VCU_VehSts is sent every 20 ms")
    assert cyc["exp"][0] == {"k": "cyc", "m": "VCU_VehSts", "ms": 20, "lo": 18, "hi": 22, "n": 500}
    lost = next(t for t in tests if t["title"] == "Loss of BMS_Sts1 is detected")
    assert {"k": "stop", "m": "BMS_Sts1"} in lost["steps"] and any(p.get("ms") == 120 for p in lost["steps"])
    assert any(t["title"] == "Missing RSW_Frm responses are detected" for t in tests)


def test_hardware_tests_use_the_hsis_pin_and_the_document_thresholds():
    f = _feature()
    kl15 = next(t for t in f["tests"] if t["title"].startswith("HW_KL15_In ignores pulses"))
    assert f["signals"]["HW_KL15_In"]["pin"] == "X1.5" and f["signals"]["HW_KL15_In"]["pinFrom"] == "hsis"
    assert [p["ms"] for p in kl15["steps"]] == [10, 200, 40]
    kl30 = next(t for t in f["tests"] if t["title"] == "HW_KL30_Volt out of range is diagnosed")
    assert [p["v"] for p in kl30["steps"]] == [4.8, 18.54]                          # below 6 V, above 18 V
    assert any(t["title"] == "HW_MainRelay open load is diagnosed" and t["manual"] for t in f["tests"])


def test_scripts_follow_the_specification_line_for_line():
    f = _feature()
    py, capl = f["scripts"]["py"], f["scripts"]["capl"]
    assert py["file"] == "test_pwr.py" and capl["file"] == "TS_PWR.can"
    for t in f["tests"]:
        assert py["text"].splitlines()[py["lines"][t["id"]] - 1].lstrip("@").startswith(("def test_" + t["id"].lower(), "pytest.mark.manual"))
        assert capl["text"].splitlines()[capl["lines"][t["id"]] - 1] == f"testcase {t['id']}()"
    assert 'bench.send("BMS_Sts1", BMS_ContactorSts=2)  # Closed' in py["text"]
    assert "$BMS_Sts1::BMS_ContactorSts = 2;  // Closed" in capl["text"]
    compile(py["text"], "test_pwr.py", "exec")
    compile(ts.PY_LIB, "karnex_bench.py", "exec")


def test_nothing_is_invented_for_a_feature_without_details():
    f = ts.specification([{"name": "Horn", "inputs": [{"name": "HornSw"}], "outputs": [{"name": "HornOut"}]}], [], [])["features"][0]
    assert f["tests"] == [] and f["code"] == "H"


def test_api_build_and_downloads():
    c = TestClient(app)
    body = {"features": [PWR], "signals": SIGNALS, "pins": PINS}
    r = c.post("/api/test-spec", json=body)
    assert r.status_code == 200 and r.json()["features"][0]["code"] == "PWR"
    z = c.post("/api/test-spec/download?kind=zip&name=VCU 2W", json=body)
    assert z.status_code == 200 and 'filename="VCU_2W_tests.zip"' in z.headers["content-disposition"]
    names = zipfile.ZipFile(io.BytesIO(z.content)).namelist()
    assert {"python/test_pwr.py", "capl/TS_PWR.can", "python/karnex_bench.py", "capl/karnex_bench.cin",
            "specification/test_specification.xlsx", "specification/TS_PWR.xlsx"} <= set(names)
    x = c.post("/api/test-spec/download?kind=xlsx&code=PWR", json=body)
    ws = load_workbook(io.BytesIO(x.content))["TS_PWR"]
    assert ws["A4"].value == "Test ID" and ws["A5"].value == "TS_PWR_001"
    assert c.post("/api/test-spec/download?kind=py&code=PWR", json=body).text.startswith('"""Power Mode')
    assert c.post("/api/test-spec/download?kind=py", json=body).status_code == 422
    assert c.post("/api/test-spec/download?kind=exe", json=body).status_code == 422
    assert c.get("/api/projects/nope/test-spec").status_code == 404
