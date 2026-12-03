"""Build-phase orchestration: detect installed dev tools and open them.

Detection is best-effort and Windows-oriented (the backend runs on the
engineer's own machine). Nothing is compiled here — the engineer drives the IDE
and K-Stack. If a required tool (the chosen IDE, or K-Stack) is not found it is
reported in `missing` so the UI can prompt the engineer to install/locate it.

There is NO generic IDE fallback: when the project has no chosen IDE/toolchain,
`needsIde` is reported instead and nothing is auto-selected — the engineer
chooses on the Architecture page and the project is generated for that IDE
specifically (AI-generated files when the IDE has no built-in template).
"""
from __future__ import annotations

import glob
import json
import os
import platform
import shutil
import subprocess
from pathlib import Path

from app.models.build_env import BuildEnv, DetectedTool, IdeSyncResult, OpenResult
from app.store.ecu_arch_store import EcuArchStore, store as default_arch_store


# --- IDE specs: keyword match against the project's toolchain + how to find/open ---
IDE_SPECS: list[dict] = [
    {"id": "keil", "label": "Keil MDK (µVision)", "keywords": ["keil", "uvision", "µvision", "mdk", "armcc", "arm compiler", "ac6", "armclang"],
     "exe": ["UV4.exe"], "ext": [".uvprojx", ".uvproj"],
     # Keil installs OUTSIDE Program Files by default (C:\Keil_v5). Search common
     # roots, every drive, and the Windows registry (see _find_exe / _keil_reg).
     "globs": [r"Keil_v5\UV4\UV4.exe", r"Keil*\UV4\UV4.exe", r"UV4\UV4.exe"],
     "abs_any_drive": [r"Keil_v5\UV4\UV4.exe", r"Keil\UV4\UV4.exe"],
     "abs": [r"C:\Keil_v5\UV4\UV4.exe", r"C:\Keil\UV4\UV4.exe"]},
    {"id": "iar", "label": "IAR Embedded Workbench", "keywords": ["iar", "embedded workbench", "ewarm", "iccarm"],
     "exe": ["IarIdePm.exe"], "ext": [".eww"],
     "globs": [r"IAR Systems\Embedded Workbench*\common\bin\IarIdePm.exe"]},
    {"id": "stm32cubeide", "label": "STM32CubeIDE", "keywords": ["stm32", "cubeide", "stm32cube"],
     "exe": ["stm32cubeide.exe"], "ext": [".project"],
     "globs": [r"STMicroelectronics\STM32Cube\STM32CubeIDE*\stm32cubeide.exe", r"STM32CubeIDE*\stm32cubeide.exe"],
     "abs": [r"C:\ST\STM32CubeIDE*\STM32CubeIDE\stm32cubeide.exe"]},
    {"id": "s32ds", "label": "NXP S32 Design Studio", "keywords": ["s32", "s32ds", "s32 design"],
     "exe": ["s32ds.exe"], "ext": [".project"],
     "globs": [r"NXP\S32DS*\eclipse\s32ds.exe", r"NXP\S32*\eclipse\s32ds.exe"]},
    {"id": "mplab", "label": "MPLAB X IDE", "keywords": ["mplab", "xc8", "xc16", "xc32", "microchip"],
     "exe": ["mplab_ide64.exe", "mplab_ide.exe"], "ext": [".x", "nbproject"],
     "globs": [r"Microchip\MPLABX\*\mplab_platform\bin\mplab_ide64.exe",
               r"Microchip\MPLABX\*\mplab_platform\bin\mplab_ide.exe"]},
    {"id": "tasking", "label": "TASKING", "keywords": ["tasking"],
     "exe": ["eclipse.exe", "eclipsec.exe"], "ext": [".project"],
     "globs": [r"TASKING\*\eclipse\eclipse.exe"]},
    {"id": "ghs", "label": "Green Hills MULTI", "keywords": ["green hills", "ghs", "multi"],
     "exe": ["multi.exe"], "ext": [".gpj"],
     "globs": [r"ghs\*\multi.exe"], "abs": [r"C:\ghs\*\multi.exe"]},
    {"id": "ccs", "label": "TI Code Composer Studio", "keywords": ["code composer", "ccs"],
     "exe": ["ccstudio.exe"], "ext": [".project"],
     "globs": [r"ti\ccs*\ccs\eclipse\ccstudio.exe"], "abs": [r"C:\ti\ccs*\ccs\eclipse\ccstudio.exe"]},
    {"id": "e2studio", "label": "Renesas e2 studio", "keywords": ["e2 studio", "e2studio", "renesas"],
     "exe": ["e2studio.exe"], "ext": [".project"],
     "globs": [r"Renesas\e2studio\eclipse\e2studio.exe", r"Renesas\*\e2studio\eclipse\e2studio.exe"]},
    {"id": "eclipse", "label": "Eclipse CDT", "keywords": ["eclipse", "cdt"],
     "exe": ["eclipse.exe"], "ext": [".project"],
     "globs": [r"Eclipse*\eclipse.exe", r"eclipse\eclipse.exe"]},
]

