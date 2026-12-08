"""Studio-wide settings of the project AI agent, kept by the administrator.

One place for everything that is not per project:
- one API key per AI provider (OpenAI, Anthropic Claude, Google Gemini, xAI Grok,
  DeepSeek, Mistral): from the server's environment (OPENAI_API_KEY,
  ANTHROPIC_API_KEY, GEMINI_API_KEY, ...) or typed in by the administrator and
  kept in <data>/_admin/<provider>.key. A key never leaves the server: only its
  source and last four characters are shown.
- which models the studio offers and which is the default. A provider's models
  are offered only once its key is set; the administrator can add a model of a
  provider that is not in the list (its id and price).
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

# The AI providers. All but Anthropic speak the OpenAI Chat Completions API at their base URL.
PROVIDERS: dict[str, dict] = {
    "openai": {"label": "OpenAI (GPT)", "env": ["OPENAI_API_KEY"], "placeholder": "sk-...",
               "keyUrl": "https://platform.openai.com/api-keys", "baseUrl": None},
    "anthropic": {"label": "Anthropic (Claude)", "env": ["ANTHROPIC_API_KEY"], "placeholder": "sk-ant-...",
                  "keyUrl": "https://console.anthropic.com/settings/keys", "baseUrl": None},
    "google": {"label": "Google (Gemini)", "env": ["GEMINI_API_KEY", "GOOGLE_API_KEY"], "placeholder": "AIza...",
               "keyUrl": "https://aistudio.google.com/apikey",
               "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai/"},
    "xai": {"label": "xAI (Grok)", "env": ["XAI_API_KEY"], "placeholder": "xai-...",
            "keyUrl": "https://console.x.ai", "baseUrl": "https://api.x.ai/v1"},
    "deepseek": {"label": "DeepSeek", "env": ["DEEPSEEK_API_KEY"], "placeholder": "sk-...",
                 "keyUrl": "https://platform.deepseek.com/api_keys", "baseUrl": "https://api.deepseek.com"},
    "mistral": {"label": "Mistral", "env": ["MISTRAL_API_KEY"], "placeholder": "",
                "keyUrl": "https://console.mistral.ai/api-keys", "baseUrl": "https://api.mistral.ai/v1"},
}

# id, provider, label, what it is for, price per million input / output tokens (USD)
MODELS: list[dict] = [
    {"id": "gpt-6.2-astra", "provider": "openai", "label": "GPT-6.2 Astra", "use": "Most capable, highest cost",
     "inPerM": 8.0, "outPerM": 40.0},
    {"id": "gpt-6.2-sol", "provider": "openai", "label": "GPT-6.2 Sol", "use": "Everyday tasks, balanced cost",
     "inPerM": 2.0, "outPerM": 10.0},
    {"id": "gpt-6.1-terra", "provider": "openai", "label": "GPT-6.1 Terra", "use": "Lighter tasks, lower cost",
     "inPerM": 1.0, "outPerM": 5.0},
    {"id": "gpt-6-luna", "provider": "openai", "label": "GPT-6 Luna", "use": "Quick lookups, lowest cost",
     "inPerM": 0.10, "outPerM": 0.50},
    {"id": "claude-opus-5-5", "provider": "anthropic", "label": "Claude Opus 5.5", "use": "Hardest changes, higher cost",
     "inPerM": 4.0, "outPerM": 20.0},
    {"id": "claude-sonnet-5-5", "provider": "anthropic", "label": "Claude Sonnet 5.5", "use": "Everyday tasks, balanced cost",
     "inPerM": 2.0, "outPerM": 10.0},
    {"id": "claude-haiku-5-5", "provider": "anthropic", "label": "Claude Haiku 5.5", "use": "Quick lookups, lowest cost",
     "inPerM": 0.10, "outPerM": 0.50},
    {"id": "gemini-3.1-pro-preview", "provider": "google", "label": "Gemini 3.1 Pro (preview)", "use": "Most capable Gemini, higher cost",
     "inPerM": 2.0, "outPerM": 12.0},
    {"id": "gemini-3.5-flash", "provider": "google", "label": "Gemini 3.5 Flash", "use": "Everyday tasks, balanced cost",
     "inPerM": 1.5, "outPerM": 9.0},
    {"id": "gemini-3.1-flash-lite", "provider": "google", "label": "Gemini 3.1 Flash-Lite", "use": "Quick lookups, low cost",
     "inPerM": 0.25, "outPerM": 1.5},
    {"id": "grok-4.7", "provider": "xai", "label": "Grok 4.7", "use": "xAI's current model, balanced cost",
     "inPerM": 2.0, "outPerM": 6.0},
    {"id": "deepseek-v4-pro", "provider": "deepseek", "label": "DeepSeek V4 Pro", "use": "Capable, low cost",
     "inPerM": 1.32, "outPerM": 3.96},
    {"id": "deepseek-flash", "provider": "deepseek", "label": "DeepSeek V4.1 Flash", "use": "Quick lookups, lowest cost",
     "inPerM": 0.30, "outPerM": 1.20},
    {"id": "mistral-large-latest", "provider": "mistral", "label": "Mistral Large", "use": "Mistral's most capable, low cost",
     "inPerM": 0.70, "outPerM": 2.10},
    {"id": "mistral-small-latest", "provider": "mistral", "label": "Mistral Small", "use": "Quick lookups, lowest cost",
     "inPerM": 0.15, "outPerM": 0.60},
]
MODEL_IDS = [m["id"] for m in MODELS]
_MODEL_ID = __import__("re").compile(r"[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}")
TOOLS = {
    "read_project": "Read the project (requirements, HSIS, pin map, K-Stack files)",
    "edit_files": "Edit project files (Config XML, requirements, SWC code)",
    "parameter_check": "Run the studio's K-Stack parameter check",
    "knowledge": "Search the studio's knowledge base",
}
LOCKED_TOOLS = {"read_project"}            # the agent cannot work without reading
MEMORY_MODES = ("suggest", "manual")       # suggest: the agent proposes, the engineer approves; manual: by hand only

DEFAULTS: dict = {
    "models": {m: True for m in MODEL_IDS},
    "customModels": [],
    "defaultModel": "gpt-6.2-sol",
    "maxOutputTokens": 8000,
    "maxSteps": 25,
    "spendCapPerRunUsd": 1.0,
    "tools": {t: True for t in TOOLS},
    "snapshot": True,
    "checkAfterApply": True,
    "memoryMode": "suggest",
    "globalInstructions": "",
    "newUser": {"agent": True, "models": ["gpt-6.2-sol", "gpt-6-luna"], "monthlyLimitUsd": 20.0},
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


# --- models and keys -------------------------------------------------------------------------------

def all_models(cfg: dict | None = None) -> list[dict]:
    """The listed models, then the ones the administrator added."""
    c = cfg if cfg is not None else _read("ai_agent.json", {})
    extra = [m for m in (c.get("customModels") or []) if isinstance(m, dict) and m.get("id") not in MODEL_IDS]
    return MODELS + extra


def all_ids(cfg: dict | None = None) -> list[str]:
    return [m["id"] for m in all_models(cfg)]


def available(cfg: dict | None = None) -> list[dict]:
    """The models of the providers whose key is set: only these are shown and offered."""
    ok = {p for p in PROVIDERS if ready(p)}
    return [{**m, "providerLabel": PROVIDERS[m["provider"]]["label"]} for m in all_models(cfg) if m["provider"] in ok]


def usable(cfg: dict) -> list[str]:
    """Models that are on and whose provider has a key."""
    return [m["id"] for m in available(cfg) if cfg["models"].get(m["id"])]


def model_info(model_id: str, cfg: dict | None = None) -> dict:
    return next((m for m in all_models(cfg) if m["id"] == model_id), MODELS[0])


def api_key(provider: str = "openai") -> tuple[str, str]:
    """(key, source): the server's environment first, then the key the administrator typed in."""
    if provider not in PROVIDERS:
        return "", ""
    k = next((os.environ.get(e, "").strip() for e in PROVIDERS[provider]["env"] if os.environ.get(e, "").strip()), "")
    if not k and provider == "openai":
        k = (settings.openai_api_key or "").strip()
    if k:
        return k, "env"
    p = _dir() / f"{provider}.key"
    try:
        k = p.read_text(encoding="utf-8").strip() if p.is_file() else ""
    except OSError:
        k = ""
    return (k, "stored") if k else ("", "")


