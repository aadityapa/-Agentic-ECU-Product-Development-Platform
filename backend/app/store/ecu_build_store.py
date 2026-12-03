"""Persistence for the guided ECU flow: build-out (Stage 2), refinement
(Stage 3) and platform recommendation (Stage 4). Each is one JSON file per
project, co-located in the project directory."""
from __future__ import annotations

import json
from pathlib import Path

from app.core.config import settings
from app.models.ecu_build import (
    EcuExpansion,
    EcuRefinement,
    PlatformRecommendation,
)


class EcuBuildStore:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or settings.data_dir

    def _path(self, project_id: str, name: str) -> Path:
        d = self.data_dir / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / name

    # -- Stage 2 --
    def save(self, exp: EcuExpansion) -> EcuExpansion:
        self._path(exp.projectId, "ecu_build.json").write_text(
            exp.model_dump_json(indent=2), encoding="utf-8")
        return exp

    def load(self, project_id: str) -> EcuExpansion | None:
        p = self._path(project_id, "ecu_build.json")
        if not p.is_file():
            return None
        return EcuExpansion.model_validate(json.loads(p.read_text(encoding="utf-8")))

    # -- Stage 3 --
    def save_refinement(self, ref: EcuRefinement) -> EcuRefinement:
        self._path(ref.projectId, "ecu_refine.json").write_text(
            ref.model_dump_json(indent=2), encoding="utf-8")
        return ref

    def load_refinement(self, project_id: str) -> EcuRefinement | None:
        p = self._path(project_id, "ecu_refine.json")
        if not p.is_file():
            return None
        return EcuRefinement.model_validate(json.loads(p.read_text(encoding="utf-8")))

    # -- Stage 4 --
    def save_platform(self, plat: PlatformRecommendation) -> PlatformRecommendation:
        self._path(plat.projectId, "ecu_platform.json").write_text(
            plat.model_dump_json(indent=2), encoding="utf-8")
        return plat

    def load_platform(self, project_id: str) -> PlatformRecommendation | None:
        p = self._path(project_id, "ecu_platform.json")
        if not p.is_file():
            return None
        return PlatformRecommendation.model_validate(json.loads(p.read_text(encoding="utf-8")))


store = EcuBuildStore()
