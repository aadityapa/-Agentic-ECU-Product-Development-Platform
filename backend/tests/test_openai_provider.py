"""Model handling in the OpenAI provider: no network, the client is faked."""
from __future__ import annotations

import pytest

from app.ai.openai_provider import (
    OpenAIProvider,
    _effort_for,
    _is_model_access_error,
    _is_reasoning_model,
)


@pytest.mark.parametrize("model", ["gpt-6.2-astra", "gpt-6-astra", "gpt-6.2-sol", "gpt-5.6-sol", "gpt-5", "o3", "o4-mini"])
def test_gpt5_and_later_are_reasoning_models(model):
    assert _is_reasoning_model(model)


@pytest.mark.parametrize("model", ["gpt-4o", "gpt-4.1", "gpt-3.5-turbo", ""])
def test_older_models_are_not(model):
    assert not _is_reasoning_model(model)


def test_astra_never_gets_an_effort_it_rejects():
    assert _effort_for("gpt-6.2-astra", "none") == "low"
    assert _effort_for("gpt-6-astra", "minimal") == "low"
    assert _effort_for("gpt-6.2-astra", "High") == "high"
    assert _effort_for("gpt-5", "minimal") == "minimal"      # still valid there
    assert _effort_for("gpt-6.2-astra", None) is None


class _Completions:
    def __init__(self, fail_for: dict[str, str]):
        self.fail_for = fail_for
        self.calls: list[dict] = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        if kwargs["model"] in self.fail_for:
            raise RuntimeError(self.fail_for[kwargs["model"]])

        class _Msg:
            content = '{"ok": true}'

        class _Choice:
            message = _Msg()

        class _Resp:
            choices = [_Choice()]

        return _Resp()


def _provider(model, fallback=None, effort="low", fail_for=None):
    p = object.__new__(OpenAIProvider)              # skip __init__: no SDK, no key
    completions = _Completions(fail_for or {})
    p._client = type("C", (), {"chat": type("Chat", (), {"completions": completions})()})()
    p.model, p.fallback_model, p.reasoning_effort = model, fallback, effort
    p.last_request = p.last_response = ""
    return p, completions


def test_astra_request_has_effort_and_no_temperature():
    p, c = _provider("gpt-6.2-astra", effort="none")
    assert p._chat([{"role": "user", "content": "hi"}]) == '{"ok": true}'
    sent = c.calls[0]
    assert sent["model"] == "gpt-6.2-astra"
    assert sent["reasoning_effort"] == "low"
    assert "temperature" not in sent


def test_falls_back_when_the_key_cannot_use_the_model():
    p, c = _provider("gpt-6.2-astra", fallback="gpt-5.6-sol",
                     fail_for={"gpt-6.2-astra": "The model `gpt-6.2-astra` does not exist or you do not have access to it."})
    assert p._chat([{"role": "user", "content": "hi"}]) == '{"ok": true}'
    assert [k["model"] for k in c.calls] == ["gpt-6.2-astra", "gpt-5.6-sol"]
    assert p.model == "gpt-5.6-sol"                  # results name the model that answered


def test_no_fallback_configured_surfaces_the_error():
    p, _ = _provider("gpt-6.2-astra", fail_for={"gpt-6.2-astra": "model_not_found"})
    with pytest.raises(RuntimeError):
        p._chat([{"role": "user", "content": "hi"}])


def test_other_errors_do_not_trigger_the_fallback():
    p, c = _provider("gpt-6.2-astra", fallback="gpt-5.6-sol", fail_for={"gpt-6.2-astra": "Rate limit reached"})
    with pytest.raises(RuntimeError):
        p._chat([{"role": "user", "content": "hi"}])
    assert len(c.calls) == 1
    assert not _is_model_access_error("rate limit reached for model")


def test_chat_thinks_at_the_chat_effort_and_steps_down_when_a_level_is_missing(monkeypatch):
    from types import SimpleNamespace
    from app.ai import openai_provider as op

    class Completions:
        def __init__(self):
            self.calls = []

        def create(self, **kw):
            self.calls.append(dict(kw))
            if kw.get("reasoning_effort") == "xhigh":
                raise RuntimeError("Invalid value: 'xhigh'. reasoning_effort must be one of low, medium, high")
            msg = SimpleNamespace(content=" The answer. ")
            return SimpleNamespace(choices=[SimpleNamespace(message=msg)])

    comp = Completions()
    timeouts = []

    class Client:
        chat = SimpleNamespace(completions=comp)

        def with_options(self, timeout):
            timeouts.append(timeout)
            return self

    p = OpenAIProvider.__new__(OpenAIProvider)
    p._client, p.model, p.fallback_model, p.reasoning_effort = Client(), "gpt-6.2-astra", None, "low"
    monkeypatch.setattr(op.settings, "openai_chat_reasoning_effort", "xhigh")
    monkeypatch.setattr(op.settings, "openai_chat_timeout", 600.0)
    assert p.chat_text([{"role": "user", "content": "hi"}]) == "The answer."
    assert [c["reasoning_effort"] for c in comp.calls] == ["xhigh", "high"]
    assert p.last_effort == "high" and timeouts == [600.0]
    assert "response_format" not in comp.calls[0]
