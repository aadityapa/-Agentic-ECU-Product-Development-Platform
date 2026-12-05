"""Finds K-Stack, the IDEs and the compilers on a PC ("Check this PC" in the K-Stack and IDE step).

Two ways to the same result ({"tools": [{kind, id, label, path, version}]}):
  * the app runs on the engineer's PC: `scan()` walks every drive itself;
  * the app runs on a server (the AWS site): the server cannot see the engineer's PC, so
    `script()` is a small Windows program the engineer runs there; it writes ecu-tools.json,
    which the page reads.
"""
from __future__ import annotations

import json
import os
import platform
import re
import time
from pathlib import Path

COMPILERS: dict[str, str] = {
    "tricore-elf-gcc.exe": "GCC (TriCore)", "tricore-gcc.exe": "GCC (TriCore)",
    "cctc.exe": "TASKING", "ccrh.exe": "CC-RH",
    "ccrh850.exe": "Green Hills (GHS)", "ccv850.exe": "Green Hills (GHS)", "cctri.exe": "Green Hills (GHS)",
    "arm-none-eabi-gcc.exe": "GCC (arm-none-eabi)", "armclang.exe": "Keil / Arm Compiler",
    "iccarm.exe": "IAR", "iccrh850.exe": "IAR", "dcc.exe": "Wind River Diab",
}
SKIP_DIRS = {"windows", "$recycle.bin", "system volume information", "programdata", "recovery", "perflogs",
             "node_modules", ".git", "winsxs", "__pycache__", ".venv", "site-packages"}
_KSTACK = re.compile(r"k-?stack.*configurator.*\.exe$", re.I)
_VERSION = re.compile(r"(\d{4}-\d{2}|\d+\.\d+(?:\.\d+)*)")
DEPTH = 7
# program names other products use too: counted only inside a folder that says whose they are
HINTS: dict[str, str] = {"ads.exe": "aurix|infineon", "dcc.exe": "diab|wind ?river", "multi.exe": "ghs|green ?hills",
                         "eclipse.exe": "tasking|eclipse", "eclipsec.exe": "tasking|eclipse", "cctc.exe": "tasking|ctc"}


def names() -> dict[str, tuple[str, str, str]]:
    """Program file name (lower case) -> (kind, id, label)."""
    from app.services.build_env_service import KSTACK_SPEC
    from app.services.workspace_service import _platform_specs

    out: dict[str, tuple[str, str, str]] = {}
    for spec in _platform_specs():
        for exe in spec.get("exe", []):
            out.setdefault(exe.lower(), ("platform", spec["id"], spec["label"]))
    for exe in KSTACK_SPEC["exe"]:
        out[exe.lower()] = ("kstack", "kstack", "K-Stack")
    for exe, label in COMPILERS.items():
        out[exe] = ("compiler", label, label)
    return out


def classify(file_name: str, table: dict | None = None, folder: str = "") -> tuple[str, str, str] | None:
    low = file_name.lower()
    hit = (table if table is not None else names()).get(low)
    if hit:
        hint = HINTS.get(low)
        if hint and not re.search(hint, folder, re.I):
            return None
        if low.startswith("eclipse") and not re.search("tasking", folder, re.I):
            return ("platform", "eclipse", "Eclipse CDT")
        return hit
    return ("kstack", "kstack", "K-Stack") if _KSTACK.search(low) else None


def version_in(path: str) -> str:
    """The version an installation folder is named after: C:\\NXP\\S32DS.3.5\\… -> 3.5."""
    found = _VERSION.findall(path.replace("\\", "/").rsplit("/", 1)[0])
    return found[-1] if found else ""


def _roots() -> list[str]:
    if platform.system() == "Windows":
        import string
        return [f"{d}:\\" for d in string.ascii_uppercase if os.path.isdir(f"{d}:\\")]
    return []


def scan(roots: list[str] | None = None, budget_s: float = 240.0) -> dict:
    """Every drive of this computer, as deep as programs are installed."""
    table = names()
    started, tools, seen, complete = time.time(), [], set(), True
    for root in (roots if roots is not None else _roots()):
        base = root.rstrip("\\/").count(os.sep)
        for folder, dirs, files in os.walk(root, topdown=True, onerror=lambda e: None):
            if time.time() - started > budget_s:
                complete = False
                break
            depth = folder.rstrip("\\/").count(os.sep) - base
            dirs[:] = [] if depth >= DEPTH else [d for d in dirs if d.lower() not in SKIP_DIRS]
            for f in files:
                if not f.lower().endswith(".exe"):
                    continue
                hit = classify(f, table, folder)
                full = os.path.join(folder, f)
                if hit and full.lower() not in seen:
                    seen.add(full.lower())
                    tools.append({"kind": hit[0], "id": hit[1], "label": hit[2], "path": full,
                                  "version": version_in(full)})
    return {"computer": platform.node(), "at": time.strftime("%Y-%m-%dT%H:%M:%S"), "complete": complete,
            "tools": tools}