COMPILER_SPECS: list[dict] = [
    {"id": "arm-gcc", "label": "ARM GCC (arm-none-eabi-gcc)", "keywords": ["arm", "gcc", "gnu"], "exe": ["arm-none-eabi-gcc"]},
    {"id": "gcc", "label": "GCC", "keywords": ["gcc"], "exe": ["gcc"]},
    {"id": "cmake", "label": "CMake", "keywords": ["cmake"], "exe": ["cmake"]},
    {"id": "make", "label": "Make", "keywords": ["make"], "exe": ["make", "mingw32-make"]},
]

# K-Stack: exact executable name is site-specific; try common names + a KSTACK_PATH override.
# The tool typically installs as "KSTACK Configurator" under Program Files; the
# engineer's K-Stack WORKSPACE (module Config XMLs, Input dir, .kpa project) may
# live elsewhere (e.g. <repo>/KStack) — see _kstack_workspace().
KSTACK_SPEC: dict = {
    "id": "kstack", "label": "K-Stack (BSW/MCAL generator)",
    "keywords": ["k-stack", "kstack", "configurator"],
    "env": "KSTACK_PATH",
    "exe": ["KStack.exe", "K-Stack.exe", "kstack.exe", "KStackGenerator.exe",
            "KStackGen.exe", "KSTACKConfigurator.exe", "KSTACK Configurator.exe"],
    "globs": [r"*K-Stack*\*.exe", r"*KStack*\*.exe",
              r"*KSTACK*\*\*.exe", r"KSTACK Configurator\*.exe",
              r"*KStack*\bin\*.exe"],
    "abs": [r"C:\Program Files\KSTACK*\*.exe", r"C:\Program Files\KSTACK*\*\*.exe",
            r"C:\Program Files (x86)\KSTACK*\*.exe"],
    "ext": [".kpa"],
}

# never launch installers/uninstallers or bundled runtime helpers picked up by
# the *.exe globs (createdump/crashpad ship with .NET/Electron apps)
_EXE_BLACKLIST = ("unins", "setup", "install", "update", "repair", "maintenance",
                  "createdump", "crashpad", "vc_redist", "dotnet", "apphost")


def _exe_ok(path: str) -> bool:
    base = os.path.basename(path).lower()
    return not any(base.startswith(b) or b in base for b in _EXE_BLACKLIST)


def _pick_best_exe(hits: list[str], spec: dict) -> str | None:
    """Choose the PRODUCT executable among glob hits — never a random helper.
    Ranking: name matches the tool's keywords/id > name matches its folder
    (product exes are usually named like the install dir) > larger file."""
    hits = [h for h in hits if os.path.isfile(h) and _exe_ok(h)]
    if not hits:
        return None
    kws = {spec.get("id", "").lower()} | {
        k.lower().replace("-", "").replace(" ", "") for k in spec.get("keywords", [])}
    kws.discard("")

    def score(h: str) -> float:
        base = os.path.basename(h).lower().replace("-", "").replace(" ", "")
        folder = os.path.basename(os.path.dirname(h)).lower().replace("-", "").replace(" ", "")
        s = 0.0
        if any(k in base for k in kws):
            s += 4.0
        if folder and folder[:6] and folder[:6] in base:
            s += 2.0      # exe named like its install folder = the product exe
        try:
            s += min(os.path.getsize(h), 50_000_000) / 50_000_000.0  # tie-break
        except OSError:
            pass
        return s

    return max(hits, key=score)


