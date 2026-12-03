"""Phase 3 import processing.

For every imported file: save the original untouched, assign a docId, detect
duplicates (sha256) and versions (same filename), extract text/tables with
source refs, and report unreadable content instead of discarding it.
"""
from __future__ import annotations

import hashlib

from app.core.ids import new_doc_id, new_unit_id
from app.extract import extractor
from app.models.document import (
    Document,
    DocumentKind,
    DocumentStatus,
    ExtractedUnit,
    ManualRequirementRequest,
)
from app.store.document_store import DocumentStore, store as default_doc_store


class ImportResult:
    def __init__(self, document: Document, duplicate_of: str | None = None) -> None:
        self.document = document
        self.duplicate_of = duplicate_of


class DocumentService:
    def __init__(self, doc_store: DocumentStore | None = None) -> None:
        self.docs = doc_store or default_doc_store

    def list(self, project_id: str) -> list[Document]:
        return self.docs.list_documents(project_id)

    def units(self, project_id: str, doc_id: str) -> list[ExtractedUnit]:
        return self.docs.load_units(project_id, doc_id)

    def import_file(
        self,
        project_id: str,
        filename: str,
        data: bytes,
        mime_type: str | None = None,
        imported_by: str | None = None,
    ) -> ImportResult:
        sha = hashlib.sha256(data).hexdigest()

        # duplicate detection
        dup = self.docs.has_sha(project_id, sha)
        if dup:
            return ImportResult(dup, duplicate_of=dup.id)

        # version detection (same filename already present -> bump version)
        prior = [d for d in self.docs.list_documents(project_id) if d.filename == filename]
        version = max((d.version for d in prior), default=0) + 1

        doc_id = new_doc_id()
        self.docs.save_blob(project_id, doc_id, filename, data)  # untouched

        doc = Document(
            id=doc_id,
            projectId=project_id,
            filename=filename,
            kind=DocumentKind.FILE,
            mimeType=mime_type,
            sizeBytes=len(data),
            sha256=sha,
            version=version,
            importedBy=imported_by,
        )

        # extraction (never silently discard; report unreadable content)
        blob = self.docs.blob_path(project_id, doc_id, filename)
        try:
            raw = extractor.extract(blob, filename)
            units = [
                ExtractedUnit(
                    id=new_unit_id(),
                    docId=doc_id,
                    kind=u.kind,
                    sourceRef=u.sourceRef,
                    content=u.content,
                )
                for u in raw
            ]
            self.docs.save_units(project_id, doc_id, units)
            doc.status = DocumentStatus.EXTRACTED
            doc.unitCount = len(units)
        except extractor.UnreadableContent as e:
            doc.status = DocumentStatus.ERROR
            doc.unreadableNote = str(e)

        self.docs.add_document(doc)
        return ImportResult(doc)

    def create_manual(
        self, project_id: str, req: ManualRequirementRequest, imported_by: str | None = None
    ) -> Document:
        """Phase 3.2 — accept informal, incomplete free text as a document."""
        doc_id = new_doc_id()
        text = req.text
        data = text.encode("utf-8")
        sha = hashlib.sha256(data).hexdigest()
        filename = (req.title or "Manual entry") + ".txt"
        self.docs.save_blob(project_id, doc_id, filename, data)

        raw = extractor.extract_manual(text)
        units = [
            ExtractedUnit(
                id=new_unit_id(),
                docId=doc_id,
                kind=u.kind,
                sourceRef=u.sourceRef,
                content=u.content,
            )
            for u in raw
        ]
        self.docs.save_units(project_id, doc_id, units)

        doc = Document(
            id=doc_id,
            projectId=project_id,
            filename=filename,
            kind=DocumentKind.MANUAL,
            mimeType="text/plain",
            sizeBytes=len(data),
            sha256=sha,
            version=1,
            importedBy=imported_by,
            status=DocumentStatus.EXTRACTED,
            unitCount=len(units),
        )
        self.docs.add_document(doc)
        return doc
