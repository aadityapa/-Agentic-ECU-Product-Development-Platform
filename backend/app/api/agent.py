"""The project AI agent (per project) and its studio-wide settings (administrator)."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services import agent_admin, agent_service
from app.services.agent_service import AgentError

router = APIRouter(prefix="/api", tags=["agent"])


def _ok(fn, *a, **k):
    try:
        return fn(*a, **k)
    except AgentError as e:
        raise HTTPException(422, str(e)) from e
    except ValueError as e:
        raise HTTPException(400, str(e)) from e


def _admin() -> None:
    if not agent_admin.is_admin():
        raise HTTPException(403, "Only the administrator can do this.")


# --- administrator ---------------------------------------------------------------------------------------

class KeyBody(BaseModel):
    key: str = ""
    provider: str = "openai"


class TestBody(BaseModel):
    provider: str = "openai"


@router.get("/admin/ai")
def admin_get():
    """Only the models of the providers whose key is set are listed; the providers list shows the others."""
    _admin()
    return {"config": agent_admin.config(), "providers": agent_admin.providers(), "models": agent_admin.available(),
            "tools": agent_admin.TOOLS, "lockedTools": sorted(agent_admin.LOCKED_TOOLS), "users": agent_admin.users_table()}


@router.put("/admin/ai")
def admin_put(body: dict):
    _admin()
    _ok(agent_admin.save_config, body)
    return admin_get()


@router.put("/admin/ai/key")
def admin_key(body: KeyBody):
    """The administrator types a provider's key; it is kept on the server and never sent back."""
    _admin()
    return _ok(agent_admin.set_key, body.key, body.provider)


@router.post("/admin/ai/test")
def admin_test(body: Optional[TestBody] = None):
    """One tiny request with the provider's key and one of its models, to see that it works."""
    _admin()
    provider = (body or TestBody()).provider
    if provider not in agent_admin.PROVIDERS:
        raise HTTPException(400, "Unknown AI provider.")
    label = agent_admin.PROVIDERS[provider]["label"]
    if not agent_admin.ready(provider):
        raise HTTPException(422, f"No {label} API key is set.")
    cfg = agent_admin.config()
    mine = [m["id"] for m in agent_admin.available(cfg) if m["provider"] == provider]
    on = [m for m in mine if cfg["models"].get(m)]
    model = cfg["defaultModel"] if cfg["defaultModel"] in on else (on or mine or [""])[0]
    if not model:
        raise HTTPException(422, f"{label} has no model to test with. Add one under Models.")
    try:
        client = agent_service.client_factory(provider)
        if provider == "anthropic":
            client.messages.create(model=model, max_tokens=256, output_config={"effort": "low"},
                                   messages=[{"role": "user", "content": "Say OK."}])
        elif provider == "openai":
            client.chat.completions.create(model=model, max_completion_tokens=64, messages=[{"role": "user", "content": "Say OK."}])
        else:
            client.chat.completions.create(model=model, max_tokens=64, messages=[{"role": "user", "content": "Say OK."}])
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "message": agent_service._error_text(e)}
    return {"ok": True, "message": f"The {label} key works with {model}."}


# --- the engineer ----------------------------------------------------------------------------------------

@router.get("/ai/access")
def my_access():
    """The models this engineer may pick (project creation, project settings) and their monthly use."""
    a = agent_admin.my_access()
    c = agent_admin.config()
    return {**a, "globalInstructions": c["globalInstructions"], "memoryMode": c["memoryMode"],
            "maxSteps": c["maxSteps"], "tools": c["tools"]}


# --- one project -----------------------------------------------------------------------------------------

class SettingsBody(BaseModel):
    model: Optional[str] = None
    instructions: Optional[str] = None
    memoryEnabled: Optional[bool] = None
    maxSteps: Optional[int] = None


class TaskBody(BaseModel):
    task: str
    followUpOf: Optional[str] = None


class MemoryBody(BaseModel):
    kind: str = "note"
    text: str


class MemoryPatch(BaseModel):
    kind: Optional[str] = None
    text: Optional[str] = None


class ApproveBody(BaseModel):
    edits: Optional[list[int]] = None      # none: all
    memory: Optional[list[int]] = None


@router.get("/projects/{project_id}/agent")
def agent_state(project_id: str):
    """Everything the Agent tab shows at once."""
    return _ok(lambda: {"settings": agent_service.get_settings(project_id),
                        "model": agent_service.effective_model(project_id),
                        "memory": agent_service.memory(project_id),
                        "runs": agent_service.runs(project_id),
                        "access": my_access()})


@router.put("/projects/{project_id}/agent/settings")
def agent_settings(project_id: str, body: SettingsBody):
    return _ok(agent_service.save_settings, project_id, body.model_dump(exclude_none=True))


@router.post("/projects/{project_id}/agent/runs")
def agent_run(project_id: str, body: TaskBody):
    if body.followUpOf:
        return _ok(agent_service.start_run, project_id, body.task, follow_up_of=body.followUpOf, note=body.task)
    return _ok(agent_service.start_run, project_id, body.task)


@router.get("/projects/{project_id}/agent/runs/{run_id}")
def agent_get_run(project_id: str, run_id: str):
    return _ok(agent_service.get_run, project_id, run_id)


@router.post("/projects/{project_id}/agent/runs/{run_id}/approve")
def agent_approve(project_id: str, run_id: str, body: ApproveBody | None = None):
    b = body or ApproveBody()
    return _ok(agent_service.approve, project_id, run_id, b.edits, b.memory)


@router.post("/projects/{project_id}/agent/runs/{run_id}/reject")
def agent_reject(project_id: str, run_id: str):
    return _ok(agent_service.reject, project_id, run_id)


@router.post("/projects/{project_id}/agent/runs/{run_id}/undo")
def agent_undo(project_id: str, run_id: str):
    return _ok(agent_service.undo, project_id, run_id)


@router.post("/projects/{project_id}/agent/memory")
def memory_add(project_id: str, body: MemoryBody):
    return _ok(agent_service.add_memory, project_id, body.kind, body.text)


@router.patch("/projects/{project_id}/agent/memory/{item_id}")
def memory_patch(project_id: str, item_id: str, body: MemoryPatch):
    return _ok(agent_service.update_memory, project_id, item_id, body.text, body.kind)


@router.delete("/projects/{project_id}/agent/memory/{item_id}", status_code=204)
def memory_delete(project_id: str, item_id: str):
    _ok(agent_service.delete_memory, project_id, item_id)


@router.delete("/projects/{project_id}/agent/memory", status_code=204)
def memory_clear(project_id: str):
    _ok(agent_service.delete_memory, project_id, None)
