"""Sign-in for KARNEX AI Studio: individual accounts, each engineer sees only
their own projects, the administrator sees all.

Accounts are kept in <data>/_auth/users.json with a salted PBKDF2 hash of the
password (never the password). A signed cookie carries the session. The first
person to open a fresh installation creates the administrator account.

ECU_AUTH=0 turns sign-in off (tests, single-user use on one PC).
"""
from __future__ import annotations

import base64
import contextvars
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path

from app.core.config import settings

ITERATIONS = 240_000
SESSION_DAYS = 7
COOKIE = "karnex_session"
MIN_PASSWORD = 8
_USER_RE = re.compile(r"[a-z0-9][a-z0-9._-]{1,39}")
_lock = threading.Lock()
_fails: dict[str, list[float]] = {}        # failed sign-ins per user name and address

#: the signed-in user of the current request: {"username", "name", "role"} or None
current_user: contextvars.ContextVar[dict | None] = contextvars.ContextVar("current_user", default=None)


class AuthError(ValueError):
    pass


def enabled() -> bool:
    return os.environ.get("ECU_AUTH", "1").strip().lower() not in ("0", "false", "off", "no")


def _dir() -> Path:
    d = Path(settings.data_dir) / "_auth"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _read(name: str, default):
    p = _dir() / name
    try:
        return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else default
    except ValueError:
        return default


def _write(name: str, data) -> None:
    p = _dir() / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
    os.replace(tmp, p)
    try:
        os.chmod(p, 0o600)
    except OSError:
        pass


def _secret() -> bytes:
    p = _dir() / "secret.key"
    if not p.is_file():
        with _lock:
            if not p.is_file():
                p.write_bytes(secrets.token_bytes(48))
                try:
                    os.chmod(p, 0o600)
                except OSError:
                    pass
    return p.read_bytes()


def _hash(password: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS).hex()


def _public(u: dict) -> dict:
    return {"username": u["username"], "name": u.get("name") or u["username"], "email": u.get("email", ""),
            "role": u.get("role", "engineer")}


# ------------------------------------------------------------------ accounts

def users() -> list[dict]:
    return [_public(u) for u in _read("users.json", [])]


def setup_needed() -> bool:
    return enabled() and not _read("users.json", [])


def _check_new(username: str, password: str) -> str:
    name = (username or "").strip().lower()
    if not _USER_RE.fullmatch(name):
        raise AuthError("User name: 2 to 40 letters, digits, dot, dash or underscore.")
    if len(password or "") < MIN_PASSWORD:
        raise AuthError(f"The password needs at least {MIN_PASSWORD} characters.")
    if len(password) > 200:
        raise AuthError("The password is too long.")
    return name


_EMAIL_RE = re.compile(r"[^@\s]{1,64}@[^@\s.]+(\.[^@\s.]+)+")


def add_user(username: str, password: str, name: str = "", role: str = "engineer", email: str = "") -> dict:
    uname = _check_new(username, password)
    mail = (email or "").strip().lower()
    if not _EMAIL_RE.fullmatch(mail) or len(mail) > 120:
        raise AuthError("Enter a valid email address.")
    if not (name or "").strip():
        raise AuthError("Enter the first name.")
    with _lock:
        all_users = _read("users.json", [])
        if any(u["username"] == uname for u in all_users):
            raise AuthError("That user name is taken.")
        if any(u.get("email") == mail for u in all_users):
            raise AuthError("An account with that email address already exists.")
        if len(all_users) >= 500:
            raise AuthError("Too many accounts.")
        salt = secrets.token_bytes(16)
        user = {"username": uname, "name": (name or "").strip()[:80], "email": mail, "role": "admin" if role == "admin" else "engineer",
                "salt": salt.hex(), "hash": _hash(password, salt), "created": int(time.time())}
        all_users.append(user)
        _write("users.json", all_users)
    return _public(user)


_signups: dict[str, list[float]] = {}       # new accounts per address


def signup_open() -> bool:
    """Engineers may register themselves unless ECU_SIGNUP=0 (then only the administrator adds accounts)."""
    return enabled() and os.environ.get("ECU_SIGNUP", "1").strip().lower() not in ("0", "false", "off", "no")


