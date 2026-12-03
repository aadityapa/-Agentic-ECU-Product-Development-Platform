"""Real OpenAI provider. Used only when OPENAI_API_KEY is configured and the
openai SDK is installed. The key is read server-side from the environment and
never leaves the backend (rule 3). AI output is validated before use (rule 5):
anything malformed falls back to empty structures rather than being trusted.
"""
from __future__ import annotations

import json

from app.ai import injection_guard, prompt_templates
from app.core.config import settings
from app.core.ids import new_analysis_id, new_statement_id
from app.models.analysis import (
    AnalysisResult,
    Clarification,
    EcuIdentification,
    ParamSuggestion,
    RequirementClass,
    Statement,
    StatementFlag,
)
from app.models.document import ExtractedUnit
from app.models.ecu_build import (
    EcuCategory,
    EcuExpansion,
    EcuItem,
    EcuRefinement,
    L1Requirement,
    PlatformOption,
    PlatformRecommendation,
    RefineField,
    RefineSegment,
)


class OpenAIProvider:
    name = "openai"

    def __init__(self) -> None:
        if not settings.openai_api_key:
            raise RuntimeError("OPENAI_API_KEY not configured")
        from openai import OpenAI  # imported lazily; may be absent

        self._client = OpenAI(
            api_key=settings.openai_api_key,
            timeout=settings.openai_timeout,
            # Don't silently retry a timeout 2x (SDK default) — that turns one
            # slow call into a multi-minute hang. Surface it after one attempt.
            max_retries=0,
        )
        self.model = settings.openai_model
        self.fallback_model = settings.openai_fallback_model
        self.reasoning_effort = settings.openai_reasoning_effort
        self.last_request = ""
        self.last_response = ""

    def analyze(self, project_id: str, units: list[ExtractedUnit]) -> AnalysisResult:
        wrapped = injection_guard.wrap_untrusted([u.content for u in units])
        raw = self._chat(prompt_templates.build_messages(wrapped))
        return _parse(project_id, raw, units, self.name, self.model)

    def expand_ecu(
        self, project_id: str, ecu_type: str, segment: str | None,
        units: list[ExtractedUnit],
    ) -> EcuExpansion:
        wrapped = injection_guard.wrap_untrusted([u.content for u in units])
        raw = self._chat(prompt_templates.build_expand_messages(ecu_type, segment, wrapped))
        return _parse_expansion(project_id, ecu_type, segment, raw, self.name, self.model)

    def refine_ecu(
        self, project_id: str, ecu_type: str, selected: list[dict],
    ) -> EcuRefinement:
        raw = self._chat(prompt_templates.build_refine_messages(
            ecu_type, prompt_templates.compact_json(selected)))
        return _parse_refinement(project_id, ecu_type, raw, self.name, self.model)

    def recommend_platform(
        self, project_id: str, ecu_type: str, context: dict,
    ) -> PlatformRecommendation:
        raw = self._chat(prompt_templates.build_platform_messages(
            ecu_type, prompt_templates.compact_json(context)))
        return _parse_platform(project_id, ecu_type, raw, self.name, self.model)

    # -- shared request path ------------------------------------------------
    def _chat(self, messages: list[dict], effort: str | None = None, timeout: float | None = None,
              knowledge: bool = True) -> str:
        """JSON answer. `effort` and `timeout` override the configured ones for
        short interactive calls; `knowledge=False` leaves the IDE notes out."""
        # give the model what was read from the installed IDE (S32 Design Studio)
        try:
            from app.services.ide_knowledge import for_messages

            if knowledge:
                messages = for_messages(messages)
        except Exception:  # noqa: BLE001
            pass
        kwargs: dict = {
            "model": self.model,
            "messages": messages,
            "response_format": {"type": "json_object"},
        }
        reasoning = _is_reasoning_model(self.model)
        if reasoning:
            effort = _effort_for(self.model, effort or self.reasoning_effort)
            if effort:
                kwargs["reasoning_effort"] = effort
        else:
            kwargs["temperature"] = 0

        self.last_request = json.dumps(
            {
                "endpoint": "POST /v1/chat/completions",
                "reasoningModel": reasoning,
                **{k: v for k, v in kwargs.items() if k != "messages"},
                "temperature": kwargs.get("temperature", "(default — omitted for reasoning model)"),
                "messages": messages,
            },
            indent=2,
        )[:8000]

        resp = self._create(kwargs, self._client.with_options(timeout=timeout) if timeout else None)
        raw = resp.choices[0].message.content or "{}"
        self.last_response = raw[:8000]
        return raw

    def chat_text(self, messages: list[dict]) -> str:
        """A written answer (not JSON) for the assistant chat. The caller has
        already put the knowledge passages into the messages."""
        kwargs: dict = {"model": self.model, "messages": messages}
        reasoning = _is_reasoning_model(self.model)
        self.last_effort = None
        if reasoning:
            effort = _effort_for(self.model, settings.openai_chat_reasoning_effort or self.reasoning_effort)
            if effort:
                kwargs["reasoning_effort"] = effort
                self.last_effort = effort
        else:
            kwargs["temperature"] = 0.2
        self.last_request = json.dumps({"endpoint": "POST /v1/chat/completions", "model": self.model,
                                        "messages": messages}, indent=2)[:8000]
        # deep reasoning takes minutes: its own, longer time limit
        resp = self._create(kwargs, self._client.with_options(timeout=settings.openai_chat_timeout))
        raw = (resp.choices[0].message.content or "").strip()
        self.last_response = raw[:8000]
        return raw

    def _create(self, kwargs: dict, client=None):
        client = client or self._client
        attempt = dict(kwargs)
        optional = ("temperature", "response_format", "top_p", "reasoning_effort")
        while True:
            try:
                return client.chat.completions.create(**attempt)
            except Exception as e:  # noqa: BLE001
                msg = str(e).lower()
                unsupported = any(
                    s in msg for s in ("unsupported", "not supported", "does not support")
                )
                # an effort level this model does not have (xhigh, max): step down, do not give up thinking
                eff = attempt.get("reasoning_effort")
                if eff in _EFFORT_DOWN and "reasoning" in msg and (unsupported or "invalid" in msg or "must be" in msg):
                    attempt["reasoning_effort"] = _EFFORT_DOWN[eff]
                    if hasattr(self, "last_effort") and self.last_effort == eff:
                        self.last_effort = _EFFORT_DOWN[eff]
                    continue
                dropped = next(
                    (p for p in optional if p in attempt and p in msg and unsupported),
                    None,
                )
                if dropped is not None:
                    attempt.pop(dropped)
                    continue
                # The key has no access to the chosen model (or it was retired):
                # answer with the fallback model instead of failing the step.
                fallback = getattr(self, "fallback_model", None)
                if fallback and attempt.get("model") != fallback and _is_model_access_error(msg):
                    import logging

                    logging.getLogger("ecu.ai").warning(
                        "Model '%s' is not available to this key; using fallback '%s'.",
                        attempt.get("model"), fallback)
                    attempt["model"] = fallback
                    self.model = fallback          # so logs and results name the model that answered
                    if "reasoning_effort" in attempt:
                        eff = _effort_for(fallback, attempt["reasoning_effort"])
                        if eff:
                            attempt["reasoning_effort"] = eff
                    continue
                raise


