"""Studio-wide settings of the project AI agent, kept by the administrator.

One place for everything that is not per project:
- the Anthropic API key (environment `ANTHROPIC_API_KEY`, AWS Secrets Manager
  when `ANTHROPIC_SECRET_ID` is set, or a key the administrator typed in, kept
  in <data>/_admin/anthropic.key). The key never leaves the server: only its
  source and last four characters are shown.
- which Claude models the studio offers and which is the default,
- limits (output tokens, steps and spend per run), the tools the agent may use,
  instructions for every project,
- which engineer may use the agent and which models, with a monthly spend limit.

Usage is counted per engineer and month in <data>/_admin/ai_usage.json.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

from app.core.config import settings
from app.services import auth_service

# id, provider, label, what it is for, price per million input / output tokens (USD), OpenRouter's id
MODELS: list[dict] = [
    {"id": "claude-sonnet-5-5", "provider": "anthropic", "label": "Claude Sonnet 5.5", "use": "Everyday tasks, balanced cost",
     "inPerM": 2.0, "outPerM": 10.0, "routerId": "anthropic/claude-sonnet-5.5"},
    {"id": "claude-opus-5-5", "provider": "anthropic", "label": "Claude Opus 5.5", "use": "Hardest changes, higher cost",
     "inPerM": 4.0, "outPerM": 20.0, "routerId": "anthropic/claude-opus-5.5"},
    {"id": "claude-haiku-5-5", "provider": "anthropic", "label": "Claude Haiku 5.5", "use": "Quick lookups, lowest cost",
     "inPerM": 0.10, "outPerM": 0.50, "routerId": "anthropic/claude-haiku-5.5"},
    {"id": "gpt-6.2-astra", "provider": "openai", "label": "GPT-6.2 Astra", "use": "OpenAI's most capable, highest cost",
     "inPerM": 8.0, "outPerM": 40.0, "routerId": "openai/gpt-6.2-astra"},
    {"id": "gpt-6.2-sol", "provider": "openai", "label": "GPT-6.2 Sol", "use": "OpenAI everyday tasks, balanced cost",
     "inPerM": 2.0, "outPerM": 10.0, "routerId": "openai/gpt-6.2-sol"},
    {"id": "gpt-6.1-terra", "provider": "openai", "label": "GPT-6.1 Terra", "use": "OpenAI lighter tasks, lower cost",
     "inPerM": 1.0, "outPerM": 5.0, "routerId": "openai/gpt-6.1-terra"},
    {"id": "gpt-6-luna", "provider": "openai", "label": "GPT-6 Luna", "use": "OpenAI quick lookups, lowest cost",
     "inPerM": 0.10, "outPerM": 0.50, "routerId": "openai/gpt-6-luna"},
]
PROVIDERS = {"anthropic": "Anthropic (Claude)", "openai": "OpenAI (GPT)", "openrouter": "OpenRouter (all models, one key)"}
KEY_MODES = ("direct", "openrouter")      # direct: one key per provider; openrouter: one key for every model
MODEL_IDS = [m["id"] for m in MODELS]
TOOLS = {
    "read_project": "Read the project (requirements, HSIS, pin map, K-Stack files)",
    "edit_files": "Edit project files (Config XML, requirements, SWC code)",
    "parameter_check": "Run the studio's K-Stack parameter check",
    "knowledge": "Search the studio's knowledge base",
}
LOCKED_TOOLS = {"read_project"}            # the agent cannot work without reading
MEMORY_MODES = ("suggest", "manual")       # suggest: the agent proposes, the engineer approves; manual: by hand only

DEFAULTS: dict = {
    "keyMode": "direct",
    "models": {m: True for m in MODEL_IDS},
    "defaultModel": "claude-sonnet-5-5",
    "maxOutputTokens": 8000,
    "maxSteps": 25,
    "spendCapPerRunUsd": 1.0,
    "tools": {t: True for t in TOOLS},
    "snapshot": True,
    "checkAfterApply": True,
    "memoryMode": "suggest",
    "globalInstructions": "",
    "newUser": {"agent": True, "models": ["claude-sonnet-5-5", "claude-haiku-5-5"], "monthlyLimitUsd": 20.0},
    "users": {},
}

_lock = threading.Lock()


def _dir() -> Path:
    d = Path(settings.data_dir) / "_admin"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _read(name: str, default):
    p = _dir() / name
    try:
        return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else default
    except ValueError:
        return default


def _write(name: str, data, private: bool = False) -> None:
    p = _dir() / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(data if isinstance(data, str) else json.dumps(data, indent=1), encoding="utf-8")
    os.replace(tmp, p)
    if private:
        try:
            os.chmod(p, 0o600)
        except OSError:
            pass


# --- the signed-in engineer -------------------------------------------------------------------------

def me() -> dict:
    """The engineer of this request. Without sign-in (one PC, tests) the single user is the administrator."""
    u = auth_service.current_user.get()
    if not auth_service.enabled() or not u:
        return {"username": "local", "name": "Local user", "role": "admin"}
    return u


def is_admin(user: dict | None = None) -> bool:
    return (user or me()).get("role") == "admin"


# --- settings ------------------------------------------------------------------------------------------

def config() -> dict:
    c = _read("ai_agent.json", {})
    out = json.loads(json.dumps(DEFAULTS))
    for k, v in c.items():
        if k in ("models", "tools") and isinstance(v, dict):
            out[k].update({x: bool(y) for x, y in v.items() if x in out[k]})
        elif k == "newUser" and isinstance(v, dict):
            out[k].update(v)
        elif k in out:
            out[k] = v
    for t in LOCKED_TOOLS:
        out["tools"][t] = True
    if not out["models"].get(out["defaultModel"]):
        out["defaultModel"] = next((m for m in MODEL_IDS if out["models"][m]), MODEL_IDS[0])
    return out


def _num(v, lo: float, hi: float, name: str) -> float:
    try:
        x = float(v)
    except (TypeError, ValueError) as e:
        raise ValueError(f"{name} must be a number.") from e
    if not lo <= x <= hi:
        raise ValueError(f"{name} must be between {lo:g} and {hi:g}.")
    return x


def save_config(body: dict) -> dict:
    """Keep what the administrator set. Unknown keys are ignored, values are checked."""
    c = config()
    if "keyMode" in body:
        if body["keyMode"] not in KEY_MODES:
            raise ValueError("Unknown key mode.")
        c["keyMode"] = body["keyMode"]
    if "models" in body:
        c["models"] = {m: bool(body["models"].get(m, c["models"][m])) for m in MODEL_IDS}
        if not any(c["models"].values()):
            raise ValueError("Turn on at least one model.")
    if "defaultModel" in body:
        if body["defaultModel"] not in MODEL_IDS or not c["models"].get(body["defaultModel"]):
            raise ValueError("The default model must be one of the models that are on.")
        c["defaultModel"] = body["defaultModel"]
    if "maxOutputTokens" in body:
        c["maxOutputTokens"] = int(_num(body["maxOutputTokens"], 1000, 64000, "Max output tokens"))
    if "maxSteps" in body:
        c["maxSteps"] = int(_num(body["maxSteps"], 1, 100, "Max steps per run"))
    if "spendCapPerRunUsd" in body:
        c["spendCapPerRunUsd"] = round(_num(body["spendCapPerRunUsd"], 0.01, 100, "Spend cap per run"), 2)
    if "tools" in body:
        c["tools"] = {t: (True if t in LOCKED_TOOLS else bool(body["tools"].get(t, c["tools"][t]))) for t in TOOLS}
    for k in ("snapshot", "checkAfterApply"):
        if k in body:
            c[k] = bool(body[k])
    if "memoryMode" in body:
        if body["memoryMode"] not in MEMORY_MODES:
            raise ValueError("Unknown memory mode.")
        c["memoryMode"] = body["memoryMode"]
    if "globalInstructions" in body:
        c["globalInstructions"] = str(body["globalInstructions"] or "")[:8000]
    if "newUser" in body:
        c["newUser"] = _access(body["newUser"], c["models"])
    if "users" in body:
        c["users"] = {str(u)[:40]: _access(a, c["models"]) for u, a in (body["users"] or {}).items()}
    if not c["models"].get(c["defaultModel"]):
        c["defaultModel"] = next(m for m in MODEL_IDS if c["models"][m])
    with _lock:
        _write("ai_agent.json", c)
    return config()


def _access(a: dict, models: dict) -> dict:
    lim = a.get("monthlyLimitUsd")
    return {
        "agent": bool(a.get("agent", True)),
        "models": [m for m in MODEL_IDS if m in (a.get("models") or [])],
        "monthlyLimitUsd": None if lim in (None, "") else round(_num(lim, 0, 100000, "Monthly limit"), 2),
    }


# --- the keys ------------------------------------------------------------------------------------------
# Anthropic: ANTHROPIC_API_KEY, AWS Secrets Manager (ANTHROPIC_SECRET_ID), or typed in (anthropic.key).
# OpenAI: OPENAI_API_KEY (the key the rest of the studio already uses), or typed in (openai.key).
# OpenRouter: OPENROUTER_API_KEY, or typed in (openrouter.key).

ENV = {"anthropic": "ANTHROPIC_API_KEY", "openai": "OPENAI_API_KEY", "openrouter": "OPENROUTER_API_KEY"}
PREFIX = {"anthropic": "sk-ant-", "openai": "sk-", "openrouter": "sk-or-"}


def _aws_key() -> str:
    sid = os.environ.get("ANTHROPIC_SECRET_ID", "").strip()
    if not sid:
        return ""
    try:
        import boto3  # optional: only on a server that keeps the key in AWS Secrets Manager

        val = boto3.client("secretsmanager").get_secret_value(SecretId=sid).get("SecretString", "")
    except Exception:  # noqa: BLE001
        return ""
    try:                                   # a JSON secret {"ANTHROPIC_API_KEY": "..."} or the bare key
        return str(json.loads(val).get("ANTHROPIC_API_KEY", "")).strip()
    except (ValueError, AttributeError):
        return val.strip()


_aws_cache: dict = {"at": 0.0, "key": ""}


def _check_provider(provider: str) -> None:
    if provider not in PROVIDERS:
        raise ValueError("Unknown provider.")


def api_key(provider: str = "anthropic") -> tuple[str, str]:
    """(key, source) of one provider. The environment first, then (Anthropic) AWS Secrets Manager,
    then the key the administrator typed in."""
    _check_provider(provider)
    k = os.environ.get(ENV[provider], "").strip()
    if not k and provider == "openai":
        k = (settings.openai_api_key or "").strip()
    if k:
        return k, "env"
    if provider == "anthropic" and os.environ.get("ANTHROPIC_SECRET_ID", "").strip():
        if time.time() - _aws_cache["at"] > 300:
            _aws_cache.update(at=time.time(), key=_aws_key())
        if _aws_cache["key"]:
            return _aws_cache["key"], "aws"
    p = _dir() / f"{provider}.key"
    try:
        k = p.read_text(encoding="utf-8").strip() if p.is_file() else ""
    except OSError:
        k = ""
    return (k, "stored") if k else ("", "")


def source_text(provider: str, src: str) -> str:
    return {"env": f"Server environment ({ENV[provider]})", "aws": "AWS Secrets Manager (ANTHROPIC_SECRET_ID)",
            "stored": "Entered here, kept on the server", "": "Not set"}[src]


def key_status(provider: str = "anthropic") -> dict:
    k, src = api_key(provider)
    return {"provider": provider, "label": PROVIDERS[provider], "configured": bool(k), "source": src,
            "sourceText": source_text(provider, src), "last4": k[-4:] if k else "",
            "secretId": os.environ.get("ANTHROPIC_SECRET_ID", "").strip() if provider == "anthropic" else ""}


def keys_status() -> dict:
    return {p: key_status(p) for p in PROVIDERS}


def set_key(key: str, provider: str = "anthropic") -> dict:
    _check_provider(provider)
    key = (key or "").strip()
    if key and (not key.startswith(PREFIX[provider]) or len(key) < 20 or any(c.isspace() for c in key)):
        raise ValueError(f"That does not look like a {PROVIDERS[provider]} key (it starts with {PREFIX[provider]}).")
    if provider == "openai" and key.startswith(("sk-ant-", "sk-or-")):
        raise ValueError("That is not an OpenAI key.")
    if key:
        _write(f"{provider}.key", key, private=True)
    else:
        (_dir() / f"{provider}.key").unlink(missing_ok=True)
    if provider == "anthropic":
        _aws_cache.update(at=0.0, key="")
    return key_status(provider)


def model_info(model_id: str) -> dict:
    return next((m for m in MODELS if m["id"] == model_id), MODELS[0])


def route(model_id: str, cfg: dict | None = None) -> dict:
    """How a model is reached: {"via": "anthropic" | "openai" | "openrouter", "model": the id to send, "key": ...}."""
    c = cfg or config()
    m = model_info(model_id)
    via = "openrouter" if c["keyMode"] == "openrouter" else m["provider"]
    key, _ = api_key(via)
    return {"via": via, "model": m["routerId"] if via == "openrouter" else m["id"], "key": key, "provider": m["provider"]}


def ready(model_id: str, cfg: dict | None = None) -> bool:
    """The key this model needs is set."""
    return bool(route(model_id, cfg)["key"])


# --- access and usage ----------------------------------------------------------------------------------

def _month() -> str:
    return time.strftime("%Y-%m", time.gmtime())


def used(username: str, month: str | None = None) -> float:
    return float(_read("ai_usage.json", {}).get(month or _month(), {}).get(username, 0.0))


def add_usage(username: str, usd: float) -> None:
    if usd <= 0:
        return
    with _lock:
        u = _read("ai_usage.json", {})
        m = u.setdefault(_month(), {})
        m[username] = round(m.get(username, 0.0) + usd, 6)
        _write("ai_usage.json", u)


def access_of(username: str, role: str = "engineer", cfg: dict | None = None) -> dict:
    """What one engineer may use: the agent at all, which models (only those that are on), the monthly limit."""
    c = cfg or config()
    on = [m for m in MODEL_IDS if c["models"][m]]
    if role == "admin":
        a = {"agent": True, "models": on, "monthlyLimitUsd": None}
    else:
        a = c["users"].get(username) or c["newUser"]
        a = {"agent": bool(a.get("agent", True)), "models": [m for m in a.get("models", []) if m in on],
             "monthlyLimitUsd": a.get("monthlyLimitUsd")}
    return {**a, "usedUsd": round(used(username), 4)}


def my_access() -> dict:
    u = me()
    c = config()
    a = access_of(u["username"], u.get("role", "engineer"), c)
    default = c["defaultModel"] if c["defaultModel"] in a["models"] else (a["models"][0] if a["models"] else "")
    return {**a, "username": u["username"], "role": u.get("role", "engineer"), "defaultModel": default,
            "keyConfigured": any(ready(m, c) for m in a["models"]) if a["models"] else ready(c["defaultModel"], c),
            "keyMode": c["keyMode"],
            "models": [{**m, "ready": ready(m["id"], c)} for m in MODELS if m["id"] in a["models"]],
            "notAllowed": [m for m in MODELS if c["models"][m["id"]] and m["id"] not in a["models"]]}


def users_table() -> list[dict]:
    """Every account with its access and this month's use (administrator's page)."""
    c = config()
    rows = []
    accounts = auth_service.users() if auth_service.enabled() else [{"username": "local", "name": "Local user", "role": "admin"}]
    for u in accounts:
        a = access_of(u["username"], u.get("role", "engineer"), c)
        rows.append({"username": u["username"], "name": u.get("name", ""), "role": u.get("role", "engineer"),
                     "custom": u["username"] in c["users"], **a})
    return rows


def cost(model: str, tokens_in: int, tokens_out: int, cache_read: int = 0, cache_write: int = 0) -> float:
    m = model_info(model)
    return (tokens_in * m["inPerM"] + cache_read * m["inPerM"] * 0.1 + cache_write * m["inPerM"] * 1.25
            + tokens_out * m["outPerM"]) / 1_000_000