def sign_up(username: str, password: str, name: str, email: str, address: str = "") -> dict:
    """A new engineer account made by its owner. It sees only its own projects."""
    if not signup_open():
        raise AuthError("Sign-up is turned off. Ask the administrator for an account.")
    if setup_needed():
        raise AuthError("Create the administrator account first.")
    now = time.time()
    with _lock:
        recent = [t for t in _signups.get(address, []) if now - t < 3600]
        if len(recent) >= 5:
            raise AuthError("Too many new accounts from this address. Try again in an hour.")
        _signups[address] = [*recent, now]
    return add_user(username, password, name, "engineer", email)


def create_admin(username: str, password: str, name: str = "", email: str = "") -> dict:
    """The first account of a fresh installation."""
    if _read("users.json", []):
        raise AuthError("The administrator account already exists. Sign in instead.")
    return add_user(username, password, name, "admin", email)


def remove_user(username: str, by: str) -> None:
    uname = (username or "").strip().lower()
    if uname == by:
        raise AuthError("You cannot remove your own account.")
    with _lock:
        all_users = _read("users.json", [])
        if not any(u["username"] == uname for u in all_users):
            raise AuthError("There is no such account.")
        _write("users.json", [u for u in all_users if u["username"] != uname])


def set_password(username: str, old: str, new: str) -> None:
    _check_new(username, new)
    with _lock:
        all_users = _read("users.json", [])
        u = next((x for x in all_users if x["username"] == username), None)
        if not u or not hmac.compare_digest(u["hash"], _hash(old or "", bytes.fromhex(u["salt"]))):
            raise AuthError("The current password is not right.")
        salt = secrets.token_bytes(16)
        u["salt"], u["hash"] = salt.hex(), _hash(new, salt)
        _write("users.json", all_users)


def verify(username: str, password: str, address: str = "") -> dict:
    """The account for these credentials. Five wrong tries lock that name for a minute."""
    uname = (username or "").strip().lower()
    if "@" in uname:                           # signing in with the email address works too
        uname = next((x["username"] for x in _read("users.json", []) if x.get("email") == uname), uname)
    key = f"{uname}|{address}"
    now = time.time()
    recent = [t for t in _fails.get(key, []) if now - t < 60]
    if len(recent) >= 5:
        raise AuthError("Too many wrong tries. Wait a minute and try again.")
    u = next((x for x in _read("users.json", []) if x["username"] == uname), None)
    # hash even for an unknown name, so the answer takes the same time
    ok = hmac.compare_digest((u or {}).get("hash", ""), _hash(password or "", bytes.fromhex((u or {}).get("salt", "00" * 16))))
    if not u or not ok:
        _fails[key] = [*recent, now]
        raise AuthError("User name or password is not right.")
    _fails.pop(key, None)
    return _public(u)


# ------------------------------------------------------------------ sessions

def make_token(username: str) -> str:
    raw = json.dumps({"u": username, "e": int(time.time()) + SESSION_DAYS * 86400}).encode()
    body = base64.urlsafe_b64encode(raw).decode().rstrip("=")          # no "=": cookie-safe without quoting
    sig = hmac.new(_secret(), body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def user_of(token: str | None) -> dict | None:
    if not token or "." not in token:
        return None
    body, sig = token.rsplit(".", 1)
    if not hmac.compare_digest(sig, hmac.new(_secret(), body.encode(), hashlib.sha256).hexdigest()):
        return None
    try:
        data = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except (ValueError, TypeError):
        return None
    if data.get("e", 0) < time.time():
        return None
    u = next((x for x in _read("users.json", []) if x["username"] == data.get("u")), None)
    return _public(u) if u else None           # a removed account is signed out at once


# ------------------------------------------------------------------ whose project

def owners() -> dict[str, str]:
    return _read("owners.json", {})


def set_owner(project_id: str, username: str) -> None:
    with _lock:
        m = _read("owners.json", {})
        m[project_id] = username
        _write("owners.json", m)


def forget_project(project_id: str) -> None:
    with _lock:
        m = _read("owners.json", {})
        if m.pop(project_id, None) is not None:
            _write("owners.json", m)


def may_use(user: dict | None, project_id: str) -> bool:
    """Engineers use their own projects; the administrator uses all, also those made before sign-in existed."""
    if not enabled():
        return True
    if not user:
        return False
    if user.get("role") == "admin":
        return True
    return owners().get(project_id) == user["username"]


def is_project(segment: str) -> bool:
    return bool(re.fullmatch(r"[0-9a-fA-F-]{32,40}", segment or "")) and (Path(settings.data_dir) / segment / "project.json").is_file()
