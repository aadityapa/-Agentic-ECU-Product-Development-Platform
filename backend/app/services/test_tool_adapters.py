"""One interface per test tool for the Test Environment & HIL tab: `TestToolAdapter`.

  detect()                      the installation row (version, range, licence, bus interfaces)
  files(bench)                  the project files to write under 05_TestEnv/<Tool>/
  create_project(bench, root)   what the tool needs beyond the files (VEH-SIM: the agent's project)
  set_channels / set_panels / set_io_map   push one part again

CANoe works from files plus build_cfg.py (COM automation, run on the PC). VEH-SIM talks to a local
VEH-SIM agent whose proposed API mirrors K-Stack's local agent:
  GET /api/hello, POST /api/pair, GET /api/license, GET /api/hardware, POST /api/projects,
  POST /api/projects/{id}/networks, PUT /api/projects/{id}/io-map, PUT /api/projects/{id}/panels,
  POST /api/projects/{id}/tests/import
TODO(VEH-SIM): every endpoint above is a proposal; the real API is not confirmed yet. Whatever the agent
does, veh_sim_project.json holds the same content, so nothing is lost when the agent is not there.
"""
from __future__ import annotations

import json
import subprocess
import sys
import urllib.error
import urllib.request
from abc import ABC, abstractmethod
from pathlib import Path

from app.generate import test_env
from app.services import test_tools


class HttpClient:
    """The smallest HTTP client: request(method, url, body) -> (status, data). 0 = not reachable."""

    def __init__(self, timeout: float = 3.0):
        self.timeout = timeout

    def request(self, method: str, url: str, body=None) -> tuple[int, object]:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:  # noqa: S310 - localhost agent
                text = r.read().decode("utf-8", errors="replace")
                return r.status, (json.loads(text) if text.strip() else None)
        except urllib.error.HTTPError as e:
            return e.code, None
        except (urllib.error.URLError, OSError, ValueError):
            return 0, None


class TestToolAdapter(ABC):
    __test__ = False            # not a pytest class
    tool_id = ""
    folder = ""

    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)

    def detect(self) -> dict | None:
        inst = test_tools.installations(self.data_dir)
        return next((t for t in inst.get("tools", []) if t["id"] == self.tool_id), None)

    @abstractmethod
    def files(self, bench: dict) -> dict[str, bytes]: ...

    @abstractmethod
    def create_project(self, bench: dict, root: Path) -> dict: ...

    @abstractmethod
    def set_channels(self, project: str, channels: list[dict]) -> dict: ...

    @abstractmethod
    def set_panels(self, project: str, panels: list[dict]) -> dict: ...

    @abstractmethod
    def set_io_map(self, project: str, io_map: list[dict]) -> dict: ...


class CanoeAdapter(TestToolAdapter):
    tool_id, folder = "canoe", "CANoe"

    def files(self, bench: dict) -> dict[str, bytes]:
        return test_env.canoe_files(bench)

    def create_project(self, bench: dict, root: Path) -> dict:
        return {"steps": ["CAPL nodes, panels, system variables and databases written.",
                          "Run build_cfg.py (Build CANoe configuration) on the PC with CANoe to make the .cfg."]}

    # CANoe takes channels, panels and the I/O map from bench.json when build_cfg.py runs
    def set_channels(self, project: str, channels: list[dict]) -> dict:
        return {"ok": True, "via": "bench.json"}

    def set_panels(self, project: str, panels: list[dict]) -> dict:
        return {"ok": True, "via": "bench.json"}

    def set_io_map(self, project: str, io_map: list[dict]) -> dict:
        return {"ok": True, "via": "SysVars/Bench.vsysvar"}

    def build_cfg_command(self, root: Path) -> list[str]:
        return [sys.executable, str(root / "build_cfg.py")]

    def run_build_cfg(self, root: Path) -> dict:
        """Starts build_cfg.py on this PC; its output goes to build_cfg.log."""
        script = root / "build_cfg.py"
        if not script.is_file():
            return {"started": False, "message": "Create the CANoe project first."}
        log = root / "build_cfg.log"
        with open(log, "w", encoding="utf-8") as out:
            subprocess.Popen(self.build_cfg_command(root), cwd=str(root), stdout=out, stderr=subprocess.STDOUT)  # noqa: S603
        return {"started": True, "log": str(log), "message": "CANoe is building the configuration; see build_cfg.log."}


