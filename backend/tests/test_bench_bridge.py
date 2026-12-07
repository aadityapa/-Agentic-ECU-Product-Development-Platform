"""Karnex Bench Bridge (tools/bench_bridge/bench_bridge.py): only allowed origins, only paired pages, forwards to
vbs serve without an Origin header and with the VBS token, falls back to the vbs CLI, writes bench files only
into its own folder and keeps files changed on the PC. All on 127.0.0.1 with fakes."""
from __future__ import annotations

import base64
import http.client
import importlib.util
import json
import sys
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from tests.test_vbs import FAKE_VBS, _FakeServe, _free_port

_SPEC = importlib.util.spec_from_file_location("bench_bridge", Path(__file__).resolve().parents[2] / "tools" / "bench_bridge" / "bench_bridge.py")
bb = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(bb)

SITE = "https://aistudio.karnexgroup.com"
LOCAL = "http://localhost:4114"


def _req(port, method, path, origin=SITE, token=None, body=None):
    headers = {}
    if origin:
        headers["Origin"] = origin
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    c.request(method, path, body=data, headers=headers)
    r = c.getresponse()
    text = r.read()
    c.close()
    return r.status, dict(r.getheaders()), (json.loads(text) if text else None)


@pytest.fixture()
def bridge(tmp_path):
    _FakeServe.seen = []
    vbs_srv = ThreadingHTTPServer(("127.0.0.1", 0), _FakeServe)
    threading.Thread(target=vbs_srv.serve_forever, daemon=True).start()
    fake = tmp_path / "fake_vbs.py"
    fake.write_text(FAKE_VBS, encoding="utf-8")
    vbs = bb.Vbs(port=vbs_srv.server_address[1], token="vbs-secret", cli=[sys.executable, str(fake)])
    b = bb.Bridge(home=tmp_path / "home", root=tmp_path / "bench", vbs=vbs, approver=lambda code, origin: origin == SITE)
    srv = bb.make_server(b, 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1], b, vbs_srv
    srv.shutdown()
    try:
        vbs_srv.shutdown()
    except Exception:  # noqa: BLE001
        pass


def _pair(port, origin=SITE) -> str | None:
    st, _, start = _req(port, "POST", "/api/pair", origin, body={"client": "AI Studio"})
    assert st == 200 and len(start["code"]) == 6 and start["code"].isdigit()
    for _ in range(50):
        _, _, s = _req(port, "GET", f"/api/pair/{start['pairingId']}", origin)
        if s["status"] != "pending":
            return s.get("token")
        time.sleep(0.05)
    return None


def test_origins_and_pairing(bridge):
    port, b, _ = bridge
    st, h, _ = _req(port, "GET", "/api/hello", origin="https://evil.example")
    assert st == 403 and "Access-Control-Allow-Origin" not in h
    assert _req(port, "GET", "/api/hello", origin=None)[0] == 403
    assert _req(port, "OPTIONS", "/vbs/tools/vbs_info", origin="https://evil.example")[0] == 403
    st, h, _ = _req(port, "OPTIONS", "/vbs/tools/vbs_info")
    assert st == 204 and h["Access-Control-Allow-Origin"] == SITE and h["Access-Control-Allow-Private-Network"] == "true"
    st, _, hello = _req(port, "GET", "/api/hello")
    assert st == 200 and hello["paired"] is False and hello["vbs"]["reachable"] is True
    assert _req(port, "POST", "/vbs/tools/vbs_info", body={})[0] == 401          # not paired
    assert _req(port, "POST", "/files", body={"project": "x", "files": []})[0] == 401
    token = _pair(port)
    assert token and _req(port, "GET", "/api/hello", token=token)[2]["paired"] is True
    assert _req(port, "POST", "/vbs/tools/vbs_info", origin=LOCAL, token=token, body={})[0] == 401   # token is per origin
    assert _pair(port, LOCAL) is None                                              # refused on the PC
    assert token not in (b.home / "tokens.json").read_text()                       # kept hashed


