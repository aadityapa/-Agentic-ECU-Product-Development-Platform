"""The hardware modules of a configuration against the requirement of each signal."""
from pathlib import Path

from app.generate import hw_verify
from app.generate.kstack_port import plan_port
from app.models.ecu_select import EcuSelection, HardwareSetup, IoRequirement, PinSetup, RequirementSignal
from app.services.signal_extract import from_tables

MATRIX = Path("/mnt/user-data/uploads/31eacad1-VCU_2W_Signal_Matrix.xlsx")


def sig(name, kind, **spec):
    return RequirementSignal(id=name, name=name, kind=kind, document="VCU_2W_Signal_Matrix.xlsx", quote="sheet Hardwired_IO, row 3",
                             source="table", spec=spec)


SIGNALS = [
    sig("HW_SeatOccSw", "di", type="Digital, active low", sampling="10 ms, debounce 100 ms", init="0"),
    sig("HW_BrkSwF", "di", type="Digital, active high", sampling="5 ms, debounce 10 ms", init="0"),
    sig("HW_APS1_Volt", "ai", type="Analog ratiometric 0-5 V, 12-bit", sampling="1 ms, filtered 10 ms"),
    sig("HW_HiBeam", "hsOut", type="Smart high-side 7 A", sampling="10 ms", init="0"),
    sig("HW_Horn", "hsOut", type="Smart high-side 7 A", sampling="10 ms", init="0"),
]
PINS = [PinSetup(connector="J1", pin="A11", kind="di", boardSignal="IP-1", label="HW_SeatOccSw"),
        PinSetup(connector="J1", pin="A22", kind="di", boardSignal="IP-2", label="HW_BrkSwF"),
        PinSetup(connector="J1", pin="A17", kind="ai", boardSignal="AN_IN_1", label="HW_APS1_Volt"),
        PinSetup(connector="J2", pin="A16", kind="hsOut", boardSignal="OUT_1", label="HW_HiBeam"),
        PinSetup(connector="J2", pin="A17", kind="hsOut", boardSignal="OUT_2", label="HW_Horn")]


def selection(signals=SIGNALS) -> EcuSelection:
    return EcuSelection(projectId="p", ecuNo=21, ecuName="VCU", category="Body", requirement=IoRequirement(),
                        variantId="low", variantName="Low", mcu="RH850/F1K", hardware=HardwareSetup(pins=PINS, signals=signals))


def c(path, typ, params=None, refs=None):
    return {"path": path, "type": typ, "name": path.split("/")[-1], "params": params, "refs": refs or {}}


