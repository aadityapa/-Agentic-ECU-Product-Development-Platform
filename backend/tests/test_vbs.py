"""Karnex VBS (VEH-SIM): the client's three transports (fake HTTP server, fake vbs CLI and MCP), project_create's
arguments from a DBC, the update path that keeps what the engineer added in VBS, the service's run / plan / record,
the hosted fallback and the API. All offline."""
from __future__ import annotations

import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from app.generate import bench_db, vbs_project
from app.services import test_tools, vbs_client
from app.services.vbs_client import CliTransport, HttpTransport, McpTransport, VbsClient, VbsError
from tests.test_test_env import DBC, FakeVbs, _service, project  # noqa: F401 - the fixture

FAKE_VBS = r'''
import json, sys
args = sys.argv[1:]
if args[:1] == ["mcp"]:
    for line in sys.stdin:
        msg = json.loads(line)
        if msg.get("method") == "initialize":
            assert msg["params"]["protocolVersion"] == "2025-06-18"
            print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": {"protocolVersion": "2025-06-18", "capabilities": {}}}), flush=True)
        elif msg.get("method") == "tools/call":
            env = {"ok": True, "tool": msg["params"]["name"], "result": {"echo": msg["params"]["arguments"], "via": "mcp"}}
            print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": {"content": [{"type": "text", "text": json.dumps(env)}]}}), flush=True)
    sys.exit(0)
if args[:1] != ["call"] or len(args) != 3 or not args[2].startswith("@"):
    print("usage: vbs call <tool> @args.json", file=sys.stderr); sys.exit(2)
tool = args[1]
data = json.load(open(args[2][1:], encoding="utf-8"))
if tool == "project_get":
    print(json.dumps({"ok": False, "tool": tool, "error": {"code": "not_found", "message": "No such project", "hint": "Check the path", "details": None}}))
    sys.exit(1)
print("VBS 2.3 automation")
print(json.dumps({"ok": True, "tool": tool, "result": {"echo": data, "via": "cli"}}))
'''


def _free_port() -> int:
    import socket
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture()
def fake_vbs(tmp_path) -> list[str]:
    f = tmp_path / "fake_vbs.py"
    f.write_text(FAKE_VBS, encoding="utf-8")
    return [sys.executable, str(f)]


class _FakeServe(BaseHTTPRequestHandler):
    seen: list = []

    def log_message(self, *a):
        pass

    def _out(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.seen.append(("GET", self.path, dict(self.headers), None))
        if self.headers.get("Origin"):
            return self._out(403, {"ok": False, "error": {"code": "invalid_argument", "message": "browser"}})
        self._out(200, {"status": "ok"} if self.path == "/health" else {"tools": [{"name": "vbs_info"}]})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"null")
        self.seen.append(("POST", self.path, dict(self.headers), body))
        if self.headers.get("Origin"):
            return self._out(403, {"ok": False, "error": {"code": "invalid_argument", "message": "browser"}})
        tool = self.path.rsplit("/", 1)[-1]
        if tool == "project_validate":
            return self._out(422, {"ok": False, "tool": tool, "error": {"code": "validation_failed", "message": "CAN1 has no database",
                                                                         "hint": "Attach a DBC", "details": {"items": 1}}})
        self._out(200, {"ok": True, "tool": tool, "result": {"args": body}})


@pytest.fixture()
def serve():
    _FakeServe.seen = []
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _FakeServe)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1], _FakeServe.seen
    srv.shutdown()


# ------------------------------------------------------------------ transports
def test_http_transport_envelopes_token_and_no_origin(serve):
    port, seen = serve
    c = VbsClient(HttpTransport(port, token="s3cret-token"))
    assert c.transport.health()
    assert c.call("vbs_info") == {"args": {}}                       # always a body, at least {}
    with pytest.raises(VbsError) as e:
        c.call("project_validate", {"project": "x.kvbs"})
    assert e.value.code == "validation_failed" and e.value.hint == "Attach a DBC"
    env = c.envelope("not_a_tool")
    assert env["ok"] is False and env["error"]["code"] == "not_found"
    for _, _, headers, _ in seen:
        assert "Origin" not in headers and "origin" not in {k.lower() for k in headers}
        assert headers.get("Authorization") == "Bearer s3cret-token"
    assert seen[1][3] == {}


