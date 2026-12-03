"""Architecture AI generation — isolated from the core provider files. Reuses the
configured provider's GPT chat when OpenAI is available (so GPT-5 handling,
timeout and AI-logging are shared), otherwise falls back to a deterministic
built-in generator so the stage works offline.
"""
from __future__ import annotations

import json

from app.ai import arch_prompts
from app.ai.ai_service import get_provider
from app.models.ecu_arch import (
    ArchQuery,
    BswModule,
    ConfigParam,
    McalModule,
    PimVariable,
    PortInterface,
    RteConnection,
    Runnable,
    Swc,
)


def _run(messages):
    """Return (raw_json_or_None, provider). Uses the provider's private _chat when
    it's the real OpenAI provider; None signals 'use the mock fallback'."""
    prov = get_provider()
    if getattr(prov, "name", "mock") == "openai" and hasattr(prov, "_chat"):
        try:
            return prov._chat(messages), prov
        except Exception:
            return None, prov
    return None, prov


# ------------------------------ pre-arch queries ------------------------------
def generate_queries(context: dict):
    raw, prov = _run(arch_prompts.build_queries_messages(context))
    if raw:
        try:
            data = json.loads(raw)
            out = []
            for q in data.get("queries", []) or []:
                text = str(q.get("question", "") or "").strip()
                if not text:
                    continue
                out.append(ArchQuery(
                    question=text,
                    suggestedAnswer=str(q.get("suggestedAnswer", "") or "").strip(),
                    rationale=(str(q.get("rationale", "") or "").strip() or None)))
            return out, prov
        except json.JSONDecodeError:
            pass
    return _mock_queries(context), prov


def _mock_queries(context: dict):
    """Generic offline review: raise a query for each notably short/vague manual
    entry so the flow still gates sensibly without a key."""
    out: list[ArchQuery] = []
    manual = context.get("manualEntries") or {}
    for where, text in manual.items():
        t = str(text or "").strip()
        if t and len(t) < 25:
            out.append(ArchQuery(
                question=f"Your note for '{where}' is brief — what exactly should it drive in the architecture?",
                suggestedAnswer="Treat it as an additional requirement for that layer.",
                rationale="The manual entry is short and may need elaboration."))
    return out[:6]


# ------------------------------ architecture -------------------------------
def generate_architecture(ecu_type: str, controller: str | None, toolchain: list[str], context: dict):
    raw, prov = _run(arch_prompts.build_arch_messages(ecu_type, controller, toolchain, context))
    if raw:
        try:
            return _parse_arch(json.loads(raw), controller), prov
        except json.JSONDecodeError:
            pass
    return _mock_arch(ecu_type, controller, context), prov


def _parse_arch(data: dict, controller: str | None) -> dict:
    swcs: list[Swc] = []
    for si, s in enumerate(data.get("swcs", []) or []):
        name = str(s.get("name", "") or "").strip()
        if not name:
            continue
        runnables = [
            Runnable(
                name=str(r.get("name", "") or f"Run_{ri}").strip(),
                event=str(r.get("event", "TimingEvent") or "TimingEvent").strip(),
                periodMs=_num(r.get("periodMs")),
                description=(str(r.get("description", "") or "").strip() or None),
                logic=(str(r.get("logic", "") or "").strip() or None),
                code=(str(r.get("code", "") or "").strip() or None),
            )
            for ri, r in enumerate(s.get("runnables", []) or [])
        ]
        ports = [
            PortInterface(
                name=str(p.get("name", "") or f"Port_{pi}").strip(),
                kind=str(p.get("kind", "sender-receiver") or "sender-receiver").strip(),
                direction=str(p.get("direction", "provided") or "provided").strip(),
                elements=[str(e) for e in (p.get("elements", []) or [])],
                description=(str(p.get("description", "") or "").strip() or None),
            )
            for pi, p in enumerate(s.get("ports", []) or [])
        ]
        pim = [
            PimVariable(
                name=str(v.get("name", "") or f"pim_{vi}").strip(),
                type=str(v.get("type", "uint8") or "uint8").strip(),
                init=(str(v.get("init", "") or "").strip() or None),
                description=(str(v.get("description", "") or "").strip() or None),
            )
            for vi, v in enumerate(s.get("pim", []) or [])
        ]
        swcs.append(Swc(
            id=f"swc.{si}", name=name,
            feature=(str(s.get("feature", "") or "").strip() or None),
            kind=str(s.get("kind", "application") or "application").strip(),
            runnables=runnables, ports=ports, pim=pim,
            description=(str(s.get("description", "") or "").strip() or None),
            selected=bool(s.get("selected", True)),
            note=str(s.get("note", "") or "")))

    rte = [
        RteConnection(
            fromRef=str(c.get("fromRef", "") or "").strip(),
            toRef=str(c.get("toRef", "") or "").strip(),
            kind=str(c.get("kind", "sender-receiver") or "sender-receiver").strip(),
            description=(str(c.get("description", "") or "").strip() or None))
        for c in (data.get("rte", []) or [])
        if c.get("fromRef") and c.get("toRef")
    ]

    bsw: list[BswModule] = []
    for bi, b in enumerate(data.get("bsw", []) or []):
        name = str(b.get("name", "") or "").strip()
        if not name:
            continue
        bsw.append(BswModule(
            id=f"bsw.{bi}", name=name,
            category=str(b.get("category", "services") or "services").strip(),
            static=bool(b.get("static", True)),
            config=_params(b.get("config")),
            description=(str(b.get("description", "") or "").strip() or None),
            selected=bool(b.get("selected", True)),
            note=str(b.get("note", "") or "")))

    mcal: list[McalModule] = []
    for mi, m in enumerate(data.get("mcal", []) or []):
        name = str(m.get("name", "") or "").strip()
        if not name:
            continue
        mcal.append(McalModule(
            id=f"mcal.{mi}", name=name, controller=controller,
            config=_params(m.get("config")),
            description=(str(m.get("description", "") or "").strip() or None),
            selected=bool(m.get("selected", True)),
            note=str(m.get("note", "") or "")))

    return {"swcs": swcs, "rte": rte, "bsw": bsw, "mcal": mcal}


