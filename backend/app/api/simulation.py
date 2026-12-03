"""Phase 15 simulation endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.models.simulation import SimulationProject
from app.services.simulation_service import SimulationService

router = APIRouter(prefix="/api/projects", tags=["simulation"])


def get_sim_service() -> SimulationService:
    return SimulationService()


@router.get("/{project_id}/simulation", response_model=SimulationProject | None)
def get_simulation(project_id: str, svc: SimulationService = Depends(get_sim_service)):
    return svc.get(project_id)


@router.post("/{project_id}/simulation/generate", response_model=SimulationProject)
def generate(
    project_id: str, tool: str = "CANoe", svc: SimulationService = Depends(get_sim_service)
):
    return svc.generate(project_id, tool)
