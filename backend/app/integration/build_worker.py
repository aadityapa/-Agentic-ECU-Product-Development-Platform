"""Build worker (Phase 16).

Runs a compiler in a controlled subprocess when one is available, parses its
diagnostics, and performs lightweight static checks. When no toolchain is
present the build is reported as skipped (never faked). Also runs simple
MISRA-style heuristic checks on the generated C that don't need a real tool.
"""
from __future__ import annotations

import re
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

# gcc/clang style: file:line:col: severity: message
_DIAG_RE = re.compile(r"^(?P<file>[^:]+):(?P<line>\d+):\d+:\s*(?P<sev>error|warning):\s*(?P<msg>.*)$")


@dataclass
class WorkerResult:
    ran: bool
    returncode: int = 0
    compiler: str = ""
    version: str = ""
    logs: list[str] = field(default_factory=list)
    diagnostics: list[dict] = field(default_factory=list)


def find_compiler(preferred: str | None) -> str | None:
    for cand in filter(None, [preferred, "gcc", "cc", "clang"]):
        path = shutil.which(cand)
        if path:
            return path
    return None


def compile_sources(compiler: str, src_dir: Path, out_dir: Path, timeout: int = 120,
                    extra_src_dirs: list[Path] | None = None) -> WorkerResult:
    out_dir.mkdir(parents=True, exist_ok=True)
    src_dirs = [src_dir] + [d for d in (extra_src_dirs or []) if d and d.is_dir()]
    sources: list[str] = []
    for d in src_dirs:
        sources += [str(p) for p in sorted(d.glob("*.c"))]
    if not sources:
        return WorkerResult(ran=False, logs=["No sources to build."])

    version = ""
    try:
        v = subprocess.run([compiler, "--version"], capture_output=True, text=True, timeout=15)
        version = (v.stdout or "").splitlines()[0] if v.stdout else ""
    except Exception:
        pass

    # syntax-only check keeps it host-safe (no target linking).
    includes = [f"-I{d}" for d in src_dirs]
    cmd = [compiler, "-fsyntax-only", "-Wall", "-Wextra", *includes, *sources]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired) as e:
        return WorkerResult(ran=False, logs=[f"Build failed to start: {e}"])

    logs = [ln for ln in (proc.stderr or "").splitlines() if ln.strip()]
    diags = []
    for ln in logs:
        m = _DIAG_RE.match(ln)
        if m:
            diags.append({
                "file": Path(m.group("file")).name, "line": int(m.group("line")),
                "severity": m.group("sev"), "message": m.group("msg"),
            })
    return WorkerResult(ran=True, returncode=proc.returncode, compiler=compiler,
                        version=version, logs=logs, diagnostics=diags)


def static_checks(src_dir: Path) -> list[dict]:
    """Heuristic MISRA-ish checks that need no external tool."""
    out: list[dict] = []
    for c in sorted(src_dir.glob("*.c")):
        for i, line in enumerate(c.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            stripped = line.strip()
            if re.search(r"\bgoto\b", stripped):
                out.append({"file": c.name, "line": i, "severity": "warning",
                            "message": "MISRA: use of goto discouraged."})
            if re.search(r"\bmalloc\s*\(", stripped):
                out.append({"file": c.name, "line": i, "severity": "warning",
                            "message": "MISRA: dynamic memory allocation discouraged."})
    return out
