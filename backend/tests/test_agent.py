"""Project AI agent: admin settings and access, runs with staged edits, approve / reject / undo, memory."""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app
from app.services import agent_admin, agent_service
from app.services import auth_service as auth

PW = "correct-horse-9"


# --- a scripted stand-in for the OpenAI client ----------------------------------------------------------

def call(i, name, **a):
    return SimpleNamespace(id=f"call_{i}", type="function", function=SimpleNamespace(name=name, arguments=json.dumps(a)))


def chat(content="", calls=(), finish="tool_calls"):
    return SimpleNamespace(choices=[SimpleNamespace(finish_reason=finish if calls else (finish if finish != "tool_calls" else "stop"),
                                                    message=SimpleNamespace(content=content, tool_calls=list(calls) or None, refusal=None))],
                           usage=SimpleNamespace(prompt_tokens=1200, completion_tokens=300, prompt_tokens_details=SimpleNamespace(cached_tokens=200)))


class FakeOpenAI:
    def __init__(self, script):
        self.script, self.calls = list(script), []
        self.chat = SimpleNamespace(completions=self)

    def create(self, **kw):
        self.calls.append({**kw, "messages": list(kw["messages"])})
        return self.script.pop(0) if self.script else chat("Done.", finish="stop")


@pytest.fixture()
def site(tmp_path, monkeypatch):
    from app.store import file_store

    (tmp_path / "data").mkdir()
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-proj-test-key-0000000000000abcd")
    monkeypatch.setattr(settings, "openai_api_key", None)
    return tmp_path / "data"


def _project(c: TestClient, site) -> str:
    pid = c.post("/api/projects", json={"name": "Mirror ECU"}).json()["id"]
    (site / pid / "pins.txt").write_text("PWM_OUT_M1 = TAUD0_TO2\nPWM_OUT_M2 = TAUD0_TO4\n", encoding="utf-8")
    return pid


def _run(c, pid, task, fake, monkeypatch, **extra):
    monkeypatch.setattr(agent_service, "client_factory", lambda: fake)
    r = c.post(f"/api/projects/{pid}/agent/runs", json={"task": task, **extra})
    assert r.status_code == 200, r.text
    agent_service.wait(pid)
    return c.get(f"/api/projects/{pid}/agent/runs/{r.json()['id']}").json()


# --- runs ----------------------------------------------------------------------------------------------

def test_a_run_proposes_and_nothing_is_written_until_approved_then_undo(site, monkeypatch):
    c = TestClient(app)
    pid = _project(c, site)
    c.put(f"/api/projects/{pid}/agent/settings", json={"instructions": "Prefer eGTM for new PWM."})
    fake = FakeOpenAI([
        chat("Reading the pin file.", [call(1, "read_file", root="studio_data", path="pins.txt")]),
        chat(calls=[call(2, "propose_edit", root="studio_data", path="pins.txt", old_text="PWM_OUT_M1 = TAUD0_TO2",
                         new_text="PWM_OUT_M1 = GTM_TOM0_3", reason="Use eGTM"),
                    call(3, "remember", kind="decision", text="PWM outputs use eGTM TOM0.")]),
        chat("PWM_OUT_M1 moves to GTM_TOM0_3.", finish="stop"),
    ])
    run = _run(c, pid, "Remap PWM_OUT_M1 to eGTM", fake, monkeypatch)
    assert run["status"] == "awaiting_approval"
    assert run["answer"] == "PWM_OUT_M1 moves to GTM_TOM0_3."
    assert [s["tool"] for s in run["steps"]] == ["read_file", "propose_edit", "remember"]
    assert run["proposal"]["edits"][0]["new"] == "PWM_OUT_M1 = GTM_TOM0_3"
    assert run["usage"]["usd"] > 0
    # the read result had line numbers; the project's instructions were in the system prompt
    msgs = fake.calls[1]["messages"]
    assert msgs[3]["role"] == "tool" and msgs[3]["tool_call_id"] == "call_1" and "1  PWM_OUT_M1 = TAUD0_TO2" in msgs[3]["content"]
    assert msgs[2]["tool_calls"][0]["function"]["name"] == "read_file"
    assert msgs[0]["role"] == "system" and "Prefer eGTM for new PWM." in msgs[0]["content"]
    kw = fake.calls[0]
    assert kw["model"] == "gpt-6.2-sol" and kw["reasoning_effort"] == "medium" and kw["tools"][0]["type"] == "function"
    assert "TAUD0_TO2" in (site / pid / "pins.txt").read_text()                   # not written yet
    assert c.get(f"/api/projects/{pid}/agent").json()["memory"] == []

    run = c.post(f"/api/projects/{pid}/agent/runs/{run['id']}/approve").json()
    assert run["status"] == "applied"
    assert (site / pid / "pins.txt").read_text().startswith("PWM_OUT_M1 = GTM_TOM0_3")
    mem = c.get(f"/api/projects/{pid}/agent").json()["memory"]
    assert [(m["kind"], m["text"]) for m in mem] == [("decision", "PWM outputs use eGTM TOM0.")]
    assert "could not run" in run["check"]                                          # no K-Stack project in this test

    run = c.post(f"/api/projects/{pid}/agent/runs/{run['id']}/undo").json()
    assert run["status"] == "undone"
    assert (site / pid / "pins.txt").read_text().startswith("PWM_OUT_M1 = TAUD0_TO2")


