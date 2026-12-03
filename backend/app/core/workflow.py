"""Canonical workflow-stage and tab definitions.

One place defines: the ordered engineering stages, the trimmed-flow tabs, and how
a tab's visibility derives from stage state. Both the backend logic and
(indirectly, via the schema) the frontend rely on this ordering.

Trimmed flow: the former standalone HW/SW/SWC/BSW/MCAL/Communication/Diagnostics/
Safety/Security/Configuration/Code/Testing/Traceability tabs are folded into
Classification -> Architecture -> Build, leaving 8 tabs.
"""
from __future__ import annotations

from app.models.project import WorkflowStage, WorkflowStageState

# The 8 trimmed-flow tabs in spec order (dashboard/settings + one per stage).
ALL_TABS: list[str] = [
    "dashboard",
    "requirements",
    "clarifications",
    "architecture",
    "build",
    "simulation",
    "reports",
    "settings",
]

# Tabs that are always visible regardless of workflow progress.
ALWAYS_VISIBLE: set[str] = {"dashboard", "settings"}

# Ordered engineering stages (trimmed flow). Each stage id matches the tab it
# unlocks. HW/SW/SWC/BSW/MCAL/Comm/Diag/Safety/Security/Configuration/Code/Testing/
# Traceability are now produced inside Classification → Architecture → Build.
STAGE_DEFS: list[tuple[str, str]] = [
    ("requirements", "Requirements"),
    ("clarifications", "Clarifications"),
    ("architecture", "Architecture"),
    ("build", "Build"),
    ("simulation", "Simulation"),
    ("reports", "Reports"),
]


def initial_workflow() -> list[WorkflowStage]:
    """New project: first stage active, the rest pending."""
    stages: list[WorkflowStage] = []
    for i, (sid, label) in enumerate(STAGE_DEFS):
        state = WorkflowStageState.ACTIVE if i == 0 else WorkflowStageState.PENDING
        stages.append(WorkflowStage(id=sid, label=label, state=state))
    return stages


def derive_tab_availability(workflow: list[WorkflowStage]) -> dict[str, bool]:
    """A tab is visible if it is always-visible, or its stage is active/done.

    Pending and blocked stages keep their tab hidden.
    """
    visible = {tab: False for tab in ALL_TABS}
    for tab in ALWAYS_VISIBLE:
        visible[tab] = True
    for stage in workflow:
        if stage.state in (WorkflowStageState.ACTIVE, WorkflowStageState.DONE):
            if stage.id in visible:
                visible[stage.id] = True
    return visible
