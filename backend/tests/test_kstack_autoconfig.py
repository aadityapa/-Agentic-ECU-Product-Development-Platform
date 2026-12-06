"""Auto-configuration after the K-Stack project is created: a channel per signal, IoHwAb entries that
reference them in K-Stack's own layout, and one application SWC per feature with its ports."""
from __future__ import annotations

import json
import xml.etree.ElementTree as ET

from app.generate import kstack_agent_ops
from app.generate import kstack_autoconfig as ac
from app.generate.kstack_hw_project import build_kstack_project
from app.models.applications import Application, AppSignal, AppState
from app.models.ecu_select import EcuSelection, HardwareSetup, IoRequirement, RequirementSignal
from app.models.workspace import PortPinPlan


def sig(name, kind, **spec):
    return RequirementSignal(id=name, name=name, kind=kind, spec=spec)


def pad(pad, label, signal, kind, direction="IN", mode="GPIO", mux=""):
    return PortPinPlan(mcuPin=pad, pad=pad, signal=signal, label=label, kind=kind, direction=direction, mode=mode,
                       muxSignal=mux, role="channel", used=True)


SIGNALS = [
    sig("FogSwitch", "di", type="Digital, active low", sampling="10 ms, debounce 50 ms"),
    sig("LHFogLamp", "hsOut", type="High-side, active high", init="0"),
    sig("WindowLhMotorSense", "ai", type="Analog 0-5 V, 12-bit", sampling="5 ms"),
    sig("WiperPwm", "pwmOut", type="PWM 20 kHz"),
    sig("WheelSpeedFL", "wss"),
    sig("TurnLamp", "hsOut"),                         # not mapped to a pad
    sig("BodyCan", "can"),
]
PLAN = [
    pad("P8.3", "FogSwitch", "DI_uC_IP1", "di"),
    pad("P1.4", "LHFogLamp", "DO_uC_SEL_M2", "hsOut", "OUT"),
    pad("P1.5", "LHFogLamp", "FB_uC_M2", "hsOut", "IN", "ANI5", "ANI5"),     # the driver's feedback pad
    pad("P1.6", "LHFogLamp", "SEL_uC_M2", "hsOut", "OUT"),                    # the driver's select pad
    pad("P2.2", "WindowLhMotorSense", "ADC_In_uC_M1_1", "ai", mode="ANI2", mux="ANI2"),
    pad("P4.1", "WiperPwm", "PWM_OUT_M1", "pwmOut", "OUT", "TO01", "TO01"),
    pad("P3.0", "WheelSpeedFL", "WSS_FL", "wss", mode="TI02", mux="TI02"),
]


def selection(signals=SIGNALS) -> EcuSelection:
    return EcuSelection(projectId="p", ecuNo=1, ecuName="BCM", category="Body", requirement=IoRequirement(),
                        variantId="low", variantName="Low", mcu="RL78/F15", hardware=HardwareSetup(signals=signals))


def apps():
    return [
        Application(id="a", name="Front Fog Lamp", inputs=[AppSignal(name="FogSwitch"), AppSignal(name="Vehicle speed", via="can")],
                    outputs=[AppSignal(name="LHFogLamp"), AppSignal(name="FogLampActive", via="internal")],
                    states=[AppState(name="Off"), AppState(name="On")]),
        Application(id="b", name="Power Window", inputs=[AppSignal(name="WindowLhMotorSense"), AppSignal(name="FogLampActive", via="internal")],
                    outputs=[AppSignal(name="WiperPwm"), AppSignal(name="Unknown lamp")]),
    ]


def rows_by_signal():
    return {r["signal"]: r for r in ac.channel_plan(selection(), PLAN)}


# ---- stage 1: one channel per signal
def test_every_signal_gets_its_mcal_channel_or_a_reason():
    rows = rows_by_signal()
    assert rows["FogSwitch"]["module"] == "Dio" and rows["FogSwitch"]["channel"] == "DioChannel_DI_uC_IP1"
    # an output with a feedback pad: IoHwAb drives the output pad, not the feedback
    assert rows["LHFogLamp"]["channel"] == "DioChannel_DO_uC_SEL_M2"
    assert rows["LHFogLamp"]["refs"] == {"IoHwAbDioChannelRef": "./KSTACK/Ecuc/Port/PortConfigSet/PortPin/PortPin_DO_uC_SEL_M2"}
    assert rows["WindowLhMotorSense"]["channel"] == "AdcChannel_ADC0_ANI2"
    assert rows["WiperPwm"]["module"] == "Pwm" and rows["WiperPwm"]["channel"] == "PwmChannel_WiperPwm"
    assert rows["WheelSpeedFL"]["module"] == "Icu" and rows["WheelSpeedFL"]["channel"] == "IcuChannel_WheelSpeedFL"
    assert rows["TurnLamp"]["status"] == "pending" and "Pins step" in rows["TurnLamp"]["note"]
    assert rows["BodyCan"]["status"] == "none"
    assert rows["SEL_uC_M2"]["pad"] and rows["SEL_uC_M2"]["iohwab"] == "IoHwAbDigitalOutput"
    assert rows["FogSwitch"]["iohwabName"] == "DI_uC_IP1"