def test_the_catalogue_is_the_vbs_teams_57_tools_and_our_calls_fit_it():
    cat = {t["name"]: t for t in vbs_client.catalogue()}
    assert len(cat) == 57 and vbs_client.TOOLS == set(cat)
    a = vbs_project.project_create_args(_bench(), r"D:\x")["args"]
    props = cat["project_create"]["inputSchema"]["properties"]
    assert set(a) <= set(props)
    for key in ("networks", "systemVariables", "transmitNodes", "windows", "dashboards"):
        item_props = set(props[key]["items"]["properties"]) | {"autoLayoutColumns"}
        for item in a[key]:
            assert set(item) <= item_props, (key, set(item) - item_props)
    frame_props = set(props["transmitNodes"]["items"]["properties"]["frames"]["items"]["properties"])
    assert all(set(f) <= frame_props for n in a["transmitNodes"] for f in n["frames"])
    kinds = set(props["dashboards"]["items"]["properties"]["controls"]["items"]["properties"]["kind"]["enum"])
    assert {c["kind"] for d in a["dashboards"] for c in d["controls"]} <= kinds
    assert all(isinstance(v["initialValue"], str) for v in a["systemVariables"])
    assert all(w.get("network") for w in a["windows"] if w["kind"] == "stats")   # VBS needs a stats window's network


def test_default_port_is_5087_and_5086_is_refused(tmp_path):
    assert vbs_client.DEFAULT_PORT == 5087 and HttpTransport().port == 5087
    assert vbs_client.settings(tmp_path)["port"] == 5087
    assert test_tools.tool_spec("vehsim")["automation"]["port"] == 5087
    with pytest.raises(ValueError):
        vbs_client.save_settings(tmp_path, {"port": 5086})
    assert vbs_client.save_settings(tmp_path, {"port": 6001})["port"] == 6001


def test_unreachable_http(tmp_path):
    t = HttpTransport(1)            # nothing listens on port 1
    assert t.health() is False
    env = VbsClient(t).envelope("vbs_info")
    assert env["error"]["code"] == "unreachable" and "vbs serve" in env["error"]["hint"]


def test_cli_transport_with_a_fake_vbs(fake_vbs):
    c = VbsClient(CliTransport(fake_vbs))
    assert c.call("network_list", {"project": "a.kvbs"}) == {"echo": {"project": "a.kvbs"}, "via": "cli"}
    env = c.envelope("project_get", {"project": "nope.kvbs"})
    assert env["error"] == {"code": "not_found", "message": "No such project", "hint": "Check the path", "details": None}
    bad = VbsClient(CliTransport([*fake_vbs, "extra"]))          # a usage error: exit 2, no envelope
    env = bad.envelope("vbs_info")
    assert env["ok"] is False and env["error"]["code"] == "invalid_argument" and "usage" in env["error"]["message"]


def test_mcp_transport_with_a_fake_vbs(fake_vbs):
    c = VbsClient(McpTransport(fake_vbs))
    assert c.call("vbs_info", {"a": 1}) == {"echo": {"a": 1}, "via": "mcp"}


def test_pick_prefers_http_then_cli(tmp_path, serve, fake_vbs, monkeypatch):
    monkeypatch.delenv("ECU_HOSTED", raising=False)
    port, _ = serve
    vbs_client.save_settings(tmp_path, {"port": port})
    assert vbs_client.pick(tmp_path, fresh=True).via == "http"
    vbs_client.save_settings(tmp_path, {"port": _free_port()})
    monkeypatch.setattr(vbs_client, "find_exe", lambda d: "C:/x/vbs.exe")
    assert vbs_client.pick(tmp_path, fresh=True).via == "cli"
    monkeypatch.setattr(vbs_client, "find_exe", lambda d: "")
    assert vbs_client.pick(tmp_path, fresh=True) is None
    monkeypatch.setenv("ECU_HOSTED", "1")
    assert vbs_client.pick(tmp_path, fresh=True) is None


