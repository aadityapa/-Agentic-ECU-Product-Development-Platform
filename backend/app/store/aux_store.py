"""Persistence for auxiliary inputs (DBC / DID / DTC / datasheet). The raw file
and an extracted-text copy are kept per project; a small manifest lists them."""
from __future__ import annotations

import io
import json
from pathlib import Path

from app.core.config import settings
from app.models.aux_input import AUX_KINDS, AuxInput

_MAX_TEXT = 60000  # cap stored extracted text


def _extract_text(kind: str, filename: str, data: bytes) -> str:
    name = (filename or "").lower()
    is_pdf = name.endswith(".pdf") or data[:5] == b"%PDF-"
    if is_pdf:
        try:
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(data))
            out = []
            for i, page in enumerate(reader.pages):
                if i >= 60:
                    break
                out.append(page.extract_text() or "")
            return "\n".join(out)[:_MAX_TEXT]
        except Exception:
            return ""
    # DBC / DID / DTC are text
    try:
        return data.decode("utf-8", "replace")[:_MAX_TEXT]
    except Exception:
        return ""


class AuxStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _dir(self, project_id: str) -> Path:
        d = self.data_dir / project_id / "inputs"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _manifest_path(self, project_id: str) -> Path:
        return self._dir(project_id) / "manifest.json"

    def save(self, project_id: str, kind: str, filename: str, data: bytes) -> AuxInput:
        if kind not in AUX_KINDS:
            raise ValueError(f"Unknown aux kind: {kind}")
        d = self._dir(project_id)
        safe = "".join(c for c in (filename or kind) if c.isalnum() or c in "._-") or kind
        (d / f"{kind}__{safe}").write_bytes(data)
        text = _extract_text(kind, filename, data)
        (d / f"{kind}.text").write_text(text, encoding="utf-8")
        info = AuxInput(kind=kind, filename=filename or kind, bytes=len(data), textChars=len(text))
        manifest = {i.kind: i for i in self.list(project_id)}
        manifest[kind] = info
        self._manifest_path(project_id).write_text(
            json.dumps([m.model_dump() for m in manifest.values()], indent=2), encoding="utf-8")
        return info

    def list(self, project_id: str) -> list[AuxInput]:
        p = self._manifest_path(project_id)
        if not p.is_file():
            return []
        try:
            return [AuxInput.model_validate(x) for x in json.loads(p.read_text(encoding="utf-8"))]
        except Exception:
            return []

    def raw_path(self, project_id: str, kind: str) -> Path | None:
        """Path of the stored raw upload of `kind` for THIS project only."""
        d = self._dir(project_id)
        entry = next((i for i in self.list(project_id) if i.kind == kind), None)
        if entry:
            safe = "".join(c for c in (entry.filename or kind) if c.isalnum() or c in "._-") or kind
            p = d / f"{kind}__{safe}"
            if p.is_file():
                return p
        # fallback: newest stored raw file of this kind
        candidates = sorted(d.glob(f"{kind}__*"), key=lambda x: x.stat().st_mtime, reverse=True)
        return candidates[0] if candidates else None

    def text(self, project_id: str, kind: str) -> str:
        p = self._dir(project_id) / f"{kind}.text"
        return p.read_text(encoding="utf-8") if p.is_file() else ""


store = AuxStore()
