"""Build of the IDE project (phase 5).

Runs the IDE's own headless build (Eclipse CDT headlessbuild for AURIX Studio, S32 Design Studio and
e2 studio; make for MPLAB X) or CMake with the detected compiler, for Debug or Release. The log is kept
in <data>/<project>/ide/builds/<id>.log and streamed to the page (server-sent events); errors and
warnings are parsed from it (file, line, message, and where the file comes from: K-Stack, SWC or App),
memory use is read from the map file or the size tool, and every build is kept in the history.

TODO(KARNEX): the headless command lines follow Eclipse CDT and CMake as documented; confirm them on
each IDE (AURIX Studio's console launcher name in particular) and adjust `ide_support.json` if needed.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

from app.services import ide_files

HISTORY_MAX = 50
_RUNS: dict[str, "Run"] = {}
_LOCK = threading.Lock()


class BuildError(RuntimeError):
    pass


# ---------------------------------------------------------------- commands
def config_name(proj: Path, configuration: str, toolchain: str) -> str:
    """The .cproject configuration for Debug / Release and the compiler ('TriCore Debug (TASKING)')."""
    names = ide_files.configurations(proj)
    want = configuration.lower()
    tc = "tasking" if toolchain == "tasking" else "gcc" if "gcc" in toolchain else toolchain.lower()
    for n in names:
        low = n.lower()
        if want in low and tc and tc in low:
            return n
    for n in names:
        if want in n.lower():
            return n
    return names[0] if names else configuration


def output_dir(proj: Path, ide_id: str, cfg: str) -> Path:
    return proj / "build" / cfg if ide_id == "cmake" else proj / cfg


def _console(ide_path: str, names: list[str]) -> str:
    folder = Path(ide_path).parent
    for n in names:
        if (folder / n).is_file():
            return str(folder / n)
    return ide_path


def commands(*, ide: dict, ide_spec: dict, tc: dict | None, proj: Path, workspace: Path, configuration: str,
             toolchain: str, clean: bool = False) -> tuple[list[list[str]], str]:
    """([argv, ...], configuration name) of the build."""
    kind = ide_spec.get("build", "eclipse")
    if kind == "eclipse":
        cfg = config_name(proj, configuration, toolchain)
        exe = _console(ide["path"], ide_spec.get("console", []))
        argv = [exe, "-nosplash", "--launcher.suppressErrors", "-consoleLog",
                "-application", "org.eclipse.cdt.managedbuilder.core.headlessbuild",
                "-data", str(workspace), "-import", str(proj),
                "-cleanBuild" if clean else "-build", f"{proj.name}/{cfg}"]
        return [argv], cfg
    if kind == "mplab":
        make = shutil.which("make") or str(Path(ide["path"]).parent.parent.parent / "gnuBins" / "GnuWin32" / "bin" / "make.exe")
        gen = Path(ide["path"]).parent / "prjMakefilesGenerator.bat"
        cmds = []
        if gen.is_file():
            cmds.append([str(gen), f"{proj}@{configuration}"])
        cmds.append([make, "-C", str(proj), f"CONF={configuration}", "clean" if clean else "build"])
        return cmds, configuration
    cmake = ide["path"]
    out = output_dir(proj, "cmake", configuration)
    conf = [cmake, "-S", str(proj), "-B", str(out), f"-DCMAKE_BUILD_TYPE={configuration}"]
    if tc and tc.get("path"):
        conf.append(f"-DCMAKE_C_COMPILER={tc['path']}")
        conf.append("-DCMAKE_SYSTEM_NAME=Generic")
    if shutil.which("ninja"):
        conf += ["-G", "Ninja"]
    build = [cmake, "--build", str(out), "--parallel"] + (["--target", "clean"] if clean else [])
    return [conf, build], configuration


# ---------------------------------------------------------------- problems
_PATTERNS = [
    # gcc / clang / xc: file:line[:col]: error: message
    re.compile(r"^(?P<file>[^\s:][^:]*?|[A-Za-z]:[^:]*?):(?P<line>\d+)(?::\d+)?:\s*(?P<sev>fatal error|error|warning):\s*(?P<msg>.+)$"),
    # TASKING: ctc E123: ["file.c" 12/5] message
    re.compile(r'^(?:ctc|cctc|ltc|astc|cptc)\s+(?P<sev>[EWF])(?P<code>\d+):\s*\["(?P<file>[^"]+)"\s+(?P<line>\d+)(?:/\d+)?\]\s*(?P<msg>.+)$'),
    # file.c:214: W526 message
    re.compile(r"^(?P<file>\S+?\.(?:c|h|cpp|s|asm)):(?P<line>\d+):\s*(?P<sev>[EWF])(?P<code>\d+)\s+(?P<msg>.+)$", re.I),
    # CC-RH / CC-RL: file.c(12):E0520020:message
    re.compile(r"^(?P<file>.+?\.(?:c|h|asm|s))\((?P<line>\d+)\)\s*:\s*(?P<sev>[EWFM])(?P<code>\d+)\s*:\s*(?P<msg>.+)$", re.I),
]


def _severity(s: str) -> str:
    s = s.lower()
    return "error" if s.startswith(("e", "f")) else "warning" if s.startswith("w") else "info"


def source_tag(rel: str, gen_rel: str) -> str:
    rel = rel.replace("\\", "/")
    low = rel.lower()
    if (gen_rel and (low.startswith(gen_rel.lower() + "/") or low == gen_rel.lower())) or low.startswith(("gen/", "bsw/", "src/bsw/", "rte/")):
        return "K-Stack"
    if low.startswith("swc/") or "_swc" in low.rsplit("/", 1)[-1]:
        return "SWC"
    return "App"


def parse(lines: list[str], proj: Path, gen_rel: str) -> list[dict]:
    out, seen = [], set()
    root = str(proj).replace("\\", "/").rstrip("/") + "/"
    for raw in lines:
        line = raw.strip()
        for rx in _PATTERNS:
            m = rx.match(line)
            if not m:
                continue
            f = m.group("file").replace("\\", "/")
            if f.lower().startswith(root.lower()):
                f = f[len(root):]
            f = re.sub(r"^(\.\./)+", "", f)
            item = {"severity": _severity(m.group("sev")), "file": f, "line": int(m.group("line")),
                    "message": m.group("msg").strip(), "code": m.groupdict().get("code") or "",
                    "source": source_tag(f, gen_rel)}
            key = (item["severity"], f, item["line"], item["message"])
            if key not in seen:
                seen.add(key)
                out.append(item)
            break
    return out


# ---------------------------------------------------------------- memory use
_FLASH = re.compile(r"pfls|pflash|flash|rom|text|lmuflash", re.I)
_RAM = re.compile(r"dspr|dlmu|lmu|ram|psram|data|bss", re.I)


def memory_from_map(text: str) -> list[dict]:
    """TASKING's 'Memory usage in bytes' table: | memory | code | data | reserved | free | total |."""
    rows = []
    for m in re.finditer(r"^\|\s*([\w:.\-]+)\s*\|\s*(0x[0-9a-fA-F]+)\s*\|\s*(0x[0-9a-fA-F]+)\s*\|\s*(0x[0-9a-fA-F]+)\s*\|"
                         r"\s*(0x[0-9a-fA-F]+)\s*\|\s*(0x[0-9a-fA-F]+)\s*\|", text, flags=re.M):
        name = m.group(1)
        code, data, res, _free, total = (int(m.group(i), 16) for i in range(2, 7))
        used = code + data + res
        if total and name.lower() not in ("total", "memory"):
            rows.append({"name": name, "used": used, "total": total})
    flash = [r for r in rows if _FLASH.search(r["name"])]
    ram = [r for r in rows if _RAM.search(r["name"]) and r not in flash]
    out = []
    if flash:
        out.append({"name": "Program flash", "used": sum(r["used"] for r in flash), "total": sum(r["total"] for r in flash)})
    for r in sorted(ram, key=lambda r: -r["used"])[:3]:
        if r["used"]:
            out.append({"name": f"Data RAM ({r['name'].split(':')[-1].upper()})", "used": r["used"], "total": r["total"]})
    return out