def test_token_is_kept_on_the_server_and_only_its_end_is_shown(tmp_path, monkeypatch):
    monkeypatch.delenv("KARNEX_VBS_TOKEN", raising=False)
    info = vbs_client.set_token(tmp_path, "abcd-efgh-1234")
    assert info == {"set": True, "source": "AI Studio", "last4": "1234"}
    assert (tmp_path / "_admin" / "vbs.token").read_text() == "abcd-efgh-1234" and vbs_client.token(tmp_path) == "abcd-efgh-1234"
    assert vbs_client.set_token(tmp_path, "")["set"] is False


def test_reading_vbs_info_and_hardware_list():
    assert vbs_client.license_of({"license": {"status": "Unlicensed"}})["state"] == "not-licensed"
    assert vbs_client.license_of({"license": {"status": "Licensed", "edition": "Pro"}})["state"] == "licensed"
    assert vbs_client.info_of({"version": {"app": "2.0.1"}})["version"] == "2.0.1"
    ifs = vbs_client.interfaces_of([{"vendor": "PEAK", "device": "PCAN-USB", "channel": 1}])
    assert ifs[0]["ports"][0]["hardware"] == {"vendor": "PEAK", "device": "PCAN-USB", "channel": 1}
    assert ifs[-1]["id"] == "vbs:virtual" and ifs[-1]["ports"][0]["hardware"] == "virtual"


# vbs_info as Karnex VBS 1.0.50 answers it on DESKTOP-G736Q05 (2026-12-08): no "version" key.
REAL_VBS_INFO = {
    "product": "Karnex VBS", "automationVersion": "1.0.0", "host": "OneShot", "projectExtension": ".kvbs",
    "protocols": ["CAN", "CAN FD", "LIN"], "widgetKinds": ["Gauge", "Slider"],
    "license": {"valid": True, "status": "Active", "mode": "Subscription", "edition": "Pro", "licensedTo": "Karnex",
                "expiry": "2027-01-07", "daysRemaining": 30, "features": "All",
                "headline": "Pro — Subscription (30 days 15 hrs left)"},
    "gui": {"automationAvailable": False, "pipe": "KarnexVbs.Automation"},
    "headlessSimulation": {"running": False},
}


def test_real_vbs_info_answer():
    inf = vbs_client.info_of(REAL_VBS_INFO)
    assert inf["version"] == "1.0.0" and inf["automationVersion"] == "1.0.0" and inf["running"] is False
    lic = inf["license"]
    assert lic["state"] == "licensed" and lic["daysLeft"] == 30
    assert lic["text"].startswith("Pro — Subscription (30 days 15 hrs left)") and "2027-01-07" in lic["text"]
    # older shapes keep working
    assert vbs_client.license_of({"license": {"valid": False, "status": "Expired"}})["state"] == "not-licensed"
    assert vbs_client.license_of({"license": {"status": "Evaluation", "daysLeft": 3}})["daysLeft"] == 3
    assert vbs_client.info_of({"version": "2.0", "automationVersion": "1.0.0"})["version"] == "2.0"


def test_installer_version_shown_with_the_automation_version_beside_it():
    from app.services import test_tool_adapters
    test_tool_adapters._DETECT.clear()
    row = {"id": "vehsim", "found": True, "version": "1.0.50", "source": "registry", "path": r"C:\Program Files\Karnex VBS\KarnexVbs.exe"}
    out = test_tool_adapters.with_vbs(row, FakeVbs({"vbs_info": REAL_VBS_INFO, "hardware_list": []}))
    assert out["version"] == "1.0.50" and out["automationVersion"] == "1.0.0" and out["status"] == "ok"
    assert out["source"] == "registry · vbs_info (http)" and out["license"]["state"] == "licensed"
    assert out["vbs"]["running"] is False
    # hosted site through the Bench Bridge: the server's scan is not the PC's; the automation version is all there is
    for r in ({"id": "vehsim", "found": False, "version": ""}, row):
        out = test_tool_adapters.with_vbs(r, None, info=REAL_VBS_INFO, hardware=[], via="Bench Bridge")
        assert out["version"] == "1.0.0" and out["status"] == "ok" and out["source"] == "vbs_info (Bench Bridge)"


