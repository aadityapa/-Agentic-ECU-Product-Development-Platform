"""Network descriptions and communication matrices: which node sends and receives each signal."""
import gzip
import io

import openpyxl

from app.services import network_scan, requirement_scan

DBC = b'''VERSION ""
BU_: VCU BMS MCU Cluster

BO_ 256 VCU_Torque: 8 VCU
 SG_ TorqueCmd : 0|16@1+ (0.1,0) [0|500] "Nm" MCU
 SG_ DriveMode : 16|4@1+ (1,0) [0|15] "" MCU,Cluster

BO_ 512 BMS_Status: 8 BMS
 SG_ SOC : 0|8@1+ (0.5,0) [0|100] "%" VCU,Cluster
'''

LDF = b'''LIN_description_file;
LIN_protocol_version = "2.1";
LIN_speed = 19.2 kbps;
Nodes {
  Master: VCU, 5 ms, 0.1 ms ;
  Slaves: SwitchPanel, Lamp ;
}
Signals {
  HornRequest: 1, 0, SwitchPanel, VCU ;
  LampCmd: 2, 0, VCU, Lamp ;
}
Frames {
  Switches: 0x10, SwitchPanel, 1 {
    HornRequest, 0 ;
  }
  LampFrame: 0x11, VCU, 1 {
    LampCmd, 0 ;
  }
}
'''


def _xlsx(sheets: dict[str, list[list]]) -> bytes:
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for title, rows in sheets.items():
        ws = wb.create_sheet(title)
        for r in rows:
            ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_dbc_gives_sender_and_receivers_per_signal_and_suggests_the_node():
    docs, _ = network_scan.scan([("Body.dbc", DBC)], "VCU - Vehicle Control Unit")
    d = docs[0]
    assert d.kind == "dbc" and d.bus == "CAN" and d.suggested == "VCU"
    assert {n.name: (n.tx, n.rx) for n in d.nodeList} == {"VCU": (2, 1), "BMS": (1, 0), "MCU": (0, 2), "Cluster": (0, 2)}
    assert [(s.name, s.message, s.sender, s.receivers) for s in d.signals][1] == ("DriveMode", "VCU_Torque", "VCU", ["MCU", "Cluster"])


def test_a_gzip_kdbc_and_an_ldf_are_read_the_same_way():
    docs, _ = network_scan.scan([("K_Body.kdbc", gzip.compress(b"KANDBCPROJECT v1\n---8<--- DBC ---8<---\n" + DBC)),
                                 ("Body.ldf", LDF)], "VCU")
    dbc, ldf = docs
    assert dbc.nodes[:2] == ["VCU", "BMS"]
    assert ldf.bus == "LIN" and ldf.suggested == "VCU"
    assert [(s.name, s.message, s.sender, s.receivers) for s in ldf.signals] == [
        ("HornRequest", "Switches", "SwitchPanel", ["VCU"]), ("LampCmd", "LampFrame", "VCU", ["Lamp"])]


def test_a_matrix_with_transmitter_and_receiver_columns():
    data = _xlsx({"CAN_Messages": [
        ["Message", "ID", "Signal", "Description", "Transmitter", "Receiver(s)"],
        ["VCU_Cmd", "0x101", "TorqueRequest", "Safety-relevant torque command (ASIL B), E2E protected", "VCU", "MCU"],
        ["", "", "ReadyLamp", "Ready to drive lamp", "VCU", "Cluster, BCM"],
        ["MCU_Fb", "0x201", "MotorSpeed", "Motor speed", "MCU", "VCU; Cluster"],
    ]})
    docs, sheets = network_scan.scan([("VCU_2W_Signal_Matrix.xlsx", data)], "VCU")
    d = docs[0]
    assert sheets == {"VCU_2W_Signal_Matrix.xlsx": {f"sheet CAN_Messages, row {i}": "net" for i in (2, 3, 4)}}
    assert d.kind == "matrix" and d.where == "CAN_Messages" and d.suggested == "VCU"
    assert [(s.name, s.message, s.sender, s.receivers) for s in d.signals] == [
        ("TorqueRequest", "VCU_Cmd", "VCU", ["MCU"]), ("ReadyLamp", "VCU_Cmd", "VCU", ["Cluster", "BCM"]),
        ("MotorSpeed", "MCU_Fb", "MCU", ["VCU", "Cluster"])]


def test_a_matrix_with_one_column_per_node_marked_s_and_r():
    data = _xlsx({"LIN Matrix": [
        ["Frame", "Signal", "VCU", "Lamp", "Switch Panel"],
        ["LampFrame", "LampCmd", "S", "R", ""],
        ["Switches", "HornRequest", "R", "", "S"],
    ]})
    docs, _ = network_scan.scan([("lin.xlsx", data)], "")
    d = docs[0]
    assert d.bus == "LIN"
    assert [(s.name, s.sender, s.receivers) for s in d.signals] == [("LampCmd", "VCU", ["Lamp"]), ("HornRequest", "Switch Panel", ["VCU"])]


def test_matrix_rows_are_not_asked_about_as_wired_inputs_and_outputs():
    data = _xlsx({
        "CAN_Messages": [
            ["Message", "Signal", "Description", "Type", "Transmitter", "Receiver"],
            ["VCU_Cmd", "Safety-relevant torque command (ASIL B), E2E protected", "x", "uint16", "VCU", "MCU"],
        ],
        "IO_List": [
            ["Signal name", "Type", "Pin"],
            ["Brake switch", "Digital input", "J1.4"],
            ["Throttle", "Analog input", "J1.5"],
        ],
    })
    out = requirement_scan.scan([("VCU_2W_Signal_Matrix.xlsx", data)], "VCU", fast=True)
    assert [s.name for s in out.signals] == ["Brake switch", "Throttle"]
    assert out.networks[0].signals[0].sender == "VCU"


def test_a_dbc_counts_as_one_can_bus_not_an_assumed_one():
    out = requirement_scan.scan([("Body.dbc", DBC), ("Body.ldf", LDF)], "VCU", fast=True)
    ev = {e.key: e for e in out.evidence}
    assert ev["can"].value == 1 and not ev["can"].assumed and "Body.dbc" in ev["can"].quote
    assert ev["lin"].value == 1 and not ev["lin"].assumed


def test_rows_without_a_node_are_this_ecus_own_inputs_outputs_and_internal_variables():
    data = _xlsx({"Signals": [
        ["Signal", "Type", "Transmitter", "Receiver"],
        ["TorqueCmd", "uint16", "VCU", "MCU"],
        ["MotorSpeed", "uint16", "MCU", ""],             # receiver not stated
        ["Brake switch", "Digital input", "", ""],       # physical input of this ECU
        ["Headlamp relay", "High-side output", "", ""],  # physical output of this ECU
        ["Ride mode state", "uint8", "", ""],            # internal variable
    ]})
    out = requirement_scan.scan([("VCU_2W_Signal_Matrix.xlsx", data)], "VCU", fast=True)
    net = out.networks[0]
    assert [s.name for s in net.signals] == ["TorqueCmd", "MotorSpeed"] and net.local == 3
    assert sorted((s.name, s.kind) for s in out.signals) == [("Brake switch", "di"), ("Headlamp relay", "hsOut")]
    assert out.internals == ["Ride mode state"]
