"""Test Environment & HIL: the project tab that sets up the test bench in VEH-SIM or Vector CANoe.

Five steps: 1 tool (detected, version in range), 2 ECUs on the bench (real or simulated), 3 the project
in the tool (05_TestEnv/<Tool>/: databases, simulated nodes, panels, dashboard, logging, plots, Python
tests), 4 channels mapped to the bus interface's ports, 5 HIL (system, hardware signal mapping, wiring
sheet). Steps 2 to 5 are locked while the tool is missing or outside its supported range.
"""
from __future__ import annotations

import base64
import io
import json
import re
import time
import zipfile
from pathlib import Path

from app.core.config import settings
from app.generate import bench_db, test_env, vbs_project
from app.services import hil_map, test_env_state, test_tools
from app.services import vbs_client
from app.services.test_tool_adapters import CanoeAdapter, VehSimAdapter, adapter, with_vbs
from app.services.workspace_service import WorkspaceService

TOOL_FOLDER = {"vehsim": "VEH-SIM", "canoe": "CANoe"}
_PICK = object()                    # TestEnvService(client=...) not given: vbs_client.pick decides
CREATE_COMMAND = "vbs call project_create @vbs_project_create.json"
ENV_FOLDER = "05_TestEnv"


class TestEnvError(ValueError):
    """Something the engineer has to do first (409)."""
    __test__ = False


def _rate(text: str) -> int | None:
    """'500 kbit/s' -> 500000, '19.2 kbit/s' -> 19200, '2 Mbit/s' -> 2000000."""
    m = re.search(r"([\d.]+)\s*([kKmM]?)", text or "")
    if not m:
        return None
    v = float(m.group(1)) * {"k": 1e3, "m": 1e6, "": 1}[m.group(2).lower()]
    return int(round(v))


