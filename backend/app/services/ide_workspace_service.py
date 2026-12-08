"""IDE Workspace & Build: the project tab that creates the IDE project from K-Stack's output, keeps it in
sync and builds it (phases 1-5 together).

The wizard's K-Stack/IDE step creates the IDE project through `IdeWorkspaceService.create_project`
(the same function the tab's "Update workspace" uses), so both stay one path.
"""
from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from pathlib import Path

from app.core.config import settings
from app.data.peripherals import modules_of
from app.generate.ide_workspace import aurix_template, create_ide_project, is_aurix
from app.generate.kstack_port import plan_port
from app.generate.kstack_hw_project import safe_name
from app.services import bsw_licenses, bsw_modules, ide_build, ide_detect, ide_files, ide_state
from app.services.workspace_service import WorkspaceService, hosted

PLATFORM_IDE = {"aurix": "aurix", "tasking": "aurix", "s32ds": "s32ds", "e2studio": "e2studio", "mplab": "mplab"}


class IdeError(ValueError):
    """Something the engineer has to do first (409)."""


@dataclass
class Ctx:
    ws: object
    sel: object
    plan: list
    proj: Path
    gen_root: str
    gen_rel: str
    state: dict
    support: dict
    kstack_root: str


def create_project(root: Path, name: str, platform_id: str, platform_label: str, sel, plan, platform_exe: str = "") -> dict:
    """The IDE project from the template (AURIX Studio, S32 Design Studio, Eclipse) or a plain folder with
    CMakeLists.txt. Used by the wizard and by Update workspace."""
    return create_ide_project(root, name, platform_id, platform_label, sel, plan, platform_exe)