# VbsAgent API v1 /api/hello (docs/vbs/VbsAgent-Browser-Access.md): the product release and the automation version
VBSAGENT_HELLO = {
    "product": "Karnex VBS", "agent": "VbsAgent", "version": "1.0.51", "automationVersion": "1.0.0", "api": 1,
    "paired": True, "licensed": True,
    "license": {"valid": True, "status": "Active", "edition": "Pro", "expiry": "2027-01-07", "daysRemaining": 30,
                "headline": "Pro — Subscription (30 days left)"},
    "gui": {"running": True},
}


def test_vbsagent_hello_is_read_like_vbs_info():
    from app.services import test_tool_adapters
    inf = vbs_client.info_of(VBSAGENT_HELLO)
    assert inf["version"] == "1.0.51" and inf["automationVersion"] == "1.0.0" and inf["running"] is True
    assert inf["license"]["state"] == "licensed" and inf["license"]["daysLeft"] == 30
    assert inf["license"]["text"].startswith("Pro — Subscription (30 days left)")
    # hosted site, reported by the page from VbsAgent: the product version is range-checked, the automation beside it
    for r in ({"id": "vehsim", "found": False, "version": ""},
              {"id": "vehsim", "found": True, "version": "1.0.50", "source": "registry"}):
        out = test_tool_adapters.with_vbs(r, None, info=VBSAGENT_HELLO, hardware=None, via="VbsAgent")
        assert out["version"] == "1.0.51" and out["automationVersion"] == "1.0.0" and out["status"] == "ok"
        assert out["source"] == "hello (VbsAgent)" and out["license"]["state"] == "licensed"
        assert out["vbs"]["running"] is True and out["interfaces"][-1]["id"] == "vbs:virtual"
    # a hello not paired yet still says what is installed; an unlicensed one says so
    out = test_tool_adapters.with_vbs({"id": "vehsim", "found": False}, None,
                                      info={**VBSAGENT_HELLO, "paired": False, "licensed": False,
                                            "license": {"valid": False, "status": "Expired"}}, via="VbsAgent")
    assert out["version"] == "1.0.51" and out["license"]["state"] == "not-licensed"


def test_installer_folder_and_uninstall_entry_give_the_product_version(tmp_path):
    inst = tmp_path / "Karnex VBS"
    inst.mkdir()
    (inst / "KarnexVbs.exe").write_bytes(b"MZ")
    (inst / "vbs.exe").write_bytes(b"MZ")
    reg = [{"name": "Karnex VBS version 1.0.50", "version": "1.0.50", "location": str(inst) + "\\", "icon": ""}]
    nob = {"pf": [], "drive": [], "home": []}
    res = test_tools.scan(tmp_path / "data", registry=reg, vector=[], bases=nob)
    v = next(t for t in res["tools"] if t["id"] == "vehsim")
    assert v["found"] and v["version"] == "1.0.50" and v["status"] == "ok" and v["source"] == "registry"
    assert Path(v["path"]).parent == inst
    # without the Uninstall entry: found in {pf}/Karnex VBS (the installer's folder)
    res = test_tools.scan(tmp_path / "data", registry=[], vector=[], bases={"pf": [str(tmp_path)], "drive": [], "home": []})
    v = next(t for t in res["tools"] if t["id"] == "vehsim")
    assert v["found"] and Path(v["path"]).parent == inst


def test_file_version_source_is_read_when_listed(tmp_path, monkeypatch):
    from app.services import ide_detect
    exe = tmp_path / "Tool" / "tool.exe"
    exe.parent.mkdir()
    exe.write_bytes(b"MZ")
    monkeypatch.setattr(ide_detect, "_file_version", lambda p: "1.0.0" if p == str(exe) else "")
    spec = {"exe": ["tool.exe"], "folders": [str(tmp_path / "Tool")], "versionFrom": ["registry", "file", "folder"]}
    assert ide_detect._locate(spec, [], "", bases={"pf": [], "drive": [], "home": []})["version"] == "1.0.0"
    assert vbs_client.DEFAULT_EXE.endswith(r"Program Files\Karnex VBS\vbs.exe")