def ready(provider: str | None = None) -> bool:
    """The provider's key is set; without a provider: any key is set."""
    if provider is None:
        return any(api_key(p)[0] for p in PROVIDERS)
    return bool(api_key(provider)[0])


def key_status(provider: str = "openai") -> dict:
    k, src = api_key(provider)
    env = PROVIDERS[provider]["env"][0]
    return {"provider": provider, "configured": bool(k), "source": src, "last4": k[-4:] if k else "",
            "sourceText": {"env": f"Server environment ({env})", "stored": "Entered here, kept on the server", "": "Not set"}[src]}


def providers() -> list[dict]:
    """Each provider with its key status and how many models it has (administrator's page)."""
    every = all_models()
    return [{"id": p, "label": v["label"], "env": v["env"][0], "placeholder": v["placeholder"], "keyUrl": v["keyUrl"],
             "models": sum(1 for m in every if m["provider"] == p), "key": key_status(p)} for p, v in PROVIDERS.items()]


def _check_key(provider: str, key: str) -> None:
    label = PROVIDERS[provider]["label"]
    if len(key) < 20 or any(c.isspace() for c in key):
        raise ValueError(f"That does not look like a {label} API key.")
    if provider == "openai" and (not key.startswith("sk-") or key.startswith(("sk-ant-", "sk-or-"))):
        raise ValueError("That does not look like an OpenAI API key (it starts with sk-).")
    if provider == "anthropic" and not key.startswith("sk-ant-"):
        raise ValueError("That does not look like an Anthropic API key (it starts with sk-ant-).")
    if provider != "anthropic" and key.startswith("sk-ant-"):
        raise ValueError(f"That is an Anthropic (Claude) key. Enter it under Anthropic (Claude), not {label}.")