def snapshot(**over):
    snap = {
        "Port": [
            c("Port/PortConfigSet/PortPin_PIN1", "PortPin", {"PortPinDirection": "PORT_PIN_IN", "PortPinMode": "GPIO", "PortPinLevelValue": "PORT_PIN_LEVEL_LOW"}),
            c("Port/PortConfigSet/PortPin_PIN2", "PortPin", {"PortPinDirection": "PORT_PIN_IN", "PortPinMode": "GPIO", "PortPinLevelValue": "PORT_PIN_LEVEL_LOW"}),
            c("Port/PortConfigSet/PortPin_PIN79", "PortPin", {"PortPinDirection": "PORT_PIN_IN", "PortPinMode": "GPIO", "PortPinLevelValue": "PORT_PIN_LEVEL_LOW"}),  # should be analog
            c("Port/PortConfigSet/PortPin_PIN47", "PortPin", {"PortPinDirection": "PORT_PIN_IN", "PortPinMode": "GPIO", "PortPinLevelValue": "PORT_PIN_LEVEL_LOW"}),  # should be an output
            c("Port/PortConfigSet/PortPin_PIN83", "PortPin", {"PortPinDirection": "PORT_PIN_IN", "PortPinMode": "ANI10", "PortPinLevelValue": "PORT_PIN_LEVEL_LOW"}),  # feedback: right
            c("Port/PortConfigSet/PortPin_PIN46", "PortPin", {"PortPinDirection": "PORT_PIN_OUT", "PortPinMode": "GPIO", "PortPinLevelValue": "PORT_PIN_LEVEL_HIGH"}),  # starts on: wrong
        ],
        "Dio": [c("Dio/DioConfig/DioPort_0", "DioPort", {"DioPortId": "0"}),
                c("Dio/DioConfig/DioPort_0/DioChannel_HW_SeatOccSw", "DioChannel", {"DioChannelId": "1"}),
                c("Dio/DioConfig/DioPort_0/DioChannel_HW_HiBeam", "DioChannel", {"DioChannelId": "47"}),
                c("Dio/DioConfig/DioPort_0/DioChannel_HW_Horn", "DioChannel", {"DioChannelId": "46"})],   # no channel for HW_BrkSwF
        "Adc": [c("Adc/AdcConfigSet/AdcHwUnit_ADC0", "AdcHwUnit", {"AdcResolution": "ADC_RESOLUTION_10BIT"}),
                c("Adc/AdcConfigSet/AdcHwUnit_ADC0/AdcChannel_HW_APS1_Volt", "AdcChannel", {"AdcChannelResolution": "10", "AdcChannelRefVoltsHigh": "5"}),
                c("Adc/AdcConfigSet/AdcHwUnit_ADC0/AdcGroup_0", "AdcGroup", {"AdcGroupDefinition": "AdcChannel_HW_APS1_Volt"})],
        "IoHwAb": [c("IoHwAb/HW_SeatOccSw", "IoHwAbDigitalInput", {"IoHwAbActiveLevel": "IOHWAB_ACTIVE_HIGH", "IoHwAbDebounceCount": "0"}),
                   c("IoHwAb/HW_BrkSwF", "IoHwAbDigitalInput", {"IoHwAbActiveLevel": "IOHWAB_ACTIVE_HIGH", "IoHwAbDebounceCount": "2"}),
                   c("IoHwAb/HW_APS1_Volt", "IoHwAbAnalogInput", {"IoHwAbRawMin": "0", "IoHwAbRawMax": "65535"}),
                   c("IoHwAb/HW_HiBeam", "IoHwAbDigitalOutput", {"IoHwAbActiveLevel": "IOHWAB_ACTIVE_HIGH", "IoHwAbInitValue": "IOHWAB_ACTIVE"})],  # HW_Horn missing
        "Mcu": [c("Mcu/McuModuleConfiguration/McuClockSettingConfig_0", "McuClockSettingConfig", {"McuClockSettingId": "0"}),
                c("Mcu/McuModuleConfiguration/McuClockSettingConfig_0/McuClockReferencePoint_CPU", "McuClockReferencePoint", {"McuClockReferencePointFrequency": "480000000"}),
                c("Mcu/McuModuleConfiguration/McuClockSettingConfig_0/McuClockReferencePoint_CAN", "McuClockReferencePoint", {"McuClockReferencePointFrequency": "40000000"})],
        "Can": [c("Can/CanConfigSet/CanController_CAN0", "CanController", {"CanControllerId": "0"}, {"CanCpuClockRef": "/Mcu/McuModuleConfiguration/McuClockSettingConfig_0/McuClockReferencePoint_CAN"}),
                c("Can/CanConfigSet/CanController_CAN0/CanControllerBaudrateConfig_CAN0", "CanControllerBaudrateConfig",
                  {"CanControllerBaudRate": "500", "CanControllerPropSeg": "8", "CanControllerSeg1": "5", "CanControllerSeg2": "2"}),
                c("Can/CanConfigSet/CanController_CAN1", "CanController", {"CanControllerId": "1"}, {"CanCpuClockRef": "/Mcu/McuModuleConfiguration/McuClockSettingConfig_0/McuClockReferencePoint_PLL2"}),
                c("Can/CanConfigSet/CanController_CAN1/CanControllerBaudrateConfig_CAN1", "CanControllerBaudrateConfig",
                  {"CanControllerBaudRate": "500", "CanControllerBaudRateFreq": "48000", "CanControllerPropSeg": "7", "CanControllerSeg1": "6", "CanControllerSeg2": "4"})],
    }
    snap.update(over)
    return hw_verify.snapshot_from_dict(snap)