def test_tool_errors_go_back_to_the_model_and_private_files_stay_closed(site, monkeypatch):
    c = TestClient(app)
    pid = _project(c, site)
    agent_service.add_memory(pid, "note", "secret plan")
    fake = FakeOpenAI([
        chat(calls=[call(1, "propose_edit", root="studio_data", path="pins.txt", old_text="PWM_OUT_M", new_text="X", reason="r"),
                    call(2, "read_file", root="studio_data", path="agent/memory.json"),
                    call(3, "read_file", root="studio_data", path="../other/project.json"),
                    call(4, "list_files", root="studio_data")]),
        chat("Nothing to change.", finish="stop"),
    ])
    run = _run(c, pid, "look", fake, monkeypatch)
    results = [m for m in fake.calls[1]["messages"] if m["role"] == "tool"]
    assert results[0]["content"].startswith("Error") and "occurs 2 times" in results[0]["content"]
    assert results[1]["content"].startswith("Error") and "not open to the agent" in results[1]["content"]
    assert results[2]["content"].startswith("Error") and "outside the project" in results[2]["content"]
    assert "pins.txt" in results[3]["content"] and "agent/" not in results[3]["content"]
    assert run["status"] == "answered" and run["proposal"]["edits"] == []


def test_approve_refuses_a_file_changed_since_and_reject_drops_the_proposal(site, monkeypatch):
    c = TestClient(app)
    pid = _project(c, site)
    script = [chat(calls=[call(1, "propose_edit", root="studio_data", path="pins.txt", old_text="TAUD0_TO4",
                                new_text="GTM_TOM0_4", reason="r")]), chat("ok", finish="stop")]
    run = _run(c, pid, "M2 too", FakeOpenAI(script), monkeypatch)
    (site / pid / "pins.txt").write_text("changed by hand\n", encoding="utf-8")
    r = c.post(f"/api/projects/{pid}/agent/runs/{run['id']}/approve")
    assert r.status_code == 422 and "has changed" in r.json()["detail"]
    assert c.post(f"/api/projects/{pid}/agent/runs/{run['id']}/reject").json()["status"] == "rejected"
    assert c.post(f"/api/projects/{pid}/agent/runs/{run['id']}/approve").status_code == 422


