"""Release-1 gap-closure — extra questionnaire sections + custom fields."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.questionnaire import FieldType, Provenance, QuestionField
from app.services.analysis_service import AnalysisService
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.services.questionnaire_service import QuestionnaireService
from app.store.analysis_store import AnalysisStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore
from app.store.questionnaire_store import QuestionnaireStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    projects = ProjectService(store=FileStore(data_dir=data))
    docs = DocumentService(doc_store=DocumentStore(data_dir=data))
    astore = AnalysisStore(data_dir=data)
    analysis = AnalysisService(provider=MockProvider(), doc_store=DocumentStore(data_dir=data),
                               analysis_store=astore, project_service=projects)
    qsvc = QuestionnaireService(q_store=QuestionnaireStore(data_dir=data), analysis_store=astore)
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="Bootloader supports OTA reprogramming over CAN."))
    analysis.analyze(p.id)
    return p, qsvc


def test_extra_sections_present(wired):
    p, qsvc = wired
    q = qsvc.generate(p.id)
    sections = {f.section for f in q.fields}
    assert "Bootloader" in sections
    assert "Power modes" in sections
    assert "Development tools" in sections


def test_bootloader_prefilled_from_analysis(wired):
    p, qsvc = wired
    q = qsvc.generate(p.id)
    boot = next(f for f in q.fields if f.id == "boot.bootloader")
    assert boot.value is True
    assert boot.provenance == Provenance.SOURCE_DERIVED


def test_add_custom_field(wired):
    p, qsvc = wired
    qsvc.generate(p.id)
    q = qsvc.add_field(p.id, QuestionField(
        id="custom.x", section="Additional", label="Custom requirement",
        type=FieldType.TEXT, value="must survive -40C"))
    added = next(f for f in q.fields if f.id.startswith("custom.x"))
    assert added.provenance == Provenance.USER_ENTERED
    assert added.value == "must survive -40C"
