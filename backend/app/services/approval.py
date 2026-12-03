"""Phase 8 — approval gate helpers.

Central place to answer "are requirements approved enough to generate downstream
artifacts?" Architecture, controller, artifact, and code generation all consult
this so the gate is enforced consistently (spec: do not generate the final
architecture or source project until requirements receive approval).
"""
from __future__ import annotations

from dataclasses import dataclass

from app.store.requirement_store import RequirementStore, store as default_req_store


class RequirementsNotApproved(Exception):
    """Raised when a downstream generator runs before approval."""


@dataclass
class ApprovalSummary:
    total: int
    approved: int
    draft: int
    rejected: int

    @property
    def gate_open(self) -> bool:
        # Gate opens once there is at least one requirement and every
        # non-rejected requirement is approved.
        return self.total > 0 and self.draft == 0 and self.approved > 0


def summarize(project_id: str, store: RequirementStore | None = None) -> ApprovalSummary:
    store = store or default_req_store
    reqs = store.load(project_id)
    return ApprovalSummary(
        total=len(reqs),
        approved=sum(1 for r in reqs if r.approvalStatus.value == "approved"),
        draft=sum(1 for r in reqs if r.approvalStatus.value == "draft"),
        rejected=sum(1 for r in reqs if r.approvalStatus.value == "rejected"),
    )


def require_gate_open(project_id: str, store: RequirementStore | None = None) -> None:
    summary = summarize(project_id, store)
    if not summary.gate_open:
        raise RequirementsNotApproved(
            "Requirements must be approved before generating downstream artifacts. "
            f"{summary.draft} still in draft, {summary.approved} approved."
        )
