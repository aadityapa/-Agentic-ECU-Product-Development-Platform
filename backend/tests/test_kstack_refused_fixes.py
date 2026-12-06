"""What made K-Stack refuse about 1,000 values of a real TC4D7 run, and that it no longer happens."""
from __future__ import annotations

import gzip
import xml.etree.ElementTree as ET

from app.generate import hw_verify, kstack_agent_ops, kstack_expect, kstack_inputs_fix
from app.generate.kstack_hw_project import SKELETON, skeleton_xml
from app.generate.kstack_port import dio_channels, dio_pending, dio_xml, is_network_pin, pad_port, port_xml
from app.models.workspace import PortPinPlan
from app.services import peripheral_settings as ps


def row(pad, label, signal="X", direction="OUT", mode="GPIO", mcu=""):
    return PortPinPlan(mcuPin=mcu or pad, pad=pad, signal=signal, label=label, direction=direction, mode=mode,
                       role="channel", used=True, kind="hsOut")


# ---- 1. no made-up parameters in the module files
def test_module_files_hold_only_autosar_containers_and_no_made_up_values(tmp_path):
    for mod in ("Mcu", "Gpt", "Wdg", "Adc", "Pwm", "Spi", "Icu", "Lin", "CanTrcv", "Eth"):
        xml = skeleton_xml(mod)
        root = ET.fromstring(xml)
        tops = [c.findtext("ShortName") for c in root.findall("./Containers/ContainerDto")]
        assert tops == list(SKELETON[mod])
        assert all(c.findtext("DefinitionPath") == f"/AUTOSAR/EcucDefs/{mod}/{c.findtext('ShortName')}"
                   for c in root.findall("./Containers/ContainerDto"))
        assert root.find(".//ParamDto") is None
        for bad in ("Device", "ClockSource", "Channels", "ChannelCount", "Resolution", "Polarity", "IdleState",
                    "OsTickMs", "<Name>Mode</Name>", "Signals", "GeneralConfiguration</ShortName>\n      <DefinitionPath />"):
            assert bad not in xml, (mod, bad)
        (tmp_path / f"{mod}.xml").write_text(xml, encoding="utf-8")
    # nothing in them to send: K-Stack keeps its own device data
    assert kstack_agent_ops.ops_from_config(tmp_path)["operations"] == []


# ---- 2. a channel added by the peripheral settings sits under its real parent, which is added if missing
def test_a_new_channel_gets_its_parent_container_first(tmp_path):
    cfg = tmp_path / "Config"
    cfg.mkdir()
    (cfg / "Gpt.xml").write_text(skeleton_xml("Gpt").replace(
        "<ShortName>GptChannelConfigSet</ShortName>", "<ShortName>Other</ShortName>").replace(
        "/Gpt/GptChannelConfigSet<", "/Gpt/Other<"), encoding="utf-8")
    f = ps.ModuleFile(cfg, "Gpt", {})
    f.add_container("GptChannelConfigSet", "GptChannel_Main",
                    "/AUTOSAR/EcucDefs/Gpt/GptChannelConfigSet/GptChannelConfiguration", "Main", "")
    f.save({})
    root = ET.parse(cfg / "Gpt.xml").getroot()
    sets = [c for c in root.findall("./Containers/ContainerDto") if c.findtext("ShortName") == "GptChannelConfigSet"]
    assert len(sets) == 1 and sets[0].findtext("DefinitionPath") == "/AUTOSAR/EcucDefs/Gpt/GptChannelConfigSet"
    assert [c.findtext("ShortName") for c in sets[0].findall("./Subs/ContainerDto")] == ["GptChannel_Main"]


