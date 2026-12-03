"""Runs K-Stack's own buttons for the engineer (Windows only).

The KSTACK Configurator has no documented command line for "Sync / Update"
and "Generate", so kstack_auto.ps1 presses them through Windows UI Automation,
which is part of Windows. This module starts that script and returns what it
reports.
"""
from __future__ import annotations

import json
import os
import platform
import subprocess
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).with_name("kstack_auto.ps1")


def available() -> bool:
    """UI automation can be used: on Windows, and not switched off."""
    return (platform.system() == "Windows" and SCRIPT.is_file()
            and os.environ.get("KSTACK_AUTOMATE", "1") != "0")


def command(exe: str, kpa: str, project_name: str, actions: list[str], timeout: int,
            tree_log: str, result_file: str, modules: int = 0) -> list[str]:
    cmd = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
           "-File", str(SCRIPT), "-Exe", exe, "-Kpa", kpa, "-ProjectName", project_name,
           "-Actions", ",".join(actions), "-TimeoutSec", str(timeout),
           "-TreeLog", tree_log, "-ResultFile", result_file, "-Modules", str(modules)]
    for env, flag in (("KSTACK_UI_INPUT_MENU", "-InputMenu"), ("KSTACK_UI_GENERATE_MENU", "-GenerateMenu")):
        if os.environ.get(env):
            cmd += [flag, os.environ[env]]
    return cmd


def run(exe: str, kpa: str, project_name: str, actions: list[str], tree_log: str,
        timeout: int = 300, modules: int = 0) -> dict:
    """{ok, steps:[{name, ok, detail}], generated, failed, status, error}"""
    fd, result_file = tempfile.mkstemp(suffix=".json", prefix="kstack_auto_")
    os.close(fd)
    cmd = command(exe, kpa, project_name, actions, timeout, tree_log, result_file, modules)
    out: dict = {"ok": False, "steps": [], "generated": None, "failed": None, "status": "", "error": ""}
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=2 * timeout + 150, check=False)  # noqa: S603
        raw = Path(result_file).read_text(encoding="utf-8-sig", errors="replace").strip()
        if raw:
            out.update(json.loads(raw))
        else:
            tail = [ln for ln in ((proc.stderr or "") + "\n" + (proc.stdout or "")).splitlines() if ln.strip()][-6:]
            out["error"] = "The K-Stack automation script did not run: " + (" | ".join(tail) or "no output")
    except subprocess.TimeoutExpired:
        out["error"] = f"K-Stack automation did not finish within {timeout + 150} s."
    except (OSError, ValueError) as e:
        out["error"] = f"K-Stack automation could not be run: {e}"
    finally:
        try:
            os.unlink(result_file)
        except OSError:
            pass
    return out