# ------------------------------------------------------------------ project_create from a DBC
def _bench() -> dict:
    d = bench_db.dbc(DBC)
    ecus = [{"name": n, "channel": "CAN0", "kind": "CAN", "dut": n == "ABS", "role": "real" if n == "ABS" else "simulate",
             "messages": [m for m in d["messages"] if m["sender"] == n]} for n in d["nodes"]]
    dut = [{"name": s["name"], "message": m["name"], "channel": "CAN0", "unit": s["unit"], "min": bench_db.phys_range(s)[0],
            "max": bench_db.phys_range(s)[1], "values": s["values"], "size": s["size"]}
           for m in d["messages"] if m["sender"] == "ABS" for s in m["signals"]]
    return {"project": "Truck ABS", "dut": "ABS", "ecus": ecus, "dutSignals": dut,
            "channels": [{"name": "CAN0", "kind": "CAN", "bitrate": 500000, "dataBitrate": None, "port": "VN1630 ch1",
                          "hardware": {"vendor": "Vector", "device": "VN1630", "channel": 1},
                          "databases": [{"name": "Vehicle_CAN.dbc", "kind": "dbc", "text": DBC}]}]}


def test_project_create_args_from_a_dbc():
    out = vbs_project.project_create_args(_bench(), r"D:\Bench\05_TestEnv\VEH-SIM")
    a = out["args"]
    assert a["name"] == "Truck_ABS" and a["folder"] == r"D:\Bench\05_TestEnv\VEH-SIM"
    net = a["networks"][0]
    assert net == {"protocol": "Can", "name": "CAN0", "databases": [r"D:\Bench\05_TestEnv\VEH-SIM\Databases\Vehicle_CAN.dbc"],
                   "hardware": {"vendor": "Vector", "device": "VN1630", "channel": 1}, "baudrate": 500000}
    nodes = {n["name"]: n for n in a["transmitNodes"]}
    assert set(nodes) == {"ESC", "CLU"}                                     # the ECU under test is real
    esc = nodes["ESC"]["frames"][0]
    assert esc == {"message": "ESC_Status", "periodMs": 20, "signals": {"ESC_Mode": 2}}
    assert nodes["CLU"]["frames"][0]["periodMs"] == 0                      # no cycle time in the DBC: not cyclic
    dash = {d["name"]: d for d in a["dashboards"]}
    kinds = {c["text"]: c["kind"] for c in dash["ESC (simulated)"]["controls"]}
    assert kinds == {"ESC sending": "Toggle", "ESC_Active": "Toggle", "ESC_Mode": "Segmented", "ESC_YawRate": "Slider"}
    first = dash["ESC (simulated)"]["controls"][0]
    assert first["bind"] == {"type": "sysvar", "variable": "Bench_ESC::NodeOn"}
    assert {"name": "Bench_ESC::NodeOn", "type": "Int", "initialValue": "1", "min": 0, "max": 1,
            "comment": "1 = ESC sends, 0 = stopped"} in a["systemVariables"]
    bench = {c["text"]: c["kind"] for c in dash["Bench dashboard"]["controls"]}
    assert bench == {"ABS_Fault": "ValueDisplay", "ABS_WheelSpeedFL": "Gauge"}
    assert dash["Bench dashboard"]["controls"][0]["bind"] == {"type": "signal", "network": "CAN0", "message": "ABS_Status", "signal": "ABS_Fault"}
    assert [w["kind"] for w in a["windows"]] == ["trace", "stats", "graph", "signals", "log"]
    assert a["windows"][1] == {"kind": "stats", "title": "Bus statistics CAN0", "network": "CAN0"}
    assert a["windows"][2]["signals"] == [{"network": "CAN0", "message": "ABS_Status", "signal": "ABS_WheelSpeedFL"}]
    # value tables and booleans
    assert vbs_project.writable_kind({"name": "G", "size": 3, "values": {i: str(i) for i in range(6)}}) == "Dropdown"
    assert vbs_project.writable_kind({"name": "B", "size": 1, "values": {}}) == "Toggle"
    assert vbs_project.display_kind({"name": "MIL_Lamp", "size": 1, "values": {}}) == "Telltale"
    assert vbs_project.display_kind({"name": "Door", "size": 2, "values": {0: "Closed", 1: "Open"}}) == "Led"
    smoke = vbs_project.smoke_signal(_bench())
    assert smoke["signal"] == "ESC_YawRate" and smoke["network"] == "CAN0"