def test_adc_names_follow_k_stacks_device_data_and_tc4_waits():
    assert ac.adc_channel(pad("x", "A", "A", "ai", mux="ADC1_SE14")) == (1, "AdcChannel_ADC1_SE14")
    assert ac.adc_channel(pad("x", "A", "A", "ai", mux="ANI17")) == (0, "AdcChannel_ADC0_ANI17")
    assert ac.adc_channel(pad("x", "A", "A", "ai", mux="EVADC_G3CH1")) is None
    rows = ac.channel_plan(selection([sig("APS", "ai")]), [pad("T9", "APS", "AN1", "ai", mux="EVADC_G3CH1")])
    assert rows[0]["status"] == "pending" and "device data" in rows[0]["note"]


def test_pwm_and_icu_channels_are_written_under_their_config_set_and_sent():
    rows = ac.channel_plan(selection(), PLAN)
    root = ET.fromstring(ac.channels_xml("Pwm", rows))
    sets = [c for c in root.findall("./Containers/ContainerDto") if c.findtext("ShortName") == "PwmChannelConfigSet"]
    chans = sets[0].findall("./Subs/ContainerDto")
    assert [c.findtext("ShortName") for c in chans] == ["PwmChannel_WiperPwm"]
    assert chans[0].findtext("DefinitionPath") == "/AUTOSAR/EcucDefs/Pwm/PwmChannelConfigSet/PwmChannel"
    assert ac.channels_xml("Icu", rows) and ac.channels_xml("Icu", []) == ""


# ---- stage 2: IoHwAb in K-Stack's layout
def test_iohwab_entries_reference_the_mcal_channels_as_k_stack_writes_them(tmp_path):
    rows = ac.channel_plan(selection(), PLAN)
    xml = ac.iohwab_xml(rows)
    root = ET.fromstring(xml)
    assert root.findtext("Layer") == "ECU Abstraction"
    tops = {c.findtext("ShortName"): c for c in root.findall("./Containers/ContainerDto")}
    # named after the Dio channel of the pad (as K-Stack names them); every Dio channel has one, the
    # driver's select pad too
    assert list(tops) == ["IoHwAbGeneral", "DI_uC_IP1", "DO_uC_SEL_M2", "WindowLhMotorSense", "WiperPwm", "SEL_uC_M2"]
    # a PWM output as K-Stack 0209 stores it: named after its Pwm channel, duty 0..0x8000, no delay
    pwm = tops["WiperPwm"]
    assert pwm.findtext("DefinitionPath") == "/AUTOSAR/EcucDefs/IoHwAb/IoHwAbPwmOutput"
    assert {p.findtext("Name"): p.findtext("Value") for p in pwm.findall("./Params/ParamDto")} == {
        "IoHwAbPwmDutyMin": "0", "IoHwAbPwmDutyMax": "32768", "IoHwAbDelay": "0"}
    ref = pwm.find("./Refs/RefDto")
    assert (ref.findtext("Name"), ref.findtext("Dest"), ref.findtext("Target")) == (
        "IoHwAbPwmChannelRef", "PwmChannel", "./KSTACK/Ecuc/Pwm/PwmChannelConfigSet/PwmChannel/PwmChannel_WiperPwm")
    fog = tops["DI_uC_IP1"]
    assert fog.findtext("DefinitionPath") == "/AUTOSAR/EcucDefs/IoHwAb/IoHwAbDigitalInput"
    params = {p.findtext("Name"): p.findtext("Value") for p in fog.findall("./Params/ParamDto")}
    assert params == {"IoHwAbActiveLevel": "IOHWAB_ACTIVE_LOW", "IoHwAbDebounceCount": "5"}
    ref = fog.find("./Refs/RefDto")
    assert (ref.findtext("Name"), ref.findtext("Dest"), ref.findtext("Target")) == (
        "IoHwAbDioChannelRef", "PortPin", "./KSTACK/Ecuc/Port/PortConfigSet/PortPin/PortPin_DI_uC_IP1")
    lamp = {p.findtext("Name"): p.findtext("Value") for p in tops["DO_uC_SEL_M2"].findall("./Params/ParamDto")}
    assert lamp == {"IoHwAbActiveLevel": "IOHWAB_ACTIVE_HIGH", "IoHwAbInitValue": "IOHWAB_INACTIVE"}
    sel_pad = tops["SEL_uC_M2"]
    assert sel_pad.findtext("DefinitionPath") == "/AUTOSAR/EcucDefs/IoHwAb/IoHwAbDigitalOutput"
    assert sel_pad.find("./Refs/RefDto/Target").text == "./KSTACK/Ecuc/Port/PortConfigSet/PortPin/PortPin_SEL_uC_M2"
    assert sel_pad.find("./Params/ParamDto") is None                    # nothing stated for it: K-Stack's defaults
    ai = {r.findtext("Name"): r.findtext("Target") for r in tops["WindowLhMotorSense"].findall("./Refs/RefDto")}
    assert ai == {"IoHwAbAdcGroupRef": "./KSTACK/Ecuc/Adc/AdcConfigSet/AdcHwUnit/AdcGroup/AdcGroup_ADC0",
                  "IoHwAbAdcChannelRef": "./KSTACK/Ecuc/Adc/AdcConfigSet/AdcHwUnit/AdcChannel/AdcChannel_ADC0_ANI2"}
    # pushed through the agent: each entry created, then its values and its references
    (tmp_path / "IoHwAb.xml").write_text(xml, encoding="utf-8")
    ops = kstack_agent_ops.ops_from_config(tmp_path)["operations"]
    assert {"op": "insert", "parent": "IoHwAb", "type": "IoHwAbDigitalInput", "name": "DI_uC_IP1"} in ops
    assert {"op": "ref", "path": "IoHwAb/DI_uC_IP1", "name": "IoHwAbDioChannelRef",
            "target": "./KSTACK/Ecuc/Port/PortConfigSet/PortPin/PortPin_DI_uC_IP1"} in ops
    first = ops.index({"op": "insert", "parent": "IoHwAb", "type": "IoHwAbDigitalInput", "name": "DI_uC_IP1"})
    assert all(ops.index(o) > first for o in ops if o.get("path") == "IoHwAb/DI_uC_IP1")


