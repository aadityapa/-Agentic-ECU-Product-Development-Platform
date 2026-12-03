"""Phase 5 — dynamic questionnaire tests."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.models.questionnaire import (
    FieldUpdate,
    Provenance,
    QuestionnaireUpdate,
)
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
    analysis = AnalysisService(
        provider=MockProvider(),
        doc_store=DocumentStore(data_dir=data),
        analysis_store=astore,
        project_service=projects,
    )
    qsvc = QuestionnaireService(
        q_store=QuestionnaireStore(data_dir=data), analysis_store=astore
    )
    return projects, docs, analysis, qsvc


def _prep(projects, docs, analysis, text: str):
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text=text))
    analysis.analyze(p.id)
    return p


def test_generates_sections_and_prefills_can(wired):
    projects, docs, analysis, qsvc = wired
    p = _prep(projects, docs, analysis, "Speed display received over two CAN channels.")
    q = qsvc.generate(p.id)
    ids = {f.id: f for f in q.fields}
    assert "comm.can" in ids
    assert ids["comm.can"].value is True
    assert ids["comm.can"].provenance == Provenance.SOURCE_DERIVED


def test_conditional_can_fields_present(wired):
    projects, docs, analysis, qsvc = wired
    p = _prep(projects, docs, analysis, "Data over CAN FD at 500 kbit/s.")
    q = qsvc.generate(p.id)
    ids = {f.id: f for f in q.fields}
    assert "can.channels" in ids
    assert ids["can.channels"].showIf is not None
    assert ids["can.channels"].showIf.fieldId == "comm.can"


def test_lin_not_derived_when_absent(wired):
    projects, docs, analysis, qsvc = wired
    p = _prep(projects, docs, analysis, "Speed over CAN only.")
    q = qsvc.generate(p.id)
    ids = {f.id: f for f in q.fields}
    assert ids["comm.lin"].value is False
    assert ids["comm.lin"].provenance == Provenance.DEFAULT


def test_update_marks_user_entered(wired):
    projects, docs, analysis, qsvc = wired
    p = _prep(projects, docs, analysis, "Speed over CAN.")
    qsvc.generate(p.id)
    q = qsvc.update(
        p.id,
        QuestionnaireUpdate(
            updates=[FieldUpdate(id="can.channels", value=2, provenance=Provenance.USER_ENTERED)]
        ),
    )
    field = next(f for f in q.fields if f.id == "can.channels")
    assert field.value == 2
    assert field.provenance == Provenance.USER_ENTERED


def test_ecu_function_prefilled_from_ai(wired):
    projects, docs, analysis, qsvc = wired
    p = _prep(projects, docs, analysis, "Cluster shows speed, fuel and warning lamps.")
    q = qsvc.generate(p.id)
    f = next(x for x in q.fields if x.id == "ecu.primary_function")
    assert f.provenance == Provenance.AI_RECOMMENDATION
    assert f.value is not None
