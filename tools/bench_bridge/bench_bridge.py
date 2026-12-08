"""Karnex Bench Bridge: lets the AI Studio page (the AWS site or http://localhost:4114) reach Karnex VBS on this PC.

VBS's `vbs serve` refuses any request that carries a browser Origin header, so the page cannot call it. This
bridge listens on 127.0.0.1:5088 (not 5086, K-Flash; not 5087, vbs serve), answers only the allowed origins,
pairs each origin once (6-digit code shown on this PC, Yes there gives the page its token), and forwards:

  GET  /vbs/health, GET /vbs/tools, POST /vbs/tools/{name}  -> vbs serve on 127.0.0.1:5087 with the VBS token,
                                                               sending no Origin header
                                                            -> `vbs call <name> @file.json` when vbs serve is not running
  POST /files {project, files:[{path, base64}]}             -> writes the bench files (databases, tests, the
                                                               project_create record) into
                                                               <root>/<project>/05_TestEnv/VEH-SIM/ (the bridge picks
                                                               the folder, never the page); a file changed on the PC
                                                               since the bridge wrote it is kept
  GET  /api/hello, POST /api/pair, GET /api/pair/{id}       -> status and pairing

Nothing else: no commands, no other files. Standard library only (Python 3.9+).

  python bench_bridge.py [--port 5088] [--vbs-port 5087] [--vbs-exe "C:\\Program Files\\Karnex VBS\\vbs.exe"]
                         [--root <folder for bench files>] [--allow-origin https://other.site]
The VBS token: KARNEX_VBS_TOKEN, or the file vbs.token in the bridge's folder (%LOCALAPPDATA%\\Karnex\\BenchBridge).
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath

VERSION = "1.0.0"
DEFAULT_PORT = 5088
VBS_PORT = 5087
ORIGINS = ("https://aistudio.karnexgroup.com", "http://localhost:4114")
DEFAULT_EXE = r"C:\Program Files\Karnex VBS\vbs.exe"           # where the VBS installer puts it
OLD_EXE = r"C:\Program Files\Karnex\Karnex VBS\vbs.exe"           # the folder assumed before 2026-12-08
TOOL_RE = re.compile(r"^[a-z][a-z0-9_]{1,63}$")
MAX_CALL = 4 * 1024 * 1024
MAX_FILES = 64 * 1024 * 1024
FILE_EXT = {".dbc", ".ldf", ".json", ".md", ".py", ".ini", ".txt", ".can", ".cin", ".arxml", ".csv"}
FILE_DIRS = {"", "Databases", "Tests", "Logging"}
PAIR_SECONDS = 120
MANIFEST = ".karnex_bridge_manifest.json"


def _home() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    return Path(base) / "Karnex" / "BenchBridge"


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def safe_name(text: str) -> str:
    s = re.sub(r"[^\w .-]", "_", str(text or "")).strip(" .")
    return s[:80] or "Project"


def safe_rel(path: str) -> str | None:
    """A relative path the bridge may write: Databases/x.dbc, Tests/python/test_a.py, vbs_project_create.json."""
    p = str(path or "").replace("\\", "/")
    if not p or p.startswith("/") or ":" in p:
        return None
    parts = PurePosixPath(p).parts
    if any(x in ("..", ".", "") for x in parts) or parts[0] == "User":
        return None
    top = parts[0] if len(parts) > 1 else ""
    if top not in FILE_DIRS or PurePosixPath(p).suffix.lower() not in FILE_EXT:
        return None
    return "/".join(parts)


class Vbs:
    """vbs serve over HTTP (no Origin header, Bearer token), else the CLI."""

    def __init__(self, port: int = VBS_PORT, token: str = "", exe: str = "", cli: list[str] | None = None, timeout: float = 120.0):
        self.port, self.token, self.timeout = port, token, timeout
        self.cli = cli if cli is not None else ([exe] if exe else [])

    def _http(self, method: str, path: str, body: bytes | None, timeout: float = 30.0):
        headers = {"Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        try:
            conn.request(method, path, body=body, headers=headers)
            r = conn.getresponse()
            return r.status, r.read()
        finally:
            conn.close()

    def up(self) -> bool:
        try:
            return self._http("GET", "/health", None, 2.0)[0] == 200
        except (OSError, http.client.HTTPException):
            return False

    def cli_ok(self) -> bool:
        return bool(self.cli) and (len(self.cli) > 1 or Path(self.cli[0]).is_file())

    def health(self) -> tuple[int, dict]:
        if self.up():
            return 200, {"ok": True, "via": "http", "port": self.port}
        if self.cli_ok():
            return 200, {"ok": True, "via": "cli"}
        return 503, {"ok": False, "via": "", "error": {"code": "gui_unavailable", "message": "VBS is not running and vbs.exe was not found.",
                                                       "hint": f"Start: vbs serve --port {self.port} --token <secret>, or give the bridge --vbs-exe."}}

    def tools(self) -> tuple[int, bytes]:
        try:
            return self._http("GET", "/tools", None)
        except (OSError, http.client.HTTPException):
            return 200, json.dumps({"tools": [], "via": "cli"}).encode()

    def call(self, tool: str, body: bytes) -> tuple[int, bytes, str]:
        try:
            status, data = self._http("POST", f"/tools/{tool}", body or b"{}", self.timeout)
            return status, data, "http"
        except (OSError, http.client.HTTPException):
            pass
        if not self.cli_ok():
            env = {"ok": False, "tool": tool, "error": {"code": "gui_unavailable", "message": "VBS is not running and vbs.exe was not found.",
                                                        "hint": f"Start: vbs serve --port {self.port} --token <secret>"}}
            return 503, json.dumps(env).encode(), ""
        fd, tmp = tempfile.mkstemp(prefix="vbs_args_", suffix=".json")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(body or b"{}")
            p = subprocess.run([*self.cli, "call", tool, "@" + tmp], capture_output=True, timeout=self.timeout)  # noqa: S603
        except subprocess.TimeoutExpired:
            env = {"ok": False, "tool": tool, "error": {"code": "io_error", "message": f"vbs {tool} did not finish in time.", "hint": ""}}
            return 504, json.dumps(env).encode(), "cli"
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        out = p.stdout.decode("utf-8", errors="replace").strip()
        env = None
        for cand in [out, *reversed(out.splitlines())]:
            try:
                d = json.loads(cand)
            except ValueError:
                continue
            if isinstance(d, dict) and "ok" in d:
                env = d
                break
        if env is None:
            env = {"ok": False, "tool": tool, "error": {"code": "invalid_argument" if p.returncode == 2 else "internal_error",
                                                        "message": (p.stderr.decode("utf-8", errors="replace") or out or "no answer").strip()[:500],
                                                        "hint": "Usage error (exit 2)." if p.returncode == 2 else ""}}
        return (200 if env.get("ok") else _status(env)), json.dumps(env).encode(), "cli"


_STATUS = {"invalid_argument": 400, "not_found": 404, "already_exists": 409, "conflict": 409, "validation_failed": 422,
           "not_licensed": 403, "hardware_error": 503, "gui_unavailable": 503}


def _status(env: dict) -> int:
    return _STATUS.get(((env.get("error") or {}).get("code") or ""), 500)


class Bridge:
    def __init__(self, home: Path | None = None, root: Path | None = None, vbs: Vbs | None = None,
                 origins=ORIGINS, approver=None):
        self.home = Path(home or _home())
        self.home.mkdir(parents=True, exist_ok=True)
        self.root = Path(root or (Path.home() / "Documents" / "Karnex AI Studio" / "Bench"))
        self.origins = tuple(o.rstrip("/") for o in origins)
        if vbs is None:
            tok = os.environ.get("KARNEX_VBS_TOKEN", "").strip()
            if not tok and (self.home / "vbs.token").is_file():
                tok = (self.home / "vbs.token").read_text(encoding="utf-8").strip()
            exe = os.environ.get("KARNEX_VBS_EXE", "")
            exe = str(Path(exe).parent / "vbs.exe") if exe else next((e for e in (DEFAULT_EXE, OLD_EXE) if Path(e).is_file()), "") or shutil.which("vbs") or ""
            vbs = Vbs(VBS_PORT, tok, exe)
        self.vbs = vbs
        self.approver = approver or ask_on_this_pc
        self.pairings: dict[str, dict] = {}
        self.lock = threading.Lock()

    # tokens are kept hashed, per origin
    def _tokens(self) -> dict:
        try:
            return json.loads((self.home / "tokens.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def paired(self, origin: str, auth: str) -> bool:
        if not auth.startswith("Bearer "):
            return False
        rec = self._tokens().get(_sha(auth[7:].strip().encode()))
        return bool(rec) and rec.get("origin") == origin

    def start_pair(self, origin: str) -> dict:
        pid, code = secrets.token_hex(8), f"{secrets.randbelow(1_000_000):06d}"
        rec = {"origin": origin, "code": code, "status": "pending", "token": None, "at": time.time()}
        with self.lock:
            self.pairings[pid] = rec

        def decide():
            ok = False
            try:
                ok = bool(self.approver(code, origin))
            except Exception:  # noqa: BLE001
                ok = False
            with self.lock:
                if rec["status"] != "pending":
                    return
                if ok:
                    token = secrets.token_urlsafe(32)
                    toks = self._tokens()
                    toks[_sha(token.encode())] = {"origin": origin, "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
                    (self.home / "tokens.json").write_text(json.dumps(toks, indent=2), encoding="utf-8")
                    rec.update(status="approved", token=token)
                else:
                    rec["status"] = "denied"

        threading.Thread(target=decide, daemon=True).start()
        return {"pairingId": pid, "code": code}

    def pair_status(self, pid: str, origin: str) -> dict:
        with self.lock:
            rec = self.pairings.get(pid)
            if not rec or rec["origin"] != origin:
                return {"status": "unknown"}
            if rec["status"] == "pending" and time.time() - rec["at"] > PAIR_SECONDS:
                rec["status"] = "expired"
            out = {"status": rec["status"]}
            if rec["status"] == "approved" and rec["token"]:
                out["token"] = rec["token"]
                rec["token"] = None              # handed out once
                self.pairings.pop(pid, None)
            return out

    def write_files(self, project: str, files: list) -> dict:
        folder = self.root / safe_name(project) / "05_TestEnv" / "VEH-SIM"
        folder.mkdir(parents=True, exist_ok=True)
        try:
            manifest = json.loads((folder / MANIFEST).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            manifest = {}
        written, kept, refused = [], [], []
        for f in files if isinstance(files, list) else []:
            rel = safe_rel((f or {}).get("path", ""))
            if rel is None:
                refused.append(str((f or {}).get("path", "")))
                continue
            try:
                data = base64.b64decode((f or {}).get("base64", ""), validate=True)
            except ValueError:
                refused.append(rel)
                continue
            target = folder / rel
            if target.is_file():
                cur = _sha(target.read_bytes())
                if cur == _sha(data):
                    manifest[rel] = cur
                    continue
                if manifest.get(rel) != cur:
                    kept.append(rel)          # changed on this PC (or a file of the engineer's): left
                    continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            manifest[rel] = _sha(data)
            written.append(rel)
        (folder / MANIFEST).write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")
        return {"folder": str(folder), "written": written, "kept": kept, "refused": refused}


def ask_on_this_pc(code: str, origin: str) -> bool:
    text = f"AI Studio at {origin} asks to use Karnex VBS on this PC.\n\nCode on the page: {code}\n\nAllow?"
    if sys.platform == "win32":
        import ctypes
        return ctypes.windll.user32.MessageBoxW(None, text, "Karnex Bench Bridge", 0x04 | 0x20 | 0x40000) == 6   # Yes
    print(text + " [y/N] ", end="", flush=True)
    return sys.stdin.readline().strip().lower() in ("y", "yes")


def make_handler(bridge: Bridge):
    class Handler(BaseHTTPRequestHandler):
        server_version = f"KarnexBenchBridge/{VERSION}"

        def log_message(self, fmt, *args):            # no request log: paths may name projects
            pass

        def _origin(self) -> str | None:
            o = (self.headers.get("Origin") or "").rstrip("/")
            return o if o in bridge.origins else None

        def _send(self, status: int, body, origin: str | None, extra: dict | None = None):
            data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _guard(self, need_pair: bool = True) -> str | None:
            origin = self._origin()
            if origin is None:
                self._send(403, {"ok": False, "error": {"code": "origin", "message": "This origin may not use the Karnex Bench Bridge."}}, None)
                return None
            if need_pair and not bridge.paired(origin, self.headers.get("Authorization", "")):
                self._send(401, {"ok": False, "error": {"code": "not_paired", "message": "Pair this page with the Karnex Bench Bridge first."}}, origin)
                return None
            return origin

        def _body(self, limit: int) -> bytes | None:
            n = int(self.headers.get("Content-Length") or 0)
            if n > limit:
                return None
            return self.rfile.read(n) if n else b""

        def do_OPTIONS(self):
            origin = self._origin()
            if origin is None:
                self._send(403, {"ok": False}, None)
                return
            self._send(204, b"", origin, {"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                                          "Access-Control-Allow-Headers": "Authorization, Content-Type",
                                          "Access-Control-Allow-Private-Network": "true", "Access-Control-Max-Age": "600"})

        def do_GET(self):
            if self.path == "/api/hello":
                origin = self._guard(need_pair=False)
                if origin:
                    st, h = bridge.vbs.health()
                    self._send(200, {"product": "Karnex Bench Bridge", "version": VERSION, "api": 1,
                                     "paired": bridge.paired(origin, self.headers.get("Authorization", "")),
                                     "vbs": {"reachable": st == 200, "via": h.get("via", ""), "port": bridge.vbs.port}}, origin)
                return
            m = re.match(r"^/api/pair/([0-9a-f]{16})$", self.path)
            if m:
                origin = self._guard(need_pair=False)
                if origin:
                    self._send(200, bridge.pair_status(m.group(1), origin), origin)
                return
            if self.path in ("/vbs/health", "/vbs/tools"):
                origin = self._guard()
                if not origin:
                    return
                if self.path == "/vbs/health":
                    st, h = bridge.vbs.health()
                    self._send(st, h, origin)
                else:
                    st, data = bridge.vbs.tools()
                    self._send(st, data, origin)
                return
            self._send(404, {"ok": False, "error": {"code": "not_found", "message": "Unknown path."}}, self._origin())

        def do_POST(self):
            if self.path == "/api/pair":
                origin = self._guard(need_pair=False)
                if origin:
                    self._body(4096)
                    self._send(200, bridge.start_pair(origin), origin)
                return
            m = re.match(r"^/vbs/tools/([^/?#]+)$", self.path)
            if m:
                origin = self._guard()
                if not origin:
                    return
                tool = m.group(1)
                if not TOOL_RE.match(tool):
                    self._send(400, {"ok": False, "tool": tool, "error": {"code": "invalid_argument", "message": "Not a tool name."}}, origin)
                    return
                body = self._body(MAX_CALL)
                if body is None:
                    self._send(413, {"ok": False, "tool": tool, "error": {"code": "invalid_argument", "message": "Arguments too large."}}, origin)
                    return
                try:
                    if not isinstance(json.loads(body or b"{}"), dict):
                        raise ValueError
                except ValueError:
                    self._send(400, {"ok": False, "tool": tool, "error": {"code": "invalid_argument", "message": "The arguments are a JSON object."}}, origin)
                    return
                st, data, via = bridge.vbs.call(tool, body or b"{}")
                self._send(st, data, origin, {"X-Vbs-Via": via or "none", "Access-Control-Expose-Headers": "X-Vbs-Via"})
                return
            if self.path == "/files":
                origin = self._guard()
                if not origin:
                    return
                body = self._body(MAX_FILES)
                if body is None:
                    self._send(413, {"ok": False, "error": {"code": "invalid_argument", "message": "Files too large."}}, origin)
                    return
                try:
                    req = json.loads(body or b"{}")
                    out = bridge.write_files(req.get("project", ""), req.get("files", []))
                except (ValueError, AttributeError, OSError) as e:
                    self._send(400, {"ok": False, "error": {"code": "io_error", "message": str(e)}}, origin)
                    return
                self._send(200, {"ok": True, **out}, origin)
                return
            self._send(404, {"ok": False, "error": {"code": "not_found", "message": "Unknown path."}}, self._origin())

    return Handler


def make_server(bridge: Bridge, port: int = DEFAULT_PORT) -> ThreadingHTTPServer:
    return ThreadingHTTPServer(("127.0.0.1", port), make_handler(bridge))


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description="Karnex Bench Bridge: AI Studio page -> Karnex VBS on this PC")
    ap.add_argument("--port", type=int, default=int(os.environ.get("KARNEX_BRIDGE_PORT", DEFAULT_PORT)))
    ap.add_argument("--vbs-port", type=int, default=int(os.environ.get("KARNEX_VBS_PORT", VBS_PORT)))
    ap.add_argument("--vbs-exe", default="")
    ap.add_argument("--root", default="")
    ap.add_argument("--allow-origin", action="append", default=[])
    a = ap.parse_args(argv)
    if a.port in (5086, a.vbs_port):
        sys.exit(f"Port {a.port} is taken by K-Flash (5086) or vbs serve ({a.vbs_port}); choose another.")
    bridge = Bridge(root=Path(a.root) if a.root else None, origins=(*ORIGINS, *a.allow_origin))
    bridge.vbs.port = a.vbs_port
    if a.vbs_exe:
        bridge.vbs.cli = [a.vbs_exe]
    srv = make_server(bridge, a.port)
    print(f"Karnex Bench Bridge {VERSION} on http://127.0.0.1:{a.port}")
    print(f"  pages allowed: {', '.join(bridge.origins)}")
    print(f"  VBS: vbs serve on 127.0.0.1:{bridge.vbs.port}" + (f", else {bridge.vbs.cli[0]}" if bridge.vbs.cli else " (vbs.exe not found)"))
    print(f"  token for vbs serve: {'set' if bridge.vbs.token else 'not set (KARNEX_VBS_TOKEN or vbs.token)'}")
    print(f"  bench files go to {bridge.root}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
