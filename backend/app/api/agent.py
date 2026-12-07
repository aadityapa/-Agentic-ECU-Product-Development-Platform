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
    provider: str = "anthropic"            # anthropic | openai | openrouter


class TestBody(BaseModel):
    provider: Optional[str] = None


@router.get("/admin/ai")
def admin_get():
    _admin()
    return {"config": agent_admin.config(), "keys": agent_admin.keys_status(), "providers": agent_admin.PROVIDERS,
            "models": [{**m, "ready": agent_admin.ready(m["id"])} for m in agent_admin.MODELS],
            "tools": agent_admin.TOOLS, "lockedTools": sorted(agent_admin.LOCKED_TOOLS), "users": agent_admin.users_table()}


@router.put("/admin/ai")
def admin_put(body: dict):
    _admin()
    _ok(agent_admin.save_config, body)
    return admin_get()


@router.put("/admin/ai/key")
def admin_key(body: KeyBody):
    """The administrator types the key; it is kept on the server and never sent back."""
    _admin()
    return _ok(agent_admin.set_key, body.key, body.provider)


@router.post("/admin/ai/test")
def admin_test(body: TestBody | None = None):
    """One tiny request with a key, to see that it works: the default model of that provider (OpenRouter: the default model)."""
    _admin()
    cfg = agent_admin.config()
    prov = (body.provider if body else None) or ("openrouter" if cfg["keyMode"] == "openrouter" else "anthropic")
    if prov not in agent_admin.PROVIDERS:
        raise HTTPException(400, "Unknown provider.")
    key, _ = agent_admin.api_key(prov)
    if not key:
        raise HTTPException(422, f"No {agent_admin.PROVIDERS[prov]} key is set.")
    on = [m for m in agent_admin.MODELS if cfg["models"].get(m["id"])]
    pick = agent_admin.model_info(cfg["defaultModel"])
    if prov != "openrouter" and pick["provider"] != prov:
        pick = next((m for m in on if m["provider"] == prov), next(m for m in agent_admin.MODELS if m["provider"] == prov))
    try:
        client = agent_service.client_factory(prov)
        if prov == "anthropic":
            client.messages.create(model=pick["id"], max_tokens=16, messages=[{"role": "user", "content": "Say OK."}])
        else:
            client.chat.completions.create(model=pick["routerId"] if prov == "openrouter" else pick["id"],
                                           max_completion_tokens=64, messages=[{"role": "user", "content": "Say OK."}])
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "message": agent_service._error_text(e)}
    return {"ok": True, "message": f"The {agent_admin.PROVIDERS[prov]} key works with {pick['id']}."}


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