class IdeWorkspaceService:
    def __init__(self, workspaces: WorkspaceService | None = None, data_dir: Path | None = None):
        self.workspaces = workspaces or WorkspaceService()
        self.data_dir = Path(data_dir or self.workspaces.data_dir or settings.data_dir)

    # ------------------------------------------------------------ context
    def _ctx(self, project_id: str, need_project: bool = False, need_ws: bool = True) -> Ctx:
        ws = self.workspaces.get(project_id)
        if ws is None and need_ws:
            raise IdeError("Create the project folder first (wizard step K-Stack / IDE).")
        if ws is None:          # the module list works before the project folder exists (wizard)
            from types import SimpleNamespace
            self.workspaces.projects.get(project_id)        # 404 for an unknown project
            ws = SimpleNamespace(ideProjectPath="", workspace="", root="", projectName="", genFolder="", modules=[],
                                 platformId="", platformLabel="", platformExe="")
        sel = self.workspaces.selections.get(project_id)
        plan = plan_port(sel.variantId, sel.hardware, sel.requirement) if sel else []
        proj = Path(ws.ideProjectPath) if ws.ideProjectPath else             Path(ws.workspace or ws.root or self.data_dir / project_id / "ide" / "none") / safe_name(ws.projectName or "Project")
        if need_project and not proj.is_dir():
            raise IdeError("The IDE project has not been created yet: use Update workspace.")
        gen_root = ws.genFolder or ""
        try:
            gen_rel = Path(gen_root).resolve().relative_to(proj.resolve()).as_posix() if gen_root else ""
        except ValueError:
            gen_rel = ""
        support = ide_detect.support(self.data_dir)
        state = ide_state.load(self.data_dir, project_id)
        if not state["ide"]:
            state["ide"] = self.default_ide(ws, sel)
        spec = ide_detect.ide_spec(state["ide"], self.data_dir) or {}
        if not state["toolchain"] or state["toolchain"] not in spec.get("toolchains", []):
            state["toolchain"] = (spec.get("toolchains") or [""])[0]
        return Ctx(ws, sel, plan, proj, gen_root, gen_rel, state, support, ide_detect.kstack_root(self.data_dir))

    @staticmethod
    def default_ide(ws, sel) -> str:
        pid = getattr(ws, "platformId", "") or ""
        if pid in PLATFORM_IDE:
            return PLATFORM_IDE[pid]
        return "aurix" if sel and is_aurix(sel.mcu) else "cmake"

    def _save(self, project_id: str, ctx: Ctx) -> None:
        ide_state.save(self.data_dir, project_id, ctx.state)

    @staticmethod
    def _peripheral_modules(sel) -> dict[str, list[str]]:
        out = {}
        for p in (getattr(getattr(sel, "hardware", None), "peripherals", None) or []):
            if p.count > 0 and not p.custom:
                out[p.name or p.id] = modules_of(p.id)
        return out

    # ------------------------------------------------------------ modules (phases 2 and 3)
    def _overview(self, ctx: Ctx) -> dict:
        return bsw_modules.overview(sel=ctx.sel, plan=ctx.plan, state=ctx.state, support=ctx.support,
                                    kstack_root=ctx.kstack_root, gen_root=ctx.gen_root,
                                    proj=ctx.proj if ctx.proj.is_dir() else None,
                                    kstack_project_modules=list(getattr(ctx.ws, "modules", []) or []),
                                    peripherals_modules=self._peripheral_modules(ctx.sel))

    def modules(self, project_id: str) -> dict:
        return self._overview(self._ctx(project_id, need_ws=False))

    def set_modules(self, project_id: str, add: list[str] | None = None, remove: list[str] | None = None,
                    restore: list[str] | None = None) -> dict:
        ctx = self._ctx(project_id, need_ws=False)
        m = ctx.state["modules"]
        for name in add or []:
            name = name.strip()
            if not name or not name.replace("_", "").isalnum():
                raise IdeError(f"Not a module name: {name!r}")
            if name in m["remove"]:
                m["remove"].remove(name)
            elif name not in m["add"]:
                m["add"].append(name)
        for name in restore or []:
            if name in m["remove"]:
                m["remove"].remove(name)
        for name in remove or []:
            if name in bsw_modules.BASE:
                raise IdeError(f"{name} is a base module and stays in the build.")
            if name in m["add"]:
                m["add"].remove(name)
            elif name not in m["remove"]:
                m["remove"].append(name)
        self._save(project_id, ctx)
        return self._overview(ctx)

    def set_provider(self, project_id: str, module: str, kind: str | None) -> dict:
        ctx = self._ctx(project_id, need_ws=False)
        providers = ctx.state["modules"]["providers"]
        if not kind:
            providers.pop(module, None)
        else:
            if kind not in ("wrapper", "cdd", "import"):
                raise IdeError(f"Unknown provider: {kind}")
            entry = {"kind": kind}
            if ctx.proj.is_dir():
                made = bsw_modules.make_provider(ctx.proj, module, kind, getattr(ctx.sel, "mcu", ""))
                entry.update(folder=made["folder"], sdk=made.get("sdk", ""), created=made["created"])
                if kind == "cdd":
                    bsw_modules.write_cdd_hooks(ctx.proj, {**providers, module: entry})
            providers[module] = entry
        self._save(project_id, ctx)
        return self._overview(ctx)

    def record_license(self, project_id: str, report: dict) -> dict:
        ctx = self._ctx(project_id, need_ws=False)
        ctx.state["license"] = bsw_licenses.record(ctx.state.get("license"), report)
        self._save(project_id, ctx)
        return self._overview(ctx)

    def record_catalog(self, project_id: str, catalog: dict) -> dict:
        import time

        ctx = self._ctx(project_id, need_ws=False)
        mods: list[str] = []
        for group in catalog.get("catalog") or []:          # K-Stack's [{layer, modules[]}]
            for m in group.get("modules") or []:
                mods.append(m if isinstance(m, str) else (m.get("name") or m.get("shortName") or ""))
        mods += [m for m in catalog.get("modules") or [] if isinstance(m, str)]
        ctx.state["catalog"] = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "part": catalog.get("part", ""),
                                "modules": sorted({m for m in mods if m}),
                                "deviceModules": [d for d in catalog.get("deviceModules") or [] if isinstance(d, dict)],
                                "projectModules": [m for m in catalog.get("projectModules") or [] if isinstance(m, str)],
                                "generator": str(catalog.get("generator", ""))}
        self._save(project_id, ctx)
        return self._overview(ctx)

    # ------------------------------------------------------------ links and sources
    def _links(self, ctx: Ctx, ov: dict) -> dict[str, str]:
        if ctx.state.get("copyStatic") or not ctx.kstack_root:
            return {}
        mods = [r["name"] for r in ov["modules"] if r.get("inBuild") and r["where"] != "outside"]
        return bsw_modules.link_static(ctx.proj, ctx.kstack_root, mods, ctx.support.get("kstackStatic", []), False)["links"]

    def _source_dirs(self, ctx: Ctx) -> list[str]:
        dirs = ["src", "swc", "rte", "drivers", "bsw/static"]
        if ctx.gen_rel and not ide_files._under(ctx.gen_rel, ["src"]):
            dirs.insert(1, ctx.gen_rel)
        if (ctx.proj / "Libraries").is_dir():
            dirs.append("Libraries")
        return dirs

    def _copy_swcs(self, project_id: str, proj: Path) -> list[str]:
        """The studio's SWC sources into swc/ (refreshed on every update; main.c stays the engineer's)."""
        src = self.data_dir / project_id / "code" / "src"
        if not src.is_dir():
            return []
        out = []
        (proj / "swc").mkdir(exist_ok=True)
        for f in sorted(src.glob("*.[ch]")):
            if f.name.lower() == "main.c":
                continue
            shutil.copy2(f, proj / "swc" / f.name)
            out.append(f"swc/{f.name}")
        return out

    # ------------------------------------------------------------ files and include paths (phase 4)
    def files(self, project_id: str) -> dict:
        ctx = self._ctx(project_id)
        ov = self._overview(ctx)
        links = self._links(ctx, ov)
        return {**ide_files.tree(ctx.proj, ctx.gen_rel, ctx.state, links, ctx.kstack_root),
                "genRel": ctx.gen_rel, "name": ctx.proj.name}

    def add_files(self, project_id: str, folder: str, files: list[tuple[str, bytes]], overwrite: bool = False) -> dict:
        ctx = self._ctx(project_id, need_project=True)
        try:
            out = ide_files.add_files(ctx.proj, folder, files, ctx.gen_rel, ctx.state, overwrite)
        except ide_files.FileOpError as e:
            raise IdeError(str(e)) from e
        self._save(project_id, ctx)
        return {"result": out, **self.files(project_id)}

    def new_folder(self, project_id: str, parent: str, name: str) -> dict:
        ctx = self._ctx(project_id, need_project=True)
        try:
            out = ide_files.new_folder(ctx.proj, parent, name, ctx.gen_rel, ctx.state)
        except ide_files.FileOpError as e:
            raise IdeError(str(e)) from e
        self._save(project_id, ctx)
        return {"result": out, **self.files(project_id)}

    def move(self, project_id: str, src: str, dst: str) -> dict:
        ctx = self._ctx(project_id, need_project=True)
        try:
            out = ide_files.move(ctx.proj, src, dst, ctx.gen_rel, ctx.state)
        except ide_files.FileOpError as e:
            raise IdeError(str(e)) from e
        self._write_includes(ctx)                            # moved folders keep their include paths
        self._save(project_id, ctx)
        return {"result": out, **self.files(project_id)}

    def exclude(self, project_id: str, path: str, excluded: bool) -> dict:
        ctx = self._ctx(project_id, need_project=True)
        try:
            out = ide_files.exclude(ctx.proj, path, excluded, ctx.state)
        except ide_files.FileOpError as e:
            raise IdeError(str(e)) from e
        self._write_includes(ctx)
        self._save(project_id, ctx)
        return {"result": out, **self.files(project_id)}

    def includes(self, project_id: str) -> dict:
        ctx = self._ctx(project_id)
        links = self._links(ctx, self._overview(ctx))
        return ide_files.include_view(ctx.proj, ctx.state, ctx.gen_rel, links, ctx.kstack_root)

    def set_includes(self, project_id: str, manual: list[str] | None = None, defines: list[str] | None = None,
                     auto: bool | None = None) -> dict:
        ctx = self._ctx(project_id)
        if manual is not None:
            ctx.state["manualIncludes"] = [m.strip().replace("\\", "/") for m in manual if m.strip()]
        if defines is not None:
            ctx.state["defines"] = [d.strip() for d in defines if d.strip()]
        if auto is not None:
            ctx.state["autoInclude"] = bool(auto)
        if ctx.proj.is_dir():
            self._write_includes(ctx)
        self._save(project_id, ctx)
        return self.includes(project_id)

    def sync_includes(self, project_id: str) -> dict:
        ctx = self._ctx(project_id, need_project=True)
        self._write_includes(ctx)
        self._save(project_id, ctx)
        return self.includes(project_id)

    def _write_includes(self, ctx: Ctx) -> dict:
        ov = self._overview(ctx)
        return ide_files.write_all(ctx.proj, ctx.proj.name, ctx.state, self._links(ctx, ov), ctx.kstack_root,
                                   self._source_dirs(ctx))

    # ------------------------------------------------------------ update workspace
    def update_workspace(self, project_id: str) -> dict:
        import time

        ctx = self._ctx(project_id)
        if ctx.sel is None:
            raise IdeError("Choose the ECU and the hardware first.")
        ws = ctx.ws
        steps: list[str] = []
        made = create_project(Path(ws.workspace), safe_name(ws.projectName or ctx.proj.name), ws.platformId,
                              ws.platformLabel, ctx.sel, ctx.plan, ws.platformExe)
        if not ws.ideProjectPath:
            ws.ideProjectPath = str(made["path"])
            self.workspaces._save(ws)
            ctx = self._ctx(project_id)
        if made.get("created"):
            steps.append("Project files: " + ", ".join(made["created"]))
        ov = self._overview(ctx)
        # static BSW: linked from the K-Stack install, or copied
        mods = [r["name"] for r in ov["modules"] if r.get("inBuild") and r["where"] != "outside"]
        st = bsw_modules.link_static(ctx.proj, ctx.kstack_root, mods, ctx.support.get("kstackStatic", []),
                                     bool(ctx.state.get("copyStatic")))
        if st["copied"]:
            steps.append("Static source copied: " + ", ".join(st["copied"]))
        if st["links"]:
            steps.append(f"Static source linked through KSTACK_ROOT: {len(st['links'])} modules")
        if st["missing"] and ctx.kstack_root:
            steps.append("No static source in the K-Stack install for: " + ", ".join(st["missing"]))
        if not ctx.kstack_root:
            steps.append("K-Stack's install folder is not known (set KSTACK_ROOT or Set path for K-Stack): static source not linked.")
        # providers of modules outside K-Stack
        providers = ctx.state["modules"]["providers"]
        for mod, prov in providers.items():
            if prov.get("kind") in ("wrapper", "cdd", "import"):
                made_p = bsw_modules.make_provider(ctx.proj, mod, prov["kind"], getattr(ctx.sel, "mcu", ""))
                prov.setdefault("folder", made_p["folder"])
        if bsw_modules.write_cdd_hooks(ctx.proj, providers):
            steps.append("drivers/Cdd_Init.c calls every complex driver's init")
        swcs = self._copy_swcs(project_id, ctx.proj)
        if swcs:
            steps.append(f"SWC sources: {len(swcs)} files in swc/")
        written = self._write_includes(ctx)
        steps.append(f"Include paths: {len(written['includes'])} written to " + ", ".join(written["written"]))
        ctx.state["workspaceAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        ctx.state["workspaceFrom"] = "template" if (ctx.state["ide"] == "aurix" and aurix_template()) else "generated"
        self._save(project_id, ctx)
        return {"steps": steps, **self.view(project_id)}

    def set_settings(self, project_id: str, changes: dict) -> dict:
        ctx = self._ctx(project_id)
        if "ide" in changes and changes["ide"]:
            spec = ide_detect.ide_spec(changes["ide"], self.data_dir)
            if not spec:
                raise IdeError(f"Unknown IDE: {changes['ide']}")
            ctx.state["ide"] = changes["ide"]
            if ctx.state["toolchain"] not in spec.get("toolchains", []):
                ctx.state["toolchain"] = (spec.get("toolchains") or [""])[0]
        if changes.get("toolchain"):
            spec = ide_detect.ide_spec(ctx.state["ide"], self.data_dir) or {}
            if changes["toolchain"] not in spec.get("toolchains", []):
                raise IdeError(f"{spec.get('label', ctx.state['ide'])} does not build with {changes['toolchain']}.")
            ctx.state["toolchain"] = changes["toolchain"]
        if changes.get("configuration"):
            if changes["configuration"] not in ("Debug", "Release"):
                raise IdeError("Configuration is Debug or Release.")
            ctx.state["configuration"] = changes["configuration"]
        for key in ("copyStatic", "autoInclude"):
            if key in changes and changes[key] is not None:
                ctx.state[key] = bool(changes[key])
        self._save(project_id, ctx)
        return self.view(project_id)

    # ------------------------------------------------------------ the page
    def _ready(self, ctx: Ctx, ov: dict, inst: dict, inc: dict) -> tuple[list[dict], list[str]]:
        ide, tc = ide_detect.find(inst, ctx.state["ide"], ctx.state["toolchain"])
        items, blockers = [], []
        for label, row in ((ide and ide["label"], ide), (tc and tc["label"], tc)):
            if not row:
                continue
            ok = row["status"] in ("ok", "unknown")
            items.append({"label": f"{row['label']} {row['version']}".strip(),
                          "state": "ok" if row["status"] == "ok" else "warn" if ok else "error",
                          "detail": {"ok": "supported version", "unknown": "version not read", "missing": "not found",
                                     "old": f"needs {row['rangeText']}", "new": f"supported: {row['rangeText']}"}[row["status"]]})
        blockers += ide_detect.blockers(inst, ctx.state["ide"], ctx.state["toolchain"])
        has_project = ctx.proj.is_dir() and any((ctx.proj / f).is_file() for f in (".cproject", "CMakeLists.txt", ".project"))
        tmpl = "iLLD, startup, linker" if (ctx.proj / "Libraries").is_dir() else "project files" if has_project else "not created"
        items.append({"label": "Template project", "state": "ok" if has_project else "error", "detail": tmpl})
        if not has_project:
            blockers.append("The IDE project has not been created: use Update workspace.")
        swcs = len(list((ctx.proj / "swc").glob("*.c"))) if (ctx.proj / "swc").is_dir() else 0
        rte = any(ctx.proj.rglob("Rte.c")) if ctx.proj.is_dir() else False
        items.append({"label": "SWCs and RTE in sources", "state": "ok" if (swcs or rte) else "warn",
                      "detail": f"{swcs}" + (" + Rte.c" if rte else " · no RTE yet")})
        items.append({"label": "Include paths in sync", "state": "ok" if inc["inSync"] else "warn",
                      "detail": "in sync" if inc["inSync"] else f"{len(inc['pending'])} missing"})
        lic = ov["license"]
        items.append({"label": "Licences", "state": "ok" if lic["state"] in ("online", "grace") else "error",
                      "detail": lic["text"]})
        mb = ov["blockers"]
        items.append({"label": "BSW modules", "state": "ok" if not mb else "error",
                      "detail": "ready" if not mb else f"{len(mb)} to fix"})
        blockers += [b["text"] for b in mb]
        if hosted():
            blockers.append("This site runs on a server: build in the IDE on your PC (the build runs where AI Studio runs).")
        return items, list(dict.fromkeys(blockers))

    def view(self, project_id: str) -> dict:
        ctx = self._ctx(project_id)
        inst = ide_detect.installations(self.data_dir)
        ov = self._overview(ctx)
        links = self._links(ctx, ov)
        inc = ide_files.include_view(ctx.proj, ctx.state, ctx.gen_rel, links, ctx.kstack_root)
        items, blockers = self._ready(ctx, ov, inst, inc)
        hist = ide_build.history(self.data_dir, project_id)
        run = ide_build.current(project_id)
        last = hist[0] if hist else None
        gen_at = 0.0
        if ctx.gen_root and Path(ctx.gen_root).is_dir():
            gen_at = max((p.stat().st_mtime for p in Path(ctx.gen_root).rglob("*") if p.is_file()), default=0.0)
        import time
        ws_at = ctx.state.get("workspaceAt", "")
        ws_epoch = time.mktime(time.strptime(ws_at, "%Y-%m-%dT%H:%M:%S")) if ws_at else 0
        workspace = ("Not created" if not ctx.proj.is_dir() else
                     "Update needed" if (not ws_at or gen_at > ws_epoch + 1 or not inc["inSync"]) else "Up to date")
        try:
            folder = str(ctx.proj.relative_to(Path(ctx.ws.root)))
        except ValueError:
            folder = str(ctx.proj)
        sup_ides = [{"id": s["id"], "label": s["label"], "toolchains": [
            {"id": t, "label": (ide_detect.toolchain_spec(t, self.data_dir) or {}).get("label", t)} for t in s.get("toolchains", [])]}
            for s in ctx.support["ides"]]
        return {
            "settings": {"ide": ctx.state["ide"], "toolchain": ctx.state["toolchain"],
                         "configuration": ctx.state["configuration"], "folder": folder,
                         "copyStatic": ctx.state["copyStatic"], "autoInclude": ctx.state["autoInclude"]},
            "ides": sup_ides,
            "mcu": getattr(ctx.sel, "mcu", "") if ctx.sel else "",
            "projectName": ctx.proj.name,
            "workspace": {"state": workspace, "at": ws_at, "from": ctx.state.get("workspaceFrom", ""),
                          "exists": ctx.proj.is_dir()},
            "includes": inc,
            "modules": ov,
            "ready": {"items": items, "blockers": blockers, "canBuild": not blockers},
            "installations": inst,
            "build": {"running": bool(run and not run.done.is_set()), "current": run.id if run else "",
                      "last": last, "history": hist[:10]},
            "hosted": hosted(),
        }

    # ------------------------------------------------------------ build (phase 5)
    def build(self, project_id: str, configuration: str | None = None, clean: bool = False, wait: bool = False) -> dict:
        ctx = self._ctx(project_id, need_project=True)
        if configuration:
            if configuration not in ("Debug", "Release"):
                raise IdeError("Configuration is Debug or Release.")
            ctx.state["configuration"] = configuration
            self._save(project_id, ctx)
        v = self.view(project_id)
        if v["ready"]["blockers"] and not clean:
            raise IdeError("The build cannot run yet: " + " ".join(v["ready"]["blockers"]))
        inst = v["installations"]
        ide, tc = ide_detect.find(inst, ctx.state["ide"], ctx.state["toolchain"])
        if not ide or not ide["found"]:
            raise IdeError("The IDE is not installed here.")
        spec = ide_detect.ide_spec(ctx.state["ide"], self.data_dir) or {}
        tspec = ide_detect.toolchain_spec(ctx.state["toolchain"], self.data_dir) or {}
        workspace = Path(ctx.ws.workspace or ctx.proj.parent)
        lock = workspace / ".metadata" / ".lock"
        if spec.get("build") == "eclipse" and lock.exists():
            try:
                os.rename(lock, lock)
            except OSError as e:
                raise IdeError(f"{ide['label']} is open on this workspace: close it, or build there.") from e
        cmds, cfg = ide_build.commands(ide=ide, ide_spec=spec, tc=tc, proj=ctx.proj, workspace=workspace,
                                       configuration=ctx.state["configuration"], toolchain=ctx.state["toolchain"],
                                       clean=clean)
        out_dir = ide_build.output_dir(ctx.proj, ctx.state["ide"], cfg)
        # the build is marked with Software Design's baseline, and the ECU software carries it (Karnex_Release.c)
        from app.services import release_service
        mark = release_service.mark_for(project_id, self.data_dir)
        sw_version = release_service.ReleaseService(self.data_dir).next_version(project_id)
        if not clean:
            release_service.write_release_sources(ctx.proj, mark, sw_version, ctx.ws.projectName or "")
        # and with the development environment it ran with (Development Environment Setup)
        from app.services.dev_env import DevEnvService
        try:
            env = DevEnvService(self.workspaces).mark(project_id)
            env = {k: env[k] for k in ("id", "fingerprint", "short", "text")}
        except Exception:  # noqa: BLE001 - the record must not stop a build
            env = None
        meta = {"configuration": ctx.state["configuration"], "config": cfg, "clean": clean,
                "baseline": mark, "swVersion": sw_version, "environment": env,
                "toolchainLabel": (tc or {}).get("label", ""), "ideLabel": ide["label"],
                "outputRel": out_dir.relative_to(ctx.proj).as_posix()}
        try:
            run = ide_build.start(self.data_dir, project_id, cmds, cwd=ctx.proj, proj=ctx.proj, gen_rel=ctx.gen_rel,
                                  out_dir=out_dir, tc=tc, size_exe=tspec.get("size", ""), meta=meta,
                                  env=ide_build.env_with(ctx.kstack_root), wait=wait)
        except ide_build.BuildError as e:
            raise IdeError(str(e)) from e
        return {"id": run.id, "commands": cmds, **run.summary()}

    def clean(self, project_id: str) -> dict:
        ctx = self._ctx(project_id, need_project=True)
        spec = ide_detect.ide_spec(ctx.state["ide"], self.data_dir) or {}
        cfg = ide_build.config_name(ctx.proj, ctx.state["configuration"], ctx.state["toolchain"]) \
            if spec.get("build") == "eclipse" else ctx.state["configuration"]
        out_dir = ide_build.output_dir(ctx.proj, ctx.state["ide"], cfg)
        try:
            removed = ide_build.clean(ctx.proj, out_dir)
        except ide_build.BuildError as e:
            raise IdeError(str(e)) from e
        rel = out_dir.relative_to(ctx.proj).as_posix()
        return {"removed": removed, "folder": rel,
                "message": f"{rel} removed." if removed else f"{rel} was already clean."}

    def open_in_ide(self, project_id: str) -> dict:
        res = self.workspaces.open(project_id, "ide")
        return res.model_dump() if hasattr(res, "model_dump") else dict(res)
