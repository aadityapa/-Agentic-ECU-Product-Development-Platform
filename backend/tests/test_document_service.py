"""Phase 3 — import processing tests."""
from __future__ import annotations

import pytest

from app.models.document import DocumentStatus, ManualRequirementRequest
from app.services.document_service import DocumentService
from app.store.document_store import DocumentStore


@pytest.fixture()
def doc_service(tmp_path):
    return DocumentService(doc_store=DocumentStore(data_dir=tmp_path / "data"))


def test_import_txt_extracts_paragraphs(doc_service):
    data = b"Requirement one.\n\nRequirement two about CAN."
    res = doc_service.import_file("p1", "reqs.txt", data)
    doc = res.document
    assert doc.status == DocumentStatus.EXTRACTED
    assert doc.unitCount == 2
    assert doc.sha256  # hashed
    units = doc_service.units("p1", doc.id)
    assert units[1].sourceRef.paragraph == 2
    assert "CAN" in units[1].content


def test_original_is_saved_untouched(doc_service):
    data = b"exact bytes"
    res = doc_service.import_file("p1", "a.txt", data)
    blob = doc_service.docs.blob_path("p1", res.document.id, "a.txt")
    assert blob.read_bytes() == data


def test_duplicate_detection_by_sha(doc_service):
    data = b"same content"
    first = doc_service.import_file("p1", "a.txt", data)
    second = doc_service.import_file("p1", "a-copy.txt", data)
    assert second.duplicate_of == first.document.id
    # only one document stored
    assert len(doc_service.list("p1")) == 1


def test_version_detection_same_filename(doc_service):
    doc_service.import_file("p1", "spec.txt", b"v1 content")
    res2 = doc_service.import_file("p1", "spec.txt", b"v2 different content")
    assert res2.document.version == 2


def test_csv_extracts_rows(doc_service):
    data = b"id,text\n1,Speed display\n2,Fuel level\n"
    res = doc_service.import_file("p1", "r.csv", data)
    units = doc_service.units("p1", res.document.id)
    assert any("Speed display" in u.content for u in units)
    assert units[0].sourceRef.row == 1


def test_unsupported_type_reported_not_discarded(doc_service):
    res = doc_service.import_file("p1", "firmware.bin", b"\x00\x01\x02")
    assert res.document.status == DocumentStatus.ERROR
    assert res.document.unreadableNote
    # still recorded
    assert len(doc_service.list("p1")) == 1


def test_manual_entry_accepts_informal_text(doc_service):
    req = ManualRequirementRequest(
        text="i need a dashboard ecu that shows speed and fuel over two CAN channels"
    )
    doc = doc_service.create_manual("p1", req)
    assert doc.kind.value == "manual"
    assert doc.unitCount >= 1
    assert doc.status == DocumentStatus.EXTRACTED