def _current() -> dict:
    """project_get detail:full of a project the engineer changed in VBS."""
    return {"project": {
        "networks": [{"name": "CAN0", "protocol": "Can", "baudrate": 250000, "databases": [{"path": r"D:\x\Databases\Vehicle_CAN.dbc"}]},
                     {"name": "CAN9", "protocol": "Can", "baudrate": 500000, "databases": []}],
        "systemVariables": [{"namespace": "Bench_ESC", "name": "NodeOn"}, {"name": "Mine::Mode"}],
        "transmitNodes": [{"network": "CAN0", "name": "ESC", "frames": [{"message": "ESC_Status", "periodMs": 50}]},
                          {"network": "CAN0", "name": "MyNode", "frames": []}],
        "windows": [{"title": "Trace", "kind": "trace"}, {"title": "My graph", "kind": "graph"}],
        "dashboards": [{"name": "ESC (simulated)", "controls": [{"kind": "Slider", "bind": {"type": "signal", "message": "ESC_Status", "signal": "ESC_YawRate"}}]},
                       {"name": "My dash", "controls": []}],
    }}


def test_update_keeps_what_the_engineer_added_and_changed():
    desired = vbs_project.project_create_args(_bench(), r"D:\x")["args"]
    sent = {"net:CAN0#baudrate": 500000, "frame:CAN0|ESC|ESC_Status#periodMs": 20}
    plan = vbs_project.update_plan(r"D:\x\Truck_ABS.kvbs", desired, _current(), sent)
    tools = [o["tool"] for o in plan["ops"]]
    assert not any(t.endswith("_remove") or t == "project_create" for t in tools)
    assert "network_update" not in tools and "tx_frame_update" not in tools      # both changed in VBS: kept
    assert any("bit rate" in k for k in plan["kept"]) and any("cycle time" in k for k in plan["kept"])
    assert ("tx_node_add", "CLU") in [(o["tool"], o["arguments"].get("name")) for o in plan["ops"]]
    added = {o["arguments"]["text"] for o in plan["ops"] if o["tool"] == "panel_control_add"}
    assert added == {"ESC sending", "ESC_Active", "ESC_Mode"}                     # ESC_YawRate is there already
    assert {o["arguments"]["name"] for o in plan["ops"] if o["tool"] == "dashboard_create"} == {"CLU (simulated)", "Bench dashboard"}
    assert {o["arguments"]["title"] for o in plan["ops"] if o["tool"] == "window_add"} == {"Bus statistics CAN0", "ABS key signals", "ABS signals", "Logging"}
    assert [o["arguments"]["name"] for o in plan["ops"] if o["tool"] == "sysvar_define"] == ["Bench_CLU::NodeOn"]
    assert "database_attach" not in tools
    assert all(o["arguments"]["project"] == r"D:\x\Truck_ABS.kvbs" for o in plan["ops"])
    assert set(plan["yours"]) == {"network CAN9", "node MyNode", "window My graph", "dashboard My dash"}
    # the studio's own values, unchanged in VBS since it sent them, are updated
    plan = vbs_project.update_plan("p.kvbs", desired, _current(), {"net:CAN0#baudrate": 250000, "frame:CAN0|ESC|ESC_Status#periodMs": 50})
    ups = {o["tool"]: o["arguments"] for o in plan["ops"] if o["tool"] in ("network_update", "tx_frame_update")}
    assert ups["network_update"]["baudrate"] == 500000 and ups["tx_frame_update"]["periodMs"] == 20


def test_report_of():
    r = vbs_project.report_of({"validation": {"errors": [{"code": "PANEL-2", "message": "unknown variable"}], "warnings": ["no hardware"]}})
    assert r["ok"] is False and r["errors"] == 1 and r["warnings"] == 1 and r["items"][0]["code"] == "PANEL-2"


# ------------------------------------------------------------------ the service
def _vbs(project_store: dict) -> FakeVbs:
    def get(args):
        if args["project"] in project_store:
            return project_store[args["project"]]
        return VbsError("not_found", "No such project", "Check the path")

    def create(args):
        path = str(Path(args["folder"]) / (args["name"] + ".kvbs"))
        Path(path).write_text("{}")
        project_store[path] = {"networks": [{"name": n["name"], "baudrate": n.get("baudrate"), "databases": n["databases"]} for n in args["networks"]],
                               "transmitNodes": args["transmitNodes"], "windows": args["windows"],
                               "dashboards": args["dashboards"] + [{"name": "Engineer's dash", "controls": []}],
                               "systemVariables": args["systemVariables"]}
        return {"path": path, "validation": {"errors": [], "warnings": [{"message": "CAN0 runs on virtual hardware"}]}}

    return FakeVbs({"vbs_info": {"version": "2.3.1", "license": {"status": "Licensed"}}, "hardware_list": {"hardware": []},
                    "project_get": get, "project_create": create,
                    "project_validate": {"ok": True, "errors": [], "warnings": []},
                    "gui_status": lambda a: {"running": True, "project": next(iter(project_store), "")}})