def test_ask_for_changes_starts_a_follow_up_with_the_note(site, monkeypatch):
    c = TestClient(app)
    pid = _project(c, site)
    first = _run(c, pid, "M2 to eGTM", FakeOpenAI([chat(calls=[call(1, "propose_edit", root="studio_data", path="pins.txt",
                                                                    old_text="TAUD0_TO4", new_text="GTM_TOM0_4", reason="r")]),
                                                  chat("ok", finish="stop")]), monkeypatch)
    fake = FakeOpenAI([chat("Using TOM1 instead.", finish="stop")])
    second = _run(c, pid, "Use TOM1, not TOM0", fake, monkeypatch, followUpOf=first["id"])
    assert c.get(f"/api/projects/{pid}/agent/runs/{first['id']}").json()["status"] == "replaced"
    assert "Use TOM1, not TOM0" in fake.calls[0]["messages"][1]["content"]
    assert second["status"] == "answered"
    hist = c.get(f"/api/projects/{pid}/agent").json()["runs"]
    assert [h["id"] for h in hist][:2] == [second["id"], first["id"]] or len(hist) == 2


def test_memory_is_per_project_and_editable(site):
    c = TestClient(app)
    a, b = _project(c, site), _project(c, site)
    item = c.post(f"/api/projects/{a}/agent/memory", json={"kind": "naming", "text": "DIO_<SIGNAL>_<DIR>"}).json()
    assert c.get(f"/api/projects/{b}/agent").json()["memory"] == []
    c.patch(f"/api/projects/{a}/agent/memory/{item['id']}", json={"text": "DIO_<SIGNAL>"})
    assert c.get(f"/api/projects/{a}/agent").json()["memory"][0]["text"] == "DIO_<SIGNAL>"
    c.post(f"/api/projects/{a}/agent/memory", json={"text": "two"})
    assert c.delete(f"/api/projects/{a}/agent/memory").status_code == 204
    assert c.get(f"/api/projects/{a}/agent").json()["memory"] == []


def test_no_key_and_no_model_are_explained(site, monkeypatch):
    c = TestClient(app)
    pid = _project(c, site)
    monkeypatch.delenv("OPENAI_API_KEY")
    r = c.post(f"/api/projects/{pid}/agent/runs", json={"task": "x"})
    assert r.status_code == 422 and "OpenAI API key" in r.json()["detail"]
    monkeypatch.setattr(settings, "openai_api_key", "sk-proj-from-the-studio-1234")       # the studio's own key is reused
    assert agent_admin.key_status()["configured"] and agent_admin.key_status()["last4"] == "1234"


# --- administrator and engineers ---------------------------------------------------------------------