def set_key(key: str, provider: str = "openai") -> dict:
    """Keep the key the administrator typed in; an empty key removes it."""
    if provider not in PROVIDERS:
        raise ValueError("Unknown AI provider.")
    key = (key or "").strip()
    if key:
        _check_key(provider, key)
        _write(f"{provider}.key", key, private=True)
    else:
        (_dir() / f"{provider}.key").unlink(missing_ok=True)
    return key_status(provider)


# --- settings ------------------------------------------------------------------------------------------

def _custom(m: dict) -> dict:
    mid = str(m.get("id") or "").strip()
    if not _MODEL_ID.fullmatch(mid):
        raise ValueError("A model id has letters, digits and . _ - : / @ only.")
    if mid in MODEL_IDS:
        raise ValueError(f"{mid} is already in the list.")
    if m.get("provider") not in PROVIDERS:
        raise ValueError("Pick the provider of the model.")
    return {"id": mid, "provider": m["provider"], "label": str(m.get("label") or mid).strip()[:60] or mid,
            "use": str(m.get("use") or "Added by the administrator").strip()[:80], "custom": True,
            "inPerM": round(_num(m.get("inPerM"), 0, 1000, "Input price"), 4),
            "outPerM": round(_num(m.get("outPerM"), 0, 1000, "Output price"), 4)}


def config() -> dict:
    c = _read("ai_agent.json", {})
    out = json.loads(json.dumps(DEFAULTS))
    out["customModels"] = [m for m in (c.get("customModels") or []) if isinstance(m, dict) and m.get("id") not in MODEL_IDS]
    ids = all_ids(out)
    out["models"] = {m: True for m in ids}
    for k, v in c.items():
        if k == "models" and isinstance(v, dict):
            out[k].update({x: bool(y) for x, y in v.items() if x in out[k]})
        elif k == "tools" and isinstance(v, dict):
            out[k].update({x: bool(y) for x, y in v.items() if x in out[k]})
        elif k == "newUser" and isinstance(v, dict):
            out[k].update(v)
            out[k]["models"] = [m for m in out[k].get("models") or [] if m in ids] or DEFAULTS["newUser"]["models"]
        elif k in out and k != "customModels":
            out[k] = v
    for t in LOCKED_TOOLS:
        out["tools"][t] = True
    on = usable(out)
    if out["defaultModel"] not in on:
        out["defaultModel"] = on[0] if on else (DEFAULTS["defaultModel"] if out["models"].get(DEFAULTS["defaultModel"])
                                               else next((m for m in ids if out["models"][m]), ids[0]))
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
    if "customModels" in body:
        seen: set[str] = set()
        custom = []
        for m in body["customModels"] or []:
            m = _custom(m)
            if m["id"] in seen:
                raise ValueError(f"{m['id']} is added twice.")
            seen.add(m["id"])
            custom.append(m)
        c["customModels"] = custom
        c["models"] = {m: c["models"].get(m, True) for m in all_ids(c)}
    ids = all_ids(c)
    if "models" in body:
        c["models"] = {m: bool(body["models"].get(m, c["models"].get(m, True))) for m in ids}
        if available(c) and not usable(c):
            raise ValueError("Turn on at least one model.")
    if "defaultModel" in body:
        if body["defaultModel"] not in usable(c):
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
        c["newUser"] = _access(body["newUser"], ids)
    if "users" in body:
        c["users"] = {str(u)[:40]: _access(a, ids) for u, a in (body["users"] or {}).items()}
    on = usable(c)
    if on and c["defaultModel"] not in on:
        c["defaultModel"] = on[0]
    with _lock:
        _write("ai_agent.json", c)
    return config()


def _access(a: dict, ids: list[str]) -> dict:
    lim = a.get("monthlyLimitUsd")
    return {
        "agent": bool(a.get("agent", True)),
        "models": [m for m in ids if m in (a.get("models") or [])],
        "monthlyLimitUsd": None if lim in (None, "") else round(_num(lim, 0, 100000, "Monthly limit"), 2),
    }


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
    on = usable(c)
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
    avail = available(c)
    return {**a, "username": u["username"], "role": u.get("role", "engineer"), "defaultModel": default,
            "keyConfigured": ready(),
            "models": [m for m in avail if m["id"] in a["models"]],
            "notAllowed": [m for m in avail if c["models"][m["id"]] and m["id"] not in a["models"]]}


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
    m = model_info(model, config())
    return (tokens_in * m["inPerM"] + cache_read * m["inPerM"] * 0.1 + cache_write * m["inPerM"] * 1.25
            + tokens_out * m["outPerM"]) / 1_000_000