def memory_from_size(text: str) -> list[dict]:
    """GNU size (Berkeley): text data bss dec hex filename."""
    m = re.search(r"^\s*(\d+)\s+(\d+)\s+(\d+)\s+\d+\s+[0-9a-f]+\s+\S+", text, flags=re.M)
    if not m:
        return []
    t, d, b = (int(m.group(i)) for i in (1, 2, 3))
    return [{"name": "Program flash", "used": t + d, "total": 0}, {"name": "Data RAM", "used": d + b, "total": 0}]


def memory(out_dir: Path, tc: dict | None, size_exe: str = "") -> list[dict]:
    maps = sorted(out_dir.rglob("*.map"), key=lambda p: p.stat().st_mtime, reverse=True) if out_dir.is_dir() else []
    for mp in maps[:2]:
        rows = memory_from_map(mp.read_text(encoding="utf-8", errors="replace"))
        if rows:
            return rows
    elfs = sorted(out_dir.rglob("*.elf"), key=lambda p: p.stat().st_mtime, reverse=True) if out_dir.is_dir() else []
    if elfs and tc and tc.get("path") and size_exe:
        tool = Path(tc["path"]).parent / size_exe
        if tool.is_file():
            try:
                p = subprocess.run([str(tool), str(elfs[0])], capture_output=True, text=True, timeout=30, check=False)  # noqa: S603
                return memory_from_size(p.stdout or "")
            except (OSError, subprocess.SubprocessError):
                return []
    return []


