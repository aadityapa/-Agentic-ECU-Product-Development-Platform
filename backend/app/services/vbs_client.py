"""Karnex VBS (VEH-SIM) automation: one client, three transports.

VBS serves one catalogue of tools three ways (from the VBS team's AI-Studio-Automation.md):
  HTTP   `vbs serve --port <p> --token <secret>`: GET /health, GET /tools, POST /tools/{name} (body = the
         arguments object, at least {}), POST /call {"tool","arguments"}. Localhost only. It refuses any
         request with a browser Origin header, so only this backend (which sends none) or the Bench Bridge
         may call it, never the page. Token: Authorization: Bearer <secret>.
  CLI    `vbs call <tool> @args.json`: the same envelope on stdout; exit 0 ok, 1 tool failed, 2 usage error.
  MCP    `vbs mcp` over stdio (protocol 2025-06-18, tools/call). Kept behind the "mcp" setting.

Every call answers {"ok":true,"tool":...,"result":{...}} or {"ok":false,"tool":...,"error":{"code","message",
"hint","details"}}; `VbsClient.call` returns the result or raises `VbsError` with the code, message and hint.

Port 5087 by default (5086 is the K-Flash agent's). The token is typed in by the engineer and kept in
<data>/_admin/vbs.token (never sent to the page, never logged); KARNEX_VBS_TOKEN works too.
Settings (port, transport, vbs.exe) in <data>/_tools/vbs_settings.json.
"""
from __future__ import annotations

import http.client
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

DEFAULT_PORT = 5087
DEFAULT_EXE = r"C:\Program Files\Karnex VBS\vbs.exe"           # where the VBS installer puts it
OLD_EXE = r"C:\Program Files\Karnex\Karnex VBS\vbs.exe"           # the folder assumed before 2026-12-08
MCP_PROTOCOL = "2025-06-18"          # vbs mcp also takes 2024-11-05 and 2025-03-26
CODES = ("invalid_argument", "not_found", "already_exists", "conflict", "validation_failed", "not_licensed",
         "hardware_error", "gui_unavailable", "not_supported", "io_error", "internal_error")

# The VBS catalogue: the VBS team's automation-tools.json (`vbs tools --json`, 57 tools), copied to
# app/data/vbs_tools.json. The backend forwards only these names.
CATALOGUE_FILE = Path(__file__).resolve().parent.parent / "data" / "vbs_tools.json"


