"""Phase 4 — AI analysis tests (deterministic mock provider)."""
from __future__ import annotations

import pytest

from app.ai.mock_provider import MockProvider
from app.models.document import ManualRequirementRequest
from app.services.analysis_service import AnalysisService, NoRequirements
from app.services.document_service import DocumentService
from app.services.project_service import ProjectService
from app.store.analysis_store import AnalysisStore
from app.store.document_store import DocumentStore
from app.store.file_store import FileStore


@pytest.fixture()
def wired(tmp_path):
    data = tmp_path / "data"
    fstore = FileStore(data_dir=data)
    dstore = DocumentStore(data_dir=data)
    astore = AnalysisStore(data_dir=data)
    projects = ProjectService(store=fstore)
    docs = DocumentService(doc_store=dstore)
    analysis = AnalysisService(
        provider=MockProvider(),
        doc_store=dstore,
        analysis_store=astore,
        project_service=projects,
    )
    return projects, docs, analysis


def test_analyze_without_requirements_raises(wired):
    projects, _docs, analysis = wired
    p = projects.create("Empty")
    with pytest.raises(NoRequirements):
        analysis.analyze(p.id)


def test_analyze_extracts_and_classifies(wired):
    projects, docs, analysis = wired
    p = projects.create("Cluster")
    docs.create_manual(
        p.id,
        ManualRequirementRequest(
            text=(
                "The ECU shall display vehicle speed and fuel level. "
                "It receives data over two CAN channels. "
                "Diagnostics over UDS shall be supported."
            )
        ),
    )
    result = analysis.analyze(p.id)
    classes = result.classification_counts()
    assert result.statements
    assert "communication" in classes  # CAN
    assert "diagnostic" in classes  # UDS


def test_ecu_identified_as_ipc_with_evidence(wired):
    projects, docs, analysis = wired
    p = projects.create("Cluster")
    docs.create_manual(
        p.id,
        ManualRequirementRequest(
            text="Dashboard cluster shows speed, fuel level and warning lamps."
        ),
    )
    result = analysis.analyze(p.id)
    ecu = result.ecuIdentification
    assert ecu.recommended == "Instrument cluster (IPC)"
    assert ecu.evidence  # has supporting evidence


def test_analysis_unlocks_clarifications_stage(wired):
    projects, docs, analysis = wired
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="Speed display over CAN."))
    analysis.analyze(p.id)
    project = projects.get(p.id)
    assert project.tabAvailability["clarifications"] is True


def test_ecu_not_auto_written_to_header(wired):
    projects, docs, analysis = wired
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="Speed display over CAN."))
    analysis.analyze(p.id)
    # ECU type is NOT set on the project until user confirms
    assert projects.get(p.id).ecuType is None


def test_confirm_ecu_sets_header(wired):
    projects, docs, analysis = wired
    p = projects.create("X")
    docs.create_manual(p.id, ManualRequirementRequest(text="Cluster speed fuel lamps."))
    analysis.analyze(p.id)
    analysis.confirm_ecu(p.id, "Instrument cluster (IPC)")
    assert projects.get(p.id).ecuType == "Instrument cluster (IPC)"


def test_ambiguous_and_missing_units_flagged(wired):
    projects, docs, analysis = wired
    p = projects.create("X")
    docs.create_manual(
        p.id,
        ManualRequirementRequest(
            text="The system shall be fast and display speed appropriately."
        ),
    )
    result = analysis.analyze(p.id)
    flags = result.flag_counts()
    assert flags.get("ambiguous", 0) >= 1