def outputs(out_dir: Path) -> list[str]:
    if not out_dir.is_dir():
        return []
    found = [p for p in out_dir.rglob("*") if p.suffix.lower() in (".elf", ".hex", ".s19", ".srec", ".mot", ".bin")]
    return sorted({p.name for p in found})


# ---------------------------------------------------------------- the run
def builds_dir(data_dir: Path, project_id: str) -> Path:
    d = Path(data_dir) / project_id / "ide" / "builds"
    d.mkdir(parents=True, exist_ok=True)
    return d


def history(data_dir: Path, project_id: str) -> list[dict]:
    try:
        return json.loads((builds_dir(data_dir, project_id) / "history.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def _save_history(data_dir: Path, project_id: str, entry: dict) -> None:
    items = [h for h in history(data_dir, project_id) if h["id"] != entry["id"]]
    items.insert(0, entry)
    for old in items[HISTORY_MAX:]:
        try:
            (builds_dir(data_dir, project_id) / f"{old['id']}.log").unlink()
        except OSError:
            pass
    (builds_dir(data_dir, project_id) / "history.json").write_text(json.dumps(items[:HISTORY_MAX], indent=2), encoding="utf-8")


class Run:
    def __init__(self, data_dir: Path, project_id: str, meta: dict):
        self.id = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
        self.data_dir, self.project_id = Path(data_dir), project_id
        self.meta = meta
        self.lines: list[str] = []
        self.done = threading.Event()
        self.status = "running"
        self.started = time.time()
        self.result: dict = {}
        self.proc: subprocess.Popen | None = None
        self.log = builds_dir(data_dir, project_id) / f"{self.id}.log"

    def say(self, line: str) -> None:
        self.lines.append(line)
        with self.log.open("a", encoding="utf-8") as f:
            f.write(line + "\n")

    def summary(self) -> dict:
        r = self.result
        return {"id": self.id, "at": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(self.started)),
                "status": self.status, "configuration": self.meta.get("configuration", ""),
                "toolchain": self.meta.get("toolchainLabel", ""), "ide": self.meta.get("ideLabel", ""),
                "clean": self.meta.get("clean", False),
                "seconds": round((r.get("ended") or time.time()) - self.started, 1),
                "errors": sum(1 for p in r.get("problems", []) if p["severity"] == "error"),
                "warnings": sum(1 for p in r.get("problems", []) if p["severity"] == "warning"),
                "outputs": r.get("outputs", []), "outputDir": self.meta.get("outputRel", ""),
                # the System Engineering baseline the build was made from, and the version compiled in (releases)
                "baseline": self.meta.get("baseline"), "swVersion": self.meta.get("swVersion", ""),
                # the development environment it was built with (Development Environment Setup)
                "environment": self.meta.get("environment")}


def _execute(run: Run, cmds: list[list[str]], cwd: Path, proj: Path, gen_rel: str, out_dir: Path,
             tc: dict | None, size_exe: str, env: dict | None) -> None:
    code = 0
    try:
        for argv in cmds:
            run.say("> " + " ".join(f'"{a}"' if " " in a else a for a in argv))
            try:
                run.proc = subprocess.Popen(argv, cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,  # noqa: S603
                                            text=True, encoding="utf-8", errors="replace", env=env)
            except OSError as e:
                run.say(f"Could not start the build: {e}")
                code = -1
                break
            assert run.proc.stdout is not None
            for line in run.proc.stdout:
                run.say(line.rstrip("\r\n"))
            code = run.proc.wait()
            if code != 0:
                break
    finally:
        problems = parse(run.lines, proj, gen_rel)
        errors = sum(1 for p in problems if p["severity"] == "error")
        if run.status == "cancelled":
            pass
        elif code == 0 and not errors:
            run.status = "passed"
        else:
            run.status = "failed"
        run.result = {"problems": problems, "memory": memory(out_dir, tc, size_exe) if run.status == "passed" else [],
                      "outputs": outputs(out_dir) if run.status == "passed" else [], "exitCode": code,
                      "ended": time.time()}
        warnings = sum(1 for p in problems if p["severity"] == "warning")
        run.say(f"Build {'finished' if run.status == 'passed' else run.status}: {errors} errors, {warnings} warnings")
        (builds_dir(run.data_dir, run.project_id) / f"{run.id}.json").write_text(
            json.dumps({**run.summary(), **run.result}, indent=2), encoding="utf-8")
        _save_history(run.data_dir, run.project_id, run.summary())
        run.done.set()


def start(data_dir: Path, project_id: str, cmds: list[list[str]], *, cwd: Path, proj: Path, gen_rel: str,
          out_dir: Path, tc: dict | None, size_exe: str, meta: dict, env: dict | None = None,
          wait: bool = False) -> Run:
    with _LOCK:
        cur = _RUNS.get(project_id)
        if cur and not cur.done.is_set():
            raise BuildError("A build of this project is already running.")
        run = Run(data_dir, project_id, meta)
        _RUNS[project_id] = run
    t = threading.Thread(target=_execute, args=(run, cmds, cwd, proj, gen_rel, out_dir, tc, size_exe, env), daemon=True)
    t.start()
    if wait:
        run.done.wait(timeout=600)
    return run


def current(project_id: str) -> Run | None:
    return _RUNS.get(project_id)


def cancel(project_id: str) -> bool:
    run = _RUNS.get(project_id)
    if not run or run.done.is_set():
        return False
    run.status = "cancelled"
    if run.proc and run.proc.poll() is None:
        run.proc.terminate()
    return True


def result(data_dir: Path, project_id: str, build_id: str) -> dict | None:
    run = _RUNS.get(project_id)
    if run and run.id == build_id:
        return {**run.summary(), **run.result, "running": not run.done.is_set(), "lines": len(run.lines)}
    if not re.fullmatch(r"[\w\-]+", build_id or ""):
        return None
    try:
        return {**json.loads((builds_dir(data_dir, project_id) / f"{build_id}.json").read_text(encoding="utf-8")),
                "running": False}
    except (OSError, ValueError):
        return None


def log_lines(data_dir: Path, project_id: str, build_id: str, offset: int = 0) -> list[str]:
    run = _RUNS.get(project_id)
    if run and run.id == build_id:
        return run.lines[offset:]
    if not re.fullmatch(r"[\w\-]+", build_id or ""):
        return []
    try:
        return (builds_dir(data_dir, project_id) / f"{build_id}.log").read_text(encoding="utf-8").splitlines()[offset:]
    except OSError:
        return []


def stream(data_dir: Path, project_id: str, build_id: str, offset: int = 0, poll: float = 0.25):
    """Server-sent events: one `data:` per log line (id = its number), then `event: done`."""
    n, idle = offset, 0
    while True:
        run = _RUNS.get(project_id)
        live = run is not None and run.id == build_id and not run.done.is_set()
        lines = log_lines(data_dir, project_id, build_id, n)
        for line in lines:
            n += 1
            yield f"id: {n}\ndata: {line}\n\n"
        if not live:
            res = result(data_dir, project_id, build_id) or {}
            yield "event: done\ndata: " + json.dumps({"status": res.get("status", "unknown"), "id": build_id}) + "\n\n"
            return
        idle = 0 if lines else idle + 1
        if idle and idle % 40 == 0:
            yield ": keep-alive\n\n"
        time.sleep(poll)


def clean(proj: Path, out_dir: Path) -> bool:
    """Remove one configuration's output folder (inside the project, never a source folder)."""
    out = out_dir.resolve()
    if proj.resolve() not in out.parents:
        raise BuildError("The output folder is not inside the project.")
    rel = out.relative_to(proj.resolve()).as_posix()
    if ide_files.protected(rel, "") or rel.startswith(("src", "gen", "bsw", "swc", "rte", "drivers", "include")):
        raise BuildError(f"{rel} is not a build output folder.")
    if out.is_dir():
        shutil.rmtree(out)
        return True
    return False


def env_with(kstack_root: str) -> dict:
    env = dict(os.environ)
    if kstack_root:
        env["KSTACK_ROOT"] = kstack_root
    return env