# ---- 3. Dio and Port: K-Stack's names (board signal of each pad, as in its own Port.xml / Dio.xml), by port, no bus wires
def test_dio_channels_are_named_per_pad_grouped_by_port_and_skip_bus_wires():
    plan = [row("P02.0", "HW_Drl", "DO_uC_SEL_M4"), row("P02.5", "HW_Drl", "DO_uC_M4_1"), row("P10.3", "HW_Drl", "DO_uC_M4_2"),
            row("P14.1", "HW_Horn", "DO_uC_7"), row("P20.0", "VCU_EV_Powertrain_CAN_H", "CAN2_H"),
            row("P20.1", "CAN0_STB", "CAN0_STB"), row("Z9", "HW_TurnL", "DO_uC_3")]
    chans = {c["name"]: c for c in dio_channels(plan)}
    assert set(chans) == {"DO_uC_SEL_M4", "DO_uC_M4_1", "DO_uC_M4_2", "DO_uC_7", "CAN0_STB", "DO_uC_3"}
    assert (chans["DO_uC_M4_2"]["port"], chans["DO_uC_M4_2"]["bit"]) == (10, 3)
    assert chans["DO_uC_3"]["port"] is None and [c["pad"] for c in dio_pending(plan)] == ["Z9"]
    root = ET.fromstring(dio_xml(plan))
    ports = {p.findtext("ShortName"): [c.findtext("ShortName") for c in p.findall("./Subs/ContainerDto")]
             for p in root.iter("ContainerDto") if (p.findtext("ShortName") or "").startswith("DioPort_")}
    assert ports == {"DioPort_P02": ["DioChannel_DO_uC_SEL_M4", "DioChannel_DO_uC_M4_1"],
                     "DioPort_P10": ["DioChannel_DO_uC_M4_2"], "DioPort_P14": ["DioChannel_DO_uC_7"],
                     "DioPort_P20": ["DioChannel_CAN0_STB"]}
    # one board signal on two pads: each channel carries its pad
    assert [c["name"] for c in dio_channels([row("P02.0", "A", "FB"), row("P02.1", "B", "FB")])] == ["FB_P02_0", "FB_P02_1"]
    # S32K pads keep the engineer's names
    assert dio_channels([row("PTB3", "HW_Horn", "DO_3")])[0]["name"] == "HW_Horn"
    assert is_network_pin(row("P1.0", "LIN1")) and not is_network_pin(row("P1.0", "HW_WSS_FR"))
    assert pad_port("PTB12") == (1, 12, "PTB") and pad_port("Z9") is None
    # a TC4D7 ball through the BGA-292 package table
    assert pad_port("L1") == (0, 0, "P00") and pad_port("A6") == (13, 3, "P13") and pad_port("T9") is None


def test_port_pins_carry_k_stacks_names_and_leave_the_id_of_a_ball_to_k_stack():
    plan = [row("A6", "HW_Drl", "DO_uC_SEL_M4"),
            PortPinPlan(mcuPin="T9", pad="T9", signal="ADC_In_uC_M4_1", kind="ai", mode="EVADC_G3CH1", muxSignal="EVADC_G3CH1", direction="IN"),
            PortPinPlan(mcuPin="T13", pad="T13", signal="PWM_OUT_M4", kind="pwmOut", mode="GTM_TOUT12", muxSignal="GTM_TOUT12"),
            row("P02.5", "HW_Horn", "DO_uC_7")]
    root = ET.fromstring(port_xml("high", plan, "LFBGA292"))
    pins = {c.findtext("ShortName"): {p.findtext("Name"): p.findtext("Value") for p in c.findall("./Params/ParamDto")}
            for c in root.iter("ContainerDto") if (c.findtext("ShortName") or "").startswith("PortPin_")}
    assert set(pins) == {"PortPin_DO_uC_SEL_M4", "PortPin_ADC_In_uC_M4_1", "PortPin_PWM_OUT_M4", "PortPin_DO_uC_7"}
    assert pins["PortPin_DO_uC_SEL_M4"]["PortPinId"] == "3" and pins["PortPin_DO_uC_7"]["PortPinId"] == "5"   # A6 = P13.3
    ball = ET.fromstring(port_xml("high", [row("Z9", "HW_Drl", "DO_uC_SEL_M4")], "LFBGA292"))
    assert not next(p.findtext("Value") for p in ball.iter("ParamDto") if p.findtext("Name") == "PortPinId")   # not in the table
    assert [pins[n]["PortPinMode"] for n in ("PortPin_DO_uC_SEL_M4", "PortPin_ADC_In_uC_M4_1", "PortPin_PWM_OUT_M4")] == ["GPIO", "ANALOG", "PERIPHERAL"]


def test_dio_is_sent_port_first_then_channel(tmp_path):
    (tmp_path / "Dio.xml").write_text(dio_xml([row("P02.5", "HW_Horn", "DO_uC_7")]), encoding="utf-8")
    ops = kstack_agent_ops.ops_from_config(tmp_path, ["Dio"])["operations"]
    inserts = [(o["parent"], o["type"], o["name"]) for o in ops if o["op"] == "insert"]
    assert ("Dio/DioConfig", "DioPort", "DioPort_P02") in inserts
    assert ("Dio/DioConfig/DioPort_P02", "DioChannel", "DioChannel_DO_uC_7") in inserts
    assert {"op": "set", "path": "Dio/DioConfig/DioPort_P02/DioChannel_DO_uC_7", "name": "DioChannelId", "value": "5"} in ops