def found(res):
    return {(f["severity"], f["module"], f["item"], f["parameter"]): f for f in res.findings}


def test_every_module_against_the_requirement():
    sel = selection()
    plan = plan_port("low", sel.hardware, None)
    res = hw_verify.check(sel, plan, snapshot(), sel.mcu)
    f = found(res)
    keys = set(f)
    # Port: the analog pad is not on its ADC function, the driver of HiBeam is an input, Horn starts on
    assert ("error", "Port", "HW_APS1_Volt (pad PIN79)", "PortPinMode") in keys
    assert f[("error", "Port", "HW_HiBeam (pad PIN47)", "PortPinDirection")]["fix"] == {"op": "set", "path": "Port/PortConfigSet/PortPin_PIN47", "name": "PortPinDirection", "value": "PORT_PIN_OUT"}
    assert f[("error", "Port", "HW_Horn (pad PIN46)", "PortPinLevelValue")]["fix"]["value"] == "PORT_PIN_LEVEL_LOW"
    assert not any(k[2] == "HW_HiBeam (pad PIN83)" for k in keys)               # its diagnostic feedback is rightly an analog input
    # Dio: the brake switch has no channel; there is one Dio port, so the channel can be added there
    assert f[("error", "Dio", "HW_BrkSwF", "DioChannel")]["fix"] == {"op": "insert", "parent": "Dio/DioConfig/DioPort_0", "type": "DioChannel", "name": "DioChannel_HW_BrkSwF"}
    # Adc: 12 bit asked, 10 set
    assert f[("error", "Adc", "AdcHwUnit_ADC0", "AdcResolution")]["fix"]["value"] == "ADC_RESOLUTION_12BIT"
    assert f[("error", "Adc", "HW_APS1_Volt", "AdcChannelResolution")]["fix"]["value"] == "12"
    # IoHwAb: active low seat switch, its debounce 100 ms / 10 ms = 10, the 12-bit raw range, HiBeam starts off, Horn missing
    assert f[("error", "IoHwAb", "HW_SeatOccSw", "IoHwAbActiveLevel")]["fix"]["value"] == "IOHWAB_ACTIVE_LOW"
    assert f[("error", "IoHwAb", "HW_SeatOccSw", "IoHwAbDebounceCount")]["expected"] == "10 (100 ms at 10 ms)"
    assert not any(k[2] == "HW_BrkSwF" and k[1] == "IoHwAb" for k in keys)       # right: high, 10 ms / 5 ms = 2
    assert f[("error", "IoHwAb", "HW_APS1_Volt", "IoHwAbRawMax")]["fix"]["value"] == "4095"
    assert f[("error", "IoHwAb", "HW_HiBeam", "IoHwAbInitValue")]["fix"]["value"] == "IOHWAB_INACTIVE"
    # an entry that is missing is added with what the requirement states: active high, off at start-up
    assert f[("error", "IoHwAb", "HW_Horn", "IoHwAbDigitalOutput")]["fix"] == {"op": "insert", "parent": "IoHwAb", "type": "IoHwAbDigitalOutput", "name": "HW_Horn",
                                                                               "params": {"IoHwAbActiveLevel": "IOHWAB_ACTIVE_HIGH", "IoHwAbInitValue": "IOHWAB_INACTIVE"}}
    # Mcu and clocks: 480 MHz is above the RH850's 240 MHz; CAN1 points at a reference point that does not exist,
    # and its 500 kbit/s does not come out of 48 MHz with 18 time quanta
    assert ("error", "Mcu", "McuClockReferencePoint_CPU", "McuClockReferencePointFrequency") in keys
    assert f[("error", "Can", "CanController_CAN1", "CanCpuClockRef")]["actual"].endswith("McuClockReferencePoint_PLL2")
    assert "prescaler of 5.333" in f[("error", "Can", "CanControllerBaudrateConfig_CAN1", "CanControllerBaudRate")]["note"]
    assert not any(k[2] == "CanControllerBaudrateConfig_CAN0" and k[0] == "error" for k in keys)   # 40 MHz / 16 / 500k = 5
    assert res.checked > 20 and res.need == []