def _drive_roots() -> list[str]:
    """Every fixed drive root on Windows (C:\\, D:\\ …). Many embedded IDEs
    (Keil → C:\\Keil_v5, IAR, etc.) install outside Program Files."""
    if platform.system() != "Windows":
        return []
    import string
    return [f"{d}:\\" for d in string.ascii_uppercase if os.path.isdir(f"{d}:\\")]


def _pf_roots() -> list[str]:
    roots: list[str] = []
    for env in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"):
        v = os.environ.get(env)
        if v:
            roots.append(v)
    roots += [r"C:\Program Files", r"C:\Program Files (x86)"]
    # common non-Program-Files tool roots + every drive root
    for dr in _drive_roots():
        roots.append(dr)
        for extra in ("Keil_v5", "Keil", "Program Files", "Program Files (x86)", "tools", "Tools"):
            roots.append(os.path.join(dr, extra))
    out: list[str] = []
    for r in roots:
        if r and r not in out and os.path.isdir(r):
            out.append(r)
    return out


def _env_override_name(spec: dict) -> str:
    """Per-tool env var the user can set to the exe, e.g. KEIL_PATH, IAR_PATH,
    ARM_GCC_PATH, KSTACK_PATH. Explicit spec['env'] wins (K-Stack)."""
    return spec.get("env") or (spec["id"].upper().replace("-", "_") + "_PATH")


def _keil_reg() -> str | None:
    """Resolve UV4.exe from the Windows registry (most reliable for Keil MDK)."""
    if platform.system() != "Windows":
        return None
    try:
        import winreg
    except Exception:  # noqa: BLE001
        return None
    bases: list[str] = []
    for hive, path in (
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Keil\Products\MDK"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Keil\Products\MDK"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Keil\Products\MDK"),
    ):
        try:
            with winreg.OpenKey(hive, path) as k:
                val, _ = winreg.QueryValueEx(k, "Path")  # e.g. C:\Keil_v5\ARM
                if val:
                    bases.append(str(val))
        except OSError:
            continue
    for base in bases:
        base = base.rstrip("\\/")
        for cand in (
            os.path.join(os.path.dirname(base), "UV4", "UV4.exe"),  # C:\Keil_v5\UV4\UV4.exe
            os.path.join(base, "UV4", "UV4.exe"),
        ):
            if os.path.isfile(cand):
                return cand
    return None


def _find_exe(spec: dict) -> str | None:
    # 1) explicit per-tool env override (KEIL_PATH, IAR_PATH, KSTACK_PATH, …)
    ev = _env_override_name(spec)
    p = os.environ.get(ev)
    if p and os.path.isfile(p):
        return p
    # 2) tool-specific resolver (Keil: registry)
    if spec.get("id") == "keil":
        hit = _keil_reg()
        if hit:
            return hit
    # 3) on PATH
    for exe in spec.get("exe", []):
        w = shutil.which(exe)
        if w:
            return w
    if platform.system() == "Windows":
        # 4-6) collect ALL glob hits (program-files roots, per-drive tails,
        # absolute patterns) and pick the best-ranked product exe — never just
        # the first alphabetical hit (that once chose createdump.exe).
        hits: list[str] = []
        for root in _pf_roots():
            for g in spec.get("globs", []):
                hits += glob.glob(os.path.join(root, g))
        for dr in _drive_roots():
            for tail in spec.get("abs_any_drive", []):
                hits += glob.glob(os.path.join(dr, tail))
        for g in spec.get("abs", []):
            hits += glob.glob(g)
        best = _pick_best_exe(hits, spec)
        if best:
            return best
    return None


def kstack_workspace_for(project_id: str | None, data_dir=None) -> Path | None:
    """The project's own K-Stack folder (02_KStack, chosen when the project was
    created) when it has one, else the shared workspace."""
    try:
        if project_id:
            from app.core.config import settings as _settings

            f = Path(data_dir or _settings.data_dir) / project_id / "workspace.json"
            if f.is_file():
                ks = json.loads(f.read_text(encoding="utf-8")).get("kstack") or ""
                if ks and Path(ks).is_dir():
                    return Path(ks)
    except Exception:  # noqa: BLE001
        pass
    return _kstack_workspace()


