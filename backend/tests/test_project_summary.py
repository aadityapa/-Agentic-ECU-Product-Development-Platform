"""The project list carries what the home page shows: customer, MCU and each stage's state."""
from app.models.project import WorkflowStageState
from app.services.project_service import ProjectService
from app.store.file_store import FileStore


def test_summary_has_customer_mcu_and_stage_states(tmp_path):
    svc = ProjectService(FileStore(tmp_path))
    p = svc.create("VCU 2W")
    p.setup.customer = "Acme Motors"
    p.setup.microcontroller = "TC4D7"
    p.workflow[0].state = WorkflowStageState.DONE
    svc.store.save(p)

    [s] = svc.store.list_summaries()
    assert s.customer == "Acme Motors"
    assert s.mcu == "TC4D7"
    assert [w.id for w in s.workflow] == [w.id for w in p.workflow]
    assert s.workflow[0].state == "done"
    assert s.stagesDone == 1


def test_summary_without_setup_values(tmp_path):
    svc = ProjectService(FileStore(tmp_path))
    svc.create("Empty")
    [s] = svc.store.list_summaries()
    assert s.customer is None and s.mcu is None
    assert len(s.workflow) == s.stagesTotal