def test_asks_for_the_values_it_needs_first():
    snap = snapshot()
    for c_ in snap["IoHwAb"]:
        c_.params = None
    res = hw_verify.check(selection(), plan_port("low", selection().hardware, None), snap, "RH850/F1K")
    assert set(res.need) == {"IoHwAb/HW_SeatOccSw", "IoHwAb/HW_BrkSwF", "IoHwAb/HW_APS1_Volt", "IoHwAb/HW_HiBeam"}


def test_the_project_files_on_disk_are_read_and_set(tmp_path):
    cfg = tmp_path / "Config"
    cfg.mkdir()
    (cfg / "IoHwAb.xml").write_text('''<?xml version="1.0" encoding="utf-8"?>
<ModuleDto><ShortName>IoHwAb</ShortName><Containers>
<ContainerDto><ShortName>HW_SeatOccSw</ShortName><DefinitionPath>/AUTOSAR/EcucDefs/IoHwAb/IoHwAbDigitalInput</DefinitionPath>
<Params><ParamDto><Name>IoHwAbActiveLevel</Name><Kind>4</Kind><Value>IOHWAB_ACTIVE_HIGH</Value></ParamDto>
<ParamDto><Name>IoHwAbDebounceCount</Name><Kind>1</Kind><Value>10</Value></ParamDto></Params><Refs /><Subs /></ContainerDto>
</Containers></ModuleDto>''', encoding="utf-8")
    snap = hw_verify.snapshot_from_config(cfg)
    assert snap["IoHwAb"][0].type == "IoHwAbDigitalInput" and snap["IoHwAb"][0].params["IoHwAbActiveLevel"] == "IOHWAB_ACTIVE_HIGH"
    sel = selection([SIGNALS[0]])
    res = hw_verify.check(sel, plan_port("low", sel.hardware, None), snap, sel.mcu)
    fixes = [f["fix"] for f in res.findings if f.get("fix", {}).get("op") == "set"]
    assert hw_verify.apply_to_config(cfg, fixes) == fixes
    text = (cfg / "IoHwAb.xml").read_text(encoding="utf-8")
    assert "\n    <ContainerDto>" in text and "IOHWAB_ACTIVE_LOW" in text        # K-Stack's layout kept
    again = hw_verify.check(sel, plan_port("low", sel.hardware, None), hw_verify.snapshot_from_config(cfg), sel.mcu)
    assert not [f for f in again.findings if f["module"] == "IoHwAb"]


def test_the_vcu_matrix_states_what_is_checked():
    if not MATRIX.exists():
        return
    s = {x.name: x for x in from_tables(MATRIX.name, MATRIX.read_bytes()) if x.name.startswith("HW_")}
    assert hw_verify.active_level(s["HW_SeatOccSw"]) == "low" and hw_verify.active_level(s["HW_KL15_In"]) == "high"
    assert hw_verify.active_level(s["HW_KillSw"]) is None                     # "contact closed = RUN": not stated as a level
    assert hw_verify.periods_ms(s["HW_KL15_In"]) == (10.0, 20.0)
    assert hw_verify.adc_bits(s["HW_CoolantTemp"]) == 12 and hw_verify.adc_bits(s["HW_SideStand_Volt"]) is None
    assert hw_verify.pwm_hz(s["HW_FanPwm"]) == 25000 and hw_verify.pwm_hz(s["HW_LoBeam"]) == 200
    assert hw_verify.starts_on(s["HW_MainRelay"]) is False and hw_verify.ref_volts(s["HW_APS1_Volt"]) == 5