def _kstack_workspace() -> Path | None:
    """The engineer's K-Stack workspace (module Config XMLs, Input dir, .kpa
    project). Resolution order:
      1. KSTACK_WORKSPACE in backend/.env or the environment;
      2. <repo root>/KStack (e.g. D:\\AI ECU\\KStack).
    """
    env = os.environ.get("KSTACK_WORKSPACE")
    if env and os.path.isdir(env):
        return Path(env)
    root = Path(__file__).resolve().parents[3] / "KStack"
    return root if root.is_dir() else None


def _kstack_project_file(ws: Path | None) -> Path | None:
    """The .kpa project inside the workspace (KSTACK Configurator opens it).
    Prefers the most recently written one — i.e. the project this app just
    generated from the architecture."""
    if not ws:
        return None
    try:
        hits = sorted(ws.glob("*.kpa"), key=lambda p: p.stat().st_mtime, reverse=True)
        return hits[0] if hits else None
    except Exception:  # noqa: BLE001
        return None


def _matches(spec: dict, tc: str) -> bool:
    return any(k in tc for k in spec.get("keywords", []))


def _process_running(exe_name: str) -> bool:
    """True when a process with this image name is already running (Windows).
    Best-effort: on any failure we assume not running and launch normally."""
    if platform.system() != "Windows":
        return False
    try:
        out = subprocess.run(
            ["tasklist", "/FI", f"IMAGENAME eq {exe_name}", "/FO", "CSV", "/NH"],
            capture_output=True, text=True, timeout=5, check=False,
        ).stdout or ""
        return exe_name.lower() in out.lower()
    except Exception:  # noqa: BLE001
        return False


def _walk_for_exe(base_dirs: list[str], spec: dict, max_depth: int = 3) -> str | None:
    """Collect every .exe under the dirs (to a depth) and pick the best-ranked
    product exe (keyword/folder-name match, helpers blacklisted)."""
    hits: list[str] = []
    for base in base_dirs:
        if not base or not os.path.isdir(base):
            continue
        base_depth = base.rstrip("\\/").count(os.sep)
        for cur, dirs, files in os.walk(base):
            if cur.count(os.sep) - base_depth >= max_depth:
                dirs[:] = []
                continue
            hits += [os.path.join(cur, f) for f in files if f.lower().endswith(".exe")]
    return _pick_best_exe(hits, spec)