# ---- stages 3 and 4: interfaces and SWCs
def test_one_swc_per_feature_with_client_ports_to_iohwab_and_runnables():
    comps, interfaces, findings = ac.components(apps(), selection(), ac.channel_plan(selection(), PLAN))
    fog, win = comps
    assert fog["Name"] == "Front_Fog_Lamp_SWC" and win["Name"] == "Power_Window_SWC"
    req = {p["Name"]: p for p in fog["Requires"]}
    assert req["FogSwitch"]["InterfaceName"] == "IoHwAb_DigitalInput" and req["FogSwitch"]["IoHwAb"] == "DI_uC_IP1"
    assert req["Vehicle_speed"]["TypeName"] == "uint16" and {p["Name"]: p for p in win["Requires"]}["WindowLhMotorSense"]["TypeName"] == "sint32"
    assert req["LHFogLamp"]["InterfaceName"] == "IoHwAb_DigitalOutput" and req["LHFogLamp"]["Direction"] == 1
    assert req["Vehicle_speed"]["InterfaceName"] == "" and req["Vehicle_speed"]["Direction"] == 1
    assert [p["Name"] for p in fog["Provides"]] == ["FogLampActive"]
    assert [r["Symbol"] for r in fog["Runnables"]] == ["Front_Fog_Lamp_Init", "Front_Fog_Lamp_MainFunction"]
    assert fog["Runnables"][1]["MinimumStartInterval"] == "0.01 s"
    assert win["Runnables"][1]["MinimumStartInterval"] == "0.005 s"      # its analog input is sampled every 5 ms
    assert fog["Pims"] and not win["Pims"]                               # a state machine keeps its state
    assert {p["Name"]: p["InterfaceName"] for p in win["Requires"]}["WindowLhMotorSense"] == "IoHwAb_AnalogInput"
    assert [i["Name"] for i in interfaces] == ["IoHwAb_DigitalInput", "IoHwAb_DigitalOutput", "IoHwAb_AnalogInput", "IoHwAb_PwmOutput"]
    # a PWM output is an IoHwAb client port (K-Stack 0209), the duty a uint16 with 0x8000 = 100 %
    wiper = {p["Name"]: p for p in win["Requires"]}["WiperPwm"]
    assert (wiper["InterfaceName"], wiper["IoHwAb"], wiper["TypeName"], wiper["Direction"]) == ("IoHwAb_PwmOutput", "WiperPwm", "uint16", 1)
    pwm_if = next(i for i in interfaces if i["Name"] == "IoHwAb_PwmOutput")
    assert [(o["Name"], o["Args"][0]["Name"], o["Args"][0]["TypeName"]) for o in pwm_if["Operations"]] == [("Write", "DutyCycle", "uint16"), ("Read", "DutyCycle", "uint16")]
    # a network signal carries where it comes from, for signal.map; the .kpa does not
    assert (req["Vehicle_speed"]["Via"], req["Vehicle_speed"]["Signal"]) == ("can", "Vehicle speed")
    assert "Via" not in {p["Name"]: p for p in ac.kpa_component(fog)["Requires"]}["Vehicle_speed"]
    texts = {f["port"]: f["text"] for f in findings}
    assert "WiperPwm" not in texts and "not one of the finalized" in texts["Unknown_lamp"]