def _params(raw) -> list[ConfigParam]:
    out = []
    for p in (raw or []):
        name = str(p.get("name", "") or "").strip()
        if not name:
            continue
        out.append(ConfigParam(name=name, value=p.get("value"),
                               description=(str(p.get("description", "") or "").strip() or None)))
    return out


def _num(v):
    try:
        return None if v is None else float(v)
    except (TypeError, ValueError):
        return None


# ------------------------------ mock fallback -------------------------------
def _cid(text: str, fallback: str = "Swc") -> str:
    """A valid C identifier from free text: ASCII letters/digits/underscore only,
    never starting with a digit. 'Anti-lock braking' -> 'Anti_lockBraking'."""
    out = []
    for w in str(text or "").split():
        w = "".join(ch if (ch.isalnum() or ch == "_") else "" for ch in w)
        if w:
            out.append(w[0].upper() + w[1:])
    ident = "".join(out) or fallback
    if ident[0].isdigit():
        ident = "_" + ident
    return ident


def _mock_arch(ecu_type: str, controller: str | None, context: dict) -> dict:
    """Generic offline architecture derived from the selected features.

    Every runnable carries a COMPLETE, COMPILABLE C implementation (valid C
    identifiers, correct RTE wrapper usage) — a real generic closed-loop control
    algorithm (fault handling, EWMA filter, deadband, rate limit, saturation,
    state retention), not a skeleton. With an OpenAI key the real provider
    replaces this with feature-specific logic."""
    features = context.get("features") or []
    if not features:
        features = ["Core control", "Diagnostics", "Monitoring"]
    swcs: list[Swc] = []
    for i, feat in enumerate(features[:8]):
        base = _cid(feat, fallback=f"Swc{i}")
        init_code = (
            "    /* Initialise retained state and outputs to safe defaults. */\n"
            f"    *Rte_Pim_{base}_state() = 0U;\n"
            f"    (void)Rte_Write_{base}_Out_Status(0U);"
        )
        main_code = (
            "    uint16 input = 0U;\n"
            f"    uint16 prev  = *Rte_Pim_{base}_state();\n"
            f"    Std_ReturnType rc = Rte_Read_{base}_In_Signal(&input);\n"
            "    if (rc != RTE_E_OK)\n"
            "    {\n"
            "        input = prev;                       /* use last good value on read fault */\n"
            "    }\n"
            "\n"
            "    /* Low-pass filter (EWMA, alpha = 1/4) to reject sensor noise. */\n"
            "    uint16 filtered = (uint16)(((uint32)prev * 3U + (uint32)input) / 4U);\n"
            "\n"
            "    /* Deadband around the previous value to avoid output dithering. */\n"
            "    if ((filtered > prev) && ((uint16)(filtered - prev) < 2U)) { filtered = prev; }\n"
            "    if ((filtered < prev) && ((uint16)(prev - filtered) < 2U)) { filtered = prev; }\n"
            "\n"
            "    /* Rate limit the change per cycle (max 256 LSB/cycle). */\n"
            "    if (filtered > (uint16)(prev + 256U)) { filtered = (uint16)(prev + 256U); }\n"
            "    else if ((prev > 256U) && (filtered < (uint16)(prev - 256U))) { filtered = (uint16)(prev - 256U); }\n"
            "\n"
            "    /* Saturate to the valid 12-bit actuator range. */\n"
            "    if (filtered > 4095U) { filtered = 4095U; }\n"
            "\n"
            f"    *Rte_Pim_{base}_state() = filtered;              /* retain state */\n"
            f"    (void)Rte_Write_{base}_Out_Status(filtered);    /* publish result */"
        )
        swcs.append(Swc(
            id=f"swc.{i}", name=f"{base}Swc", feature=str(feat), kind="application",
            runnables=[
                Runnable(name=f"{base}_Init", event="InitEvent", description="Initialisation",
                         logic="Initialise ports, PIM and internal state to safe defaults.",
                         code=init_code),
                Runnable(name=f"{base}_Main", event="TimingEvent", periodMs=10.0,
                         description="Periodic main function",
                         logic=(f"1) Read the input signal for '{feat}'. 2) Hold last-good value on a read "
                                "fault. 3) EWMA low-pass filter. 4) Deadband to suppress dither. 5) Rate-limit "
                                "the change per cycle. 6) Saturate to the actuator range. 7) Retain state in PIM "
                                "and publish the result."),
                         code=main_code),
            ],
            ports=[
                PortInterface(name=f"{base}_In", kind="sender-receiver", direction="required", elements=["Signal"]),
                PortInterface(name=f"{base}_Out", kind="sender-receiver", direction="provided", elements=["Status"]),
            ],
            pim=[PimVariable(name=f"{base}_state", type="uint16", init="0", description="Retained state")],
            description=f"Realises '{feat}'."))

    rte = [
        RteConnection(fromRef=f"{swcs[i].name}.{swcs[i].ports[1].name}",
                      toRef=f"{swcs[i+1].name}.{swcs[i+1].ports[0].name}", kind="sender-receiver")
        for i in range(len(swcs) - 1)
    ]

    def bsw(name, cat, cfg):
        return {"name": name, "category": cat, "config": cfg}

    bsw_specs = [
        bsw("Os", "services", [("Scheduler", "priority-based"), ("Tasks", 3)]),
        bsw("EcuM", "services", [("WakeupSources", "Ignition")]),
        bsw("BswM", "services", [("Modes", "Startup/Run/Shutdown")]),
        bsw("Com", "services", [("Signals", len(swcs) * 2)]),
        bsw("PduR", "services", [("Routing", "Com<->CanIf")]),
        bsw("CanIf", "ecu_abstraction", [("Controllers", 1)]),
        bsw("CanTp", "ecu_abstraction", [("N-PDUs", 2)]),
        bsw("Dcm", "services", [("Protocol", "UDS/ISO14229")]),
        bsw("Dem", "services", [("EventMemory", 128)]),
        bsw("NvM", "services", [("Blocks", len(swcs))]),
    ]
    bsw_mods = [
        BswModule(id=f"bsw.{i}", name=s["name"], category=s["category"], static=True,
                  config=[ConfigParam(name=n, value=v) for n, v in s["config"]])
        for i, s in enumerate(bsw_specs)
    ]

    # MCAL is built from the controller datasheet profile so the ARXML keeps
    # ALL configurable options the datasheet exposes (P2). Falls back to a
    # standard MCAL set when no profile is present.
    profile = (context.get("datasheetProfile") or {}).get("peripherals") or []
    if profile:
        mcal_mods = [
            McalModule(
                id=f"mcal.{i}", name=per.get("name", f"Mcal{i}"), controller=controller,
                description=f"MCAL driver ({per.get('source', 'catalog')} sourced); all options retained.",
                config=[ConfigParam(name=str(cn), value=cv)
                        for cn, cv in (per.get("options") or {}).items()],
            )
            for i, per in enumerate(profile)
        ]
    else:
        mcal_names = [("Mcu", [("Clock", "80 MHz")]), ("Port", [("Pins", "configured")]),
                      ("Dio", [("Channels", "as needed")]), ("Adc", [("Channels", 4)]),
                      ("Pwm", [("Channels", 2)]), ("Can", [("Baudrate", "500 kbit/s")]),
                      ("Spi", [("Buses", 1)]), ("Wdg", [("Timeout", "100 ms")])]
        mcal_mods = [
            McalModule(id=f"mcal.{i}", name=n, controller=controller,
                       config=[ConfigParam(name=cn, value=cv) for cn, cv in cfg])
            for i, (n, cfg) in enumerate(mcal_names)
        ]

    return {"swcs": swcs, "rte": rte, "bsw": bsw_mods, "mcal": mcal_mods}