class BuildEnvService:
    def __init__(self, arch_store: EcuArchStore | None = None) -> None:
        self.archs = arch_store or default_arch_store

    # ------------------------------ detect ------------------------------
    def detect(self, project_id: str) -> BuildEnv:
        arch = self.archs.load(project_id)
        # match against the engineer's explicit IDE choice + the toolchain names
        tc_parts = list((arch.toolchain if arch else []) or [])
        if arch and getattr(arch, "ide", None):
            tc_parts.append(arch.ide)
        tc = " ".join(tc_parts).lower()

        project_path = arxml_path = kstack_bsw = None
        has_artifacts = False
        if arch and arch.workspace:
            project_path = arch.workspace.projectPath
            kstack_bsw = arch.workspace.kstackBswPath
            if project_path:
                ax = os.path.join(project_path, "arxml")
                arxml_path = ax if os.path.isdir(ax) else project_path
            has_artifacts = bool(arch.artifacts)

        env = BuildEnv(
            projectId=project_id,
            os=platform.system() or "unknown",
            controller=arch.controller if arch else None,
            toolchain=(arch.toolchain if arch else []) or [],
            hasArtifacts=has_artifacts,
            projectPath=project_path,
            arxmlPath=arxml_path,
            kstackBswPath=kstack_bsw,
        )

        # IDEs — flag the one(s) matching the chosen IDE/toolchain as selected.
        any_selected = False
        for spec in IDE_SPECS:
            path = _find_exe(spec)
            sel = _matches(spec, tc)
            any_selected = any_selected or sel
            if sel and not path:
                note = (f"Chosen, but not found. Set {_env_override_name(spec)} in "
                        "backend/.env to the IDE executable (e.g. "
                        r"C:\Keil_v5\UV4\UV4.exe), or install it, then re-detect.")
            elif sel:
                note = "Chosen for this project."
            else:
                note = ""
            env.tools.append(DetectedTool(
                id=spec["id"], label=spec["label"], category="ide",
                installed=bool(path), path=path, selected=sel, note=note,
            ))
        # NO generic fallback: when nothing matches, the engineer must choose the
        # IDE/toolchain on the Architecture page. `needsIde` drives the UI notice.
        env.needsIde = not any_selected

        # Compilers / build tools.
        for spec in COMPILER_SPECS:
            path = _find_exe(spec)
            env.tools.append(DetectedTool(
                id=spec["id"], label=spec["label"], category="toolchain",
                installed=bool(path), path=path, selected=_matches(spec, tc),
            ))

        # K-Stack (BSW/MCAL generator) — always required for the second build.
        kpath = _find_exe(KSTACK_SPEC)
        if not kpath:
            # deep search: "KSTACK*" folders under Program Files (exe may be nested)
            candidates = []
            for pf in (os.environ.get("ProgramFiles", r"C:\Program Files"),
                       os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")):
                if pf and os.path.isdir(pf):
                    candidates += [os.path.join(pf, d) for d in os.listdir(pf)
                                   if "kstack" in d.lower() or "k-stack" in d.lower()]
            kpath = _walk_for_exe(candidates, KSTACK_SPEC)
        ws = kstack_workspace_for(project_id, self.archs.data_dir)
        kpa = _kstack_project_file(ws)
        env.kstackWorkspace = str(ws) if ws else None
        env.kstackProject = str(kpa) if kpa else None
        if kpath:
            knote = ""
            if ws:
                knote = (f"Workspace: {ws}" + (f" — project {kpa.name}" if kpa else "")
                         + ". ARXML is staged into its Input folder on Open.")
        else:
            knote = ("Not found. Set KSTACK_PATH in backend/.env to its .exe "
                     r"(e.g. C:\Program Files\KSTACK Configurator\KSTACK Configurator.exe), "
                     "or install it, then re-detect.")
        env.tools.append(DetectedTool(
            id="kstack", label=KSTACK_SPEC["label"], category="kstack",
            installed=bool(kpath), path=kpath, selected=True, note=knote,
        ))

        # missing = the chosen IDE (if selected+not installed) and K-Stack (if not installed).
        for t in env.tools:
            if t.selected and not t.installed and t.category in ("ide", "kstack"):
                env.missing.append(t.id)
        return env

    # ------------------------------ IDE sync ------------------------------
    def _chosen_ide_running(self, tc: str) -> bool:
        """Is the CHOSEN IDE's executable running? Works for every IDE family
        (UV4.exe, IarIdePm.exe, stm32cubeide.exe, …) — nothing hardcoded."""
        for spec in IDE_SPECS:
            if _matches(spec, tc):
                for exe in spec.get("exe", []):
                    if _process_running(exe):
                        return True
        return False

    def sync_ide(self, project_id: str) -> IdeSyncResult:
        """Re-sync the CHOSEN IDE's project file(s) with the CURRENT generated
        sources — run after K-Stack generated its per-module folders into
        src/bsw, so every generated file is part of the project and the stubs
        drop out. IDE-agnostic: dispatches to the generator of whatever
        IDE/toolchain the engineer chose."""
        res = IdeSyncResult(projectId=project_id)
        arch = self.archs.load(project_id)
        if not arch or not arch.workspace or not arch.workspace.projectPath:
            res.message = "No generated project. Generate architecture artifacts first."
            return res
        root = Path(arch.workspace.projectPath)
        tc_parts = list(arch.toolchain or [])
        if getattr(arch, "ide", None):
            tc_parts.append(arch.ide)
        tc = " ".join(tc_parts).lower()

        # resolve a missing controller (approved part -> setup -> platform) so
        # the synced project + .kpa carry the REAL device, never GENERIC
        if not (arch.controller or "").strip():
            part = None
            try:
                from app.store.controller_store import ControllerStore
                c = ControllerStore(data_dir=self.archs.data_dir).load(project_id)
                part = c.approvedPart if c and getattr(c, "approvedPart", None) else None
            except Exception:  # noqa: BLE001
                part = None
            if not part:
                try:
                    from app.services.project_service import ProjectService
                    from app.store.file_store import FileStore
                    proj = ProjectService(store=FileStore(data_dir=self.archs.data_dir)).get(project_id)
                    part = proj.setup.microcontroller
                except Exception:  # noqa: BLE001
                    part = None
            if not part:
                try:
                    from app.store.ecu_build_store import EcuBuildStore
                    plat = EcuBuildStore(data_dir=self.archs.data_dir).load_platform(project_id)
                    if plat and plat.controllers:
                        part = next((c.name for c in plat.controllers if c.selected),
                                    plat.controllers[0].name)
                except Exception:  # noqa: BLE001
                    part = None
            if part and str(part).strip():
                arch.controller = str(part).strip()
                try:
                    self.archs.save(arch)
                except Exception:  # noqa: BLE001
                    pass

        sdk_info = None
        try:
            from app.services.sdk_service import SdkService
            sdk_info = SdkService().resolve(arch.controller or "", check_net=False).model_dump()
        except Exception:  # noqa: BLE001
            sdk_info = None

        from app.generate.arch_artifacts import rebuild_ide_project
        try:
            changed, nfiles, label = rebuild_ide_project(arch, root, sdk=sdk_info)
        except Exception as e:  # noqa: BLE001
            res.message = f"Could not sync the IDE project: {e}"
            return res

        if label is None:
            res.message = ("This project was AI-generated for an IDE without a built-in "
                           "template — regenerate the IDE project on the Architecture "
                           "page to pick up the K-Stack output.")
            return res

        # refresh the K-Stack .kpa alongside the IDE project (device identity,
        # module refs, composition) — keeps both sides in lockstep
        try:
            from app.generate.kstack_project import write_kstack_project
            from app.store.aux_store import AuxStore
            dbc_path = AuxStore(data_dir=self.archs.data_dir).raw_path(project_id, "dbc")
            write_kstack_project(arch, root, kstack_workspace_for(project_id, self.archs.data_dir), sdk=sdk_info,
                                 project_dbcs=[dbc_path] if dbc_path else [])
        except Exception:  # noqa: BLE001
            pass

        res.updated = changed
        res.files = nfiles
        res.ideRunning = self._chosen_ide_running(tc)
        if changed and res.ideRunning:
            res.message = (f"{label} project updated with the generated sources. The IDE "
                           "is RUNNING — close and reopen the project (or restart the "
                           "IDE) to load the update.")
        elif changed:
            res.message = f"{label} project updated with the generated sources."
        else:
            res.message = f"{label} project already up to date."
        return res

    # ------------------------------- open -------------------------------
    def open(self, project_id: str) -> OpenResult:
        env = self.detect(project_id)
        res = OpenResult(projectId=project_id, projectPath=env.projectPath, arxmlPath=env.arxmlPath)

        if not env.projectPath or not os.path.isdir(env.projectPath):
            res.errors.append("No generated project found. Generate architecture artifacts first.")
            return res

        # keep the IDE project in sync with whatever K-Stack generated since the
        # last open (module folders under src/bsw), BEFORE launching the IDE
        try:
            sync = self.sync_ide(project_id)
            if sync.updated:
                res.opened.append(f"IDE project re-synced ({sync.files} entries)")
                if sync.ideRunning:
                    res.errors.append(
                        "The IDE project file was updated while the IDE is running — "
                        "close and reopen the project (or restart the IDE) to load it.")
        except Exception:  # noqa: BLE001
            pass

        # the chosen, installed IDE — we never open an arbitrary/generic IDE
        ide = next((t for t in env.tools if t.category == "ide" and t.selected and t.installed), None)

        if ide and ide.path:
            proj_file = self._project_file(env.projectPath, ide.id)
            self._launch(ide, [ide.path] + ([proj_file] if proj_file else []), res)
        elif env.needsIde:
            res.errors.append(
                "No IDE/toolchain chosen for this project. Choose them on the "
                "Architecture page and regenerate the project — it is generated "
                "for that IDE specifically (no generic project)."
            )
        else:
            res.errors.append(
                "Chosen IDE is not installed. The project files were still generated "
                "for it — install the IDE, or open the project folder manually."
            )

        # Stage all generated ARXML so K-Stack can load them (input for BSW/MCAL gen).
        self._load_arxml_for_kstack(project_id, env, res)

        # K-Stack — prefer opening the engineer's .kpa project in the Configurator;
        # otherwise fall back to the best-effort --input CLI contract. When the
        # exe couldn't be located but a .kpa exists, open the .kpa through the
        # Windows file association (the Configurator's installer registers it).
        kstack = next((t for t in env.tools if t.category == "kstack" and t.installed), None)
        if kstack and kstack.path:
            if env.kstackProject:
                argv = [kstack.path, env.kstackProject]
            else:
                argv = [kstack.path]
                if res.arxmlLoaded and env.arxmlPath:
                    argv += ["--input", env.arxmlPath]  # site-specific; best-effort
            self._launch(kstack, argv, res)
        elif env.kstackProject and platform.system() == "Windows":
            try:
                os.startfile(env.kstackProject)  # type: ignore[attr-defined]
                res.opened.append(f"K-Stack project via file association ({os.path.basename(env.kstackProject)})")
            except Exception:  # noqa: BLE001
                res.errors.append(
                    "K-Stack executable not found and the .kpa has no file association. "
                    r"Set KSTACK_PATH in backend/.env (e.g. C:\Program Files\KSTACK Configurator\<exe>), "
                    "then re-detect.")
        else:
            res.errors.append("K-Stack not found. Set KSTACK_PATH in backend/.env, then re-detect.")

        # Always reveal the project folder so the engineer sees the ARXML.
        self._reveal(env.projectPath, res)
        return res

    # ------------------------------ helpers ------------------------------
    def _project_file(self, root: str, ide_id: str) -> str | None:
        spec = next((s for s in IDE_SPECS if s["id"] == ide_id), None)
        exts = spec.get("ext", []) if spec else []
        for ext in exts:
            for hit in glob.glob(os.path.join(root, f"*{ext}")):
                if os.path.isfile(hit):
                    return hit
        # eclipse-flavour IDEs open the folder (workspace), not a file
        return None

    def _launch(self, tool: DetectedTool, argv: list[str], res: OpenResult) -> None:
        # Never spawn a second instance of the same tool (double-click on Open,
        # or a µVision/Configurator window still open from the previous run).
        exe = os.path.basename(argv[0])
        if _process_running(exe):
            res.opened.append(f"{tool.label} (already running — not relaunched)")
            return
        try:
            subprocess.Popen(argv, close_fds=True)
            res.opened.append(tool.label)
        except Exception as e:  # noqa: BLE001
            res.errors.append(f"Could not launch {tool.label}: {e}")

    def _load_arxml_for_kstack(self, project_id: str, env: BuildEnv, res: OpenResult) -> None:
        """Collect every generated ARXML and stage it in the K-Stack input dir so
        the engineer can load them for BSW/MCAL generation."""
        if not env.arxmlPath or not os.path.isdir(env.arxmlPath):
            return
        arxmls = sorted(glob.glob(os.path.join(env.arxmlPath, "**", "*.arxml"), recursive=True))
        if not arxmls:
            return
        try:
            staging = self.archs.data_dir / project_id / "kstack" / "input"
            staging.mkdir(parents=True, exist_ok=True)
            for a in arxmls:
                shutil.copy(a, staging / os.path.basename(a))
                res.arxmlLoaded.append(os.path.basename(a))
        except Exception as e:  # noqa: BLE001
            res.errors.append(f"Could not stage ARXML for K-Stack: {e}")
        # also into the engineer's K-Stack workspace Input folder (the .kpa's
        # InputFolder), so the Configurator sees them next to the DBC inputs
        if env.kstackWorkspace:
            try:
                ws_in = Path(env.kstackWorkspace) / "Input"
                ws_in.mkdir(parents=True, exist_ok=True)
                for a in arxmls:
                    shutil.copy(a, ws_in / os.path.basename(a))
                res.opened.append(f"ARXML staged into {ws_in}")
            except Exception as e:  # noqa: BLE001
                res.errors.append(f"Could not stage ARXML into the K-Stack workspace: {e}")

    def _reveal(self, path: str, res: OpenResult) -> None:
        try:
            if platform.system() == "Windows":
                os.startfile(path)  # type: ignore[attr-defined]
                res.opened.append("Project folder (Explorer)")
            elif platform.system() == "Darwin":
                subprocess.Popen(["open", path])
                res.opened.append("Project folder (Finder)")
            else:
                subprocess.Popen(["xdg-open", path])
                res.opened.append("Project folder")
        except Exception:  # noqa: BLE001
            pass
