"""Development Environment Setup (Software Design, KARNEX 2026-12-08, from the approved mock-up
https://claude.ai/artifact/YXnfzARh6eCtCdvGvajG7w).

One place for the tools a project is built with: the project directory, K-Stack and its version, the IDE
workspace (IDE, version, configuration, SIP / SDK package) and the compiler and its version. It keeps no
copy of its own: the values stay where the rest of the studio reads them,
  - the project folder, K-Stack program and the stated tool chain in the project workspace
    (``WorkspaceService``: ``kstackExe``, ``platformId`` and ``toolchain``: kstackVersion, targetDevice,
    workspaceVersion, compiler, compilerVersion, sipPath);
  - the IDE, compiler and configuration of the build in the IDE state (``ide_state``: ide, toolchain,
    configuration),
so K-Stack, IDE & Workspace and Build go on reading the same settings.

It is set once for the project (KARNEX, 2026-12-08: "can be very first step or may not be needed for every
iteration … configure very first time and option to modify it later"): it sits in Project Configuration, is
*configured* from the first save, Apply or Confirm (or when the project folder was made with its tools stated),
and IDE & Workspace and Build wait until it is. It can be changed later; each change is recorded.

What it adds is the *environment record* (``<data>/<project>/dev_env.json``): every saved change with its
old and new values, numbered ENV-01, ENV-02 … with a fingerprint of the environment. Every IDE build
records the environment it ran with (``mark``), and a software release keeps it with its build.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path

from app.services import ide_detect, ide_state
from app.services.ide_workspace_service import IdeError, IdeWorkspaceService
from app.services.workspace_service import FOLDERS, WorkspaceError, WorkspaceService, hosted

_LOCK = threading.Lock()

# the environment: what is fingerprinted, in this order, with the name the record shows
FIELDS: list[tuple[str, str]] = [
    ("kstackExe", "K-Stack program"),
    ("kstackVersion", "K-Stack version"),
    ("targetDevice", "Target device"),
    ("ide", "IDE"),
    ("ideVersion", "IDE version"),
    ("toolchain", "Compiler"),
    ("compilerVersion", "Compiler version"),
    ("configuration", "Configuration"),
    ("sipPath", "SIP / SDK package"),
]
LABEL = dict(FIELDS)

# the IDE of the build -> the workspace platform the IDE project is made for (CMake: a plain folder)
IDE_PLATFORM = {"aurix": "aurix", "s32ds": "s32ds", "e2studio": "e2studio", "mplab": "mplab", "cmake": ""}


class DevEnvError(ValueError):
    """Something the engineer has to do first (409)."""


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def fingerprint(env: dict) -> str:
    canon = json.dumps({k: str(env.get(k, "") or "") for k, _ in FIELDS}, sort_keys=True)
    return hashlib.sha256(canon.encode("utf-8")).hexdigest()


def _same_version(stated: str, installed: str) -> bool:
    a, b = ide_detect.parse_version(stated), ide_detect.parse_version(installed)
    if not a or not b:
        return True
    n = min(len(a), len(b))
    return a[:n] == b[:n]


class DevEnvService:
    def __init__(self, workspaces: WorkspaceService | None = None, data_dir: Path | None = None):
        self.workspaces = workspaces or WorkspaceService()
        self.ide = IdeWorkspaceService(self.workspaces, data_dir)
        self.data_dir = self.ide.data_dir

    # ------------------------------------------------------------ the record
    def _file(self, project_id: str) -> Path:
        return Path(self.data_dir) / project_id / "dev_env.json"

    def record(self, project_id: str) -> dict:
        try:
            r = json.loads(self._file(project_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            r = {}
        return {"history": list(r.get("history", [])), "configuredAt": r.get("configuredAt", ""),
                "configuredBy": r.get("configuredBy", "")}

    def _write_record(self, project_id: str, rec: dict) -> None:
        with _LOCK:
            f = self._file(project_id)
            f.parent.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(rec, indent=1), encoding="utf-8")
            tmp.replace(f)

    def configured(self, project_id: str) -> dict:
        """Whether the environment was set up: confirmed here (a save, Apply or Confirm with the project folder made),
        or stated when the project folder was made (the set-up's K-Stack and IDE step)."""
        rec = self.record(project_id)
        if rec["configuredAt"]:
            return {"configured": True, "at": rec["configuredAt"], "by": rec["configuredBy"], "how": "here"}
        ws = self.workspaces.get(project_id)
        tc = (getattr(ws, "toolchain", {}) or {}) if ws else {}
        if ws and ws.root and (ws.kstackExe or tc.get("workspaceVersion") or tc.get("compilerVersion")):
            return {"configured": True, "at": ws.createdAt, "by": "", "how": "project"}
        return {"configured": False, "at": "", "by": "", "how": ""}

    def _mark_configured(self, project_id: str, by: str = "") -> None:
        rec = self.record(project_id)
        if rec["configuredAt"]:
            return
        rec["configuredAt"], rec["configuredBy"] = _now(), (by or "")[:80]
        self._write_record(project_id, rec)

    def confirm(self, project_id: str, by: str = "") -> dict:
        """The engineer confirms the environment as it is (first set-up): it counts as configured."""
        ws = self.workspaces.get(project_id)
        if not ws or not ws.root:
            raise DevEnvError("Create the project folder first.")
        self._mark_configured(project_id, by)
        return self.view(project_id)

    def status(self, project_id: str) -> dict:
        """What the gate of IDE & Workspace and Build needs, without scanning the computer."""
        self.workspaces.projects.get(project_id)
        mark = self.mark(project_id)
        return {**self.configured(project_id), "id": mark["id"], "text": mark["text"]}

    # ------------------------------------------------------------ the environment now
    def current(self, project_id: str) -> dict:
        """The environment as the studio holds it now (the fields of FIELDS)."""
        ws = self.workspaces.get(project_id)
        tc = dict(getattr(ws, "toolchain", {}) or {}) if ws else {}
        state = ide_state.load(self.data_dir, project_id)
        ide, toolchain = state["ide"], state["toolchain"]
        if not ide:                                   # as the IDE page shows it before a first choice
            sel = self.workspaces.selections.get(project_id)
            ide = self.ide.default_ide(ws, sel)
        spec = ide_detect.ide_spec(ide, self.data_dir) or {}
        if not toolchain or toolchain not in spec.get("toolchains", []):
            toolchain = (spec.get("toolchains") or [""])[0]
        return {"kstackExe": ws.kstackExe if ws else "", "kstackVersion": tc.get("kstackVersion", ""),
                "targetDevice": tc.get("targetDevice", ""), "ide": ide, "ideVersion": tc.get("workspaceVersion", ""),
                "toolchain": toolchain, "compilerVersion": tc.get("compilerVersion", ""),
                "configuration": state["configuration"], "sipPath": tc.get("sipPath", "")}

    def mark(self, project_id: str) -> dict:
        """What a build records: the environment's number, fingerprint and the tools in one line."""
        env = self.current(project_id)
        hist = self.record(project_id)["history"]
        fp = fingerprint(env)
        last = hist[-1] if hist else None
        eid = last["id"] if last and last.get("fingerprint") == fp else ("" if not last else f"{last['id']}+")
        ide = (ide_detect.ide_spec(env["ide"], self.data_dir) or {}).get("label", env["ide"])
        tc = (ide_detect.toolchain_spec(env["toolchain"], self.data_dir) or {}).get("label", env["toolchain"])
        parts = [f"K-Stack {env['kstackVersion']}".strip() if env["kstackExe"] or env["kstackVersion"] else "",
                 f"{ide} {env['ideVersion']}".strip(), f"{tc} {env['compilerVersion']}".strip()]
        return {"id": eid, "fingerprint": fp, "short": fp[:8],
                "text": " · ".join(p for p in parts if p), "env": env}

    # ------------------------------------------------------------ the page
    def view(self, project_id: str) -> dict:
        self.workspaces.projects.get(project_id)          # 404 for an unknown project
        ws = self.workspaces.get(project_id)
        sel = self.workspaces.selections.get(project_id)
        created = bool(ws and ws.root)
        env = self.current(project_id)
        sup = ide_detect.support(self.data_dir)
        inst = ide_detect.installations(self.data_dir)
        ide_row, tc_row = ide_detect.find(inst, env["ide"], env["toolchain"])
        tc_specs = {t["id"]: t for t in sup.get("toolchains", [])}
        ides = [{"id": s["id"], "label": s["label"], "rangeText": ide_detect.range_text(s.get("supported")),
                 "toolchains": [{"id": t, "label": tc_specs.get(t, {}).get("label", t),
                                 "rangeText": ide_detect.range_text(tc_specs.get(t, {}).get("supported"))}
                                for t in s.get("toolchains", [])]}
                for s in sup.get("ides", [])]
        root = Path(ws.root) if created else None
        shown_root = (ws.clientRoot or ws.root) if created else ""
        folders = []
        for f in FOLDERS:
            path = getattr(ws, f["key"], "") if created else ""
            folders.append({"key": f["key"], "name": f["name"], "purpose": f["purpose"], "path": path,
                            "exists": bool(path and Path(path).is_dir()),
                            "elsewhere": bool(f["key"] == "workspace" and path and root and Path(path).parent != root)})
        state = ide_state.load(self.data_dir, project_id)
        rec = self.record(project_id)
        mark = self.mark(project_id)
        return {
            "projectName": getattr(ws, "projectName", "") or self.workspaces.projects.get(project_id).name,
            "created": created, "hosted": hosted(), "configured": self.configured(project_id),
            "project": {"root": shown_root, "folders": folders},
            "kstack": {"exe": env["kstackExe"], "version": env["kstackVersion"], "targetDevice": env["targetDevice"],
                       "devicePackage": (getattr(ws, "toolchain", {}) or {}).get("devicePackage", "") if ws else "",
                       "kpaPath": getattr(ws, "kpaPath", "") if ws else "", "folder": getattr(ws, "kstack", "") if ws else "",
                       "installFolder": ide_detect.kstack_root(self.data_dir)},
            "mcu": getattr(sel, "mcu", "") if sel else "",
            "settings": {"ide": env["ide"], "toolchain": env["toolchain"], "configuration": env["configuration"],
                         "ideVersion": env["ideVersion"], "compilerVersion": env["compilerVersion"], "sipPath": env["sipPath"],
                         "workspaceFolder": self._workspace_shown(ws)},
            "installed": {"ide": ide_row, "compiler": tc_row},
            "ides": ides,
            "installations": inst,
            "workspaceAt": state.get("workspaceAt", ""),
            "checks": self._checks(env, ws, sel, ide_row, tc_row, folders, created, state),
            "record": {"id": mark["id"], "fingerprint": mark["fingerprint"], "short": mark["short"], "text": mark["text"],
                       "history": list(reversed(rec["history"]))[:20]},
        }

    @staticmethod
    def _workspace_shown(ws) -> str:
        """The IDE workspace folder as the engineer sees it: on the hosted site under the project folder on their PC."""
        path = getattr(ws, "workspace", "") if ws else ""
        root, client = (getattr(ws, "root", "") or ""), (getattr(ws, "clientRoot", "") or "")
        if hosted() and client and path and root and Path(path).is_relative_to(Path(root)):
            sep = "\\" if "\\" in client or ":" in client else "/"
            rel = Path(path).relative_to(Path(root)).parts
            return client.rstrip("\\/") + "".join(sep + p for p in rel)
        return path

    def _checks(self, env, ws, sel, ide_row, tc_row, folders, created, state) -> list[dict]:
        out: list[dict] = []

        def add(level: str, text: str) -> None:
            out.append({"level": level, "text": text})

        if not created:
            add("error", "The project folder has not been made yet: choose where it goes and press Create project folder.")
        else:
            missing = [f["name"] for f in folders if not f["exists"]]
            if hosted() and ws.clientRoot:
                add("ok", f"The project folder is on your PC: {ws.clientRoot}.")
            elif missing:
                add("warn", "Missing in the project folder: " + ", ".join(missing) + ". Apply to project makes them again.")
            else:
                add("ok", "The project folder and its four folders are in place.")
        if env["kstackExe"]:
            if hosted() or Path(env["kstackExe"]).exists():
                add("ok", f"K-Stack {env['kstackVersion'] or '(version not stated)'}: {env['kstackExe']}.")
            else:
                add("warn", f"The K-Stack program was not found at {env['kstackExe']}.")
        elif hosted():
            # the hosted site reaches K-Stack through the KStack Local Agent on the engineer's PC: no program path needed
            if env["kstackVersion"]:
                add("ok", f"K-Stack {env['kstackVersion']} runs through the KStack Local Agent on your PC: "
                          "no program path is needed on this site.")
            else:
                add("warn", "K-Stack runs through the KStack Local Agent on your PC: start the agent so its version is recorded "
                            "(no program path is needed on this site).")
        else:
            add("warn", "No K-Stack program chosen: K-Stack cannot be opened or run from the studio.")
        mcu = getattr(sel, "mcu", "") if sel else ""
        if env["targetDevice"] and mcu and env["targetDevice"].lower() != mcu.lower():
            add("warn", f"The K-Stack target device {env['targetDevice']} differs from the project's MCU {mcu}.")
        elif env["targetDevice"] or mcu:
            add("ok", f"Target device {env['targetDevice'] or mcu}.")
        where = "on the server AI Studio runs on" if hosted() else "on this PC"
        for row, kind, stated in ((ide_row, "IDE", env["ideVersion"]), (tc_row, "Compiler", env["compilerVersion"])):
            if not row:
                add("error", f"Choose the {kind.lower()}.")
                continue
            label = row["label"]
            if row["status"] == "missing":
                add("warn" if hosted() else "error", f"{label} is not installed {where}" + (
                    ": build in the IDE on your PC." if hosted() else ": install it, choose another, or set its path. The build is blocked."))
            elif row["status"] in ("old", "new"):
                add("error", f"{label} {row['version']} is outside the supported range ({row['rangeText']}). The build is blocked.")
            elif row["status"] == "unknown":
                add("warn", f"{label} is installed, but its version could not be read.")
            else:
                add("ok", f"{label} {row['version']} is installed and supported ({row['rangeText']}).")
            if row["status"] != "missing" and stated and row["version"] and not _same_version(stated, row["version"]):
                add("warn", f"You chose {label} {stated}, but {row['version']} is installed {where}.")
        if created:
            if not state.get("workspaceAt"):
                add("warn", "The IDE project has not been made from these settings yet: press Apply to project.")
            else:
                add("ok", f"IDE project last updated {state['workspaceAt'].replace('T', ' ')[:16]}.")
        return out

    # ------------------------------------------------------------ changes
    def save(self, project_id: str, changes: dict, by: str = "") -> dict:
        """Save the environment. Only the keys given change; every change goes into the record."""
        changes = {k: (v.strip().strip('"')[:300] if isinstance(v, str) else v) for k, v in (changes or {}).items()
                   if k in LABEL and v is not None}
        before = self.current(project_id)
        ws = self.workspaces.get(project_id)
        ide_keys = {k: changes[k] for k in ("ide", "toolchain", "configuration") if k in changes and changes[k]}
        if ide_keys.get("ide") and not ide_detect.ide_spec(ide_keys["ide"], self.data_dir):
            raise DevEnvError(f"Unknown IDE: {ide_keys['ide']}")
        if ide_keys.get("configuration") and ide_keys["configuration"] not in ("Debug", "Release"):
            raise DevEnvError("Configuration is Debug or Release.")
        if ide_keys.get("toolchain"):
            ide = ide_keys.get("ide") or before["ide"]
            spec = ide_detect.ide_spec(ide, self.data_dir) or {}
            if ide_keys["toolchain"] not in spec.get("toolchains", []):
                raise DevEnvError(f"{spec.get('label', ide)} does not build with {ide_keys['toolchain']}.")
        ws_keys = {k: changes[k] for k in ("kstackExe", "kstackVersion", "targetDevice", "ideVersion", "compilerVersion", "sipPath")
                   if k in changes}
        if ws_keys and not ws:
            raise DevEnvError("Create the project folder first: K-Stack and the tool versions are kept with it.")
        # the IDE of the build, its compiler and configuration
        if ide_keys:
            state = ide_state.load(self.data_dir, project_id)
            if not state["ide"]:
                state["ide"] = before["ide"]
            if ide_keys.get("ide"):
                state["ide"] = ide_keys["ide"]
                spec = ide_detect.ide_spec(state["ide"], self.data_dir) or {}
                if state["toolchain"] not in spec.get("toolchains", []):
                    state["toolchain"] = (spec.get("toolchains") or [""])[0]
            if ide_keys.get("toolchain"):
                state["toolchain"] = ide_keys["toolchain"]
            if ide_keys.get("configuration"):
                state["configuration"] = ide_keys["configuration"]
            ide_state.save(self.data_dir, project_id, state)
        # K-Stack, the stated versions and the workspace platform, kept with the project folder
        if ws:
            if "kstackExe" in ws_keys:
                ws.kstackExe = ws_keys["kstackExe"]
            names = {"kstackVersion": "kstackVersion", "targetDevice": "targetDevice", "ideVersion": "workspaceVersion",
                     "compilerVersion": "compilerVersion", "sipPath": "sipPath"}
            for k, key in names.items():
                if k in ws_keys:
                    if ws_keys[k]:
                        ws.toolchain[key] = ws_keys[k]
                    else:
                        ws.toolchain.pop(key, None)
            tc_label = (ide_detect.toolchain_spec(self.current(project_id)["toolchain"], self.data_dir) or {}).get("label", "")
            if tc_label:
                ws.toolchain["compiler"] = tc_label
            if ide_keys.get("ide"):
                self._set_platform(ws, ide_keys["ide"])
            self.workspaces._save(ws)
            self.workspaces._note_toolchain(project_id, ws)
            if "targetDevice" in ws_keys and ws_keys["targetDevice"] != before["targetDevice"]:
                self.workspaces.selections.set_mcu(project_id, ws_keys["targetDevice"], ws.toolchain.get("devicePackage", ""))
        after = self.current(project_id)
        diff = [{"field": k, "label": LABEL[k], "old": str(before.get(k, "") or ""), "new": str(after.get(k, "") or "")}
                for k, _ in FIELDS if str(before.get(k, "") or "") != str(after.get(k, "") or "")]
        if ws:
            self._mark_configured(project_id, by)
        if diff:
            rec = self.record(project_id)
            n = len(rec["history"]) + 1
            rec["history"].append({"id": f"ENV-{n:02d}", "at": _now(), "by": (by or "")[:80], "changes": diff,
                                   "fingerprint": fingerprint(after)})
            self._write_record(project_id, rec)
        return self.view(project_id)

    def _set_platform(self, ws, ide: str) -> None:
        """The IDE project is made for the chosen IDE (its template); CMake: a plain folder."""
        from app.services.workspace_service import _find, _platform_specs

        pid = IDE_PLATFORM.get(ide, ws.platformId)
        if pid == ws.platformId:
            return
        spec = next((s for s in _platform_specs() if s["id"] == pid), None)
        ws.platformId = pid
        ws.platformLabel = spec["label"] if spec else ""
        ws.platformExe = (_find(spec) if spec else "") or ""

    def create_folder(self, project_id: str, location: str, workspace_location: str = "", by: str = "") -> dict:
        """Make the project folder (01_User_Data … 04_AI_Data) with the environment chosen so far."""
        from app.models.workspace import CreateWorkspaceRequest

        if not (location or "").strip():
            raise DevEnvError("Choose where the project folder goes.")
        env = self.current(project_id)
        try:
            self.workspaces.create(project_id, CreateWorkspaceRequest(
                location=location.strip(), workspaceLocation=(workspace_location or "").strip(),
                platformId=IDE_PLATFORM.get(env["ide"], ""), kstackExe=env["kstackExe"]))
        except WorkspaceError as e:
            raise DevEnvError(str(e)) from e
        return self.save(project_id, {}, by)

    def apply(self, project_id: str) -> dict:
        """Write the environment into the project: the K-Stack project and the IDE project are made again
        from it (Update workspace), so the next build uses it."""
        ws = self.workspaces.get(project_id)
        if not ws or not ws.root:
            raise DevEnvError("Create the project folder first.")
        steps: list[str] = []
        try:
            self.workspaces.generate(project_id)
            steps.append("K-Stack project and project files written.")
        except WorkspaceError as e:
            raise DevEnvError(str(e)) from e
        try:
            res = self.ide.update_workspace(project_id)
            steps += res.get("steps", [])
        except IdeError as e:
            raise DevEnvError(str(e)) from e
        self._mark_configured(project_id)
        return {"steps": steps, **self.view(project_id)}
