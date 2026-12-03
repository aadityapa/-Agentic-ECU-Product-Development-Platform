"""Unit tests for project lifecycle + tab-gating logic."""
from __future__ import annotations

import pytest

from app.core.workflow import ALWAYS_VISIBLE, STAGE_DEFS
from app.models.project import ProjectStatus, WorkflowStageState
from app.store.file_store import ProjectNotFound


def test_create_sets_draft_and_first_stage_active(service):
    p = service.create("Brake ECU")
    assert p.name == "Brake ECU"
    assert p.status == ProjectStatus.DRAFT
    assert p.ecuType is None
    assert p.workflow[0].id == "requirements"
    assert p.workflow[0].state == WorkflowStageState.ACTIVE
    assert all(s.state == WorkflowStageState.PENDING for s in p.workflow[1:])


def test_new_project_only_requirements_and_always_tabs_visible(service):
    p = service.create("X")
    visible = {t for t, v in p.tabAvailability.items() if v}
    assert visible == ALWAYS_VISIBLE | {"requirements"}
    # Later tabs are hidden until their stage unlocks.
    assert p.tabAvailability["architecture"] is False
    assert p.tabAvailability["build"] is False


def test_history_is_appended_on_create(service):
    p = service.create("X")
    assert len(p.history) == 1
    assert p.history[0].kind.value == "created"


def test_advance_stage_unlocks_next_tab_and_history_grows(service):
    p = service.create("X")
    before = len(p.history)
    p2 = service.advance_stage(p.id, "requirements")
    # requirements done, clarifications now active -> visible
    assert p2.workflow[0].state == WorkflowStageState.DONE
    assert p2.workflow[1].state == WorkflowStageState.ACTIVE
    assert p2.tabAvailability["clarifications"] is True
    assert p2.status == ProjectStatus.IN_PROGRESS
    assert len(p2.history) == before + 1  # append-only


def test_advance_unknown_stage_raises(service):
    p = service.create("X")
    with pytest.raises(KeyError):
        service.advance_stage(p.id, "does_not_exist")


def test_rename_records_history_and_persists(service):
    p = service.create("Old")
    p2 = service.rename(p.id, "New")
    assert p2.name == "New"
    assert p2.history[-1].kind.value == "renamed"
    assert service.get(p.id).name == "New"


def test_set_status_persists(service):
    p = service.create("X")
    p2 = service.set_status(p.id, ProjectStatus.VALIDATED)
    assert p2.status == ProjectStatus.VALIDATED
    assert service.get(p.id).status == ProjectStatus.VALIDATED


def test_open_missing_raises(service):
    with pytest.raises(ProjectNotFound):
        service.open("nope")


def test_list_orders_by_updated_desc(service):
    a = service.create("A")
    b = service.create("B")
    ids = [s.id for s in service.list_projects()]
    # B created last -> newer updatedAt -> first
    assert ids[0] == b.id
    assert a.id in ids


def test_all_tabs_present_in_availability(service):
    p = service.create("X")
    # tabAvailability carries a key for every trimmed-flow tab id (ALL_TABS);
    # always-visible tabs start visible.
    from app.core.workflow import ALL_TABS
    assert len(p.tabAvailability) == len(ALL_TABS) == 8
    for tab in ALWAYS_VISIBLE:
        assert p.tabAvailability[tab] is True
    # trimmed engineering stages drive the workflow
    assert {s.id for s in p.workflow} == {sid for sid, _ in STAGE_DEFS}
