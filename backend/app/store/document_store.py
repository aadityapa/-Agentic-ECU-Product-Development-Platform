"""Per-project document persistence.

Layout under the data dir:
  <data>/<projectId>/documents.json      metadata list
  <data>/<projectId>/units/<docId>.json  extracted units
  <data>/<projectId>/blobs/<docId>__<filename>   untouched originals

Originals are written verbatim and never modified (Phase 3 rule).
"""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.document import Document, ExtractedUnit


class DocumentStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _proj_dir(self, project_id: str) -> Path:
        d = self.data_dir / project_id
        (d / "units").mkdir(parents=True, exist_ok=True)
        (d / "blobs").mkdir(parents=True, exist_ok=True)
        return d

    def _docs_path(self, project_id: str) -> Path:
        return self._proj_dir(project_id) / "documents.json"

    # ---- blobs (untouched originals) ----
    def save_blob(self, project_id: str, doc_id: str, filename: str, data: bytes) -> Path:
        blob = self._proj_dir(project_id) / "blobs" / f"{doc_id}__{filename}"
        blob.write_bytes(data)  # verbatim, never modified
        return blob

    def blob_path(self, project_id: str, doc_id: str, filename: str) -> Path:
        return self._proj_dir(project_id) / "blobs" / f"{doc_id}__{filename}"

    # ---- documents metadata ----
    def list_documents(self, project_id: str) -> list[Document]:
        path = self._docs_path(project_id)
        if not path.is_file():
            return []
        data = json.loads(path.read_text(encoding="utf-8"))
        return [Document.model_validate(d) for d in data]

    def save_documents(self, project_id: str, docs: list[Document]) -> None:
        path = self._docs_path(project_id)
        path.write_text(
            json.dumps([d.model_dump() for d in docs], indent=2),
            encoding="utf-8",
        )

    def add_document(self, doc: Document) -> Document:
        docs = self.list_documents(doc.projectId)
        docs.append(doc)
        self.save_documents(doc.projectId, docs)
        return doc

    def get_document(self, project_id: str, doc_id: str) -> Document | None:
        return next((d for d in self.list_documents(project_id) if d.id == doc_id), None)

    def has_sha(self, project_id: str, sha256: str) -> Document | None:
        return next(
            (d for d in self.list_documents(project_id) if d.sha256 == sha256), None
        )

    # ---- extracted units ----
    def save_units(self, project_id: str, doc_id: str, units: list[ExtractedUnit]) -> None:
        path = self._proj_dir(project_id) / "units" / f"{doc_id}.json"
        path.write_text(
            json.dumps([u.model_dump() for u in units], indent=2),
            encoding="utf-8",
        )

    def load_units(self, project_id: str, doc_id: str) -> list[ExtractedUnit]:
        path = self._proj_dir(project_id) / "units" / f"{doc_id}.json"
        if not path.is_file():
            return []
        data = json.loads(path.read_text(encoding="utf-8"))
        return [ExtractedUnit.model_validate(u) for u in data]

    def all_units(self, project_id: str) -> list[ExtractedUnit]:
        units: list[ExtractedUnit] = []
        for doc in self.list_documents(project_id):
            units.extend(self.load_units(project_id, doc.id))
        return units


store = DocumentStore()