def test_service_creates_then_updates_through_vbs(project, tmp_path, monkeypatch):
    p, ws = project
    store: dict = {}
    vbs = _vbs(store)
    svc, _ = _service(ws, tmp_path, client=vbs, monkeypatch=monkeypatch)
    svc.set_settings(p.id, {"tool": "vehsim"})
    out = svc.vbs_run(p.id, "project")
    assert out["ok"] and [r["tool"] for r in out["results"]] == ["project_create", "project_validate", "gui_open_project"]
    args = next(a for t, a in vbs.calls if t == "project_create")
    assert Path(args["folder"]).parts[-2:] == ("05_TestEnv", "VEH-SIM")
    assert Path(args["networks"][0]["databases"][0]).is_file()                 # the files were written first
    v = out["view"]["vbs"]
    assert v["project"].endswith("Truck_ABS.kvbs") and v["report"]["ok"] is True and v["lastVia"] == "http"
    # the engineer adds a dashboard and changes a cycle time in VBS; the next update keeps both
    path = v["project"]
    next(n for n in store[path]["transmitNodes"] if n["name"] == "ESC")["frames"][0]["periodMs"] = 99
    vbs.calls.clear()
    out = svc.vbs_run(p.id, "project")
    tools = [t for t, _ in vbs.calls]
    assert "project_create" not in tools and not any(t.endswith("_remove") for t in tools)
    assert "tx_frame_update" not in tools and any("cycle time" in k for k in out["view"]["vbs"]["kept"])
    assert "dashboard Engineer's dash" in out["view"]["vbs"]["yours"]
    # step 4: hardware_map per channel ("virtual" for a desk run)
    plan = svc.vbs_plan(p.id, "hardware")
    assert plan["ops"] == [{"tool": "hardware_map", "arguments": {"project": path, "network": "CAN0", "hardware": "virtual"},
                            "why": "CAN0 on Virtual CAN1", "key": "hw:CAN0"}]
    rec = svc.vbs_record(p.id, "hardware", [{"tool": "hardware_map", "key": "hw:CAN0", "ok": True, "result": {}}])
    assert rec["ok"]
    from app.services.test_env_service import TestEnvError
    with pytest.raises(TestEnvError):
        svc.vbs_record(p.id, "hardware", [])                                    # no plan in flight


def test_failed_create_writes_nothing_and_shows_the_error(project, tmp_path, monkeypatch):
    p, ws = project
    vbs = FakeVbs({"vbs_info": {"version": "2.3.1"}, "hardware_list": [],
                   "project_get": VbsError("not_found", "no"),
                   "project_create": VbsError("validation_failed", "CAN0: database not found", "Check the path")})
    svc, _ = _service(ws, tmp_path, client=vbs, monkeypatch=monkeypatch)
    svc.set_settings(p.id, {"tool": "vehsim"})
    out = svc.vbs_run(p.id, "project")
    assert not out["ok"] and [r["tool"] for r in out["results"]] == ["project_create"]
    assert out["failed"][0]["code"] == "validation_failed" and out["failed"][0]["hint"] == "Check the path"
    assert out["view"]["vbs"]["project"] == ""