def _gpt_generation(model: str) -> int:
    """'gpt-6.2-astra' -> 6, 'gpt-5.6-sol' -> 5, anything else -> 0."""
    import re

    m = re.match(r"^gpt-(\d+)", (model or "").lower())
    return int(m.group(1)) if m else 0


def _is_reasoning_model(model: str) -> bool:
    """GPT-5 and every later GPT generation (GPT-6 Astra / Sol / Luna / Terra),
    plus the o-series, are reasoning models: no `temperature`, optional effort."""
    m = (model or "").lower()
    return _gpt_generation(m) >= 5 or m.startswith(("o1", "o3", "o4")) or "reasoning" in m


def _effort_for(model: str, effort: str | None) -> str | None:
    """Reasoning effort the model will accept. GPT-6 Astra and the GPT-6.2
    models reject `none` (and have no `minimal`), so those become `low`."""
    e = (effort or "").strip().lower() or None
    if e in ("none", "minimal") and _gpt_generation(model) >= 6:
        return "low"
    return e


_EFFORT_DOWN = {"max": "xhigh", "xhigh": "high"}


def _is_model_access_error(msg: str) -> bool:
    return "model" in msg and any(
        s in msg for s in ("does not exist", "not found", "do not have access",
                           "not have access", "model_not_found", "deprecated"))


