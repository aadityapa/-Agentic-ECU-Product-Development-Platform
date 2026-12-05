from app.generate import kstack_inputs_fix as fix

A = 'BO_ 2000 Diag_Req: 8 VCU\n SG_ D : 0|64@1+ (1,0) [0|0] "" SKM\nBO_ 256 Body_Sts: 8 VCU\n'
B = 'BO_ 2000 Diag_Req: 8 TESTER\n SG_ D : 0|64@1+ (1,0) [0|0] "" VCU\nBO_ 300 Only_Here: 8 VCU\n'


def test_a_message_name_used_on_two_buses_gets_the_channel_in_k_stacks_copy(tmp_path):
    (tmp_path / "a.dbc").write_text(A)
    (tmp_path / "b.dbc").write_text(B)
    copies, notes = fix.unique_copies(tmp_path, {"a.dbc": "CAN0", "b.dbc": "CAN1"})
    # the files of the engineer are not touched; K-Stack reads a copy of the one that repeats a name
    assert (tmp_path / "a.dbc").read_text() == A and (tmp_path / "b.dbc").read_text() == B
    assert list(copies) == ["b.dbc"] and copies["b.dbc"] == tmp_path / "_kstack" / "b.dbc"
    text = copies["b.dbc"].read_text()
    assert "BO_ 2000 Diag_Req_CAN1: 8 TESTER" in text and "Only_Here:" in text
    assert len(notes) == 1 and "CAN1" in notes[0]


NM = """<M><ShortName>CanNmChannel_CAN0</ShortName><S><ShortName>CanNmTxPdu</ShortName></S>
<ShortName>CanNmChannel_CAN2</ShortName><S><ShortName>CanNmTxPdu</ShortName></S></M>"""
PDUR = "<Target>./KSTACK/Ecuc/CanNm/CanNmConfigSet/CanNmChannel/CanNmTxPdu/CanNmTxPdu</Target>\n" * 2
TP = "<ParamDto>\n <Name>RxNodeAddress</Name>\n <Kind>5</Kind>\n <Meta />\n</ParamDto>"
DCM = ("<RefDto><Name>DcmDsl_ServiceTabel</Name>\n<Dest>DcmDsdServiceTable</Dest>\n<Target />\n</RefDto>"
       "<ShortName>DcmDsdServiceTable</ShortName>\n<DefinitionPath>/AUTOSAR/EcucDefs/Dcm/DcmConfigSet/DcmDsd/DcmDsdServiceTable</DefinitionPath>")


def test_repair_completes_what_the_sync_leaves_open_and_only_once(tmp_path):
    cfg, inp = tmp_path / "Config", tmp_path / "Input"
    cfg.mkdir(), inp.mkdir()
    (cfg / "CanNm.xml").write_text(NM), (cfg / "PduR.xml").write_text(PDUR), (cfg / "LinTp.xml").write_text(TP), (cfg / "Dcm.xml").write_text(DCM)
    (inp / "l.ldf").write_text("Node_attributes { LSW { configured_NAD = 0x0A ; } }")
    notes = fix.repair_config(cfg, inp)
    assert len(notes) == 3
    assert "CanNmTxPdu_CAN0" in (cfg / "CanNm.xml").read_text() and "CanNmTxPdu_CAN2" in (cfg / "CanNm.xml").read_text()
    assert (cfg / "PduR.xml").read_text().split("\n")[:2] == [
        "<Target>./KSTACK/Ecuc/CanNm/CanNmConfigSet/CanNmChannel/CanNmTxPdu/CanNmTxPdu_CAN0</Target>",
        "<Target>./KSTACK/Ecuc/CanNm/CanNmConfigSet/CanNmChannel/CanNmTxPdu/CanNmTxPdu_CAN2</Target>"]
    assert "<Value>10</Value>" in (cfg / "LinTp.xml").read_text()
    assert "<Target>./KSTACK/Ecuc/Dcm/DcmConfigSet/DcmDsd/DcmDsdServiceTable/DcmDsdServiceTable</Target>" in (cfg / "Dcm.xml").read_text()
    assert fix.repair_config(cfg, inp) == []