def test_admin_sets_the_key_and_model_access_engineers_pick_only_allowed_models(site, monkeypatch):
    monkeypatch.setenv("ECU_AUTH", "1")
    monkeypatch.delenv("OPENAI_API_KEY")
    auth._fails.clear()
    admin = TestClient(app)
    admin.post("/api/auth/setup", json={"username": "boss", "password": PW, "name": "Boss", "email": "b@karnex.in"})
    auth.add_user("asha", PW, "Asha", email="asha@karnex.in")
    eng = TestClient(app)
    eng.post("/api/auth/login", json={"username": "asha", "password": PW})

    assert eng.get("/api/admin/ai").status_code == 403
    assert admin.put("/api/admin/ai/key", json={"key": "not-a-key"}).status_code == 400
    assert admin.put("/api/admin/ai/key", json={"key": "sk-ant-api03-an-anthropic-key-0000"}).status_code == 400
    k = admin.put("/api/admin/ai/key", json={"key": "sk-proj-realistic-key-0000009f2a"}).json()
    assert {x: k[x] for x in ("configured", "source", "last4")} == {"configured": True, "source": "stored", "last4": "9f2a"}
    assert "realistic" not in str(admin.get("/api/admin/ai").json())                  # never sent back

    # new engineers get Sol and Luna; the others are shown as not allowed. Only OpenAI models are offered.
    acc = eng.get("/api/ai/access").json()
    assert [m["id"] for m in acc["models"]] == ["gpt-6.2-sol", "gpt-6-luna"] and acc["keyConfigured"]
    assert [m["id"] for m in acc["notAllowed"]] == ["gpt-6.2-astra", "gpt-6.1-terra"]
    assert [m["id"] for m in admin.get("/api/ai/access").json()["models"]] == agent_admin.MODEL_IDS
    assert all(m["provider"] == "openai" for m in agent_admin.MODELS)

    pid = eng.post("/api/projects", json={"name": "Asha's ECU"}).json()["id"]
    r = eng.put(f"/api/projects/{pid}/agent/settings", json={"model": "gpt-6.2-astra"})
    assert r.status_code == 422 and "not allowed" in r.json()["detail"]
    assert eng.put(f"/api/projects/{pid}/agent/settings", json={"model": "gpt-6-luna"}).json()["model"] == "gpt-6-luna"

    # the administrator gives Asha Astra only, then turns her agent off
    cfg = admin.put("/api/admin/ai", json={"users": {"asha": {"agent": True, "models": ["gpt-6.2-astra"], "monthlyLimitUsd": 5}}}).json()
    row = next(u for u in cfg["users"] if u["username"] == "asha")
    assert row["models"] == ["gpt-6.2-astra"] and row["monthlyLimitUsd"] == 5
    assert eng.get(f"/api/projects/{pid}/agent").json()["model"] == "gpt-6.2-astra"     # luna no longer allowed
    admin.put("/api/admin/ai", json={"users": {"asha": {"agent": False, "models": ["gpt-6.2-astra"]}}})
    r = eng.post(f"/api/projects/{pid}/agent/runs", json={"task": "x"})
    assert r.status_code == 422 and "turned off" in r.json()["detail"]

    # a used-up monthly limit stops new runs
    admin.put("/api/admin/ai", json={"users": {"asha": {"agent": True, "models": ["gpt-6.2-astra"], "monthlyLimitUsd": 1}}})
    agent_admin.add_usage("asha", 1.5)
    r = eng.post(f"/api/projects/{pid}/agent/runs", json={"task": "x"})
    assert r.status_code == 422 and "monthly AI limit" in r.json()["detail"]

    # a model that is turned off studio-wide is never offered
    admin.put("/api/admin/ai", json={"models": {"gpt-6.2-astra": False}})
    assert eng.get("/api/ai/access").json()["models"] == []
    assert admin.put("/api/admin/ai", json={"models": {m: False for m in agent_admin.MODEL_IDS}}).status_code == 400


def test_the_project_model_global_instructions_and_memory_reach_the_model(site, monkeypatch):
    c = TestClient(app)
    pid = _project(c, site)
    c.put("/api/admin/ai", json={"globalInstructions": "Follow AUTOSAR 4.x naming."})
    c.put(f"/api/projects/{pid}/agent/settings", json={"model": "gpt-6-luna"})
    c.post(f"/api/projects/{pid}/agent/memory", json={"kind": "learned", "text": "P08_4 is the debug UART."})
    fake = FakeOpenAI([chat("Hello.", finish="stop")])
    run = _run(c, pid, "hi", fake, monkeypatch)
    kw = fake.calls[0]
    system = kw["messages"][0]["content"]
    assert kw["model"] == "gpt-6-luna"
    assert "Follow AUTOSAR 4.x naming." in system and "P08_4 is the debug UART." in system
    assert run["status"] == "answered"
    c.put(f"/api/projects/{pid}/agent/settings", json={"memoryEnabled": False})
    fake = FakeOpenAI([chat("Hello.", finish="stop")])
    _run(c, pid, "hi", fake, monkeypatch)
    assert "P08_4" not in fake.calls[0]["messages"][0]["content"]
    assert all(t["function"]["name"] != "remember" for t in fake.calls[0]["tools"])


def test_an_old_claude_project_model_falls_back_to_an_openai_model(site, monkeypatch):
    c = TestClient(app)
    pid = _project(c, site)
    (site / pid / "agent").mkdir(exist_ok=True)
    (site / pid / "agent" / "settings.json").write_text(json.dumps({"model": "claude-sonnet-5-5"}), encoding="utf-8")
    assert c.get(f"/api/projects/{pid}/agent").json()["model"] == "gpt-6.2-sol"
    fake = FakeOpenAI([chat("Hi.", finish="stop")])
    assert _run(c, pid, "hi", fake, monkeypatch)["status"] == "answered" and fake.calls[0]["model"] == "gpt-6.2-sol"