# ---- 5. Mcu: a reference point at 0 Hz is an error only when a driver uses it
def test_a_clock_reference_point_at_zero_matters_only_when_a_driver_uses_it():
    C = hw_verify.Container
    base = "Mcu/McuModuleConfiguration/McuClockSettingConfig_0/"
    snap = {"Mcu": [C(base[:-1], "McuClockSettingConfig", "McuClockSettingConfig_0", {}),
                    C(base + "McuClockReferencePoint_CAN", "McuClockReferencePoint", "McuClockReferencePoint_CAN", {"McuClockReferencePointFrequency": "0"}),
                    C(base + "McuClockReferencePoint_BACKUP_PLL1", "McuClockReferencePoint", "McuClockReferencePoint_BACKUP_PLL1", {"McuClockReferencePointFrequency": "0"})],
            "Can": [C("Can/CanConfigSet/CanController_CAN0", "CanController", "CanController_CAN0", {},
                      {"CanCpuClockRef": "/" + base + "McuClockReferencePoint_CAN"})]}
    res = hw_verify.Result()
    hw_verify._clock(res, snap, "TC4D7XP")
    sev = {f["item"]: f for f in res.findings if f["parameter"] == "McuClockReferencePointFrequency"}
    assert sev["McuClockReferencePoint_CAN"]["severity"] == "error" and "Can" in sev["McuClockReferencePoint_CAN"]["note"]
    assert sev["McuClockReferencePoint_BACKUP_PLL1"]["severity"] == "warning"


# ---- 5 and 6. K-Stack's .kdbc (gzip-compressed DBC) is read, and repeated names are made unique in it
A = 'BU_: VCU TCU\nBO_ 2031 Diag_TCU_PhysResp: 8 TCU\n SG_ D : 0|64@1+ (1,0) [0|0] "" VCU\nBO_ 256 Body_Sts: 8 VCU\n'
B = 'BU_: VCU TCU\nBO_ 2031 Diag_TCU_PhysResp: 8 TCU\n SG_ D : 0|64@1+ (1,0) [0|0] "" VCU\nBO_ 300 Pt_Sts: 8 VCU\n'


def test_kdbc_files_are_read_and_their_diagnostic_messages_get_one_name_per_bus(tmp_path):
    (tmp_path / "a.kdbc").write_bytes(gzip.compress(A.encode()))
    (tmp_path / "b.kdbc").write_bytes(gzip.compress(B.encode()))
    copies, notes = kstack_inputs_fix.unique_copies(tmp_path, {"a.kdbc": "CAN0", "b.kdbc": "CAN1"})
    assert list(copies) == ["b.kdbc"]
    data = copies["b.kdbc"].read_bytes()
    assert data[:2] == b"\x1f\x8b"                               # still K-Stack's format
    assert "BO_ 2031 Diag_TCU_PhysResp_CAN1: 8 TCU" in gzip.decompress(data).decode()
    text, packed = kstack_inputs_fix.db_text((tmp_path / "a.kdbc").read_bytes())
    assert packed and "Body_Sts" in text
    exp = kstack_expect.dbc(text, "VCU")
    assert exp["readable"] and exp["nodeListed"] and 0x7EF in exp["ids"] and not exp["notes"]
    unread = kstack_expect.dbc("not a database", "VCU")
    assert not unread["readable"] and not unread["nodeListed"] and unread["ids"] == []


def test_sending_skips_values_that_are_not_autosar_parameters():
    assert kstack_agent_ops.is_autosar_param("Mcu", "McuInitClock")
    assert not any(kstack_agent_ops.is_autosar_param(m, p) for m, p in (
        ("Mcu", "Device"), ("Mcu", "ClockSource"), ("Adc", "Channels"), ("Adc", "ChannelCount"), ("Adc", "Resolution"),
        ("Pwm", "Polarity"), ("Pwm", "IdleState"), ("Gpt", "OsTickMs"), ("Wdg", "Mode"), ("Spi", "Signals")))


def test_the_page_gets_what_identifies_each_assigned_pin(tmp_path):
    from app.generate.kstack_port import port_xml
    plan = [row("A6", "HW_Drl", "DO_uC_SEL_M4"), row("P02.5", "HW_Horn", "DO_uC_7")]
    (tmp_path / "Port.xml").write_text(port_xml("high", plan, "LFBGA292"), encoding="utf-8")
    pins = kstack_agent_ops.port_pins(tmp_path, plan)
    # K-Stack's default pin of the ball's port pin (A6 = P13.3), renamed to the requirement's name
    assert pins[0] == {"name": "PortPin_DO_uC_SEL_M4", "rename": "PortPin_HW_Drl", "pad": "A6", "port": "P13_3",
                       "keys": ["DO_uC_SEL_M4", "A6", "HW_Drl", "P13_3"], "use": "gpio", "function": "", "direction": "OUT"}
    assert pins[1]["keys"] == ["DO_uC_7", "P02.5", "HW_Horn", "P02_5"] and pins[1]["rename"] == "PortPin_HW_Horn"


