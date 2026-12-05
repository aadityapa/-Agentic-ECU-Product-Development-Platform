"""What the network files ask of K-Stack, value by value."""
from app.generate import kstack_expect

DBC = '''VERSION ""
BU_: VCU CLU TCU

BO_ 768 VCU_Clu1: 8 VCU
 SG_ VCU_DispSpd : 0|8@1+ (1,0) [0|255] "km/h" CLU,TCU
 SG_ VCU_PwrGauge : 40|8@1- (1,0) [-100|100] "%" CLU

BO_ 1024 CLU_Req: 8 CLU
 SG_ CLU_Mode : 16|3@1+ (1,0) [0|7] "" VCU
 SG_ CLU_Other : 19|1@1+ (1,0) [0|1] "" TCU

BO_ 1041 TCU_Sts: 4 TCU
 SG_ TCU_Time : 0|32@0+ (1,0) [0|1] "s" CLU

BO_ 2566844926 Ext_Msg: 8 VCU
 SG_ Ext_Sig : 0|8@1+ (1,0) [0|255] "" CLU

BA_DEF_ BO_  "GenMsgSendType" ENUM  "Cyclic","OnEvent";
BA_ "Baudrate" 500000;
BA_ "BusType" "CAN";
BA_ "GenMsgCycleTime" BO_ 768 100;
BA_ "GenMsgSendType" BO_ 768 0;
BA_ "GenMsgSendType" BO_ 1024 1;
'''

LDF = '''LIN_description_file;
LIN_speed = 19.2 kbps;
Nodes { Master: VCU, 5 ms, 0.1 ms; Slaves: LSW, RSW; }
Frames {
  LSW_Frm: 0x10, LSW, 2 { LSW_Btn, 0; }
  VCU_Cmd: 17, VCU, 4 { VCU_Lamp, 0; }
}
'''


def test_dbc_lists_what_this_ecu_sends_and_receives():
    out = kstack_expect.dbc(DBC, "VCU")
    assert out["bitrate"] == 500000 and out["busType"] == "CAN" and out["notes"] == []
    by = {m["name"]: m for m in out["messages"]}
    assert set(by) == {"VCU_Clu1", "CLU_Req", "Ext_Msg"}                    # TCU_Sts is between other nodes
    tx = by["VCU_Clu1"]
    assert (tx["id"], tx["dlc"], tx["tx"], tx["cycleMs"], tx["sendType"], tx["extended"]) == (0x300, 8, True, 100, "Cyclic", False)
    assert tx["signals"][1] == {"name": "VCU_PwrGauge", "start": 40, "size": 8, "little": True, "signed": True}
    rx = by["CLU_Req"]
    assert not rx["tx"] and rx["cycleMs"] is None and rx["sendType"] == "OnEvent"
    assert [s["name"] for s in rx["signals"]] == ["CLU_Mode"]               # only the signal addressed to this ECU
    assert by["Ext_Msg"]["extended"] and by["Ext_Msg"]["id"] == 2566844926 & 0x1FFFFFFF
    assert kstack_expect.dbc(DBC, "XYZ")["notes"]                           # a node the database does not have


def test_ldf_lists_speed_and_frames():
    out = kstack_expect.ldf(LDF, "VCU")
    assert out["bitrate"] == 19200
    assert out["frames"] == [
        {"name": "LSW_Frm", "id": 0x10, "publisher": "LSW", "length": 2, "tx": False, "master": True},
        {"name": "VCU_Cmd", "id": 17, "publisher": "VCU", "length": 4, "tx": True, "master": True}]
