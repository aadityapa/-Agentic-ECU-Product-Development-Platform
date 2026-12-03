"""Phase 21 — audit trail + Phase 20 AI interaction log and rate limiting.

Append-only audit records per project across every category the spec lists.
AI interactions are logged (provider, operation, sizes, injection attempts) and
rate-limited per project so a runaway loop can't hammer the model.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from app.core.config import settings
from app.models.audit import AiInteraction, AuditCategory, AuditEvent


class RateLimitExceeded(Exception):
    pass


class AuditService:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _dir(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d

    # ---- audit trail ----
    def log(self, project_id: str, event: AuditEvent) -> AuditEvent:
        path = self._dir(project_id) / "audit.json"
        events = self._read(path)
        events.append(event.model_dump())
        path.write_text(json.dumps(events, indent=2), encoding="utf-8")
        return event

    def list(self, project_id: str, category: str | None = None) -> list[AuditEvent]:
        events = [AuditEvent.model_validate(e) for e in self._read(self._dir(project_id) / "audit.json")]
        if category:
            events = [e for e in events if e.category.value == category]
        return events

    # ---- AI interaction log ----
    def log_ai(self, project_id: str, interaction: AiInteraction) -> AiInteraction:
        path = self._dir(project_id) / "ai_log.json"
        items = self._read(path)
        items.append(interaction.model_dump())
        path.write_text(json.dumps(items, indent=2), encoding="utf-8")
        return interaction

    def ai_log(self, project_id: str) -> list[AiInteraction]:
        return [AiInteraction.model_validate(x) for x in self._read(self._dir(project_id) / "ai_log.json")]

    # ---- rate limiting (per project, sliding window) ----
    def check_rate_limit(self, project_id: str, max_calls: int = 20, window_s: int = 60) -> None:
        path = self._dir(project_id) / "ai_calls.json"
        now = time.time()
        calls = [t for t in self._read(path) if isinstance(t, (int, float)) and now - t < window_s]
        if len(calls) >= max_calls:
            raise RateLimitExceeded(f"AI rate limit: {max_calls} calls / {window_s}s exceeded.")
        calls.append(now)
        path.write_text(json.dumps(calls), encoding="utf-8")

    @staticmethod
    def _read(path: Path) -> list:
        if not path.is_file():
            return []
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return []


# convenience wrappers
def audit(project_id: str, category: AuditCategory, action: str, detail: str = "",
          actor: str = "system", role: str = "administrator") -> None:
    AuditService().log(
        project_id,
        AuditEvent(actor=actor, role=role, category=category, action=action, detail=detail),
    )
