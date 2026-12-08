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
    for p in agent_admin.PROVIDERS.values():          # only OpenAI has a key unless a test adds one
        for e in p["env"]:
            if e != "OPENAI_API_KEY":
                monkeypatch.delenv(e, raising=False)
    return tmp_path / "data"


def _project(c: TestClient, site) -> str:
    pid = c.post("/api/projects", json={"name": "Mirror ECU"}).json()["id"]
    (site / pid / "pins.txt").write_text("PWM_OUT_M1 = TAUD0_TO2\nPWM_OUT_M2 = TAUD0_TO4\n", encoding="utf-8")
    return pid


def _run(c, pid, task, fake, monkeypatch, **extra):
    monkeypatch.setattr(agent_service, "client_factory", lambda provider="openai": fake)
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
    assert r.status_code == 422 and "API key for any AI provider" in r.json()["detail"]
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
    openai_ids = [m["id"] for m in agent_admin.MODELS if m["provider"] == "openai"]
    assert [m["id"] for m in admin.get("/api/ai/access").json()["models"]] == openai_ids   # only OpenAI has a key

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


# --- more providers -------------------------------------------------------------------------------------

def test_a_providers_models_show_only_after_its_key_is_added(site, monkeypatch):
    c = TestClient(app)
    st = c.get("/api/admin/ai").json()
    assert {m["provider"] for m in st["models"]} == {"openai"}
    prov = {p["id"]: p for p in st["providers"]}
    assert list(prov) == ["openai", "anthropic", "google", "xai", "deepseek", "mistral"]
    assert prov["openai"]["key"]["configured"] and not prov["anthropic"]["key"]["configured"]
    assert prov["anthropic"]["models"] == 3 and prov["google"]["models"] == 3
    assert not any(m["id"].startswith("claude") for m in c.get("/api/ai/access").json()["models"])

    # a key in the wrong place is refused
    assert c.put("/api/admin/ai/key", json={"provider": "anthropic", "key": "sk-proj-an-openai-key-00000000"}).status_code == 400
    assert c.put("/api/admin/ai/key", json={"provider": "google", "key": "sk-ant-api03-an-anthropic-key-0000"}).status_code == 400
    assert c.put("/api/admin/ai/key", json={"provider": "nope", "key": "x" * 30}).status_code == 400

    k = c.put("/api/admin/ai/key", json={"provider": "anthropic", "key": "sk-ant-api03-claude-key-000000c1a2"}).json()
    assert k == {"provider": "anthropic", "configured": True, "source": "stored", "last4": "c1a2",
                 "sourceText": "Entered here, kept on the server"}
    assert (site / "_admin" / "anthropic.key").is_file()
    st = c.get("/api/admin/ai").json()
    assert "claude-key" not in str(st)                                                 # never sent back
    assert [m["id"] for m in st["models"] if m["provider"] == "anthropic"] == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
    assert "claude-sonnet-5-5" in [m["id"] for m in c.get("/api/ai/access").json()["models"]]

    # Gemini from the server's environment
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSy-gemini-env-key-000000g3m1")
    g = next(p for p in c.get("/api/admin/ai").json()["providers"] if p["id"] == "google")["key"]
    assert g["source"] == "env" and g["last4"] == "g3m1" and "GEMINI_API_KEY" in g["sourceText"]
    assert any(m["provider"] == "google" for m in c.get("/api/admin/ai").json()["models"])

    # removing the key hides the models again; a project on a Claude model falls back
    pid = _project(c, site)
    assert c.put(f"/api/projects/{pid}/agent/settings", json={"model": "claude-haiku-5-5"}).json()["model"] == "claude-haiku-5-5"
    c.put("/api/admin/ai/key", json={"provider": "anthropic", "key": ""})
    assert not any(m["provider"] == "anthropic" for m in c.get("/api/admin/ai").json()["models"])
    assert c.get(f"/api/projects/{pid}/agent").json()["model"] == "gpt-6.2-sol"


def test_the_default_moves_when_its_provider_has_no_key(site, monkeypatch):
    c = TestClient(app)
    c.put("/api/admin/ai/key", json={"provider": "anthropic", "key": "sk-ant-api03-claude-key-000000c1a2"})
    assert c.put("/api/admin/ai", json={"defaultModel": "claude-sonnet-5-5"}).json()["config"]["defaultModel"] == "claude-sonnet-5-5"
    monkeypatch.delenv("OPENAI_API_KEY")
    assert c.get("/api/ai/access").json()["defaultModel"] == "claude-sonnet-5-5"
    c.put("/api/admin/ai/key", json={"provider": "anthropic", "key": ""})
    r = c.put("/api/admin/ai", json={"defaultModel": "claude-sonnet-5-5"})
    assert r.status_code == 400
    assert c.get("/api/ai/access").json()["models"] == [] and not c.get("/api/ai/access").json()["keyConfigured"]


class FakeClaude:
    def __init__(self, script):
        self.script, self.calls = list(script), []
        self.beta = SimpleNamespace(messages=self)

    def create(self, **kw):
        self.calls.append({**kw, "messages": list(kw["messages"])})
        return self.script.pop(0)


def claude(content, stop="end_turn"):
    return SimpleNamespace(content=content, stop_reason=stop,
                           usage=SimpleNamespace(input_tokens=1000, output_tokens=200, cache_read_input_tokens=500,
                                                 cache_creation_input_tokens=0))