def test_forwards_to_vbs_serve_without_origin_and_with_the_token(bridge):
    port, _, _ = bridge
    token = _pair(port)
    st, h, env = _req(port, "POST", "/vbs/tools/network_list", token=token, body={"project": "a.kvbs"})
    assert st == 200 and env == {"ok": True, "tool": "network_list", "result": {"args": {"project": "a.kvbs"}}} and h["X-Vbs-Via"] == "http"
    st, _, env = _req(port, "POST", "/vbs/tools/project_validate", token=token, body={"project": "a.kvbs"})
    assert st == 422 and env["error"]["code"] == "validation_failed"               # VBS's status and envelope pass through
    assert _req(port, "GET", "/vbs/health", token=token)[2]["via"] == "http"
    fwd = [s for s in _FakeServe.seen if s[0] == "POST"]
    assert fwd and all("Origin" not in hdr and hdr.get("Authorization") == "Bearer vbs-secret" for _, _, hdr, _ in fwd)
    assert _req(port, "POST", "/vbs/tools/..%2Fx", token=token, body={})[0] == 400
    assert _req(port, "POST", "/vbs/tools/vbs_info", token=token, body=[1])[0] == 400  # arguments are an object


def test_falls_back_to_the_cli_when_vbs_serve_is_down(bridge):
    port, b, vbs_srv = bridge
    token = _pair(port)
    vbs_srv.shutdown()
    vbs_srv.server_close()
    b.vbs.port = _free_port()
    st, h, env = _req(port, "POST", "/vbs/tools/network_list", token=token, body={"project": "a.kvbs"})
    assert st == 200 and h["X-Vbs-Via"] == "cli" and env["result"] == {"echo": {"project": "a.kvbs"}, "via": "cli"}
    st, _, env = _req(port, "POST", "/vbs/tools/project_get", token=token, body={"project": "x"})
    assert st == 404 and env["error"]["code"] == "not_found"
    assert _req(port, "GET", "/vbs/health", token=token)[2]["via"] == "cli"
    b.vbs.cli = []
    st, _, env = _req(port, "POST", "/vbs/tools/vbs_info", token=token, body={})
    assert st == 503 and env["error"]["code"] == "gui_unavailable"


def test_files_go_only_into_the_bridges_folder_and_edits_are_kept(bridge):
    port, b, _ = bridge
    token = _pair(port)
    enc = lambda t: base64.b64encode(t.encode()).decode()  # noqa: E731
    files = [{"path": "Databases/Vehicle.dbc", "base64": enc("BU_: A\n")}, {"path": "vbs_project_create.json", "base64": enc("{}")},
             {"path": "../evil.dbc", "base64": enc("x")}, {"path": "C:/Windows/x.dbc", "base64": enc("x")},
             {"path": "User/mine.dbc", "base64": enc("x")}, {"path": "Databases/run.exe", "base64": enc("x")}]
    st, _, out = _req(port, "POST", "/files", token=token, body={"project": "Truck/ABS..\\x", "files": files})
    folder = Path(out["folder"])
    assert st == 200 and folder.parts[-2:] == ("05_TestEnv", "VEH-SIM") and str(folder).startswith(str(b.root))
    assert sorted(out["written"]) == ["Databases/Vehicle.dbc", "vbs_project_create.json"] and len(out["refused"]) == 4
    (folder / "Databases" / "Vehicle.dbc").write_text("BU_: A B  // edited on the PC\n")
    files[0]["base64"] = enc("BU_: A C\n")
    files[1]["base64"] = enc('{"name": "new"}')
    _, _, out = _req(port, "POST", "/files", token=token, body={"project": "Truck/ABS..\\x", "files": files[:2]})
    assert out["kept"] == ["Databases/Vehicle.dbc"] and out["written"] == ["vbs_project_create.json"]
    assert "edited on the PC" in (folder / "Databases" / "Vehicle.dbc").read_text()
