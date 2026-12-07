"""ECU catalogue selection and Karnex Open ECU variant matching.

Flow: the engineer picks one ECU from the 150-entry reference catalogue; its
generic I/O need (editable) is compared against the three Karnex hardware
variants (Low / High / ABS) and the compatible one is selected.

Matching is fully deterministic — no AI — so the same ECU always yields the
same recommendation and the reasoning can be shown line by line.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from app.core.config import settings
from app.data.ecu_catalog import ALIASES, ECU_ROWS, PROFILES, SPECIALS
from app.data.karnex_variants import (
    RESOURCE_KEYS,
    RESOURCE_LABELS,
    VARIANTS,
    all_variants,
    connectors_for,
    variant_by_id,
)
from app.data.peripherals import peripherals_for
from app.models.ecu_select import (
    CustomEcu,
    CatalogEcu,
    EcuSelection,
    FunctionSuggestion,
    HardwareSetup,
    IoRequirement,
    KarnexVariant,
    MatchResult,
    ResourceCheck,
    VariantMatch,
)
from app.models.project import HistoryEventKind
from app.services import history_service
from app.services.project_service import ProjectService

_FILE = "ecu_selection.json"
_STATUS_RANK = {"full": 0, "external": 1, "partial": 2, "not_applicable": 3}


class UnknownEcu(Exception):
    """Raised when an ECU number is not in the catalogue."""


class UnknownVariant(Exception):
    """Raised when a Karnex variant id does not exist."""


def _abbr(name: str) -> str | None:
    """'BCM – Body Control Module' -> 'BCM'; 'ABS ECU' -> 'ABS'."""
    head = re.split(r"\s[–-]\s", name)[0].strip()
    m = re.match(r"^([A-Z][A-Z0-9/]{1,5})\b", head)
    return m.group(1) if m else None


# Column order of the PROFILES tuples in app/data/ecu_catalog.py.
_PROFILE_KEYS = ["di", "ai", "wss", "hsOut", "lsOut", "hbridge",
                 "can", "lin", "ethernet", "flexray", "kline"]


# ECUs whose typical profile includes PWM outputs (the profile tuples have none).
_PWM_DEFAULT = {72: 2}


def _requirement(no: int) -> IoRequirement:
    p = PROFILES[no]
    vals = dict(zip(_PROFILE_KEYS, p[:11]))
    return IoRequirement(**vals, pwmOut=_PWM_DEFAULT.get(no, 0), specials=list(p[11]))


def mcu_map(variant_id: str) -> dict[str, list[dict]]:
    """Which MCU pins serve each connector channel, from the board's HSIS MCU
    table: "kind:order" -> pins. Shared pins (an analog multiplexer) are left out."""
    from app.data.mcu_pins import S32K144_LQFP100, mcu_pins_for
    from app.generate.kstack_port import classify_signal

    out: dict[str, list[dict]] = {}
    for pin, signal, used_as, _desc, direction in mcu_pins_for(variant_id):
        direction = direction or ""
        try:
            kind, ch, role = classify_signal(signal, used_as, direction)
        except Exception:  # noqa: BLE001
            continue
        if role != "channel" or (ch == 0 and kind not in ("can", "lin")):
            continue
        pad = S32K144_LQFP100.get(int(pin), "") if variant_id == "abs" and str(pin).isdigit() else ""
        out.setdefault(f"{kind}:{ch}", []).append(
            {"mcuPin": str(pin), "pad": pad, "signal": signal, "function": used_as, "direction": direction})
    return out


def _catalog() -> list[CatalogEcu]:
    out: list[CatalogEcu] = []
    for no, cat, name, fn, app_, note, prio in ECU_ROWS:
        out.append(CatalogEcu(
            no=no, category=cat, name=name, abbr=_abbr(name),
            primaryFunction=fn or "", typicalApplication=app_ or "",
            implementationNote=note or "", priority=prio or "",
            aliases=ALIASES.get(no, []), requirement=_requirement(no)))
    return out


class EcuSelectService:
    def __init__(self, project_service: ProjectService | None = None,
                 data_dir: Path | None = None) -> None:
        self.projects = project_service or ProjectService()
        self.data_dir = data_dir or getattr(
            getattr(self.projects, "store", None), "data_dir", None) or settings.data_dir

    # ------------------------------ catalogue ------------------------------
    def catalog(self) -> list[CatalogEcu]:
        return _catalog()

    def ecu(self, no: int, custom: CustomEcu | None = None) -> CatalogEcu:
        if no == 0 and custom and custom.name.strip():
            return CatalogEcu(
                no=0, category=custom.domain.strip() or "Custom", name=custom.name.strip(),
                abbr=_abbr(custom.name.strip()), primaryFunction=custom.primaryFunction,
                typicalApplication="Defined by the engineer", priority="Custom")
        hit = next((e for e in _catalog() if e.no == no), None)
        if not hit:
            raise UnknownEcu(f"ECU #{no} is not in the catalogue.")
        return hit

    def variants(self) -> list[KarnexVariant]:
        return [KarnexVariant(**{
            **{k: v[k] for k in KarnexVariant.model_fields if k in v and k != "connectors"},
            "connectors": connectors_for(v["id"]),
            "peripherals": peripherals_for(v["id"]),
            "mcuMap": mcu_map(v["id"])}) for v in all_variants()]

    def special_labels(self) -> dict[str, str]:
        return dict(SPECIALS)

    # ------------------------------ matching ------------------------------
    def match(self, ecu_no: int, requirement: IoRequirement | None = None,
              custom: CustomEcu | None = None) -> MatchResult:
        ecu = self.ecu(ecu_no, custom)
        req = requirement or ecu.requirement
        matches = [self._match_variant(ecu, req, v) for v in all_variants()]
        cost = {v["id"]: v["costRank"] for v in all_variants()}
        dedicated_hit = {
            v["id"]: (v["dedicated"] and ecu.no in v["targets"]) for v in all_variants()}

        def rank(m: VariantMatch):
            covers = m.status in ("full", "external")
            return (
                _STATUS_RANK[m.status] if not covers else 0,
                0 if (covers and dedicated_hit[m.variantId]) else 1,
                # among boards that cover the I/O prefer the smaller one;
                # among boards that fall short prefer the best coverage
                cost[m.variantId] if covers else -m.score,
                len(m.externalNeeds),
            )

        usable = [m for m in matches if m.status != "not_applicable"]
        best = min(usable, key=rank) if usable else None
        if best:
            best.recommended = True
        matches.sort(key=lambda m: (not m.recommended, _STATUS_RANK[m.status], -m.score))
        return MatchResult(
            ecu=ecu, requirement=req, matches=matches,
            recommendedVariantId=best.variantId if best else None,
            summary=self._summary(ecu, best))

    def _match_variant(self, ecu: CatalogEcu, req: IoRequirement, v: dict) -> VariantMatch:
        base = dict(variantId=v["id"], variantName=v["name"], tier=v["tier"], mcu=v["mcu"])
        needs_wss = req.wss > 0 and v["resources"].get("wss", 0) > 0
        if v["dedicated"] and ecu.no not in v["targets"] and not needs_wss:
            return VariantMatch(
                **base, status="not_applicable", score=0,
                reason=v.get("dedicatedReason") or
                "Purpose-built brake hardware (modulator-valve drivers and "
                "wheel-speed inputs) — not offered for this ECU.")

        checks: list[ResourceCheck] = []
        gaps: list[str] = []
        need_total = have_total = 0
        for key in RESOURCE_KEYS:
            need = int(getattr(req, key))
            if need <= 0:
                continue
            have = int(v["resources"].get(key, 0))
            if key == "pwmOut" and not v.get("pwmDedicated"):
                # PWM channels are the M1-M4 motor drivers: whatever the
                # H-bridge requirement takes is not available as PWM output.
                have = max(0, have - int(req.hbridge))
            ok = have >= need
            checks.append(ResourceCheck(
                key=key, label=RESOURCE_LABELS[key], required=need, available=have, ok=ok))
            need_total += need
            have_total += min(have, need)
            if not ok:
                gaps.append(f"{RESOURCE_LABELS[key]}: needs {need}, board has {have}")
        score = round(100 * have_total / need_total) if need_total else 100

        external = [SPECIALS.get(s, s) for s in req.specials if s not in v["features"]]
        if gaps:
            status = "partial"
            reason = f"Covers {score}% of the required I/O; {len(gaps)} shortfall(s)."
        elif external:
            status = "external"
            reason = ("All countable I/O fits; the listed function-specific hardware "
                      "must be added off-board (daughter card or companion module).")
        else:
            status = "full"
            reason = "All required I/O and communication channels fit on this board."
        return VariantMatch(**base, status=status, score=score, checks=checks,
                            gaps=gaps, externalNeeds=external, reason=reason)

    @staticmethod
    def _summary(ecu: CatalogEcu, best: VariantMatch | None) -> str:
        if not best:
            return f"No Karnex variant is applicable to {ecu.name}."
        if best.status == "full":
            return f"{best.variantName} is compatible with {ecu.name}."
        if best.status == "external":
            return (f"{best.variantName} covers the I/O of {ecu.name}; "
                    f"{len(best.externalNeeds)} function-specific item(s) are needed off-board.")
        return (f"No Karnex variant fully covers {ecu.name}. Closest: "
                f"{best.variantName} ({best.score}% of the I/O).")

    # ------------------------------ persistence ------------------------------
    def _path(self, project_id: str) -> Path:
        d = Path(self.data_dir) / project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / _FILE

    def get(self, project_id: str) -> EcuSelection | None:
        p = self._path(project_id)
        if not p.is_file():
            return None
        return EcuSelection.model_validate(json.loads(p.read_text(encoding="utf-8")))

    def set_crystal(self, project_id: str, hz: float, source: str = "engineer") -> EcuSelection | None:
        """The crystal fitted on the board, as the engineer states it (the HSIS does not)."""
        sel = self.get(project_id)
        if not sel:
            return None
        sel.hardware.crystalHz, sel.hardware.crystalSource = float(hz), source
        self._path(project_id).write_text(sel.model_dump_json(indent=2), encoding="utf-8")
        return sel

    def set_mcu(self, project_id: str, target: str, package: str = "") -> EcuSelection | None:
        """The engineer's target device: it replaces the board's MCU wherever the project names it
        (hardware, K-Stack device, workspace project). Empty, or the board's own, undoes it."""
        sel = self.get(project_id)
        if not sel:
            return None
        board = (variant_by_id(sel.variantId) or {}).get("mcu", sel.mcu)
        target = (target or "").strip() or board
        package = (package or "").strip()
        if sel.mcu == target and sel.mcuOverride == (target != board) and sel.mcuPackage == package:
            return sel
        sel.mcu, sel.mcuOverride, sel.mcuPackage = target, target != board, package
        self._path(project_id).write_text(sel.model_dump_json(indent=2), encoding="utf-8")
        project = self.projects.get(project_id)
        project.setup.microcontroller = target
        self.projects.store.save(project)
        return sel

    def confirm(self, project_id: str, ecu_no: int,
                requirement: IoRequirement | None = None,
                variant_id: str | None = None,
                hardware: HardwareSetup | None = None,
                custom: CustomEcu | None = None) -> EcuSelection:
        """Persist the choice and make it the project's ECU type + controller."""
        project = self.projects.get(project_id)
        result = self.match(ecu_no, requirement, custom)
        chosen_id = variant_id or result.recommendedVariantId
        if not chosen_id:
            raise UnknownVariant("No Karnex variant is applicable — choose one manually.")
        variant = variant_by_id(chosen_id)
        if not variant:
            raise UnknownVariant(f"Unknown Karnex variant: {chosen_id}")

        # a target device the engineer stated for this board stays when the hardware is saved again
        prev = self.get(project_id)
        keep = prev if prev and prev.mcuOverride and prev.variantId == variant["id"] else None
        sel = EcuSelection(
            projectId=project_id, ecuNo=result.ecu.no, ecuName=result.ecu.name,
            category=result.ecu.category, requirement=result.requirement,
            matches=result.matches, recommendedVariantId=result.recommendedVariantId,
            variantId=variant["id"], variantName=variant["name"],
            mcu=keep.mcu if keep else variant["mcu"], mcuOverride=bool(keep),
            mcuPackage=prev.mcuPackage if prev and prev.variantId == variant["id"] else "",
            overridden=chosen_id != result.recommendedVariantId,
            hardware=hardware or HardwareSetup(domain=result.ecu.category),
            custom=custom if result.ecu.no == 0 else None,
            boardMode=(hardware.boardMode if hardware and hardware.boardMode else (prev.boardMode if prev else "")))
        self._path(project_id).write_text(sel.model_dump_json(indent=2), encoding="utf-8")

        project.ecuType = result.ecu.name
        project.setup.ecuType = result.ecu.name
        project.setup.microcontroller = sel.mcu
        history_service.append(
            project, HistoryEventKind.STATUS_CHANGED,
            f"ECU selected from catalogue: {result.ecu.name} -> {variant['name']}.")
        self.projects.store.save(project)
        # The ECU is now known without a requirements analysis, so open the
        # Clarifications stage the same way a completed analysis would.
        try:
            req_stage = next((s for s in project.workflow if s.id == "requirements"), None)
            if req_stage is not None and getattr(req_stage.state, "value", req_stage.state) != "done":
                self.projects.advance_stage(project_id, "requirements")
        except Exception:  # noqa: BLE001 — selection must not fail on workflow shape
            pass
        return sel

    # ------------------------------ downstream ------------------------------
    def board_brief(self, project_id: str) -> str | None:
        """Plain-text hardware constraint fed to the AI build-out stages."""
        sel = self.get(project_id)
        if not sel:
            return None
        v = variant_by_id(sel.variantId) or {}
        res = v.get("resources", {})
        parts = [f"{res[k]} x {RESOURCE_LABELS[k]}" for k in RESOURCE_KEYS if res.get(k)]
        brief = (
            f"Target hardware is fixed: {sel.variantName} ({sel.mcu}, supply "
            f"{v.get('supply', 'n/a')}). Available board resources: {'; '.join(parts)}. "
            f"Design the ECU ({sel.ecuName}) within these resources."
        )
        hw = sel.hardware
        if hw.functions:
            brief += " Required ECU functions: " + "; ".join(hw.functions) + "."
        for i, c in enumerate(hw.canChannels, start=1):
            brief += (f" CAN {i} ({c.name or 'unnamed'}): {c.bitrate}"
                      f"{', CAN FD' if c.canFd else ''}, {c.protocol}, "
                      f"{'terminated' if c.terminated else 'not terminated'} in this ECU.")
        for i, c in enumerate(hw.linChannels, start=1):
            brief += f" LIN {i} ({c.name or 'unnamed'}): {c.role}, {c.bitrate}, {c.nodes} other node(s)."
        named = [p for p in hw.pins if p.label]
        if named:
            brief += " Connector signals: " + "; ".join(
                f"{p.connector}.{p.pin} {p.label} [{p.kind}{', ' + p.option if p.option else ''}]"
                for p in named[:80]) + "."
        return brief

    # ------------------------------ functions ------------------------------
    def suggest_functions(self, ecu_no: int, custom: CustomEcu | None = None) -> FunctionSuggestion:
        """Functions this ECU typically performs. Asks the configured AI
        provider; falls back to the built-in list so the step always answers."""
        ecu = self.ecu(ecu_no, custom)
        ai = self._ai_functions(ecu)
        if ai:
            return ai
        from app.data.ecu_functions import BY_DOMAIN, BY_ECU, COMMON

        base = BY_ECU.get(ecu.no) or BY_DOMAIN.get(ecu.category, [])
        funcs = list(dict.fromkeys([*base, *COMMON]))
        return FunctionSuggestion(ecuNo=ecu.no, functions=funcs, provider="built-in")

    @staticmethod
    def _ai_functions(ecu: CatalogEcu) -> FunctionSuggestion | None:
        try:
            from app.ai.ai_service import get_provider

            prov = get_provider()
            if getattr(prov, "name", "mock") != "openai" or not hasattr(prov, "_chat"):
                return None
            messages = [
                {"role": "system", "content": (
                    "You are an automotive ECU systems engineer. Reply with JSON only: "
                    '{"functions": ["..."]}. List 6 to 9 concrete software functions the '
                    "named ECU performs, each 3 to 8 words, no numbering, no explanations.")},
                {"role": "user", "content": (
                    f"ECU: {ecu.name}\nDomain: {ecu.category}\n"
                    f"Primary function: {ecu.primaryFunction}\n"
                    f"Typical application: {ecu.typicalApplication}")},
            ]
            from app.ai.quick import quick_chat

            data = json.loads(quick_chat(prov, messages, 30))
            funcs = [str(f).strip()[:120] for f in (data.get("functions") or []) if str(f).strip()]
            funcs = list(dict.fromkeys(funcs))[:12]
            if len(funcs) < 3:
                return None
            return FunctionSuggestion(ecuNo=ecu.no, functions=funcs, provider="openai",
                                      model=getattr(prov, "model", None))
        except Exception:  # noqa: BLE001 — any AI failure means "use the built-in list"
            return None
