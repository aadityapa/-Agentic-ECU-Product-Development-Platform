"""Finds K-Stack, the IDEs and the compilers on a PC ("Check this PC" in the K-Stack and IDE step).

One scan, one result ({"computer", "at", "complete", "tools": [{kind, id, label, path, version}]}):
`ps_script()` is a PowerShell program that reads the Windows uninstall registry (HKLM, HKLM
WOW6432Node, HKCU), searches the usual install folders on every fixed drive (C:\\Infineon,
C:\\HighTec, C:\\Tasking, C:\\NXP, C:\\Renesas, C:\\ST, Program Files ...) and asks `where.exe` for the
compilers on PATH, and prints the result as JSON. It only reads; nothing is changed or sent.

  * the app runs on the engineer's PC: `scan()` runs that script itself (a folder walk when
    PowerShell is not there or the script fails);
  * the app runs on a server (the AWS site): the server cannot see the PC, so the page asks the
    KStack Local Agent on the PC (`GET /api/tools/scan`, feature `tools-scan`), which runs the same
    script installed beside it (`tools/Scan-ECU-Tools.ps1`, copied by `tools/setup-kstack-agent.bat`).
"""
from __future__ import annotations

import json
import os
import platform
import re
import subprocess
import tempfile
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
# folders tools are installed in, at the top of every fixed drive
KNOWN_ROOTS = ["Infineon", "HighTec", "Tasking", "NXP", "Freescale", "Renesas", "Renesas Electronics",
               "ST", "STMicroelectronics", "Microchip", "ghs", "WindRiver", "IAR Systems", "Keil_v5",
               "KStack-Install", "KSTACK", "Program Files", "Program Files (x86)", "Tools", "Compiler"]
# uninstall entries worth looking into (their DisplayName)
VENDORS = (r"aurix|infineon|tasking|hightec|tricore|nxp|s32|freescale|renesas|e2 ?studio|cs\+|mplab|microchip|"
           r"k-?stack|green ?hills|ghs|iar|keil|arm|wind ?river|diab|stm32|eclipse")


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
    """The version an installation folder is named after: C:\\NXP\\S32DS.3.5\\... -> 3.5."""
    found = _VERSION.findall(path.replace("\\", "/").rsplit("/", 1)[0])
    return found[-1] if found else ""


def _roots() -> list[str]:
    if platform.system() == "Windows":
        import string
        return [f"{d}:\\" for d in string.ascii_uppercase if os.path.isdir(f"{d}:\\")]
    return []


def scan(roots: list[str] | None = None, budget_s: float = 240.0) -> dict:
    """This computer: the PowerShell scan on Windows; otherwise (or when it fails) the drives walked."""
    if roots is None and platform.system() == "Windows":
        got = run_script(budget_s)
        if got is not None:
            return got
    return walk(roots, budget_s)


def walk(roots: list[str] | None = None, budget_s: float = 240.0) -> dict:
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


# ---- the PowerShell scan: the PC app runs it itself, the K-Stack agent runs the copy installed beside it ----

_PS = r"""# KARNEX AI Studio - finds K-Stack, the IDEs and the compilers installed on this PC.
# It only reads (the uninstall registry, folder and file names, file versions, where.exe) and prints
# one JSON object on standard output: {computer, at, complete, tools[{kind, id, label, path, version}]}.
# Nothing is changed and nothing is sent anywhere.
# Generated by backend/app/services/tool_scan.py (ps_script); do not edit by hand.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$names = @{
__NAMES__
}
$hints = @{
__HINTS__
}
$skip = @(__SKIP__)
$known = @(__KNOWN__)
$vendors = '__VENDORS__'
$found = New-Object System.Collections.ArrayList
$seen = @{}
$walked = @{}
function Add-Tool([string]$path, [string]$fallback) {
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
  if (-not $v -and $p[0] -ne 'compiler') { $v = $fallback }
  if (-not $v) { $v = '' }
  [void]$found.Add([pscustomobject]@{ kind = $p[0]; id = $p[1]; label = $p[2]; path = $path; version = $v.Trim() })
}
function Walk([string]$dir, [int]$depth, [string]$ver) {
  $k = $dir.TrimEnd('\').ToLower()
  if ($walked.ContainsKey($k) -and $walked[$k] -ge $depth) { return }
  $walked[$k] = $depth
  try { foreach ($f in [IO.Directory]::GetFiles($dir, '*.exe')) { Add-Tool $f $ver } } catch {}
  if ($depth -le 0) { return }
  $subs = @()
  try { $subs = [IO.Directory]::GetDirectories($dir) } catch { return }
  foreach ($d in $subs) {
    $n = [IO.Path]::GetFileName($d).ToLower()
    if ($skip -contains $n) { continue }
    try { if ([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint) { continue } } catch { continue }
    Walk $d ($depth - 1) $ver
  }
}
# 1. the uninstall registry (64-bit, 32-bit and per-user): where each vendor's installer put its program
$keys = @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
          'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
          'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*')
foreach ($e in @(Get-ItemProperty -Path $keys)) {
  $n = [string]$e.DisplayName
  if (-not $n -or ($n -notmatch $vendors)) { continue }
  $dirs = @()
  if ($e.InstallLocation) { $dirs += ([string]$e.InstallLocation).Trim().Trim('"') }
  if ($e.DisplayIcon) { $icon = ([string]$e.DisplayIcon).Split(',')[0].Trim().Trim('"'); if ($icon) { $dirs += [IO.Path]::GetDirectoryName($icon) } }
  foreach ($d in $dirs) { if ($d -and [IO.Directory]::Exists($d)) { Walk $d 5 ([string]$e.DisplayVersion) } }
}
# 2. the usual install folders on every fixed drive, and the top of each drive
foreach ($drive in [IO.DriveInfo]::GetDrives()) {
  if ($drive.DriveType -ne 'Fixed' -or -not $drive.IsReady) { continue }
  $root = $drive.RootDirectory.FullName
  foreach ($k in $known) { $d = Join-Path $root $k; if ([IO.Directory]::Exists($d)) { Walk $d __DEPTH__ '' } }
  Walk $root 2 ''
}
# 3. compilers and tools on PATH
foreach ($exe in @($names.Keys)) { foreach ($p in @(& where.exe $exe 2>$null)) { if ($p) { Add-Tool ([string]$p) '' } } }
$result = [pscustomobject]@{ computer = $env:COMPUTERNAME; at = (Get-Date).ToString('s'); complete = $true; tools = @($found.ToArray()) }
[Console]::Out.Write((ConvertTo-Json -InputObject $result -Depth 4 -Compress))
"""


