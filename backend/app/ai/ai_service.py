"""AI provider interface + selection.

The rest of the app depends only on this interface, never on OpenAI directly.
Provider is chosen at runtime: real OpenAI when a key is configured and the SDK
is present, otherwise the deterministic mock (so the app runs and tests offline).

AI reasoning lives entirely behind this boundary; deterministic engineering
validation lives in app/validation and never imports this module (rule 5).
"""
from __future__ import annotations

from typing import Protocol

from app.models.analysis import AnalysisResult
from app.models.document import ExtractedUnit
from app.models.ecu_build import EcuExpansion, EcuRefinement, PlatformRecommendation


class AIProvider(Protocol):
    name: str

    def analyze(self, project_id: str, units: list[ExtractedUnit]) -> AnalysisResult:
        """Extract statements, classify, flag issues, identify the ECU."""
        ...

    def expand_ecu(
        self, project_id: str, ecu_type: str, segment: str | None,
        units: list[ExtractedUnit],
    ) -> EcuExpansion:
        """Stage 2 — expand a confirmed ECU into its generic internal build-out."""
        ...

    def refine_ecu(
        self, project_id: str, ecu_type: str, selected: list[dict],
    ) -> EcuRefinement:
        """Stage 3 — turn the selected internals into per-segment parameter fields."""
        ...

    def recommend_platform(
        self, project_id: str, ecu_type: str, context: dict,
    ) -> PlatformRecommendation:
        """Stage 4 — recommend controller + toolchain and draft L1 requirements."""
        ...


def get_provider() -> AIProvider:
    from app.core.config import settings

    if settings.openai_api_key:
        try:
            from app.ai.openai_provider import OpenAIProvider

            return OpenAIProvider()
        except Exception:
            pass
    from app.ai.mock_provider import MockProvider

    return MockProvider()