# ------------------------------- analyze parse -------------------------------
def _parse(project_id, raw, units, provider, model) -> AnalysisResult:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        data = {}

    ecu_raw = data.get("ecuIdentification", {}) or {}
    ecu = EcuIdentification(
        recommended=ecu_raw.get("recommended"),
        confidence=_clamp(ecu_raw.get("confidence", 0.0)),
        evidence=list(ecu_raw.get("evidence", []) or []),
        alternatives=list(ecu_raw.get("alternatives", []) or []),
        questions=list(ecu_raw.get("questions", []) or []),
        lowConfidence=bool(ecu_raw.get("lowConfidence", True)),
    )
    valid_class = {c.value for c in RequirementClass}
    valid_flags = {f.value for f in StatementFlag}
    statements: list[Statement] = []
    for s in data.get("statements", []) or []:
        text = str(s.get("text", "")).strip()
        if not text:
            continue
        cls = s.get("classification", "functional")
        flags = [f for f in (s.get("flags") or []) if f in valid_flags]
        suggestion = str(s.get("suggestion", "") or "").strip() or None
        statements.append(Statement(
            id=new_statement_id(), text=text,
            sourceRefs=[u.sourceRef for u in units[:1]],
            classification=RequirementClass(cls if cls in valid_class else "functional"),
            flags=[StatementFlag(f) for f in flags], suggestion=suggestion,
        ))
    return AnalysisResult(
        id=new_analysis_id(), projectId=project_id, provider=provider, model=model,
        ecuIdentification=ecu, statements=statements,
        clarifications=_parse_clarifications(data, ecu),
        parameters=_parse_parameters(data),
    )


def _parse_clarifications(data, ecu) -> list[Clarification]:
    out, seen = [], set()
    for c in data.get("clarifications", []) or []:
        q = str(c.get("question", "") or "").strip()
        if not q:
            continue
        seen.add(q)
        out.append(Clarification(
            question=q, suggestedAnswer=str(c.get("suggestedAnswer", "") or "").strip(),
            rationale=(str(c.get("rationale", "") or "").strip() or None)))
    for q in ecu.questions:
        if q and q not in seen:
            out.append(Clarification(question=q, suggestedAnswer=""))
    return out


def _parse_parameters(data) -> list[ParamSuggestion]:
    out = []
    for p in data.get("parameters", []) or []:
        fid = str(p.get("fieldId", "") or "").strip()
        if not fid or "value" not in p:
            continue
        out.append(ParamSuggestion(
            fieldId=fid, value=p.get("value"),
            confidence=_clamp(p.get("confidence", 0.5)),
            rationale=(str(p.get("rationale", "") or "").strip() or None)))
    return out