def test_a_missing_dio_channel_is_added_only_under_its_own_pads_port():
    C = hw_verify.Container
    from app.models.ecu_select import EcuSelection, HardwareSetup, IoRequirement, RequirementSignal
    horn = RequirementSignal(id="HW_Horn", name="HW_Horn", kind="hsOut", document="m.xlsx", quote="row 3", source="table",
                             spec={"type": "Smart high-side 7 A"})
    sel = EcuSelection(projectId="p", ecuNo=21, ecuName="VCU", category="Body", requirement=IoRequirement(), variantId="high",
                       variantName="High", mcu="TC4D7XP", hardware=HardwareSetup(signals=[horn]))
    plan = [row("P02.5", "HW_Horn", "DO_uC_7")]
    snap = {"Dio": [C("Dio/DioConfig/DioPort_P00", "DioPort", "DioPort_P00", {"DioPortId": "0"}),
                    C("Dio/DioConfig/DioPort_P02", "DioPort", "DioPort_P02", {"DioPortId": "2"})]}
    res = hw_verify.check(sel, plan, snap)
    fix = next(f for f in res.findings if f["module"] == "Dio")["fix"]
    assert fix == {"op": "insert", "parent": "Dio/DioConfig/DioPort_P02", "type": "DioChannel", "name": "DioChannel_DO_uC_7"}
    ball = hw_verify.check(sel, [row("Z9", "HW_Horn", "DO_uC_7")], snap)
    f = next(f for f in ball.findings if f["module"] == "Dio")
    assert f["severity"] == "warning" and "fix" not in f


def test_the_page_gets_the_dio_channel_of_every_gpio_pad_with_its_port_pin():
    plan = [row("A6", "HW_Drl", "DO_uC_SEL_M4"), row("P02.5", "HW_Horn", "DO_uC_7"), row("P20.0", "CAN_H", "CAN2_H")]
    asks = kstack_agent_ops.dio_asks(plan, {"A6": "PortPin_DO_uC_SEL_M4", "P02.5": "PortPin_DO_uC_7"})
    assert [(a["name"], a["portPin"], a["port"]) for a in asks] == [
        ("DioChannel_DO_uC_SEL_M4", "PortPin_DO_uC_SEL_M4", [13, 3, "P13"]), ("DioChannel_DO_uC_7", "PortPin_DO_uC_7", [2, 5, "P02"])]


def test_the_page_gets_the_adc_channel_of_every_analog_signal_from_its_mapped_pad():
    tc4 = PortPinPlan(mcuPin="T9", pad="T9", signal="ADC_In_uC_M4_1", label="HW_KL30_Volt", kind="ai", role="channel", used=True,
                      mode="AN12", muxSignal="AN12", direction="IN")
    rl = PortPinPlan(mcuPin="80", pad="P80", signal="ANI_uC_IN_1", label="HW_APS1_Volt", kind="ai", role="channel", used=True,
                     mode="ANI2", muxSignal="ANI2", direction="IN")
    asks = kstack_agent_ops.adc_asks([tc4, rl, row("A6", "HW_Drl", "DO_uC_SEL_M4")], {"T9": "PortPin_ADC_In_uC_M4_1"})
    assert [(a["signal"], a["name"], a["unit"], a["portPin"]) for a in asks] == [
        ("HW_KL30_Volt", "", "", "PortPin_ADC_In_uC_M4_1"), ("HW_APS1_Volt", "AdcChannel_ADC0_ANI2", "ADC0", "")]
    assert asks[0]["keys"][:2] == ["AN12", "ADC_In_uC_M4_1"]


def test_the_updated_hsis_table_carries_the_requirement_names_and_port_pins():
    from app.generate.kstack_port import hsis_csv, hsis_with_requirement
    plan = [row("L1", "HW_BrakeLamp", "LS_DO_uC_15"), row("A6", "HW_Drl", "DO_uC_SEL_M4"), row("A7", "HW_Drl", "DO_uC_SEL_M2"),
            PortPinPlan(mcuPin="L2", pad="L2", signal="LS_DO_uC_16", used=False, direction="OUT")]
    rows = hsis_with_requirement(plan)
    assert rows[0] | {} == {"ball": "L1", "portPin": "P00_0", "name": "HW_BrakeLamp", "hsisSignal": "LS_DO_uC_15", "usedAs": "",
                            "description": "", "direction": "Output", "kstackPin": "PortPin_HW_BrakeLamp", "connector": ""}
    # one requirement signal on two pads: each pin also carries its board signal
    assert [r["kstackPin"] for r in rows[1:3]] == ["PortPin_HW_Drl_DO_uC_SEL_M4", "PortPin_HW_Drl_DO_uC_SEL_M2"]
    assert rows[3]["name"] == "LS_DO_uC_16" and rows[3]["kstackPin"] == "" and rows[3]["portPin"] == "P00_1"
    assert hsis_csv(plan).splitlines()[1].startswith("L1,P00_0,HW_BrakeLamp,LS_DO_uC_15")