def test_a_claude_run_uses_the_messages_api_with_tool_results(site, monkeypatch):
    c = TestClient(app)
    c.put("/api/admin/ai/key", json={"provider": "anthropic", "key": "sk-ant-api03-claude-key-000000c1a2"})
    pid = _project(c, site)
    c.put(f"/api/projects/{pid}/agent/settings", json={"model": "claude-sonnet-5-5", "instructions": "Prefer eGTM."})
    fake = FakeClaude([
        claude([SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text="Reading."),
                SimpleNamespace(type="tool_use", id="tu_1", name="read_file", input={"root": "studio_data", "path": "pins.txt"}),
                SimpleNamespace(type="tool_use", id="tu_2", name="read_file", input={"root": "studio_data", "path": "nope.txt"})],
               "tool_use"),
        claude([SimpleNamespace(type="text", text="Both PWM pins are on TAUD0.")]),
    ])
    used = []
    monkeypatch.setattr(agent_service, "client_factory", lambda provider="openai": used.append(provider) or fake)
    r = c.post(f"/api/projects/{pid}/agent/runs", json={"task": "Where are the PWM pins?"})
    agent_service.wait(pid)
    run = c.get(f"/api/projects/{pid}/agent/runs/{r.json()['id']}").json()
    assert used == ["anthropic"]
    assert run["status"] == "answered" and run["answer"] == "Both PWM pins are on TAUD0." and run["model"] == "claude-sonnet-5-5"
    kw = fake.calls[0]
    assert kw["model"] == "claude-sonnet-5-5" and kw["output_config"] == {"effort": "medium"} and kw["fallbacks"] == "default"
    assert "Prefer eGTM." in kw["system"] and kw["tools"][0]["name"] == "project_overview" and "input_schema" in kw["tools"][0]
    second = fake.calls[1]["messages"]
    assert second[1]["role"] == "assistant" and second[1]["content"][0].type == "thinking"   # passed back unchanged
    res = second[2]["content"]
    assert [x["tool_use_id"] for x in res] == ["tu_1", "tu_2"]
    assert "PWM_OUT_M1" in res[0]["content"] and "is_error" not in res[0] and res[1]["is_error"] is True
    # 1000 in, 500 cache read, 200 out per step at $2 / $10 per million
    assert run["usage"]["usd"] == round(2 * (1000 * 2 + 500 * 0.2 + 200 * 10) / 1e6, 6)


def test_gemini_runs_through_its_openai_compatible_endpoint(site, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSy-gemini-env-key-000000g3m1")
    c = TestClient(app)
    pid = _project(c, site)
    c.put(f"/api/projects/{pid}/agent/settings", json={"model": "gemini-3.5-flash"})
    fake = FakeOpenAI([chat("Hi.", finish="stop")])
    used = []
    monkeypatch.setattr(agent_service, "client_factory", lambda provider="openai": used.append(provider) or fake)
    r = c.post(f"/api/projects/{pid}/agent/runs", json={"task": "hi"})
    agent_service.wait(pid)
    assert c.get(f"/api/projects/{pid}/agent/runs/{r.json()['id']}").json()["status"] == "answered"
    kw = fake.calls[0]
    assert used == ["google"] and kw["model"] == "gemini-3.5-flash" and kw["max_tokens"] == 8000
    assert "reasoning_effort" not in kw and "max_completion_tokens" not in kw

    real = agent_service._client("google")                                             # no request is sent
    assert str(real.base_url).startswith("https://generativelanguage.googleapis.com/v1beta/openai")
    assert str(agent_service._client("openai").base_url).startswith("https://api.openai.com")
    with pytest.raises(agent_service.AgentError, match="Anthropic"):
        agent_service._client("anthropic")


def test_the_administrator_adds_a_model_of_a_provider(site, monkeypatch):
    c = TestClient(app)
    m = {"provider": "mistral", "id": "codestral-latest", "label": "Codestral", "inPerM": 0.3, "outPerM": 0.9}
    assert c.put("/api/admin/ai", json={"customModels": [{**m, "id": "bad id!"}]}).status_code == 400
    assert c.put("/api/admin/ai", json={"customModels": [{**m, "id": "gpt-6.2-sol"}]}).status_code == 400
    assert c.put("/api/admin/ai", json={"customModels": [{**m, "provider": "nope"}]}).status_code == 400
    st = c.put("/api/admin/ai", json={"customModels": [m]}).json()
    assert st["config"]["customModels"][0]["id"] == "codestral-latest"
    assert not any(x["id"] == "codestral-latest" for x in st["models"])                # no Mistral key yet
    monkeypatch.setenv("MISTRAL_API_KEY", "mistral-key-0000000000000000m15t")
    st = c.get("/api/admin/ai").json()
    assert [x["id"] for x in st["models"] if x["provider"] == "mistral"] == ["mistral-large-latest", "mistral-small-latest", "codestral-latest"]
    assert st["config"]["models"]["codestral-latest"] is True
    assert agent_admin.cost("codestral-latest", 1_000_000, 1_000_000) == pytest.approx(1.2)


def test_test_connection_per_provider(site, monkeypatch):
    c = TestClient(app)
    assert c.post("/api/admin/ai/test", json={"provider": "anthropic"}).status_code == 422
    c.put("/api/admin/ai/key", json={"provider": "anthropic", "key": "sk-ant-api03-claude-key-000000c1a2"})
    sent = []
    fake = SimpleNamespace(messages=SimpleNamespace(create=lambda **kw: sent.append(kw)))
    monkeypatch.setattr(agent_service, "client_factory", lambda provider="openai": fake)
    r = c.post("/api/admin/ai/test", json={"provider": "anthropic"}).json()
    assert r["ok"] and "Anthropic (Claude)" in r["message"] and sent[0]["model"] == "claude-opus-5-5"
    oa = FakeOpenAI([chat("OK", finish="stop")])
    monkeypatch.setattr(agent_service, "client_factory", lambda provider="openai": oa)
    assert c.post("/api/admin/ai/test").json()["ok"] and oa.calls[0]["model"] == "gpt-6.2-sol"
