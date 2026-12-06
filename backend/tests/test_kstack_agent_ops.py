from app.generate import kstack_agent_ops as ao

PORT = """<?xml version="1.0" encoding="utf-8"?>
<ModuleDto><ShortName>Port</ShortName><Containers>
 <ContainerDto><ShortName>PortGeneral</ShortName><DefinitionPath /><IsList>false</IsList>
  <Params><ParamDto><Name>PortDevErrorDetect</Name><Kind>0</Kind><Value>True</Value></ParamDto>
          <ParamDto><Name>Unset</Name><Kind>0</Kind><Value /></ParamDto></Params><Refs /><Subs /></ContainerDto>
 <ContainerDto><ShortName>PortConfigSet</ShortName><DefinitionPath>/AUTOSAR/EcucDefs/Port/PortConfigSet</DefinitionPath><IsList>false</IsList><Params /><Refs />
  <Subs><ContainerDto><ShortName>PortPin_P10_2</ShortName><DefinitionPath>/AUTOSAR/EcucDefs/Port/PortConfigSet/PortContainer/PortPin</DefinitionPath><IsList>true</IsList>
    <Params><ParamDto><Name>PortPinDirection</Name><Kind>4</Kind><Value>PORT_PIN_OUT</Value></ParamDto></Params>
    <Refs><RefDto><Name>ClockRef</Name><Dest>X</Dest><Target>./KSTACK/Ecuc/Mcu/Clock</Target></RefDto><RefDto><Name>None</Name><Target /></RefDto></Refs><Subs /></ContainerDto></Subs>
 </ContainerDto></Containers></ModuleDto>"""


def test_the_configuration_ai_studio_wrote_becomes_operations_for_the_agent(tmp_path):
    (tmp_path / "Port.xml").write_text(PORT, encoding="utf-8")
    (tmp_path / "CanIf.xml").write_text(PORT.replace("Port", "CanIf"), encoding="utf-8")       # K-Stack builds this from the DBC
    out = ao.ops_from_config(tmp_path, ["Port", "CanIf"])
    assert out["modules"] == ["Port"] and not out["truncated"]
    assert out["operations"] == [
        {"op": "insert", "parent": "Port", "type": "PortGeneral", "name": "PortGeneral"},
        {"op": "set", "path": "Port/PortGeneral", "name": "PortDevErrorDetect", "value": "True"},
        {"op": "insert", "parent": "Port", "type": "PortConfigSet", "name": "PortConfigSet"},
        {"op": "insert", "parent": "Port/PortConfigSet", "type": "PortPin", "name": "PortPin_P10_2"},
        {"op": "set", "path": "Port/PortConfigSet/PortPin_P10_2", "name": "PortPinDirection", "value": "PORT_PIN_OUT"},
        {"op": "ref", "path": "Port/PortConfigSet/PortPin_P10_2", "name": "ClockRef", "target": "./KSTACK/Ecuc/Mcu/Clock"},
    ]
    assert ao.ops_from_config(tmp_path, ["CanIf"])["operations"] == []


GENERIC = """<?xml version="1.0" encoding="utf-8"?>
<ModuleDto><ShortName>{m}</ShortName><Containers>
 <ContainerDto><ShortName>{m}GeneralConfiguration</ShortName><DefinitionPath /><IsList>false</IsList>
  <Params><ParamDto><Name>{bad}</Name><Kind>0</Kind><Value>1</Value></ParamDto>{good}</Params><Refs /><Subs /></ContainerDto>
 {extra}</Containers></ModuleDto>"""


def test_made_up_parameters_are_not_sent_and_say_so(tmp_path):
    # what an older generic module file holds: Mcu "Device", Gpt "OsTickMs" are not AUTOSAR parameters
    (tmp_path / "Mcu.xml").write_text(GENERIC.format(m="Mcu", bad="Device", extra="",
        good="<ParamDto><Name>McuInitClock</Name><Kind>0</Kind><Value>True</Value></ParamDto>"), encoding="utf-8")
    (tmp_path / "Gpt.xml").write_text(GENERIC.format(m="Gpt", bad="OsTickMs", good="", extra=""), encoding="utf-8")
    out = ao.ops_from_config(tmp_path, ["Mcu", "Gpt"])
    assert {"op": "set", "path": "Mcu/McuGeneralConfiguration", "name": "McuInitClock", "value": "True"} in out["operations"]
    assert not any(o.get("name") in ("Device", "OsTickMs") for o in out["operations"])
    assert out["skipped"] == ["Mcu/McuGeneralConfiguration/Device", "Gpt/GptGeneralConfiguration/OsTickMs"]
    # a container with nothing left to send is not created
    assert not any(o["op"] == "insert" and o["name"] == "GptGeneralConfiguration" for o in out["operations"])


def test_a_container_is_created_under_its_real_parents_before_its_values(tmp_path):
    # GptChannel_Main written at the top of Gpt.xml, defined as Gpt/GptChannelConfigSet/GptChannelConfiguration
    chan = ("<ContainerDto><ShortName>GptChannel_Main</ShortName>"
            "<DefinitionPath>/AUTOSAR/EcucDefs/Gpt/GptChannelConfigSet/GptChannelConfiguration</DefinitionPath><IsList>true</IsList>"
            "<Params><ParamDto><Name>GptChannelMode</Name><Kind>4</Kind><Value>GPT_CH_MODE_CONTINUOUS</Value></ParamDto></Params>"
            "<Refs /><Subs /></ContainerDto>")
    (tmp_path / "Gpt.xml").write_text(GENERIC.format(m="Gpt", bad="OsTickMs", good="", extra=chan), encoding="utf-8")
    assert ao.ops_from_config(tmp_path, ["Gpt"])["operations"] == [
        {"op": "insert", "parent": "Gpt", "type": "GptChannelConfigSet", "name": "GptChannelConfigSet"},
        {"op": "insert", "parent": "Gpt/GptChannelConfigSet", "type": "GptChannelConfiguration", "name": "GptChannel_Main"},
        {"op": "set", "path": "Gpt/GptChannelConfigSet/GptChannel_Main", "name": "GptChannelMode", "value": "GPT_CH_MODE_CONTINUOUS"},
    ]