def test_hosted_site_goes_through_the_bridge(project, tmp_path, monkeypatch):
    p, ws = project
    svc, inst = _service(ws, tmp_path, client=None, monkeypatch=monkeypatch)
    svc.set_settings(p.id, {"tool": "vehsim"})
    monkeypatch.setenv("ECU_HOSTED", "1")
    inst["hosted"] = True
    for t in inst["tools"]:
        t["status"] = "unknown"
    v = svc.view(p.id)
    assert v["locked"] and v["vbs"]["route"] == "bridge" and v["vbs"]["token"] is None
    assert v["vbs"]["command"] == "vbs call project_create @vbs_project_create.json"
    args = json.loads(svc.vbs_create_file(p.id))
    assert args["folder"] == "." and args["networks"][0]["databases"] == ["Databases/Vehicle_CAN.dbc"]
    from app.services.test_env_service import TestEnvError
    with pytest.raises(TestEnvError):
        svc.vbs_run(p.id, "project")
    # the page reports what the Bench Bridge's VBS said: the steps open
    v = svc.vbs_detected(p.id, {"version": "2.3.1", "license": {"status": "Licensed"}}, {"hardware": []})
    assert not v["locked"] and v["tool"]["source"] == "vbs_info (Bench Bridge)" and v["tool"]["license"]["state"] == "licensed"
    assert v["vbs"]["bridge"]["reportedVia"] == "Bench Bridge"
    # VbsAgent's /api/hello, reported by the page, replaces it
    v = svc.vbs_detected(p.id, VBSAGENT_HELLO, None, "VbsAgent")
    assert v["tool"]["source"] == "hello (VbsAgent)" and v["tool"]["version"] == "1.0.51" and v["vbs"]["bridge"]["reportedVia"] == "VbsAgent"
    v = svc.vbs_detected(p.id, {"version": "2.3.1", "license": {"status": "Licensed"}}, {"hardware": []})
    b = svc.vbs_bundle(p.id)
    assert {"Databases/Vehicle_CAN.dbc", "vbs_project_create.json", "README.md"} <= {f["path"] for f in b["files"]}
    plan = svc.vbs_plan(p.id, "project", r"C:\Users\eng\Documents\Karnex AI Studio\Bench\Truck ABS\05_TestEnv\VEH-SIM", None)
    assert plan["ops"][0]["tool"] == "project_create" and plan["after"][0]["tool"] == "project_validate"
    assert plan["ops"][0]["arguments"]["networks"][0]["databases"][0].startswith("C:\\Users\\eng")
    rec = svc.vbs_record(p.id, "project", [
        {"tool": "project_create", "ok": True, "via": "bridge", "result": {"path": "C:/b/Truck_ABS.kvbs"}},
        {"tool": "project_validate", "ok": True, "result": {"errors": [], "warnings": []}}])
    assert rec["view"]["vbs"]["project"] == "C:/b/Truck_ABS.kvbs" and rec["view"]["vbs"]["lastVia"] == "bridge"


def test_vbs_api(project, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.api import test_env as api
    from app.main import app

    p, ws = project
    monkeypatch.delenv("KARNEX_VBS_TOKEN", raising=False)
    vbs = _vbs({})
    svc, _ = _service(ws, tmp_path, client=vbs, monkeypatch=monkeypatch)
    svc.data_dir = tmp_path / "data"
    app.dependency_overrides[api.get_service] = lambda: svc
    try:
        c = TestClient(app)
        c.put(f"/api/projects/{p.id}/test-env", json={"tool": "vehsim"})
        assert c.get("/api/test-env/vbs").json()["reachable"] is True
        r = c.put("/api/test-env/vbs/token", json={"token": "my-long-secret"})
        assert r.json()["token"] == {"set": True, "source": "AI Studio", "last4": "cret"} and "my-long-secret" not in r.text
        assert c.post("/api/test-env/vbs/call", json={"tool": "rm_rf", "arguments": {}}).status_code == 404
        env = c.post("/api/test-env/vbs/call", json={"tool": "vbs_info", "arguments": {}}).json()
        assert env["ok"] and env["result"]["version"] == "2.3.1" and env["via"] == "http"
        assert c.put("/api/test-env/vbs/settings", json={"port": 5086}).status_code == 400
        r = c.post(f"/api/projects/{p.id}/test-env/vbs/run", json={"action": "project"})
        assert r.status_code == 200 and r.json()["ok"]
        r = c.get(f"/api/projects/{p.id}/test-env/vbs/project-create.json")
        assert r.status_code == 200 and json.loads(r.content)["folder"] == "."
        assert c.post(f"/api/projects/{p.id}/test-env/vbs/plan", json={"action": "nope"}).status_code == 409
    finally:
        app.dependency_overrides.clear()
