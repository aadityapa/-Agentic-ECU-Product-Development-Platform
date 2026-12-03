"""Tests for Phase 2 — project setup form + snapshot."""
from __future__ import annotations

from app.models.project import ProjectSetup


def test_update_setup_persists_and_flows_ecu_type(service):
    p = service.create("Cluster")
    setup = ProjectSetup(customer="Acme", vehiclePlatform="EV-1", ecuType="IPC")
    p2 = service.update_setup(p.id, setup)
    assert p2.setup.customer == "Acme"
    assert p2.setup.vehiclePlatform == "EV-1"
    # ecuType flows to the project header
    assert p2.ecuType == "IPC"
    # persisted
    assert service.get(p.id).setup.customer == "Acme"


def test_update_setup_without_ecu_leaves_header_none(service):
    p = service.create("X")
    p2 = service.update_setup(p.id, ProjectSetup(customer="Acme"))
    assert p2.ecuType is None


def test_setup_records_history(service):
    p = service.create("X")
    before = len(p.history)
    p2 = service.update_setup(p.id, ProjectSetup(customer="Acme"))
    assert len(p2.history) == before + 1


def test_snapshot_reflects_draft_state(service):
    p = service.create("X")
    snap = service.snapshot(p.id)
    assert snap.analysisStatus == "not_started"
    assert snap.identifiedEcu is None
    assert snap.importedFiles == 0
    assert snap.latestActivity is not None  # created event


def test_snapshot_identifies_ecu_after_setup(service):
    p = service.create("X")
    service.update_setup(p.id, ProjectSetup(ecuType="ABS"))
    snap = service.snapshot(p.id)
    assert snap.identifiedEcu == "ABS"


def test_snapshot_analysis_status_requires_analysis(service):
    p = service.create("X")
    # advancing a stage alone does not mark analysis complete — a real analysis
    # result must exist for that (analysisStatus is gated on actual analysis).
    service.advance_stage(p.id, "requirements")
    snap = service.snapshot(p.id)
    assert snap.analysisStatus == "not_started"


def test_defaults_present_on_new_project(service):
    p = service.create("X")
    assert p.setup.developmentStandard.value == "unknown"
    assert p.setup.confidentiality.value == "internal"