def _file(data_dir: Path) -> Path:
    return Path(data_dir) / "_tools" / "found.json"


def save(data_dir: Path, result: dict) -> dict:
    f = _file(data_dir)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def load(data_dir: Path) -> dict | None:
    try:
        return json.loads(_file(data_dir).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


_BAT = r"""@echo off
rem KARNEX AI Studio - finds K-Stack, the IDEs and the compilers installed on this PC.
rem It only reads the names of program files; nothing is changed and nothing is sent anywhere.
rem The result is written next to this file as ecu-tools.json - choose that file in AI Studio.
setlocal
title KARNEX AI Studio - check this PC
set "KARNEX_SELF=%~f0"
echo Looking for K-Stack, IDEs and compilers on every drive of this PC.
echo This can take a few minutes...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$f=[IO.File]::ReadAllText($env:KARNEX_SELF); Invoke-Expression $f.Substring($f.IndexOf('#'+'PS-START'))"
echo.
pause
exit /b
#PS-START
$ErrorActionPreference = 'SilentlyContinue'
$out = Join-Path (Split-Path -Parent $env:KARNEX_SELF) 'ecu-tools.json'
$names = @{
__NAMES__
}
$hints = @{
__HINTS__
}
$skip = @(__SKIP__)
$found = New-Object System.Collections.ArrayList
$seen = @{}
function Add-Tool([string]$path) {
  $key = [IO.Path]::GetFileName($path).ToLower()
  $spec = $names[$key]
  $hint = $hints[$key]
  if ($spec -and $hint -and ($path -notmatch $hint)) { return }
  if ($spec -and $key.StartsWith('eclipse') -and ($path -notmatch 'tasking')) { $spec = 'platform|eclipse|Eclipse CDT' }
  if (-not $spec -and $key -match 'k-?stack.*configurator.*\.exe$') { $spec = 'kstack|kstack|K-Stack' }
  if (-not $spec) { return }
  if ($seen[$path.ToLower()]) { return }
  $seen[$path.ToLower()] = $true
  $p = $spec.Split('|')
  $v = ''
  try { $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($path); $v = [string]$info.ProductVersion; if (-not $v) { $v = [string]$info.FileVersion } } catch {}
  if (-not $v) { $v = '' }
  [void]$found.Add([pscustomobject]@{ kind = $p[0]; id = $p[1]; label = $p[2]; path = $path; version = $v.Trim() })
  Write-Host ('  found  ' + $p[2] + '   ' + $path)
}
function Walk([string]$dir, [int]$depth) {
  try { foreach ($f in [IO.Directory]::GetFiles($dir, '*.exe')) { Add-Tool $f } } catch {}
  if ($depth -le 0) { return }
  $subs = @()
  try { $subs = [IO.Directory]::GetDirectories($dir) } catch { return }
  foreach ($d in $subs) {
    $n = [IO.Path]::GetFileName($d).ToLower()
    if ($skip -contains $n) { continue }
    try { if ([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint) { continue } } catch { continue }
    Walk $d ($depth - 1)
  }
}
foreach ($drive in [IO.DriveInfo]::GetDrives()) {
  if ($drive.DriveType -ne 'Fixed' -or -not $drive.IsReady) { continue }
  Write-Host ('Drive ' + $drive.Name)
  Walk $drive.RootDirectory.FullName __DEPTH__
}
$result = [pscustomobject]@{ computer = $env:COMPUTERNAME; at = (Get-Date).ToString('s'); complete = $true; tools = @($found.ToArray()) }
$json = ConvertTo-Json -InputObject $result -Depth 4
[IO.File]::WriteAllText($out, $json, (New-Object Text.UTF8Encoding($false)))
Write-Host ''
Write-Host ([string]$found.Count + ' programs found. The list is in:')
Write-Host ('  ' + $out)
Write-Host 'Go back to AI Studio and choose this file.'
Start-Process explorer.exe ('/select,"' + $out + '"')
"""


def script() -> str:
    """The checker for the engineer's PC, as one .bat file (CRLF line ends)."""
    rows = "\n".join(f"  '{exe}' = '{kind}|{ident}|{label}'" for exe, (kind, ident, label) in sorted(names().items()))
    skip = ", ".join(f"'{d}'" for d in sorted(SKIP_DIRS))
    hints = "\n".join(f"  '{exe}' = '{rx}'" for exe, rx in sorted(HINTS.items()))
    text = _BAT.replace("__NAMES__", rows).replace("__HINTS__", hints).replace("__SKIP__", skip).replace("__DEPTH__", str(DEPTH))
    return text.replace("\r\n", "\n").replace("\n", "\r\n")