# ------------------------------- expand parse -------------------------------
def _parse_expansion(project_id, ecu_type, segment, raw, provider, model) -> EcuExpansion:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        data = {}
    categories: list[EcuCategory] = []
    for ci, c in enumerate(data.get("categories", []) or []):
        cid = str(c.get("id", "") or "").strip().lower() or f"cat{ci}"
        label = str(c.get("label", "") or cid.title()).strip()
        items: list[EcuItem] = []
        for ii, it in enumerate(c.get("items", []) or []):
            name = str(it.get("name", "") or "").strip()
            if not name:
                continue
            rec = bool(it.get("recommended", True))
            items.append(EcuItem(
                id=f"{cid}.{ii}", name=name, quantity=_int_or_none(it.get("quantity")),
                detail=(str(it.get("detail", "") or "").strip() or None),
                recommended=rec, selected=rec,
                rationale=(str(it.get("rationale", "") or "").strip() or None)))
        if items:
            categories.append(EcuCategory(
                id=cid, label=label, multiSelect=bool(c.get("multiSelect", True)), items=items))
    return EcuExpansion(
        projectId=project_id, ecuType=str(data.get("ecuType") or ecu_type),
        segment=(data.get("segment") or segment), provider=provider, model=model,
        categories=categories)


# ------------------------------- refine parse -------------------------------
def _parse_refinement(project_id, ecu_type, raw, provider, model) -> EcuRefinement:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        data = {}
    valid_types = {"text", "number", "boolean", "select"}
    segments: list[RefineSegment] = []
    for si, s in enumerate(data.get("segments", []) or []):
        sid = str(s.get("id", "") or "").strip().lower() or f"seg{si}"
        label = str(s.get("label", "") or sid.title()).strip()
        fields: list[RefineField] = []
        for fi, f in enumerate(s.get("fields", []) or []):
            flabel = str(f.get("label", "") or "").strip()
            if not flabel:
                continue
            ftype = str(f.get("type", "text")).strip().lower()
            fields.append(RefineField(
                id=f"{sid}.{fi}", label=flabel,
                type=ftype if ftype in valid_types else "text",
                value=f.get("value"),
                options=[str(o) for o in (f.get("options") or [])],
                unit=(str(f.get("unit", "") or "").strip() or None),
                rationale=(str(f.get("rationale", "") or "").strip() or None)))
        if fields:
            segments.append(RefineSegment(id=sid, label=label, fields=fields))
    return EcuRefinement(
        projectId=project_id, ecuType=ecu_type, provider=provider, model=model,
        segments=segments)


# ------------------------------ platform parse ------------------------------
def _parse_platform(project_id, ecu_type, raw, provider, model) -> PlatformRecommendation:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        data = {}

    def opts(key, default_kind):
        out = []
        for i, o in enumerate(data.get(key, []) or []):
            name = str(o.get("name", "") or "").strip()
            if not name:
                continue
            rec = bool(o.get("recommended", True))
            out.append(PlatformOption(
                id=f"{default_kind}.{i}", name=name,
                kind=str(o.get("kind", default_kind) or default_kind).strip().lower(),
                detail=(str(o.get("detail", "") or "").strip() or None),
                rationale=(str(o.get("rationale", "") or "").strip() or None),
                recommended=rec, selected=rec))
        return out

    l1: list[L1Requirement] = []
    for i, r in enumerate(data.get("l1Requirements", []) or []):
        text = str(r.get("text", "") or "").strip()
        if not text:
            continue
        l1.append(L1Requirement(
            id=f"L1-{i+1:03d}", text=text,
            category=(str(r.get("category", "") or "").strip() or None)))

    return PlatformRecommendation(
        projectId=project_id, ecuType=ecu_type, provider=provider, model=model,
        controllers=opts("controllers", "controller"),
        toolchain=opts("toolchain", "other"),
        l1Requirements=l1)


def _int_or_none(v):
    try:
        if v is None or isinstance(v, bool):
            return None
        return int(v)
    except (TypeError, ValueError):
        return None


def _clamp(v) -> float:
    try:
        return max(0.0, min(1.0, float(v)))
    except (TypeError, ValueError):
        return 0.0
