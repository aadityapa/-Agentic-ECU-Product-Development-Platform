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
        {"op": "set", "path": "Port/PortGeneral", "name": "PortDevErrorDetect", "value": "True"},
        {"op": "insert", "parent": "Port/PortConfigSet", "type": "PortPin", "name": "PortPin_P10_2"},
        {"op": "set", "path": "Port/PortConfigSet/PortPin_P10_2", "name": "PortPinDirection", "value": "PORT_PIN_OUT"},
        {"op": "ref", "path": "Port/PortConfigSet/PortPin_P10_2", "name": "ClockRef", "target": "./KSTACK/Ecuc/Mcu/Clock"},
    ]
    assert ao.ops_from_config(tmp_path, ["CanIf"])["operations"] == []
