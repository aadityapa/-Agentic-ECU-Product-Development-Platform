"""AI provider status — lets the UI show whether OpenAI is active.

Does not expose the key; only whether one is configured and whether the SDK is
installed, plus which provider would run.
"""
from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.core.config import settings

router = APIRouter(prefix="/api/ai", tags=["ai"])


class AiStatus(BaseModel):
    provider: str          # "openai" or "mock"
    keyConfigured: bool
    sdkInstalled: bool


class AiVerify(BaseModel):
    ok: bool
    reason: str


@router.get("/status", response_model=AiStatus)
def ai_status() -> AiStatus:
    key = bool(settings.openai_api_key)
    try:
        import openai  # noqa: F401
        sdk = True
    except Exception:
        sdk = False
    return AiStatus(
        provider="openai" if (key and sdk) else "mock",
        keyConfigured=key,
        sdkInstalled=sdk,
    )


@router.post("/verify", response_model=AiVerify)
def verify_key() -> AiVerify:
    """Live check: is the configured OpenAI key actually usable? Makes one cheap
    authenticated call (models.list). Never returns the key itself."""
    if not settings.openai_api_key:
        return AiVerify(ok=False, reason="No OPENAI_API_KEY set. Add it to backend/.env.")
    try:
        from openai import OpenAI
    except ImportError:
        return AiVerify(ok=False, reason="openai SDK not installed. Run: pip install -e '.[ai]'")
    try:
        client = OpenAI(api_key=settings.openai_api_key)
        client.models.list()
        return AiVerify(ok=True, reason="OpenAI key verified — analysis will use OpenAI.")
    except Exception as e:  # auth error, quota, network, etc.
        return AiVerify(ok=False, reason=f"OpenAI check failed: {e}")
