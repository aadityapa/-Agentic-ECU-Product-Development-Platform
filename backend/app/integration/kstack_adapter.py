"""KStack adapter (Phase 11).

Invokes KStack through a controlled subprocess when a runnable location is
configured and present; otherwise reports the tool as unavailable so the service
can fall back to an exportable package + setup instructions (spec 15/11 pattern).

KStack is treated purely as a config + code-generation engine: inputs in,
generated files + logs out. It never owns the wider project.
"""
from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path


class KStackUnavailable(Exception):
    """Raised when no runnable KStack is configured/found."""


@dataclass
class InvokeResult:
    returncode: int
    logs: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    generated: list[str] = field(default_factory=list)


def locate(kstack_location: str | None) -> str | None:
    """Return a runnable KStack path, or None. Accepts an explicit path or a
    command name resolvable on PATH."""
    if not kstack_location:
        return None
    p = Path(kstack_location)
    if p.is_file():
        return str(p)
    found = shutil.which(kstack_location)
    return found


def invoke(kstack_path: str, input_path: Path, output_dir: Path, timeout: int = 120) -> InvokeResult:
    """Run KStack: `<kstack> --input <input> --output <dir>`.

    The exact CLI contract is placeholder and configurable per installation.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    cmd = [kstack_path, "--input", str(input_path), "--output", str(output_dir)]
    try:
        proc = subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout, check=False
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise KStackUnavailable(f"KStack invocation failed: {e}") from e

    logs = [ln for ln in (proc.stdout or "").splitlines() if ln.strip()]
    errors = [ln for ln in (proc.stderr or "").splitlines() if ln.strip()]
    generated = [str(p) for p in output_dir.rglob("*") if p.is_file()]
    return InvokeResult(returncode=proc.returncode, logs=logs, errors=errors, generated=generated)
