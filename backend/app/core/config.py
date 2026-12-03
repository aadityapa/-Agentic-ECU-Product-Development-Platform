"""Application configuration.

Credentials (OpenAI, KStack) are read from the environment on the *backend only*
— no key ever reaches the frontend (engineering rule 3). For convenience the
key can be placed in `backend/.env` (git-ignored); it is loaded into the
environment here before Settings is constructed.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _backend_root() -> Path:
    # .../backend/app/core/config.py -> .../backend
    return Path(__file__).resolve().parents[2]


# Keys where backend/.env should WIN over an already-set environment variable.
# The desktop launcher may export ECU_DATA_DIR (e.g. a Temp folder) and tool
# paths; letting .env override them lets the engineer pin a permanent location.
_ENV_OVERRIDE_KEYS = {
    "ECU_DATA_DIR", "ECU_CORS_ORIGINS",
    "KSTACK_PATH", "KEIL_PATH", "IAR_PATH", "STM32CUBEIDE_PATH",
    "S32DS_PATH", "MPLAB_PATH", "TASKING_PATH", "GHS_PATH", "CCS_PATH",
    "E2STUDIO_PATH", "ECLIPSE_PATH", "ARM_GCC_PATH", "GCC_PATH",
    "CMAKE_PATH", "MAKE_PATH",
}


def _load_env_file() -> None:
    """Load KEY=VALUE lines from backend/.env (or ECU_ENV_FILE) into os.environ.

    Existing environment variables normally win, so an explicitly-exported
    OPENAI_API_KEY is never overridden. Exception: keys in _ENV_OVERRIDE_KEYS
    (data dir + tool paths) DO override, so the engineer can pin them in
    backend/.env even when the launcher pre-sets a value. Lightweight parser —
    no external dependency required.
    """
    env_path = Path(os.getenv("ECU_ENV_FILE", str(_backend_root() / ".env")))
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if not key:
            continue
        if key in _ENV_OVERRIDE_KEYS:
            os.environ[key] = val
        else:
            os.environ.setdefault(key, val)


def _default_data_dir() -> Path:
    """Where project JSON files live. Overridable via ECU_DATA_DIR."""
    env = os.getenv("ECU_DATA_DIR")
    if env:
        # A relative path (e.g. "..\\projects") is resolved against the backend
        # folder, so the install keeps working if it is moved or renamed.
        p = Path(env if os.name == "nt" else env.replace("\\", "/"))
        return p if p.is_absolute() else (_backend_root() / p).resolve()
    return Path(__file__).resolve().parents[2] / "data" / "projects"


@dataclass
class Settings:
    # --- persistence ---
    data_dir: Path = field(default_factory=_default_data_dir)

    # --- CORS (frontend dev server) ---
    cors_origins: list[str] = field(
        default_factory=lambda: os.getenv(
            "ECU_CORS_ORIGINS", "http://localhost:5173"
        ).split(",")
    )

    # --- OpenAI (backend only — never sent to the frontend) ---
    openai_api_key: str | None = field(
        default_factory=lambda: os.getenv("OPENAI_API_KEY")
    )
    openai_model: str = field(
        default_factory=lambda: os.getenv("OPENAI_MODEL", "gpt-6.2-astra")
    )
    # Used only if the key cannot use OPENAI_MODEL (no access, or retired).
    openai_fallback_model: str | None = field(
        default_factory=lambda: os.getenv("OPENAI_FALLBACK_MODEL") or None
    )
    # Reasoning effort: low | medium | high | xhigh. GPT-6 Astra rejects "none";
    # the backend sends "low" instead. Unset means "use the model default".
    openai_reasoning_effort: str | None = field(
        default_factory=lambda: os.getenv("OPENAI_REASONING_EFFORT") or None
    )
    openai_timeout: float = field(
        default_factory=lambda: float(os.getenv("OPENAI_TIMEOUT", "60"))
    )
    # The assistant chat thinks harder than the wizard steps and may take longer.
    # low | medium | high | xhigh | max
    openai_chat_reasoning_effort: str | None = field(
        default_factory=lambda: os.getenv("OPENAI_CHAT_REASONING_EFFORT", "high") or None
    )
    openai_chat_timeout: float = field(
        default_factory=lambda: float(os.getenv("OPENAI_CHAT_TIMEOUT", "600"))
    )
    kstack_token: str | None = field(
        default_factory=lambda: os.getenv("KSTACK_TOKEN")
    )

    def public_dict(self) -> dict:
        """Only non-secret settings — safe to expose to a client if ever needed."""
        return {
            "dataDir": str(self.data_dir),
            "corsOrigins": self.cors_origins,
        }


_load_env_file()  # populate os.environ from backend/.env before reading settings
settings = Settings()
settings.data_dir.mkdir(parents=True, exist_ok=True)