def ps_script() -> str:
    """The scan as one PowerShell file (CRLF line ends): prints JSON {computer, at, complete, tools}."""
    rows = "\n".join(f"  '{exe}' = '{kind}|{ident}|{label}'" for exe, (kind, ident, label) in sorted(names().items()))
    hints = "\n".join(f"  '{exe}' = '{rx}'" for exe, rx in sorted(HINTS.items()))
    skip = ", ".join(f"'{d}'" for d in sorted(SKIP_DIRS))
    known = ", ".join(f"'{d}'" for d in KNOWN_ROOTS)
    text = (_PS.replace("__NAMES__", rows).replace("__HINTS__", hints).replace("__SKIP__", skip)
            .replace("__KNOWN__", known).replace("__VENDORS__", VENDORS).replace("__DEPTH__", str(DEPTH)))
    return text.replace("\r\n", "\n").replace("\n", "\r\n")


BAT_OUT = "ECU-Tools.json"


def bat_script() -> str:
    """Check this PC without the K-Stack agent's scan: one .bat (the PowerShell scan after a marker line) that writes
    the scan's JSON to Downloads\\ECU-Tools.json, for the page to read (a K-Stack agent without `tools-scan`)."""
    head = (
        "@echo off\n"
        "rem AI Studio: Check this PC. Reads only what is installed (the uninstall list, the usual install folders,\n"
        "rem PATH); changes nothing. Writes the list to your Downloads folder as " + BAT_OUT + ".\n"
        "set \"OUT=%USERPROFILE%\\Downloads\\" + BAT_OUT + "\"\n"
        "echo Checking this PC for K-Stack, IDEs and compilers (about a minute)...\n"
        "set \"PS1=%TEMP%\\Scan-ECU-Tools.ps1\"\n"
        "powershell -NoProfile -Command \"$s = [IO.File]::ReadAllText('%~f0'); "
        "[IO.File]::WriteAllText($env:PS1, $s.Substring($s.LastIndexOf('#PS-SCAN-START')), [Text.Encoding]::UTF8)\"\n"
        "powershell -NoProfile -ExecutionPolicy Bypass -File \"%PS1%\" > \"%OUT%\"\n"
        "if errorlevel 1 (echo The check failed. & pause & exit /b 1)\n"
        "echo.\n"
        "echo Done: %OUT%\n"
        "echo Back in AI Studio, click \"Choose the result file\" and pick " + BAT_OUT + ".\n"
        "pause\n"
        "exit /b 0\n"
        "#PS-SCAN-START\n"
    )
    return head.replace("\n", "\r\n") + ps_script()     # the same scan the agent and the PC app run


def parse(text: str) -> dict:
    """The scan's JSON, cleaned as the page reads it; ValueError when it is not a scan."""
    v = json.loads(text.lstrip("\ufeff").strip() or "null")
    if not isinstance(v, dict) or not isinstance(v.get("tools"), list):
        raise ValueError("not a tool scan")
    tools = [{"kind": t["kind"], "id": str(t.get("id") or ""), "label": str(t.get("label") or ""), "path": t["path"],
              "version": str(t.get("version") or "")}
             for t in v["tools"] if isinstance(t, dict) and isinstance(t.get("path"), str)
             and t.get("kind") in ("kstack", "platform", "compiler")]
    return {"computer": str(v.get("computer") or platform.node()),
            "at": str(v.get("at") or time.strftime("%Y-%m-%dT%H:%M:%S")),
            "complete": v.get("complete") is not False, "tools": tools}


def run_script(budget_s: float = 240.0, run=None) -> dict | None:
    """Runs the PowerShell scan on this computer; None when PowerShell is missing or the scan fails."""
    path = None
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".ps1", delete=False, encoding="utf-8-sig", newline="") as f:
            f.write(ps_script())
            path = f.name
        out = (run or subprocess.run)(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path],
                  capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=budget_s,
                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if out.returncode != 0:
            return None
        return parse(out.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    finally:
        if path:
            try:
                os.unlink(path)
            except OSError:
                pass
