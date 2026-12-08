"""One interface per test tool for the Test Environment & HIL tab: `TestToolAdapter`.

  detect()                      the installation row (version, range, licence, bus interfaces)
  files(bench)                  the project files to write under 05_TestEnv/<Tool>/
  create_project(bench, root)   what the tool needs beyond the files

CANoe works from files plus build_cfg.py (COM automation, run on the PC). VEH-SIM is Karnex VBS, driven
through its automation tools (`app/services/vbs_client.py`): vbs_info and hardware_list for detection,
project_create / the per-item tools for the project (TestEnvService.vbs_*). vbs_project_create.json is always
written too, so the project can be made by hand (`vbs call project_create @vbs_project_create.json`).
"""
from __future__ import annotations

import subprocess
import sys
import time
from abc import ABC, abstractmethod
from pathlib import Path

from app.generate import test_env
from app.services import ide_detect, test_tools, vbs_client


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
    """Karnex VBS. The client is picked by vbs_client.pick (HTTP to `vbs serve`, else the CLI); None = not reachable."""
    tool_id, folder = "vehsim", "VEH-SIM"

    def __init__(self, data_dir: Path, client: vbs_client.VbsClient | None = None, use_pick: bool = True):
        super().__init__(data_dir)
        self.client = client if client is not None or not use_pick else vbs_client.pick(self.data_dir)

    def detect(self) -> dict | None:
        row = super().detect()
        if row is None or test_tools.hosted():
            return row
        return with_vbs(row, self.client)

    def files(self, bench: dict) -> dict[str, bytes]:
        return test_env.vehsim_files(bench)

    def create_project(self, bench: dict, root: Path) -> dict:
        return {"steps": ["vbs_project_create.json written (project_create's arguments)."]}

    # the .kvbs is changed through the VBS tools (TestEnvService.vbs_run), not through these
    def set_channels(self, project: str, channels: list[dict]) -> dict:
        return {"ok": True, "via": "hardware_map"}

    def set_panels(self, project: str, panels: list[dict]) -> dict:
        return {"ok": True, "via": "dashboard_create"}

    def set_io_map(self, project: str, io_map: list[dict]) -> dict:
        return {"ok": True, "via": "vbs_project_create.json"}


_DETECT: dict = {}


def with_vbs(row: dict, client: vbs_client.VbsClient | None, info=None, hardware=None, via: str = "") -> dict:
    """The installation row with what VBS says about itself: vbs_info (version, licence, widget kinds, running)
    and hardware_list (bus interfaces). info/hardware given: the Bench Bridge's answers, carried by the page."""
    from_page = info is not None          # the Bench Bridge's answers: the PC the page runs on, not this server
    if info is None and client is not None:
        key = (id(client), client.via)
        hit = _DETECT.get(key)
        if hit and time.monotonic() - hit[0] < 30:
            info, hardware, err = hit[1], hit[2], hit[3]
        else:
            err = None
            try:
                info = client.call("vbs_info")
            except vbs_client.VbsError as e:
                info, err = None, e.envelope()["error"]
            try:
                hardware = client.call("hardware_list")
            except vbs_client.VbsError:
                hardware = None
            _DETECT.clear()
            _DETECT[key] = (time.monotonic(), info, hardware, err)
        via = via or client.via
    else:
        err = None
    if info is None:
        return {**row, "agent": False, "vbs": {"reachable": False, "via": "", "error": err}}
    inf = vbs_client.info_of(info)
    spec = test_tools.tool_spec("vehsim") or {}
    # The product version is the installer's (Uninstall entry, e.g. 1.0.50) when this PC's scan found it;
    # vbs_info reports only the automation version (1.0.0), shown beside it. Without a scan (hosted site
    # through the Bench Bridge, whose answers come from the engineer's PC) the automation version is all there is.
    scanned = row.get("version", "") if row.get("found") and not from_page else ""
    version = scanned or inf["version"]
    status = ide_detect.check_range(version, spec.get("supported")) if version else "unknown"
    ifaces = vbs_client.interfaces_of(hardware or [])
    # VbsAgent's /api/hello carries the product release (version) and the automation version itself
    answer = "hello (VbsAgent)" if via == "VbsAgent" else f"vbs_info ({via})"
    source = f"{row.get('source') or 'scan'} · {answer}" if scanned else answer
    return {**row, "found": True, "version": version, "automationVersion": inf.get("automationVersion") or inf["version"],
            "status": status, "license": inf["license"], "agent": True,
            "source": source, "interfaces": ifaces, "driver": None,
            "vbs": {"reachable": True, "via": via, "widgets": inf["widgets"], "running": inf["running"], "error": None}}


def adapter(tool_id: str, data_dir: Path, client=None) -> TestToolAdapter:
    if tool_id == "canoe":
        return CanoeAdapter(data_dir)
    if tool_id == "vehsim":
        return VehSimAdapter(data_dir, client)
    raise ValueError(f"Unknown test tool: {tool_id}")
