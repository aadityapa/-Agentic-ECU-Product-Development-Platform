"""Test Environment & HIL: the project tab that sets up the test bench in VEH-SIM or Vector CANoe.

Five steps: 1 tool (detected, version in range), 2 ECUs on the bench (real or simulated), 3 the project
in the tool (05_TestEnv/<Tool>/: databases, simulated nodes, panels, dashboard, logging, plots, Python
tests), 4 channels mapped to the bus interface's ports, 5 HIL (system, hardware signal mapping, wiring
sheet). Steps 2 to 5 are locked while the tool is missing or outside its supported range.
"""
from __future__ import annotations

import io
import re
import time
import zipfile
from pathlib import Path

from app.core.config import settings
from app.generate import bench_db, test_env
from app.services import hil_map, test_env_state, test_tools
from app.services.test_tool_adapters import CanoeAdapter, HttpClient, adapter
from app.services.workspace_service import WorkspaceService

TOOL_FOLDER = {"vehsim": "VEH-SIM", "canoe": "CANoe"}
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
                 client: HttpClient | None = None, tests_provider=None):
        self.workspaces = workspaces or WorkspaceService()
        self.data_dir = Path(data_dir or getattr(self.workspaces, "data_dir", None) or settings.data_dir)
        self.client = client
        self.tests_provider = tests_provider or self._tests

    # ------------------------------------------------------------ tools (step 1)
    def tools(self) -> dict:
        return test_tools.installations(self.data_dir)

    def scan(self) -> dict:
        return test_tools.scan(self.data_dir)

    def _tool_row(self, tool_id: str) -> dict | None:
        try:
            return adapter(tool_id, self.data_dir, self.client).detect()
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
        sel = self.workspaces.selections.get(project_id)
        out = []
        for d in (ws.dbcFiles if ws else []):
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
        sel = self.workspaces.selections.get(project_id)
        hw = sel.hardware if sel else None
        system = next((s for s in hil_map.catalogue(self.data_dir)["systems"] if s["id"] == state["hilSystem"]), None)
        return [s.model_dump() for s in (hw.signals if hw else [])], [p.model_dump() for p in (hw.pins if hw else [])], system, state

    # ------------------------------------------------------------ the tab
    def _folder(self, ws, tool: str) -> Path | None:
        root = getattr(ws, "root", "") if ws else ""
        return Path(root) / ENV_FOLDER / TOOL_FOLDER[tool] if root else None

    def view(self, project_id: str) -> dict:
        ws = self._ws(project_id)
        sel = self.workspaces.selections.get(project_id)
        state = test_env_state.load(self.data_dir, project_id)
        inst = self.tools()
        rows = {t["id"]: (self._tool_row(t["id"]) or t) for t in inst.get("tools", [])}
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

        sel = self.workspaces.selections.get(project_id)
        hw = sel.hardware if sel else None
        try:
            apps = app_blocks.view(project_id, hw, base=self.data_dir, ecu_name=sel.ecuName if sel else "").applications
            spec = test_spec.specification([a.model_dump() for a in apps], [s.model_dump() for s in (hw.signals if hw else [])],
                                           [p.model_dump() for p in (hw.pins if hw else [])])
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
        sel = self.workspaces.selections.get(project_id)
        state = test_env_state.load(self.data_dir, project_id)
        tool_row = self._tool_row(state["tool"])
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
                                        "min": lo, "max": hi, "values": s.get("values") or {}})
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


def _summary(plan: list[dict]) -> dict:
    out: dict[str, int] = {}
    for p in plan:
        out[p["status"]] = out.get(p["status"], 0) + 1
    return out