def catalogue() -> list[dict]:
    try:
        return json.loads(CATALOGUE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


TOOLS = frozenset(t["name"] for t in catalogue())


class VbsError(Exception):
    """A VBS tool answered ok:false (or the transport failed). code is one of CODES or 'unreachable'."""

    def __init__(self, code: str, message: str, hint: str = "", details=None, tool: str = "", status: int = 0):
        super().__init__(message)
        self.code, self.message, self.hint, self.details, self.tool, self.status = code, message, hint, details, tool, status

    def envelope(self) -> dict:
        return {"ok": False, "tool": self.tool,
                "error": {"code": self.code, "message": self.message, "hint": self.hint, "details": self.details}}


class VbsUnreachable(VbsError):
    def __init__(self, message: str, hint: str = ""):
        super().__init__("unreachable", message, hint)


def _envelope(tool: str, data) -> dict:
    if isinstance(data, dict) and "ok" in data:
        return data
    return {"ok": False, "tool": tool, "error": {"code": "internal_error", "message": "VBS gave no answer AI Studio can read.",
                                                 "hint": "", "details": str(data)[:500] if data is not None else None}}


# ------------------------------------------------------------------ transports
class HttpTransport:
    """`vbs serve` on 127.0.0.1. http.client sends no Origin header, which VBS requires."""
    name = "http"

    def __init__(self, port: int = DEFAULT_PORT, token: str = "", host: str = "127.0.0.1", timeout: float = 30.0):
        self.port, self.token, self.host, self.timeout = int(port), token or "", host, timeout

    def _request(self, method: str, path: str, body=None, timeout: float | None = None) -> tuple[int, object]:
        headers = {"Accept": "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        conn = http.client.HTTPConnection(self.host, self.port, timeout=timeout or self.timeout)
        try:
            conn.request(method, path, body=data, headers=headers)
            r = conn.getresponse()
            text = r.read().decode("utf-8", errors="replace")
        except (OSError, http.client.HTTPException) as e:
            raise VbsUnreachable(f"VBS is not answering on 127.0.0.1:{self.port} ({e.__class__.__name__}).",
                                 f"Start it with: vbs serve --port {self.port} --token <your secret>") from e
        finally:
            conn.close()
        try:
            return r.status, (json.loads(text) if text.strip() else None)
        except ValueError:
            return r.status, text

    def health(self) -> bool:
        try:
            status, _ = self._request("GET", "/health", timeout=2.0)
        except VbsUnreachable:
            return False
        return status == 200

    def tools(self) -> list:
        _, data = self._request("GET", "/tools")
        return data.get("tools", []) if isinstance(data, dict) else data if isinstance(data, list) else []

    def call(self, tool: str, arguments: dict, timeout: float | None = None) -> dict:
        status, data = self._request("POST", f"/tools/{tool}", arguments or {}, timeout)
        env = _envelope(tool, data)
        if status == 401 and not (isinstance(data, dict) and "ok" in data):
            env = {"ok": False, "tool": tool, "error": {"code": "invalid_argument", "message": "VBS refused the token.",
                                                        "hint": "Set the VBS token in AI Studio to the --token vbs serve runs with.", "details": None}}
        env.setdefault("status", status)
        return env


class CliTransport:
    """`vbs call <tool> @<file>.json`; the envelope on stdout. argv: the program (tests: [python, fake_vbs.py])."""
    name = "cli"

    def __init__(self, argv: list[str], timeout: float = 120.0):
        self.argv, self.timeout = list(argv), timeout

    def health(self) -> bool:
        return bool(self.argv) and (len(self.argv) > 1 or Path(self.argv[0]).is_file())

    def tools(self) -> list:
        return sorted(TOOLS)

    def call(self, tool: str, arguments: dict, timeout: float | None = None) -> dict:
        fd, tmp = tempfile.mkstemp(prefix="vbs_args_", suffix=".json")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(arguments or {}, f)
            try:
                p = subprocess.run([*self.argv, "call", tool, "@" + tmp], capture_output=True, text=True,  # noqa: S603
                                   timeout=timeout or self.timeout, encoding="utf-8", errors="replace")
            except FileNotFoundError as e:
                raise VbsUnreachable(f"{self.argv[0]} was not found.", "Set the folder of vbs.exe in AI Studio.") from e
            except subprocess.TimeoutExpired as e:
                raise VbsError("io_error", f"vbs {tool} did not finish in {int(timeout or self.timeout)} s.", tool=tool) from e
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        env = parse_stdout(p.stdout)
        if env is None:
            code = "invalid_argument" if p.returncode == 2 else "internal_error"
            return {"ok": False, "tool": tool, "error": {"code": code, "message": (p.stderr or p.stdout or "vbs gave no answer").strip()[:500],
                                                         "hint": "Usage error (exit 2)." if p.returncode == 2 else "", "details": {"exit": p.returncode}}}
        return env


def parse_stdout(text: str) -> dict | None:
    """The envelope from the CLI's output: the whole output, else its last JSON line."""
    text = (text or "").strip()
    if not text:
        return None
    try:
        data = json.loads(text)
        return data if isinstance(data, dict) and "ok" in data else None
    except ValueError:
        pass
    for line in reversed(text.splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                data = json.loads(line)
            except ValueError:
                continue
            if isinstance(data, dict) and "ok" in data:
                return data
    return None


class McpTransport:
    """`vbs mcp` over stdio: initialize, notifications/initialized, tools/call; one process per call."""
    name = "mcp"

    def __init__(self, argv: list[str], timeout: float = 120.0):
        self.argv, self.timeout = list(argv), timeout

    def health(self) -> bool:
        return bool(self.argv) and (len(self.argv) > 1 or Path(self.argv[0]).is_file())

    def tools(self) -> list:
        return sorted(TOOLS)

    def call(self, tool: str, arguments: dict, timeout: float | None = None) -> dict:
        try:
            p = subprocess.Popen([*self.argv, "mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,  # noqa: S603
                                 stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
        except FileNotFoundError as e:
            raise VbsUnreachable(f"{self.argv[0]} was not found.", "Set the folder of vbs.exe in AI Studio.") from e
        deadline = time.monotonic() + (timeout or self.timeout)
        out: dict = {}

        def send(msg: dict) -> None:
            p.stdin.write(json.dumps(msg) + "\n")
            p.stdin.flush()

        def answer(want: int) -> dict:
            while time.monotonic() < deadline:
                line = p.stdout.readline()
                if not line:
                    break
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if msg.get("id") == want:
                    return msg
            raise VbsError("io_error", f"vbs mcp gave no answer to {tool}.", tool=tool)

        try:
            send({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                  "params": {"protocolVersion": MCP_PROTOCOL, "capabilities": {},
                             "clientInfo": {"name": "karnex-ai-studio", "version": "1"}}})
            answer(1)
            send({"jsonrpc": "2.0", "method": "notifications/initialized"})
            send({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": tool, "arguments": arguments or {}}})
            out = answer(2)
        finally:
            try:
                p.stdin.close()
                p.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                p.kill()
        if "error" in out:
            e = out["error"] or {}
            return {"ok": False, "tool": tool, "error": {"code": "invalid_argument", "message": e.get("message", "MCP error"),
                                                         "hint": "", "details": e.get("data")}}
        res = out.get("result") or {}
        sc = res.get("structuredContent")
        if isinstance(sc, dict) and "ok" in sc:
            return sc
        for c in res.get("content") or []:
            if c.get("type") == "text":
                env = parse_stdout(c.get("text", ""))
                if env is not None:
                    return env
        if res.get("isError"):
            return {"ok": False, "tool": tool, "error": {"code": "internal_error", "message": "vbs mcp reported an error.", "hint": "", "details": res}}
        return {"ok": True, "tool": tool, "result": sc if sc is not None else res}


# ------------------------------------------------------------------ the client
class VbsClient:
    def __init__(self, transport):
        self.transport = transport

    @property
    def via(self) -> str:
        return self.transport.name

    def envelope(self, tool: str, arguments: dict | None = None, timeout: float | None = None) -> dict:
        if tool not in TOOLS:
            return VbsError("not_found", f"{tool} is not a VBS tool.", tool=tool).envelope()
        try:
            return self.transport.call(tool, arguments or {}, timeout)
        except VbsError as e:
            e.tool = tool
            return e.envelope()

    def call(self, tool: str, arguments: dict | None = None, timeout: float | None = None):
        env = self.envelope(tool, arguments, timeout)
        if env.get("ok"):
            return env.get("result")
        e = env.get("error") or {}
        raise VbsError(e.get("code", "internal_error"), e.get("message", ""), e.get("hint", ""), e.get("details"), tool)


# ------------------------------------------------------------------ settings, token, picking a transport
def _tools_dir(data_dir: Path) -> Path:
    d = Path(data_dir) / "_tools"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _token_file(data_dir: Path) -> Path:
    d = Path(data_dir) / "_admin"
    d.mkdir(parents=True, exist_ok=True)
    return d / "vbs.token"


def settings(data_dir: Path) -> dict:
    out = {"port": None, "transport": "auto", "exe": ""}
    try:
        out.update(json.loads((_tools_dir(data_dir) / "vbs_settings.json").read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    if not out.get("port"):
        from app.services import test_tools
        out["port"] = int(((test_tools.tool_spec("vehsim", data_dir) or {}).get("automation") or {}).get("port") or DEFAULT_PORT)
    return out


def save_settings(data_dir: Path, changes: dict) -> dict:
    cur = settings(data_dir)
    if changes.get("port") is not None:
        port = int(changes["port"])
        if not 1024 <= port <= 65535:
            raise ValueError("The port is between 1024 and 65535.")
        if port == 5086:
            raise ValueError("5086 is the K-Flash agent's port; use another (default 5087).")
        cur["port"] = port
    if changes.get("transport") is not None:
        if changes["transport"] not in ("auto", "http", "cli", "mcp"):
            raise ValueError("Transport is auto, http, cli or mcp.")
        cur["transport"] = changes["transport"]
    if changes.get("exe") is not None:
        cur["exe"] = str(changes["exe"]).strip()
    (_tools_dir(data_dir) / "vbs_settings.json").write_text(json.dumps(cur, indent=2), encoding="utf-8")
    _CACHE.clear()
    return cur


def token(data_dir: Path) -> str:
    try:
        t = _token_file(data_dir).read_text(encoding="utf-8").strip()
    except OSError:
        t = ""
    return t or os.environ.get("KARNEX_VBS_TOKEN", "").strip()


def token_info(data_dir: Path) -> dict:
    """What the page may see: whether a token is set, where from, and its last four characters."""
    try:
        own = _token_file(data_dir).read_text(encoding="utf-8").strip()
    except OSError:
        own = ""
    env = os.environ.get("KARNEX_VBS_TOKEN", "").strip()
    t = own or env
    return {"set": bool(t), "source": "AI Studio" if own else "KARNEX_VBS_TOKEN" if env else "", "last4": t[-4:] if len(t) >= 8 else ""}


def set_token(data_dir: Path, value: str) -> dict:
    f = _token_file(data_dir)
    if value.strip():
        f.write_text(value.strip(), encoding="utf-8")
    elif f.exists():
        f.unlink()
    _CACHE.clear()
    return token_info(data_dir)


def find_exe(data_dir: Path) -> str:
    """vbs.exe: the folder or file the engineer set, KARNEX_VBS_EXE's folder, the detected KarnexVbs.exe's folder,
    the default install folder, then PATH."""
    cands: list[Path] = []
    s = settings(data_dir).get("exe") or ""
    if s:
        cands += [Path(s)] if s.lower().endswith(".exe") else [Path(s) / "vbs.exe"]
    if os.environ.get("KARNEX_VBS_EXE"):
        cands.append(Path(os.environ["KARNEX_VBS_EXE"]).parent / "vbs.exe")
    try:
        from app.services import test_tools
        row = next((t for t in test_tools.installations(data_dir).get("tools", []) if t["id"] == "vehsim"), None)
        if row and row.get("path"):
            p = Path(row["path"])
            cands.append((p if p.is_dir() else p.parent) / "vbs.exe")
    except Exception:  # noqa: BLE001 - detection is optional here
        pass
    cands += [Path(DEFAULT_EXE), Path(OLD_EXE)]
    for c in cands:
        if c.is_file():
            return str(c)
    return shutil.which("vbs") or ""


_CACHE: dict = {}
_LOCK = threading.Lock()


def pick(data_dir: Path, fresh: bool = False) -> VbsClient | None:
    """auto: HTTP when /health answers, else the CLI when vbs.exe is found. None: VBS cannot be reached
    (and always None on the hosted site, which cannot see the engineer's PC)."""
    from app.services import test_tools
    if test_tools.hosted():
        return None
    s = settings(data_dir)
    key = (str(data_dir), s["port"], s["transport"], s.get("exe", ""))
    with _LOCK:
        hit = _CACHE.get(key)
        if hit and not fresh and time.monotonic() - hit[0] < 30:
            return hit[1]
    http_t = HttpTransport(s["port"], token(data_dir))
    exe = find_exe(data_dir)
    client = None
    mode = s["transport"]
    if mode in ("auto", "http") and http_t.health():
        client = VbsClient(http_t)
    elif mode in ("auto", "cli") and exe:
        client = VbsClient(CliTransport([exe]))
    elif mode == "mcp" and exe:
        client = VbsClient(McpTransport([exe]))
    with _LOCK:
        _CACHE[key] = (time.monotonic(), client)
    return client


# ------------------------------------------------------------------ reading vbs_info and hardware_list
def license_of(info: dict) -> dict:
    """vbs_info's licence, in the tab's states. TODO(VBS): confirm the key names of vbs_info's licence."""
    lic = info.get("license") or info.get("licence") or info.get("licensing") or {}
    if isinstance(lic, str):
        lic = {"status": lic}
    if isinstance(info.get("licensed"), bool) and not lic:
        lic = {"status": "licensed" if info["licensed"] else "not licensed"}
    text = str(lic.get("status") or lic.get("state") or "").lower()
    days = lic.get("daysLeft", lic.get("daysRemaining"))
    if lic.get("valid") is True and not any(w in text for w in ("eval", "trial", "demo")):
        # VBS 1.0: {valid, status, mode, edition, licensedTo, expiry, daysRemaining, headline}
        state = "licensed"
    elif lic.get("valid") is False:
        state = "not-licensed"
    elif any(w in text for w in ("not", "unlic", "expired", "invalid", "missing", "none")):
        state = "not-licensed"
    elif any(w in text for w in ("eval", "trial", "demo")):
        state = "evaluation"
    elif any(w in text for w in ("licensed", "valid", "active", "ok", "full")):
        state = "licensed"
    elif lic.get("valid") is True or lic.get("licensed") is True:
        state = "licensed"
    elif lic.get("valid") is False or lic.get("licensed") is False:
        state = "not-licensed"
    else:
        state = "unknown"
    if lic.get("headline"):
        head = str(lic["headline"])
        if lic.get("licensedTo"):
            head += f" · {lic['licensedTo']}"
        if lic.get("expiry") or lic.get("expires"):
            head += f" · until {lic.get('expiry') or lic.get('expires')}"
        return {"state": state, "text": head, "daysLeft": days}
    parts = [str(lic.get(k)) for k in ("edition", "holder", "customer", "licensedTo", "message") if lic.get(k)]
    if lic.get("expires") or lic.get("expiry"):
        parts.append(f"until {lic.get('expires') or lic.get('expiry')}")
    return {"state": state, "text": " · ".join(parts) or (str(lic.get("status") or "") or "licensing.dat beside vbs.exe"),
            "daysLeft": days}


def info_of(info: dict) -> dict:
    info = info if isinstance(info, dict) else {}
    ver = (info.get("version") or info.get("vbsVersion") or info.get("appVersion") or info.get("productVersion")
           or info.get("automationVersion") or "")
    if isinstance(ver, dict):
        ver = ver.get("app") or ver.get("vbs") or ver.get("product") or next(iter(ver.values()), "")
    widgets = info.get("widgetKinds") or info.get("widgets") or info.get("controlKinds") or []
    gui = info.get("gui") if isinstance(info.get("gui"), dict) else {}
    running = info.get("appRunning", info.get("guiRunning", gui.get("running", gui.get("automationAvailable"))))
    return {"version": str(ver), "automationVersion": str(info.get("automationVersion") or ""),
            "license": license_of(info), "widgets": list(widgets) if isinstance(widgets, list) else [],
            "running": bool(running) if running is not None else None}


_KIND = {"can": "CAN", "canfd": "CAN FD", "can fd": "CAN FD", "can-fd": "CAN FD", "lin": "LIN"}


def virtual_interface() -> dict:
    ports = [{"id": f"Virtual CAN{i}", "kinds": ["CAN", "CAN FD"], "hardware": "virtual"} for i in range(1, 5)]
    ports += [{"id": f"Virtual LIN{i}", "kinds": ["LIN"], "hardware": "virtual"} for i in range(1, 3)]
    return {"id": "vbs:virtual", "label": "Virtual bus (no hardware, desk run)", "ports": ports}


def interfaces_of(result) -> list[dict]:
    """hardware_list's answer as the tab's bus interfaces; each port keeps the hardware_map reference.
    TODO(VBS): confirm the item keys of hardware_list (vendor, device, channel, protocols, serial)."""
    items = result
    if isinstance(result, dict):
        items = result.get("hardware") or result.get("interfaces") or result.get("channels") or result.get("devices") or []
    groups: dict[str, dict] = {}
    for it in items if isinstance(items, list) else []:
        if not isinstance(it, dict):
            continue
        vendor = str(it.get("vendor") or "")
        device = str(it.get("device") or it.get("name") or it.get("model") or "interface")
        if vendor.lower() == "virtual":
            continue
        serial = str(it.get("serial") or it.get("serialNumber") or "")
        gid = "vbs:" + ":".join(x for x in (vendor, device, serial) if x)
        g = groups.setdefault(gid, {"id": gid, "label": " ".join(x for x in (vendor, device) if x) + (f" #{serial}" if serial else ""), "ports": []})
        chans = it.get("channels") if isinstance(it.get("channels"), list) else [it]
        for ch in chans:
            no = ch.get("channel") if isinstance(ch, dict) else ch
            if no is None:
                continue
            kinds_raw = (ch.get("protocols") or ch.get("capabilities") or ch.get("kinds") or it.get("protocols") or []) if isinstance(ch, dict) else []
            kinds = sorted({_KIND.get(str(k).lower().replace("_", ""), str(k)) for k in kinds_raw}) or ["CAN", "CAN FD"]
            if "CAN FD" in kinds and "CAN" not in kinds:
                kinds.append("CAN")
            ref = {"vendor": vendor or "Vector", "device": device, "channel": int(no) if str(no).isdigit() else no}
            g["ports"].append({"id": f"{device} ch{no}", "kinds": kinds, "hardware": ref})
    return [g for g in groups.values() if g["ports"]] + [virtual_interface()]
