"""Phase 18 governance endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.governance import Governance
from app.services.governance_service import GovernanceService

router = APIRouter(prefix="/api/projects", tags=["governance"])


def get_gov_service() -> GovernanceService:
    return GovernanceService()


@router.get("/{project_id}/governance", response_model=Governance | None)
def get_governance(project_id: str, svc: GovernanceService = Depends(get_gov_service)):
    return svc.get(project_id)


@router.post("/{project_id}/governance/generate", response_model=Governance)
def generate(project_id: str, svc: GovernanceService = Depends(get_gov_service)):
    return svc.generate(project_id)