def test_verify_hardware_api(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import ecu_select as sel_api, workspace as ws_api
    from app.main import app
    from app.services import ide_knowledge
    from app.services.ecu_select_service import EcuSelectService
    from app.services.project_service import ProjectService
    from app.services.workspace_service import WorkspaceService
    from app.store.file_store import FileStore

    monkeypatch.setattr(ide_knowledge, "_dir", lambda: tmp_path / "no_ide_scan")
    projects = ProjectService(store=FileStore(data_dir=tmp_path / "data"))
    app.dependency_overrides[sel_api.get_service] = lambda: EcuSelectService(project_service=projects)
    app.dependency_overrides[ws_api.get_service] = lambda: WorkspaceService(project_service=projects)
    try:
        c = TestClient(app)
        p = projects.create("VCU")
        no = next(e.no for e in EcuSelectService(project_service=projects).catalog() if "ABS ECU" in e.name)
        hw = selection().hardware.model_dump()
        r = c.post(f"/api/projects/{p.id}/ecu-select", json={"ecuNo": no, "variantId": "low", "hardware": hw})
        assert r.status_code == 200, r.text
        assert c.post(f"/api/projects/{p.id}/workspace/verify-hardware", json={}).status_code == 404   # no configuration yet
        # the crystal: assumed until the engineer states it, then saved with the board and used
        plan0 = c.post(f"/api/projects/{p.id}/workspace/clock-plan", json={}).json()
        assert plan0["crystalSource"] == "assumed"
        assert c.post(f"/api/projects/{p.id}/workspace/clock-plan", json={"crystal": 500e6, "save": True}).status_code == 400
        plan1 = c.post(f"/api/projects/{p.id}/workspace/clock-plan", json={"crystal": 16e6, "save": True}).json()
        assert plan1["crystal"] == 16e6 and plan1["crystalSource"] == "engineer"
        sel_now = c.get(f"/api/projects/{p.id}/ecu-select").json()
        assert sel_now["hardware"]["crystalHz"] == 16e6
        assert c.post(f"/api/projects/{p.id}/workspace/clock-plan", json={}).json()["crystalSource"] == "engineer"
        # K-Stack's configuration as the page reads it through the agent
        snap = {k: [{"path": x.path, "type": x.type, "name": x.name, "params": x.params, "refs": x.refs} for x in v] for k, v in snapshot().items()}
        out = c.post(f"/api/projects/{p.id}/workspace/verify-hardware", json={"snapshot": snap}).json()
        assert out["signals"] == 5 and out["checked"] > 20
        assert any(f["module"] == "IoHwAb" and f["item"] == "HW_SeatOccSw" and f["parameter"] == "IoHwAbActiveLevel" for f in out["findings"])
        # the project's own files: checked, and what is certain is set there
        assert c.post(f"/api/projects/{p.id}/workspace", json={"location": str(tmp_path / "w")}).status_code == 200
        own = c.post(f"/api/projects/{p.id}/workspace/verify-hardware", json={}).json()
        assert own["checked"] > 0 and "findings" in own
        fixed = c.post(f"/api/projects/{p.id}/workspace/verify-hardware", json={"fix": True}).json()
        assert all(f["severity"] in ("error", "warning", "fixed") for f in fixed["findings"])
        again = c.post(f"/api/projects/{p.id}/workspace/verify-hardware", json={}).json()
        assert not [f for f in again["findings"] if f.get("fix")]                                 # every certain value is set now
        # IoHwAb is made with the project now (auto-configuration): nothing to add, it is listed in the .kpa
        assert not any(f["severity"] == "fixed" and f["parameter"] == "module" for f in fixed["findings"])
        kpa = next((tmp_path / "w").rglob("*.kpa"))
        assert '"IoHwAb"' in kpa.read_text(encoding="utf-8")
        # ...with an entry per digital signal that the check finds as it should be
        assert not [f for f in own["findings"] if f["module"] == "IoHwAb"]
    finally:
        app.dependency_overrides.clear()