class TestEnvService:
    __test__ = False

    def __init__(self, workspaces: WorkspaceService | None = None, data_dir: Path | None = None,
                 client=_PICK, tests_provider=None):
        self.workspaces = workspaces or WorkspaceService()
        self.data_dir = Path(data_dir or getattr(self.workspaces, "data_dir", None) or settings.data_dir)
        self.client = client
        self.tests_provider = tests_provider or self._tests
        # V&V reads System Engineering from its baseline when it has one (else the live draft, as before)
        from app.services.baseline_service import BaselineService, StageSelections
        self.baselines = BaselineService(self.data_dir)
        self.selections = StageSelections(getattr(self.workspaces.selections, "_live", self.workspaces.selections), "vv",
                                          self.baselines)

    # ------------------------------------------------------------ tools (step 1)
    def tools(self) -> dict:
        return test_tools.installations(self.data_dir)

    def scan(self) -> dict:
        return test_tools.scan(self.data_dir)

    def vbs(self) -> vbs_client.VbsClient | None:
        """The VBS client of this PC (None on the hosted site or when VBS cannot be reached)."""
        return vbs_client.pick(self.data_dir) if self.client is _PICK else self.client

    def _tool_row(self, tool_id: str, state: dict | None = None) -> dict | None:
        if tool_id == "vehsim":
            row = VehSimAdapter(self.data_dir, self.vbs(), use_pick=False).detect()
            bridge = (state or {}).get("vbs", {}).get("bridge")
            if row is not None and test_tools.hosted() and bridge and bridge.get("info") is not None:
                row = with_vbs(row, None, bridge["info"], bridge.get("hardware"), bridge.get("via") or "Bench Bridge")
            return row
        try:
            return adapter(tool_id, self.data_dir).detect()
        except ValueError:
            return None

    # ------------------------------------------------------------ the project's data
    def _ws(self, project_id: str):
        ws = self.workspaces.get(project_id)
        if ws is None:
            self.workspaces.projects.get(project_id)          # 404 for an unknown project
        return ws

    def databases(self, project_id: str) -> list[dict]:
        """Every DBC / LDF of the project, read: [{name, kind, channel, node, text, parsed}]."""
        ws = self._ws(project_id)
        sel = self.selections.get(project_id)
        out = []
        files = list(ws.dbcFiles if ws else [])
        bid = self.selections.baseline(project_id)
        if bid:
            # the network files frozen in V&V's baseline (read-only copies), not the live set-up's
            from types import SimpleNamespace
            files = [SimpleNamespace(name=n["name"], kind=n["kind"], channel=n["channel"], node=n["node"],
                                     path=n["path"], kstackPath="")
                     for n in self.baselines.network_files(project_id, bid)]
        for d in files:
            if d.kind not in ("dbc", "ldf"):
                continue
            data = b""
            for p in (d.path, d.kstackPath):
                if p and Path(p).is_file():
                    data = Path(p).read_bytes()
                    break
            if not data:
                continue
            text = bench_db.text_of(data)
            parsed = bench_db.read(d.kind, text)
            node = d.node
            if not node and sel:
                node = next((c.node for c in sel.hardware.networkNodes if c.document == d.name and c.node), "")
            if not node:
                from app.services.network_scan import suggest
                node = suggest(parsed["nodes"], sel.ecuName if sel else "")
            out.append({"name": d.name, "kind": d.kind, "channel": d.channel or ("LIN0" if d.kind == "ldf" else "CAN0"),
                        "node": node, "text": text, "parsed": parsed})
        return out

    @staticmethod
    def _key(channel: str, node: str) -> str:
        return f"{channel}|{node}"

    def _ecus(self, dbs: list[dict], state: dict) -> list[dict]:
        rows: dict[str, dict] = {}
        for db in dbs:
            p = db["parsed"]
            for node in p["nodes"]:
                key = self._key(db["channel"], node)
                sent = [m for m in p["messages"] if m["sender"] == node]
                row = rows.setdefault(key, {"key": key, "name": node, "channel": db["channel"], "kind": p["bus"],
                                            "databases": [], "messages": [], "dut": False})
                row["databases"].append(db["name"])
                have = {m["name"] for m in row["messages"]}
                row["messages"] += [m for m in sent if m["name"] not in have]
                row["dut"] = row["dut"] or node == db["node"]
        out = []
        for r in rows.values():
            r["role"] = "real" if r["dut"] else (state["roles"].get(r["key"]) or "simulate")
            r["sends"] = len(r["messages"])
            out.append(r)
        out.sort(key=lambda r: (not r["dut"], r["channel"], r["name"].lower()))
        return out

    @staticmethod
    def ecus_public(ecus: list[dict]) -> list[dict]:
        return [{k: v for k, v in e.items() if k != "messages"} for e in ecus]

    def _channels(self, dbs: list[dict], ecus: list[dict], sel, state: dict, tool_row: dict | None) -> dict:
        chans: dict[str, dict] = {}
        for db in dbs:
            p = db["parsed"]
            c = chans.setdefault(db["channel"], {"name": db["channel"], "kind": p["bus"], "bitrate": None, "dataBitrate": None,
                                                 "databases": [], "ecus": []})
            if p["bus"] == "CAN FD":
                c["kind"] = "CAN FD"
            c["bitrate"] = c["bitrate"] or p.get("bitrate")
            c["dataBitrate"] = c["dataBitrate"] or p.get("dataBitrate")
            c["databases"].append(db)
        for name, c in chans.items():
            m = re.match(r"(CAN|LIN)(\d+)$", name)
            hw = getattr(sel, "hardware", None) if sel else None
            if m and hw:
                lst = hw.canChannels if m.group(1) == "CAN" else hw.linChannels
                i = int(m.group(2))
                if i < len(lst):
                    c["bitrate"] = c["bitrate"] or _rate(lst[i].bitrate)
                    if m.group(1) == "CAN" and getattr(lst[i], "canFd", False):
                        c["kind"] = "CAN FD"
            c["ecus"] = [e["name"] for e in ecus if e["channel"] == name]
        # the bus interface and its ports
        interfaces = (tool_row or {}).get("interfaces", [])
        iface = next((i for i in interfaces if i["id"] == state["interface"]), None) or \
            next((i for i in interfaces if i.get("ports")), None)
        ports = (iface or {}).get("ports", [])
        used: set[str] = set()
        rows = []
        for name in sorted(chans, key=lambda n: (n[:3], int(re.sub(r"\D", "", n) or 0))):
            c = chans[name]
            fits = [p["id"] for p in ports if c["kind"] in p.get("kinds", [])]
            refs = {p["id"]: p.get("hardware") for p in ports}
            manual = state["ports"].get(name, "")
            port, how = "", ""
            if manual and manual in fits and manual not in used:
                port, how = manual, "manual"
            else:
                port = next((p for p in fits if p not in used), "")
                how = "auto" if port else ""
            if port:
                used.add(port)
            note = ""
            if manual and port != manual:
                note = f"{manual} cannot take this bus" if manual not in fits else f"{manual} is already used"
            rows.append({**{k: v for k, v in c.items() if k != "databases"},
                         "databases": [d["name"] for d in c["databases"]], "port": port, "how": how,
                         "hardware": refs.get(port) if port else None,
                         "options": fits, "free": port != "", "note": note or ("" if port else f"No free {c['kind']} port on this interface")})
        return {"interface": (iface or {}).get("id", ""), "interfaces": [{"id": i["id"], "label": i["label"], "ports": i.get("ports", [])} for i in interfaces],
                "channels": rows, "noPort": [r["name"] for r in rows if not r["port"]], "_dbs": chans}

    # ------------------------------------------------------------ HIL (step 5)
    def _hil(self, sel, state: dict) -> dict:
        cat = hil_map.catalogue(self.data_dir)
        systems = [{"id": s["id"], "label": s["label"],
                    "modules": [{"id": m["id"], "label": m["label"], "channels": m["channels"],
                                 "types": [t["type"] for t in m["types"]]} for m in s["modules"]]} for s in cat["systems"]]
        if state["hil"] is not True:
            return {"available": state["hil"], "systems": systems, "mapping": None,
                    "note": "No HIL: the hardware tests stay \"needs a tester\"." if state["hil"] is False else ""}
        system = next((s for s in cat["systems"] if s["id"] == state["hilSystem"]), None)
        hw = sel.hardware if sel else None
        sigs = [s.model_dump() for s in (hw.signals if hw else [])]
        pins = [p.model_dump() for p in (hw.pins if hw else [])]
        mapping = hil_map.view(sigs, pins, system, state["hilMap"]) if system else None
        return {"available": True, "systems": systems, "mapping": mapping, "note": "" if system else "Choose the HIL system."}

    def _hil_inputs(self, project_id: str) -> tuple[list[dict], list[dict], dict | None, dict]:
        state = test_env_state.load(self.data_dir, project_id)
        sel = self.selections.get(project_id)
        hw = sel.hardware if sel else None
        system = next((s for s in hil_map.catalogue(self.data_dir)["systems"] if s["id"] == state["hilSystem"]), None)
        return [s.model_dump() for s in (hw.signals if hw else [])], [p.model_dump() for p in (hw.pins if hw else [])], system, state

    # ------------------------------------------------------------ the tab
    def _folder(self, ws, tool: str) -> Path | None:
        root = getattr(ws, "root", "") if ws else ""
        return Path(root) / ENV_FOLDER / TOOL_FOLDER[tool] if root else None

    def view(self, project_id: str) -> dict:
        ws = self._ws(project_id)
        sel = self.selections.get(project_id)
        state = test_env_state.load(self.data_dir, project_id)
        inst = self.tools()
        rows = {t["id"]: (self._tool_row(t["id"], state) or t) for t in inst.get("tools", [])}
        tool_row = rows.get(state["tool"])
        locks = test_tools.blockers({**inst, "tools": [tool_row] if tool_row else []}, state["tool"])
        dbs = self.databases(project_id)
        ecus = self._ecus(dbs, state)
        ch = self._channels(dbs, ecus, sel, state, tool_row)
        ch.pop("_dbs", None)
        folder = self._folder(ws, state["tool"])
        manifest = state["manifest"].get(state["tool"], {})
        if not ws:
            locks_create = ["Create the project folder first (wizard step K-Stack / IDE)."]
        elif not dbs:
            locks_create = ["The project has no DBC or LDF file: add the network databases first."]
        else:
            locks_create = []
        return {
            "settings": {"tool": state["tool"], "interface": ch["interface"], "hil": state["hil"], "hilSystem": state["hilSystem"]},
            "tools": list(rows.values()),
            "tool": tool_row, "locked": bool(locks), "lockReasons": locks,
            "ecus": self.ecus_public(ecus),
            "counts": {"ecus": len(ecus), "simulated": sum(1 for e in ecus if e["role"] == "simulate"),
                       "real": sum(1 for e in ecus if e["role"] == "real")},
            "channels": ch,
            "project": {"folder": str(folder) if folder else "", "exists": bool(folder and folder.is_dir()),
                        "files": len(manifest), "at": state["createdAt"].get(state["tool"], ""),
                        "blockers": locks_create},
            "hil": self._hil(sel, state),
            "vbs": self._vbs_view(project_id, state, tool_row, ecus),
            "hosted": inst.get("hosted", False) or test_tools.hosted(),
            "scannedAt": inst.get("at", ""), "todo": inst.get("todo", ""),
        }

    def set_settings(self, project_id: str, changes: dict) -> dict:
        self._ws(project_id)
        state = test_env_state.load(self.data_dir, project_id)
        if "tool" in changes and changes["tool"] is not None:
            if changes["tool"] not in TOOL_FOLDER:
                raise TestEnvError(f"Unknown test tool: {changes['tool']}")
            state["tool"] = changes["tool"]
        for key, role in (changes.get("roles") or {}).items():
            if role not in ("real", "simulate"):
                raise TestEnvError(f"An ECU is real or simulated, not {role!r}.")
            state["roles"][key] = role
        if changes.get("interface") is not None:
            state["interface"] = changes["interface"]
        for ch, port in (changes.get("ports") or {}).items():
            if port:
                state["ports"][ch] = port
            else:
                state["ports"].pop(ch, None)
        if "hil" in changes and changes["hil"] is not None:
            state["hil"] = bool(changes["hil"])
        if changes.get("hilSystem") is not None:
            if changes["hilSystem"] and not any(s["id"] == changes["hilSystem"] for s in hil_map.catalogue(self.data_dir)["systems"]):
                raise TestEnvError(f"Unknown HIL system: {changes['hilSystem']}")
            if changes["hilSystem"] != state["hilSystem"]:
                state["hilMap"] = {}
            state["hilSystem"] = changes["hilSystem"]
        for sig, ch in (changes.get("hilMap") or {}).items():
            state["hilMap"][sig] = ch or ""
        test_env_state.save(self.data_dir, project_id, state)
        return self.view(project_id)

    def _require_open(self, view: dict) -> None:
        if view["locked"]:
            raise TestEnvError(" ".join(view["lockReasons"]))

    # ------------------------------------------------------------ step 3: the project
    def _tests(self, project_id: str, tool: str) -> dict[str, bytes]:
        """The Python tests of the test specification (and the CAPL test modules for CANoe)."""
        from app.generate import test_spec
        from app.services import app_blocks

        sel = self.selections.get(project_id)
        hw = sel.hardware if sel else None
        try:
            bid = self.selections.baseline(project_id)
            frozen = self.baselines.applications_for(project_id, bid, hw) if bid else None
            apps = ((frozen.applications if frozen is not None else []) if bid else
                    app_blocks.view(project_id, hw, base=self.data_dir, ecu_name=sel.ecuName if sel else "").applications)
            from app.services import test_catalogue
            spec = test_spec.specification([a.model_dump() for a in apps], [s.model_dump() for s in (hw.signals if hw else [])],
                                           [p.model_dump() for p in (hw.pins if hw else [])], None,
                                           test_catalogue.edits_for(project_id, bid, self.data_dir) if bid else None)
        except Exception:  # noqa: BLE001 - no features yet: the bench still works
            return {}
        if not spec.get("features"):
            return {}
        out = {"python/karnex_bench.py": test_spec.PY_LIB.encode("utf-8"), "python/conftest.py": test_spec.CONFTEST.encode("utf-8"),
               "python/bench.ini": test_spec.BENCH_INI.encode("utf-8")}
        for f in spec["features"]:
            out[f"python/{f['scripts']['py']['file']}"] = f["scripts"]["py"]["text"].encode("utf-8")
            if tool == "canoe":
                out[f"capl/{f['scripts']['capl']['file']}"] = f["scripts"]["capl"]["text"].encode("utf-8")
        if tool == "canoe":
            out["capl/karnex_bench.cin"] = test_spec.CAPL_LIB.encode("utf-8")
        return out

    def bench(self, project_id: str) -> dict:
        """Everything the generators need."""
        ws = self._ws(project_id)
        sel = self.selections.get(project_id)
        state = test_env_state.load(self.data_dir, project_id)
        tool_row = self._tool_row(state["tool"], state)
        dbs = self.databases(project_id)
        ecus = self._ecus(dbs, state)
        ch = self._channels(dbs, ecus, sel, state, tool_row)
        channels = [{**row, "databases": [{"name": d["name"], "kind": d["kind"], "text": d["text"]} for d in ch["_dbs"][row["name"]]["databases"]]}
                    for row in ch["channels"]]
        duts = [e for e in ecus if e["dut"]]
        dut_name = duts[0]["name"] if duts else (sel.ecuName if sel else "ECU")
        dut_signals = []
        for e in duts:
            for m in e["messages"]:
                for s in m["signals"]:
                    lo, hi = bench_db.phys_range(s)
                    dut_signals.append({"name": s["name"], "message": m["name"], "channel": e["channel"], "unit": s.get("unit", ""),
                                        "min": lo, "max": hi, "values": s.get("values") or {}, "size": s.get("size")})
        hil = None
        if state["hil"] is True:
            h = self._hil(sel, state)
            if h["mapping"]:
                hil = {"system": state["hilSystem"], "rows": h["mapping"]["rows"]}
        name = (getattr(ws, "projectName", "") if ws else "") or project_id
        return {"project": name, "dut": dut_name, "channels": channels,
                "ecus": [{**e, "kind": next((c["kind"] for c in channels if c["name"] == e["channel"]), e["kind"])} for e in ecus],
                "dutSignals": dut_signals, "hil": hil, "tests": self.tests_provider(project_id, state["tool"])}

    def create(self, project_id: str, preview: bool = False) -> dict:
        """Creates (or updates) the project in the chosen tool. preview: only says which files would change."""
        v = self.view(project_id)
        self._require_open(v)
        if v["project"]["blockers"]:
            raise TestEnvError(" ".join(v["project"]["blockers"]))
        state = test_env_state.load(self.data_dir, project_id)
        ws = self._ws(project_id)
        root = self._folder(ws, state["tool"])
        ad = adapter(state["tool"], self.data_dir, self.client)
        bench = self.bench(project_id)
        files = ad.files(bench)
        manifest = state["manifest"].get(state["tool"], {})
        if preview:
            plan = test_env.plan_files(root, files, manifest)
            return {"preview": True, "folder": str(root), "files": plan, "summary": _summary(plan)}
        plan, new_manifest = test_env.write_files(root, files, manifest)
        state["manifest"][state["tool"]] = new_manifest
        state["createdAt"][state["tool"]] = time.strftime("%Y-%m-%dT%H:%M:%S")
        test_env_state.save(self.data_dir, project_id, state)
        extra = ad.create_project(bench, root)
        return {"preview": False, "folder": str(root), "files": plan, "summary": _summary(plan),
                "steps": extra.get("steps", []), "agent": extra.get("agent"), "view": self.view(project_id)}

    def run_build_cfg(self, project_id: str) -> dict:
        v = self.view(project_id)
        if v["settings"]["tool"] != "canoe":
            raise TestEnvError("build_cfg.py is for CANoe; the chosen tool is VEH-SIM.")
        self._require_open(v)
        if v["hosted"]:
            raise TestEnvError("The hosted site cannot run CANoe on your PC: run build_cfg.py there.")
        root = self._folder(self._ws(project_id), "canoe")
        return CanoeAdapter(self.data_dir).run_build_cfg(root)

    # ------------------------------------------------------------ steps 2, 4, 5 on their own
    def ecus(self, project_id: str) -> dict:
        v = self.view(project_id)
        return {"ecus": v["ecus"], "counts": v["counts"]}

    def channels(self, project_id: str) -> dict:
        return self.view(project_id)["channels"]

    def hil(self, project_id: str) -> dict:
        return self.view(project_id)["hil"]

    def hil_automap(self, project_id: str) -> dict:
        sigs, pins, system, state = self._hil_inputs(project_id)
        if state["hil"] is not True or not system:
            raise TestEnvError("Say a HIL is available and choose its system first.")
        state["hilMap"] = hil_map.automap(sigs, pins, system, state["hilMap"])
        test_env_state.save(self.data_dir, project_id, state)
        return self.hil(project_id)

    def wiring_sheet(self, project_id: str, kind: str = "xlsx") -> tuple[bytes, str, str]:
        sigs, pins, system, state = self._hil_inputs(project_id)
        if state["hil"] is not True or not system:
            raise TestEnvError("Say a HIL is available and choose its system first.")
        v = hil_map.view(sigs, pins, system, state["hilMap"])
        ws = self._ws(project_id)
        stem = re.sub(r"[^\w-]", "_", (getattr(ws, "projectName", "") if ws else "") or project_id)[:60]
        if kind == "csv":
            return hil_map.wiring_csv(v), f"{stem}_HIL_wiring.csv", "text/csv"
        return (hil_map.wiring_xlsx(v, stem), f"{stem}_HIL_wiring.xlsx",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")

    def download(self, project_id: str) -> tuple[bytes, str]:
        ws = self._ws(project_id)
        root = Path(ws.root) / ENV_FOLDER if ws and ws.root else None
        if not root or not root.is_dir():
            raise TestEnvError("Create the test project first (step 3).")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for p in sorted(root.rglob("*")):
                if p.is_file():
                    z.write(p, f"{ENV_FOLDER}/{p.relative_to(root).as_posix()}")
        stem = re.sub(r"[^\w-]", "_", ws.projectName or project_id)[:60]
        return buf.getvalue(), f"{stem}_{ENV_FOLDER}.zip"


    # ------------------------------------------------------------ Karnex VBS (VEH-SIM)
    def _vbs_view(self, project_id: str, state: dict, tool_row: dict | None, ecus: list[dict]) -> dict:
        hosted = test_tools.hosted()
        client = None if hosted else self.vbs()
        spec = test_tools.tool_spec("vehsim", self.data_dir) or {}
        v = state.get("vbs") or {}
        port = (spec.get("automation") or {}).get("port", vbs_client.DEFAULT_PORT) if hosted else vbs_client.settings(self.data_dir)["port"]
        return {
            "route": "backend" if client else "bridge",
            "reachable": client is not None, "via": client.via if client else "",
            "port": port, "token": None if hosted else vbs_client.token_info(self.data_dir),
            "bridge": {"port": (spec.get("bridge") or {}).get("port", 5088), "origins": (spec.get("bridge") or {}).get("origins", []),
                       "reported": (v.get("bridge") or {}).get("at", ""), "reportedVia": (v.get("bridge") or {}).get("via", "")},
            "status": (tool_row or {}).get("vbs") if (tool_row or {}).get("id") == "vehsim" else None,
            "project": v.get("project", ""), "folder": v.get("folder", ""), "at": v.get("at", ""), "lastVia": v.get("via", ""),
            "report": v.get("report"), "kept": v.get("kept", []), "yours": v.get("yours", []), "notes": v.get("notes", []),
            "failed": v.get("failed", []),
            "smoke": vbs_project.smoke_signal({"ecus": ecus}),
            "command": CREATE_COMMAND,
            "createFile": f"/api/projects/{project_id}/test-env/vbs/project-create.json",
        }

    def _require_vehsim(self, project_id: str) -> dict:
        v = self.view(project_id)
        if v["settings"]["tool"] != "vehsim":
            raise TestEnvError("This is for VEH-SIM (Karnex VBS); the chosen tool is CANoe.")
        return v

    def vbs_bundle(self, project_id: str) -> dict:
        """The files the Bench Bridge writes on the PC (databases, tests, README, vbs_project_create.json)."""
        v = self._require_vehsim(project_id)
        self._require_open(v)
        if v["project"]["blockers"]:
            raise TestEnvError(" ".join(v["project"]["blockers"]))
        bench = self.bench(project_id)
        files = test_env.vehsim_files(bench)
        name = (getattr(self._ws(project_id), "projectName", "") or project_id)
        return {"project": re.sub(r"[^\w .-]", "_", name).strip() or project_id, "kvbs": vbs_project.kvbs_name(bench) + ".kvbs",
                "files": [{"path": k, "base64": base64.b64encode(b).decode("ascii")} for k, b in sorted(files.items())]}

    def vbs_create_file(self, project_id: str) -> bytes:
        self._require_vehsim(project_id)
        return json.dumps(vbs_project.project_create_args(self.bench(project_id), "")["args"], indent=2).encode("utf-8")

    def vbs_plan(self, project_id: str, action: str, folder: str = "", current=None) -> dict:
        """The VBS calls for an action; the plan is kept until vbs_record.
        project: project_create (current None) or the update ops; hardware: hardware_map per channel."""
        v = self._require_vehsim(project_id)
        self._require_open(v)
        state = test_env_state.load(self.data_dir, project_id)
        vs = state["vbs"]
        notes: list[str] = []
        kept: list[str] = []
        yours: list[str] = []
        if action == "project":
            if v["project"]["blockers"]:
                raise TestEnvError(" ".join(v["project"]["blockers"]))
            folder = folder or vs.get("folder") or ""
            if not folder:
                raise TestEnvError("No folder for the .kvbs yet.")
            bench = self.bench(project_id)
            made = vbs_project.project_create_args(bench, folder)
            desired, notes = made["args"], made["notes"]
            path = vbs_project.kvbs_path(bench, folder)
            if current is None:
                ops = [{"tool": "project_create", "arguments": desired, "why": "the whole bench in one call", "key": ""}]
                snapshot = vbs_project.create_snapshot(desired)
            else:
                plan = vbs_project.update_plan(path, desired, current, vs.get("sent") or {})
                ops, kept, yours, snapshot = plan["ops"], plan["kept"], plan["yours"], plan["snapshot"]
            after = [{"tool": "project_validate", "arguments": {"project": path}, "why": "start validation", "key": ""}]
        elif action == "hardware":
            path = vs.get("project")
            if not path:
                raise TestEnvError("Create the VBS project first (step 3).")
            folder = vs.get("folder", "")
            ops = []
            for ch in v["channels"]["channels"]:
                if ch.get("port"):
                    ops.append({"tool": "hardware_map", "arguments": {"project": path, "network": ch["name"], "hardware": ch.get("hardware") or "virtual"},
                                "why": f"{ch['name']} on {ch['port']}", "key": f"hw:{ch['name']}"})
                else:
                    notes.append(f"{ch['name']}: no free port, left unmapped.")
            snapshot = {o["key"]: o["arguments"]["hardware"] for o in ops}
            after = []
        else:
            raise TestEnvError(f"Unknown VBS action: {action}")
        vs["pending"] = {"action": action, "project": path, "folder": folder, "snapshot": snapshot, "notes": notes,
                         "kept": kept, "yours": yours}
        test_env_state.save(self.data_dir, project_id, state)
        return {"action": action, "project": path, "folder": folder, "ops": ops, "after": after, "reloadGui": True,
                "notes": notes, "kept": kept, "yours": yours}

    def vbs_record(self, project_id: str, action: str, results: list[dict]) -> dict:
        """What the calls answered (this server's run, or the page's run through the Bench Bridge)."""
        self._ws(project_id)
        state = test_env_state.load(self.data_dir, project_id)
        vs = state["vbs"]
        pend = vs.pop("pending", None) or {}
        if pend.get("action") != action:
            raise TestEnvError("No VBS plan of this kind is in flight: plan it again.")
        failed = [r for r in results if not r.get("ok")]
        failed_keys = {r.get("key") for r in failed if r.get("key")}
        created = next((r for r in results if r.get("tool") == "project_create"), None)
        made_ok = created is None or bool(created.get("ok"))
        sent = {} if (created is not None and created.get("ok")) else dict(vs.get("sent") or {})
        if made_ok:
            sent.update({k: val for k, val in (pend.get("snapshot") or {}).items() if k.split("#")[0] not in failed_keys})
            res = (created or {}).get("result")
            path = ""
            if isinstance(res, dict):
                path = res.get("path") or res.get("file") or (res.get("project") if isinstance(res.get("project"), str) else "")
            if action == "project" or not vs.get("project"):
                vs["project"] = path or pend.get("project", "")
                vs["folder"] = pend.get("folder", vs.get("folder", ""))
        vs["sent"] = sent
        validate = next((r for r in reversed(results) if r.get("tool") == "project_validate" and r.get("ok")), None)
        src = validate or (created if created and created.get("ok") else None)
        if src is not None:
            vs["report"] = vbs_project.report_of(src.get("result"))
        vs["failed"] = [{"tool": r.get("tool"), "why": r.get("why", ""), **(r.get("error") or {})} for r in failed][:50]
        vs["kept"], vs["yours"], vs["notes"] = pend.get("kept", []), pend.get("yours", []), pend.get("notes", [])
        vs["at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        vs["via"] = next((r.get("via") for r in results if r.get("via")), vs.get("via", ""))
        test_env_state.save(self.data_dir, project_id, state)
        return {"ok": not failed, "failed": vs["failed"], "report": vs.get("report"), "view": self.view(project_id)}

    def vbs_run(self, project_id: str, action: str) -> dict:
        """The whole action on this PC: files, plan, calls, validation, GUI reload, record."""
        if test_tools.hosted():
            raise TestEnvError("The hosted site cannot reach VBS on your PC: use the Karnex Bench Bridge.")
        client = self.vbs()
        if client is None:
            raise TestEnvError("VBS is not reachable from AI Studio: start `vbs serve --port "
                               f"{vbs_client.settings(self.data_dir)['port']} --token <secret>`, or set the folder of vbs.exe.")
        folder = ""
        files_plan = None
        state = test_env_state.load(self.data_dir, project_id)
        if action == "project":
            out = self.create(project_id)
            files_plan = {"files": out["files"], "summary": out["summary"]}
            folder = out["folder"]
        current = None
        if action == "project":
            path = vbs_project.kvbs_path(self.bench(project_id), folder)
            if Path(path).is_file() or state["vbs"].get("project"):
                env = client.envelope("project_get", {"project": path, "detail": "full"})
                if env.get("ok"):
                    current = env.get("result") or {}
                elif (env.get("error") or {}).get("code") != "not_found":
                    e = env.get("error") or {}
                    raise TestEnvError(f"VBS could not read {path}: {e.get('message', '')} {e.get('hint', '')}".strip())
        plan = self.vbs_plan(project_id, action, folder, current)
        results = run_ops(client, plan)
        rec = self.vbs_record(project_id, action, results)
        return {**rec, "results": results, "plan": {k: plan[k] for k in ("ops", "notes", "kept", "yours", "project")}, "files": files_plan}

    def vbs_call(self, tool: str, arguments: dict) -> dict:
        if test_tools.hosted():
            raise TestEnvError("The hosted site cannot reach VBS on your PC: use the Karnex Bench Bridge.")
        client = self.vbs()
        if client is None:
            return vbs_client.VbsUnreachable(
                "VBS is not reachable from AI Studio.",
                f"Start vbs serve --port {vbs_client.settings(self.data_dir)['port']} --token <secret>, or set the folder of vbs.exe.").envelope()
        env = client.envelope(tool, arguments)
        return {**env, "via": client.via}

    def vbs_detected(self, project_id: str, info, hardware, via: str = "Bench Bridge") -> dict:
        """What VBS on the engineer's PC said about itself, carried by the page (hosted site): vbs_info and
        hardware_list through the Bench Bridge, or VbsAgent's /api/hello (and hardware_list once paired)."""
        self._ws(project_id)
        state = test_env_state.load(self.data_dir, project_id)
        state["vbs"]["bridge"] = {"info": info if isinstance(info, dict) else None, "hardware": hardware,
                                  "via": "VbsAgent" if via == "VbsAgent" else "Bench Bridge",
                                  "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
        test_env_state.save(self.data_dir, project_id, state)
        return self.view(project_id)


def run_ops(client: vbs_client.VbsClient, plan: dict) -> list[dict]:
    """Runs a plan's calls in order (one refusal does not stop the rest; a refused project_create does), then the
    checks after, then reloads the project in the VBS window when that window has it open."""
    out = []

    def one(tool: str, args: dict, key: str = "", why: str = "") -> dict:
        env = client.envelope(tool, args)
        r = {"tool": tool, "key": key, "why": why, "ok": bool(env.get("ok")), "via": client.via,
             "result": env.get("result"), "error": env.get("error")}
        out.append(r)
        return r

    for o in plan["ops"]:
        r = one(o["tool"], o["arguments"], o.get("key", ""), o.get("why", ""))
        if o["tool"] == "project_create" and not r["ok"]:
            return out
    for o in plan.get("after", []):
        one(o["tool"], o["arguments"], o.get("key", ""), o.get("why", ""))
    if plan.get("reloadGui") and plan.get("project"):
        st = client.envelope("gui_status", {})
        res = st.get("result") if st.get("ok") else None
        open_now = str((res or {}).get("project") or (res or {}).get("openProject") or "") if isinstance(res, dict) else ""
        if open_now and open_now.lower() == str(plan["project"]).lower():
            one("gui_open_project", {"project": plan["project"], "reload": True}, "", "reload in the VBS window")
    return out


def _summary(plan: list[dict]) -> dict:
    out: dict[str, int] = {}
    for p in plan:
        out[p["status"]] = out.get(p["status"], 0) + 1
    return out
