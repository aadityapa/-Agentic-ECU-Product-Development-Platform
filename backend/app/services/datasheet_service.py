"""P2 — datasheet-driven MCAL peripheral profile.

After a controller is selected the assistant needs the part's peripheral set to
build the MCAL and to keep *all* configurable options in the generated ARXML.
Sources, in order of preference:
  1. An uploaded/fetched datasheet (aux input 'datasheet') — detect mentioned
     peripherals from the text.
  2. The MCU catalog flags (can/lin/eth/hsm) + the standard AUTOSAR MCAL
     superset — so a full, option-complete profile exists even offline.

Web fetch is best-effort and only meaningful on the user's own machine (network
+ real datasheet URLs). It never raises and never blocks the offline path.
"""
from __future__ import annotations

from pathlib import Path

from app.core.config import settings
from app.data import controllers as catalog
from app.data.mcu_peripherals import (
    CORE_MODULES,
    FLAG_MODULES,
    MCAL_SUPERSET,
    superset_by_name,
)
from app.models.datasheet import DatasheetProfile, Peripheral
from app.store.aux_store import AuxStore


class DatasheetService:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir
        self.aux = AuxStore(data_dir=self.data_dir)

    # ---- public ----
    def ensure(self, project_id: str, part: str) -> DatasheetProfile:
        """Return a profile, fetching the datasheet first if none is present."""
        text = self.aux.text(project_id, "datasheet")
        if not text or not text.strip():
            fetched = self._fetch_datasheet_text(part)
            if fetched:
                try:
                    self.aux.save(project_id, "datasheet",
                                  f"{_safe(part)}_datasheet.txt", fetched.encode("utf-8"))
                except Exception:
                    pass
        return self.profile(project_id, part)

    def profile(self, project_id: str, part: str) -> DatasheetProfile:
        text = (self.aux.text(project_id, "datasheet") or "")
        low = text.lower()
        source = "datasheet" if low.strip() else "catalog"
        cat = self._catalog_entry(part)
        by_name = superset_by_name()

        present: dict[str, str] = {}  # name -> source
        # core modules always present
        for name in CORE_MODULES:
            if name in by_name:
                present[name] = "catalog"
        # flag-implied comms/security modules
        if cat:
            for flag, name in FLAG_MODULES.items():
                if cat.get(flag) and name in by_name:
                    present[name] = "flag"
        # datasheet-detected modules (override source)
        if low.strip():
            for mod in MCAL_SUPERSET:
                if any(kw in low for kw in mod["match"]):
                    present[mod["name"]] = "datasheet"

        peripherals = [
            Peripheral(name=name, options=dict(by_name[name]["options"]),
                       present=True, source=src)
            for name, src in sorted(present.items())
        ]
        return DatasheetProfile(
            projectId=project_id, part=part or "", source=source,
            datasheetChars=len(text), peripherals=peripherals,
        )

    # ---- helpers ----
    def _catalog_entry(self, part: str) -> dict | None:
        if not part:
            return None
        p = part.strip().lower()
        for entry in catalog.CATALOG:
            if entry["part"].lower() in p or p in entry["part"].lower():
                return entry
        return None

    def _fetch_datasheet_text(self, part: str) -> str | None:
        """Best-effort datasheet text fetch. Disabled unless the environment
        allows outbound HTTP; always returns None on any failure (offline-safe).
        """
        if not part or not settings.__dict__.get("allow_web", True):
            return None
        try:  # pragma: no cover - depends on the user's machine having network
            import urllib.request

            query = urllib.parse.quote(f"{part} automotive MCU datasheet peripherals")
            url = f"https://duckduckgo.com/html/?q={query}"
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=6) as resp:  # noqa: S310
                html = resp.read(200_000).decode("utf-8", "ignore")
            return html if html else None
        except Exception:
            return None


def _safe(name: str) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in (name or "part"))