def test_port_validation_flags_bad_names_and_two_writers():
    comps = [{"Name": "A_SWC", "Provides": [{"Name": "Lamp"}], "Requires": [{"Name": "Mirror_FoldUnfold SW_RPort"}]},
             {"Name": "B_SWC", "Provides": [{"Name": "Lamp"}], "Requires": []}]
    got = {(f["port"], f["level"]) for f in ac.validate(comps)}
    assert ("Mirror_FoldUnfold SW_RPort", "error") in got and ("Lamp", "error") in got
    assert ac.c_ident("Mirror FoldUnfold SW") == "Mirror_FoldUnfold_SW" and ac.c_ident("2nd lamp") == "S_2nd_lamp"


def test_the_kpa_gets_the_swcs_and_keeps_what_k_stack_changed(tmp_path):
    ws, gen = tmp_path / "KStack", tmp_path / "gen"
    res = build_kstack_project(ws, "Body ECU", selection(), PLAN, [], gen, apps())
    assert {"IoHwAb", "Pwm", "Icu"} <= set(res["modules"])
    kpa = json.loads(res["kpa"].read_text(encoding="utf-8"))
    names = [c["Name"] for c in kpa["Composition"]["Components"]]
    assert names == ["Front_Fog_Lamp_SWC", "Power_Window_SWC"]
    # only K-Stack's own port keys go into the project file
    assert all(set(p) <= {"Name", "Direction", "InterfaceName", "InitValue"}
               for c in kpa["Composition"]["Components"] for p in c["Provides"] + c["Requires"])
    assert {"ShortName": "IoHwAb", "File": "Config/IoHwAb.xml"} in kpa["ModuleRefs"]
    # the engineer changes one SWC in K-Stack and adds one of their own; K-Stack synced network signals
    comp = kpa["Composition"]
    comp["Components"][0]["Runnables"][1]["MinimumStartInterval"] = "0.02 s"
    comp["Components"].append({"Name": "Mine_SWC", "Provides": [], "Requires": []})
    comp["NetworkSignals"] = [{"Name": "Sig_Speed"}]
    res["kpa"].write_text(json.dumps(kpa), encoding="utf-8")
    res = build_kstack_project(ws, "Body ECU", selection(), PLAN, [], gen, apps()[1:])
    comp = json.loads(res["kpa"].read_text(encoding="utf-8"))["Composition"]
    by = {c["Name"]: c for c in comp["Components"]}
    assert set(by) == {"Front_Fog_Lamp_SWC", "Power_Window_SWC", "Mine_SWC"}     # changed by hand: kept
    assert by["Front_Fog_Lamp_SWC"]["Runnables"][1]["MinimumStartInterval"] == "0.02 s"
    assert comp["NetworkSignals"] == [{"Name": "Sig_Speed"}]
    # a feature dropped that nobody changed is removed
    res = build_kstack_project(ws, "Body ECU", selection(), PLAN, [], gen, apps()[:1])
    by = {c["Name"]: c for c in json.loads(res["kpa"].read_text(encoding="utf-8"))["Composition"]["Components"]}
    assert set(by) == {"Front_Fog_Lamp_SWC", "Mine_SWC"}
    assert by["Front_Fog_Lamp_SWC"]["Runnables"][1]["MinimumStartInterval"] == "0.02 s"   # still the engineer's
    assert any("Front_Fog_Lamp_SWC was changed in K-Stack" in n for n in res["notes"])


def test_no_features_leaves_the_composition_alone(tmp_path):
    res = build_kstack_project(tmp_path / "K", "X", selection(), PLAN, [], tmp_path / "g")
    assert json.loads(res["kpa"].read_text(encoding="utf-8"))["Composition"]["Components"] == []
