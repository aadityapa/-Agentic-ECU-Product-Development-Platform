"""Auxiliary input uploads (DBC / DID / DTC / datasheet) on the Requirements page."""
from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, UploadFile

from app.models.aux_input import AUX_KINDS, AuxInput
from app.store.aux_store import store as aux_store

router = APIRouter(prefix="/api/projects", tags=["inputs"])


@router.get("/{project_id}/inputs", response_model=list[AuxInput])
def list_inputs(project_id: str):
    return aux_store.list(project_id)


@router.post("/{project_id}/inputs/{kind}", response_model=AuxInput)
async def upload_input(project_id: str, kind: str, file: UploadFile = File(...)):
    if kind not in AUX_KINDS:
        raise HTTPException(status_code=400, detail=f"Unknown input kind '{kind}'. Use one of {AUX_KINDS}.")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file.")
    try:
        return aux_store.save(project_id, kind, file.filename or kind, data)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"Could not store {kind}: {e}")
