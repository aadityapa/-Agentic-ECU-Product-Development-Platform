"""Phase 13 source-code generation endpoints."""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import PlainTextResponse

from app.models.codegen import CodeGenResult
from app.services.approval import RequirementsNotApproved
from app.services.codegen_service import CodegenService, NoArchitecture

router = APIRouter(prefix="/api/projects", tags=["codegen"])


def get_codegen_service() -> CodegenService:
    return CodegenService()


@router.get("/{project_id}/code", response_model=CodeGenResult | None)
def get_code(project_id: str, svc: CodegenService = Depends(get_codegen_service)):
    return svc.get(project_id)


@router.post("/{project_id}/code/generate", response_model=CodeGenResult)
def generate(project_id: str, svc: CodegenService = Depends(get_codegen_service)):
    try:
        return svc.generate(project_id)
    except RequirementsNotApproved as e:
        raise HTTPException(status_code=409, detail=str(e))
    except NoArchitecture as e:
        raise HTTPException(status_code=409, detail=str(e))


@router.get("/{project_id}/code/file", response_class=PlainTextResponse)
def get_file(project_id: str, path: str, svc: CodegenService = Depends(get_codegen_service)):
    result = svc.get(project_id)
    if not result:
        raise HTTPException(status_code=404, detail="No generated code")
    full = Path(result.codeRoot) / path
    if not full.is_file() or Path(result.codeRoot) not in full.resolve().parents:
        raise HTTPException(status_code=404, detail="File not found")
    return full.read_text(encoding="utf-8")