class VehSimAdapter(TestToolAdapter):
    """TODO(VEH-SIM): endpoints and payloads are the proposed API, not confirmed."""
    tool_id, folder = "vehsim", "VEH-SIM"

    def __init__(self, data_dir: Path, client: HttpClient | None = None, base_url: str = ""):
        super().__init__(data_dir)
        spec = test_tools.tool_spec("vehsim", data_dir) or {}
        self.base = (base_url or spec.get("agent", {}).get("url") or "http://127.0.0.1:5095").rstrip("/")
        self.client = client or HttpClient()

    def _call(self, method: str, path: str, body=None) -> tuple[int, object]:
        return self.client.request(method, self.base + path, body)

    def hello(self) -> dict | None:
        status, data = self._call("GET", "/api/hello")                      # TODO(VEH-SIM)
        return data if status == 200 and isinstance(data, dict) else None

    def pair(self, code: str) -> bool:
        status, _ = self._call("POST", "/api/pair", {"code": code})          # TODO(VEH-SIM)
        return status == 200

    def license(self) -> dict:
        status, data = self._call("GET", "/api/license")                     # TODO(VEH-SIM)
        if status != 200 or not isinstance(data, dict):
            return {"state": "unknown", "text": "The VEH-SIM agent did not answer."}
        state = str(data.get("state") or data.get("status") or "").lower()
        return {"state": state if state in ("licensed", "evaluation", "not-licensed") else "unknown",
                "text": data.get("message", "") or state or "unknown", "daysLeft": data.get("daysLeft")}

    def hardware(self) -> list[dict]:
        status, data = self._call("GET", "/api/hardware")                    # TODO(VEH-SIM)
        items = data.get("interfaces", []) if isinstance(data, dict) else data if isinstance(data, list) else []
        return [i for i in items if isinstance(i, dict)] if status == 200 else []

    def detect(self) -> dict | None:
        row = super().detect()
        if row is None or test_tools.hosted():
            return row
        if self.hello() is not None:
            row = {**row, "agent": True, "license": self.license()}
            hw = self.hardware()
            if hw:
                row["interfaces"] = [{"id": f"agent:{h.get('id') or h.get('name')}", "label": h.get("name") or h.get("id") or "interface",
                                      "ports": h.get("ports", [])} for h in hw] + row.get("interfaces", [])
        else:
            row = {**row, "agent": False}
        return row

    def files(self, bench: dict) -> dict[str, bytes]:
        return test_env.vehsim_files(bench)

    def create_project(self, bench: dict, root: Path) -> dict:
        steps = ["veh_sim_project.json written (the whole bench)."]
        hello = self.hello()
        if hello is None:
            return {"agent": False, "steps": steps + ["The VEH-SIM agent is not running: import veh_sim_project.json in VEH-SIM."]}
        if hello.get("paired") is False:
            return {"agent": True, "steps": steps + ["Pair AI Studio with the VEH-SIM agent first (POST /api/pair)."]}
        doc = test_env.vehsim_project(bench)
        status, data = self._call("POST", "/api/projects", {"name": doc["project"], "dut": doc["dut"], "folder": str(root)})
        pid = (data or {}).get("id") if isinstance(data, dict) else None
        if status not in (200, 201) or not pid:
            return {"agent": True, "steps": steps + [f"The VEH-SIM agent refused the project (HTTP {status})."]}
        steps.append(f"VEH-SIM project {pid} created.")
        for name, res in (("networks", self.set_channels(pid, doc["networks"])), ("panels", self.set_panels(pid, doc["panels"])),
                          ("I/O map", self.set_io_map(pid, doc["ioMap"]))):
            steps.append(f"{name}: {'sent' if res['ok'] else 'refused (HTTP ' + str(res['status']) + ')'}")
        status, _ = self._call("POST", f"/api/projects/{pid}/tests/import", {"folder": str(root / "Tests"), "files": doc["tests"]})
        steps.append(f"tests: {'imported' if status in (200, 201, 204) else 'refused (HTTP ' + str(status) + ')'}")
        return {"agent": True, "project": pid, "steps": steps}

    def set_channels(self, project: str, channels: list[dict]) -> dict:
        status, _ = self._call("POST", f"/api/projects/{project}/networks", {"networks": channels})
        return {"ok": status in (200, 201, 204), "status": status}

    def set_panels(self, project: str, panels: list[dict]) -> dict:
        status, _ = self._call("PUT", f"/api/projects/{project}/panels", {"panels": panels})
        return {"ok": status in (200, 201, 204), "status": status}

    def set_io_map(self, project: str, io_map: list[dict]) -> dict:
        status, _ = self._call("PUT", f"/api/projects/{project}/io-map", {"ioMap": io_map})
        return {"ok": status in (200, 201, 204), "status": status}


def adapter(tool_id: str, data_dir: Path, client: HttpClient | None = None) -> TestToolAdapter:
    if tool_id == "canoe":
        return CanoeAdapter(data_dir)
    if tool_id == "vehsim":
        return VehSimAdapter(data_dir, client)
    raise ValueError(f"Unknown test tool: {tool_id}")
