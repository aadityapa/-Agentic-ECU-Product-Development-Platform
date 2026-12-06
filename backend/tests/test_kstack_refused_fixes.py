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
            row("P20.1", "CAN0_STB", "CAN0_STB"), row("A11", "HW_TurnL", "DO_uC_3")]
    chans = {c["name"]: c for c in dio_channels(plan)}
    assert set(chans) == {"DO_uC_SEL_M4", "DO_uC_M4_1", "DO_uC_M4_2", "DO_uC_7", "CAN0_STB", "DO_uC_3"}
    assert (chans["DO_uC_M4_2"]["port"], chans["DO_uC_M4_2"]["bit"]) == (10, 3)
    assert chans["DO_uC_3"]["port"] is None and [c["pad"] for c in dio_pending(plan)] == ["A11"]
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
    assert pad_port("PTB12") == (1, 12, "PTB") and pad_port("B7") is None


def test_port_pins_carry_k_stacks_names_and_leave_the_id_of_a_ball_to_k_stack():
    plan = [row("A6", "HW_Drl", "DO_uC_SEL_M4"),
            PortPinPlan(mcuPin="T9", pad="T9", signal="ADC_In_uC_M4_1", kind="ai", mode="EVADC_G3CH1", muxSignal="EVADC_G3CH1", direction="IN"),
            PortPinPlan(mcuPin="T13", pad="T13", signal="PWM_OUT_M4", kind="pwmOut", mode="GTM_TOUT12", muxSignal="GTM_TOUT12"),
            row("P02.5", "HW_Horn", "DO_uC_7")]
    root = ET.fromstring(port_xml("high", plan, "LFBGA292"))
    pins = {c.findtext("ShortName"): {p.findtext("Name"): p.findtext("Value") for p in c.findall("./Params/ParamDto")}
            for c in root.iter("ContainerDto") if (c.findtext("ShortName") or "").startswith("PortPin_")}
    assert set(pins) == {"PortPin_DO_uC_SEL_M4", "PortPin_ADC_In_uC_M4_1", "PortPin_PWM_OUT_M4", "PortPin_DO_uC_7"}
    assert not pins["PortPin_DO_uC_SEL_M4"]["PortPinId"] and pins["PortPin_DO_uC_7"]["PortPinId"] == "5"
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
