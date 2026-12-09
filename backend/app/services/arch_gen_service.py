"""Architecture stage orchestration.

Gate: the platform (controller + toolchain + L1) must be confirmed. Then the AI
reviews the manual entries and raises queries; once resolved, it generates the
AUTOSAR-style layered architecture; the engineer edits/adds per layer AND
chooses the target IDE/toolchain; finally artifacts (ARXML per module, BSW
static+config, IDE workspace) are generated — for the chosen IDE only, with NO
generic Eclipse/CMake fallback.
"""
from __future__ import annotations

from app.ai import arch_ai
from app.models.audit import AiInteraction, AuditCategory, AuditEvent
from app.models.ecu_arch import EcuArchitecture
from app.services.audit_service import AuditService
from app.services.project_service import ProjectService
from app.services.datasheet_service import DatasheetService
from app.store.aux_store import AuxStore
from app.store.ecu_arch_store import EcuArchStore, store as default_arch_store
from app.store.ecu_build_store import EcuBuildStore, store as default_ecu_store


class PlatformNotConfirmed(Exception):
    """Raised when the architecture stage runs before platform + L1 are confirmed."""


class QueriesUnresolved(Exception):
    """Raised when architecture generation runs with open clarification queries."""


class NoArchitecture(Exception):
    """Raised when an edit/generate-artifacts step runs with no architecture."""


class IdeNotChosen(Exception):
    """Raised when artifact generation runs before the engineer chose the
    IDE/toolchain on the Architecture page — no generic project is generated."""


class ArchGenService:
    def __init__(
        self,
        arch_store: EcuArchStore | None = None,
        ecu_store: EcuBuildStore | None = None,
        project_service: ProjectService | None = None,
        audit: AuditService | None = None,
    ) -> None:
        self.archs = arch_store or default_arch_store
        self.ecus = ecu_store or default_ecu_store
        self.projects = project_service or ProjectService()
        self.audit = audit or AuditService(data_dir=self.archs.data_dir)
        self.aux = AuxStore(data_dir=self.archs.data_dir)
        self.datasheets = DatasheetService(data_dir=self.archs.data_dir)

    def get(self, project_id: str) -> EcuArchitecture | None:
        return self.archs.load(project_id)

    def open_stage(self, project_id: str) -> dict:
        """Ensure the Architecture stage/tab is active (idempotent), gated on a
        confirmed platform. Lets the 'continue to Architecture' button work even
        if the platform was confirmed before the stage-unlock was added."""
        plat = self.ecus.load_platform(project_id)
        if not plat or not plat.confirmed:
            raise PlatformNotConfirmed("Confirm the platform + L1 requirements first.")
        try:
            self.projects.advance_stage(project_id, "clarifications")
        except Exception:
            pass
        return {"ok": True}

    # ------------------------------ from the stages ------------------------------
    def from_stages(self, project_id: str) -> EcuArchitecture:
        """The architecture made from what the earlier stages decided: the hardware and features of Software Design's
        baseline, the software requirements and the Development Environment Setup (app/generate/arch_from_stages.py).
        No AI. The engineer's ticks and notes on SWCs and modules of the same name are kept."""
        from app.generate import arch_from_stages
        from app.generate import kstack_autoconfig as ac
        from app.generate import kstack_swreq
        from app.services import app_blocks, sw_requirements
        from app.services.dev_env import DevEnvService
        from app.services.ide_detect import ide_spec, toolchain_spec
        from app.generate.kstack_port import plan_port
        from app.services.workspace_service import WorkspaceService

        data_dir = self.archs.data_dir
        ws = WorkspaceService(self.projects, data_dir)
        project = self.projects.get(project_id)
        sel = ws.selections.get(project_id)                   # Software Design's baseline, else the live draft
        bid = ws.selections.baseline(project_id)
        label = ws.selections._baselines.label(project_id, bid) if bid else ""  # noqa: SLF001
        apps: list = []
        try:
            frozen = ws.selections._baselines.applications_for(project_id, bid, sel.hardware if sel else None) if bid else None  # noqa: SLF001
            apps = list((frozen or app_blocks.view(project_id, sel.hardware if sel else None, data_dir,
                                                   getattr(sel, "ecuName", "") if sel else "")).applications)
        except Exception:  # noqa: BLE001 - no features: an empty application layer, said in the findings
            apps = []
        channels: list[dict] = []
        if sel:
            try:
                channels = ac.channel_plan(sel, plan_port(sel.variantId, sel.hardware, sel.requirement))
            except Exception:  # noqa: BLE001
                channels = []
        comps, _ifaces, _plan_findings = ac.components(apps, sel, channels)
        # the software requirements are the base (KARNEX, 2026-12-09): every one in Software requirements, except one
        # whose system requirement is no longer accepted (orphan) or whose feature is gone
        try:
            sv = sw_requirements.view(project_id, data_dir)
            every = [r for f in sv["features"] for r in f["requirements"]]
        except Exception:  # noqa: BLE001
            every = []
        swr_rows = [r for r in every if not r.get("orphan") and not r.get("missingFeature")]
        findings = [{"level": "warning", "swc": r.get("swc", ""), "port": "",
                     "text": f"{r['id']} is left out: its system requirement {r.get('parentId', '')} is no longer accepted."
                     if r.get("orphan") else f"{r['id']} is left out: its feature is not in the baseline."}
                    for r in every if r not in swr_rows]
        comps, swreq = kstack_swreq.apply(comps, swr_rows, len(every))
        comps, only = arch_from_stages.from_requirements(comps, swreq, apps)
        findings += only + ac.validate(comps)
        # every port to its network database signal, hardware signal (IoHwAb), Dcm / CanNm or writer SWC; the
        # engineer's corrections win (KARNEX, 2026-12-09)
        pm_rows, pm_summary, pm_findings = self._port_map(project_id, ws, sel, comps, channels)
        findings += [f for f in pm_findings if not f.get("port")]
        env = {}
        try:
            cur = DevEnvService(ws, data_dir).current(project_id)
            ide = (ide_spec(cur["ide"], data_dir) or {}).get("label", cur["ide"])
            tc = (toolchain_spec(cur["toolchain"], data_dir) or {}).get("label", cur["toolchain"])
            env = {"ide": f"{ide} {cur['ideVersion']}".strip(), "compiler": f"{tc} {cur['compilerVersion']}".strip(),
                   "kstack": cur.get("kstackVersion", "")}
        except Exception:  # noqa: BLE001
            env = {}
        parts = arch_from_stages.build(sel=sel, apps=apps, comps=comps, channels=channels, swreq=swreq, swr_rows=swr_rows,
                                       env=env, baseline_label=label, ecu_type=project.ecuType or "")
        parts["findings"] = findings + [f for f in parts["findings"] if f not in findings]

        old = self.archs.load(project_id)
        arch = old or EcuArchitecture(projectId=project_id)
        keep = {(k, x.name): x for k, xs in (("swc", old.swcs), ("bsw", old.bsw), ("mcal", old.mcal)) for x in xs} if old else {}
        for k, xs in (("swc", parts["swcs"]), ("bsw", parts["bsw"]), ("mcal", parts["mcal"])):
            for x in xs:
                was = keep.get((k, x.name))
                if was is not None:
                    x.selected, x.note = was.selected, was.note
        arch.ecuType = project.ecuType or arch.ecuType
        arch.controller = parts["controller"] or arch.controller
        if parts["ide"]:
            arch.ide = parts["ide"]
        if parts["toolchain"]:
            arch.toolchain = parts["toolchain"]
        arch.swcs, arch.rte, arch.bsw, arch.mcal = parts["swcs"], parts["rte"], parts["bsw"], parts["mcal"]
        arch.queries, arch.queriesResolved = [], True
        arch.source, arch.inputs, arch.findings = "stages", parts["inputs"], parts["findings"]
        arch.portMap, arch.portSummary = pm_rows, pm_summary
        from app.models.project import utcnow_iso
        arch.builtAt = utcnow_iso()
        arch.provider, arch.model, arch.confirmed = "stages", None, False
        self.archs.save(arch)
        try:
            self.projects.advance_stage(project_id, "clarifications")      # the Architecture stage is open
        except Exception:  # noqa: BLE001
            pass
        self.audit.log(project_id, AuditEvent(
            category=AuditCategory.DECISION, action="arch_from_stages",
            detail=f"{len(arch.swcs)} SWC / {len(arch.bsw)} BSW / {len(arch.mcal)} MCAL from {label or 'the live draft'}"))
        return arch

    def _port_map(self, project_id: str, ws, sel, comps: list[dict], channels: list[dict]) -> tuple[list[dict], dict, list[dict]]:
        """(rows, summary, findings) of the port mapping; the ports of `comps` carry it afterwards."""
        from app.generate import port_map

        try:
            wsp = ws.get(project_id)
        except Exception:  # noqa: BLE001 - no project folder yet: no DBC / LDF to read
            wsp = None
        files = list(wsp.dbcFiles) if wsp else []
        db = port_map.database(files, list(sel.hardware.networkNodes) if sel else [], getattr(sel, "ecuName", "") if sel else "")
        rows, findings = port_map.apply(comps, db, list(sel.hardware.signals) if sel else [], channels,
                                        port_map.load_choices(self.archs.data_dir, project_id),
                                        has_cdd=any(d.kind == "cdd" for d in files))
        return rows, port_map.summary(rows, db), findings

    def port_signals(self, project_id: str) -> dict:
        """What a port can be mapped to: the network database signals and the finalized hardware signals."""
        from app.generate import kstack_autoconfig as ac
        from app.generate import port_map
        from app.generate.kstack_port import plan_port
        from app.services.workspace_service import WorkspaceService

        ws = WorkspaceService(self.projects, self.archs.data_dir)
        sel = ws.selections.get(project_id)
        try:
            wsp = ws.get(project_id)
        except Exception:  # noqa: BLE001
            wsp = None
        db = port_map.database(list(wsp.dbcFiles) if wsp else [], list(sel.hardware.networkNodes) if sel else [],
                               getattr(sel, "ecuName", "") if sel else "")
        served: set[str] = set()
        if sel:
            try:
                served = {r["signal"] for r in ac.iohwab_rows(ac.channel_plan(sel, plan_port(sel.variantId, sel.hardware, sel.requirement)))}
            except Exception:  # noqa: BLE001
                served = set()
        return {"network": [{"key": s["key"], "label": port_map.label(s), "dir": s["dir"]} for s in db["signals"]],
                "hardware": [{"name": s.name, "kind": s.kind, "iohwab": s.name in served} for s in (sel.hardware.signals if sel else [])],
                "sources": db["sources"]}

    def choose_port(self, project_id: str, swc: str, port: str, choice: dict | None, by: str = "") -> EcuArchitecture:
        """The engineer's mapping of one port (None: matched again), then the architecture built again with it."""
        from app.generate import port_map
        from app.models.project import utcnow_iso

        if choice is not None and choice.get("kind") not in ("network", "hardware", "feature"):
            raise ValueError("A port maps to a network signal, a hardware signal or another SWC.")
        port_map.save_choice(self.archs.data_dir, project_id, f"{swc}.{port}", choice, by=by, at=utcnow_iso())
        self.audit.log(project_id, AuditEvent(
            category=AuditCategory.DECISION, action="port_map",
            detail=f"{swc}.{port} → {(choice or {}).get('key') or (choice or {}).get('signal') or (choice or {}).get('kind') or 'matched again'}"))
        return self.from_stages(project_id)

    # ------------------------------ context ------------------------------
    def _context(self, project_id: str) -> dict:
        plat = self.ecus.load_platform(project_id)
        if not plat or not plat.confirmed:
            raise PlatformNotConfirmed("Confirm the platform + L1 requirements before designing the architecture.")
        exp = self.ecus.load(project_id)
        ref = self.ecus.load_refinement(project_id)

        controller = next((c.name for c in plat.controllers if c.selected), None)
        toolchain = [t.name for t in plat.toolchain if t.selected]

        features: list[str] = []
        internals = []
        manual: dict[str, str] = {}
        for c in (exp.categories if exp else []):
            selected = [i.name for i in c.items if i.selected]
            if selected:
                internals.append({"category": c.label, "items": selected})
                if c.id in ("algorithms", "features"):
                    features.extend(selected)
            if c.manualNote:
                manual[f"top:{c.id}"] = c.manualNote
        refined = []
        for s in (ref.segments if ref else []):
            refined.append({"segment": s.label,
                            "fields": [{"label": f.label, "value": f.value, "unit": f.unit} for f in s.fields]})
            if s.manualNote:
                manual[f"seg:{s.id}"] = s.manualNote
        if plat.manualNote:
            manual["platform"] = plat.manualNote

        # optional uploaded inputs (bounded excerpts): DBC signals, DID/DTC lists,
        # controller datasheet — feed communication, diagnostics and MCAL.
        aux: dict[str, str] = {}
        for k, limit in (("dbc", 3500), ("did", 2500), ("dtc", 2500), ("datasheet", 6000)):
            t = self.aux.text(project_id, k)
            if t and t.strip():
                aux[k] = t[:limit]

        project = self.projects.get(project_id)
        # datasheet-derived MCAL peripheral profile (keeps ALL options for ARXML)
        ds_profile = self.datasheets.profile(project_id, controller or "")
        return {
            "ecuType": project.ecuType,
            "controller": controller,
            "datasheetProfile": ds_profile.model_dump(),
            "toolchain": toolchain,
            "features": features,
            "internals": internals,
            "refined": refined,
            "l1": [{"id": r.id, "text": r.text, "category": r.category} for r in plat.l1Requirements],
            "manualEntries": manual,
            "auxInputs": aux,
        }

    def _base(self, project_id: str, ctx: dict) -> EcuArchitecture:
        arch = self.archs.load(project_id) or EcuArchitecture(projectId=project_id)
        arch.ecuType = ctx.get("ecuType")
        arch.controller = ctx.get("controller")
        # Keep the engineer's explicit IDE/toolchain choice (Architecture page):
        # only default the toolchain from the confirmed platform when unset.
        if not arch.toolchain:
            arch.toolchain = ctx.get("toolchain") or []
        return arch

    # ------------------------------ queries ------------------------------
    def raise_queries(self, project_id: str) -> EcuArchitecture:
        ctx = self._context(project_id)
        arch = self._base(project_id, ctx)
        queries, prov = arch_ai.generate_queries(ctx)
        arch.queries = queries
        arch.queriesResolved = len(queries) == 0
        arch.provider = getattr(prov, "name", "mock")
        self.archs.save(arch)
        self._log(project_id, "arch_queries", len(queries), prov, f"{len(queries)} queries")
        return arch

    def answer_queries(self, project_id: str, answers: dict[int, str]) -> EcuArchitecture:
        arch = self.archs.load(project_id)
        if not arch:
            raise NoArchitecture("Generate queries first.")
        for idx, text in answers.items():
            if 0 <= idx < len(arch.queries):
                arch.queries[idx].userAnswer = text
        arch.queriesResolved = all(
            (q.userAnswer and q.userAnswer.strip()) for q in arch.queries
        ) if arch.queries else True
        self.archs.save(arch)
        return arch

    # ---------------------------- generate arch ----------------------------
    def generate(self, project_id: str) -> EcuArchitecture:
        # search for / load the controller datasheet before building the context
        plat = self.ecus.load_platform(project_id)
        ctrl = next((c.name for c in plat.controllers if c.selected), None) if plat else None
        if ctrl:
            try:
                self.datasheets.ensure(project_id, ctrl)
            except Exception:
                pass
        ctx = self._context(project_id)
        arch = self.archs.load(project_id) or self._base(project_id, ctx)
        if arch.queries and not arch.queriesResolved:
            raise QueriesUnresolved("Answer the AI's clarification queries before generating the architecture.")
        # fold resolved answers into the context so the design reflects them
        if arch.queries:
            ctx["answeredQueries"] = [
                {"q": q.question, "a": q.userAnswer or q.suggestedAnswer} for q in arch.queries
            ]
        arch = self._base(project_id, ctx)
        parts, prov = arch_ai.generate_architecture(
            ctx.get("ecuType") or "ECU", ctx.get("controller"), ctx.get("toolchain") or [], ctx)
        arch.swcs = parts["swcs"]
        arch.rte = parts["rte"]
        arch.bsw = parts["bsw"]
        arch.mcal = parts["mcal"]
        arch.provider = getattr(prov, "name", "mock")
        arch.confirmed = False
        self.archs.save(arch)
        self._log(project_id, "arch_generate",
                  len(arch.swcs) + len(arch.bsw) + len(arch.mcal), prov,
                  f"{len(arch.swcs)} SWC / {len(arch.bsw)} BSW / {len(arch.mcal)} MCAL")
        return arch

    # ------------------------------ edit/save ------------------------------
    def update(self, project_id: str, patch: dict) -> EcuArchitecture:
        arch = self.archs.load(project_id)
        if not arch:
            raise NoArchitecture("Generate the architecture first.")
        if "layerNotes" in patch and isinstance(patch["layerNotes"], dict):
            arch.layerNotes.update({str(k): str(v or "") for k, v in patch["layerNotes"].items()})
        # engineer's explicit IDE/toolchain choice — drives IDE-specific
        # project generation (P: no generic fallback)
        if "ide" in patch and patch["ide"] is not None:
            arch.ide = str(patch["ide"]).strip() or None
        if "toolchain" in patch and isinstance(patch["toolchain"], list):
            arch.toolchain = [str(t).strip() for t in patch["toolchain"] if str(t).strip()]
        # optional full-list replacements (validated by pydantic on re-save)
        for key in ("swcs", "rte", "bsw", "mcal"):
            if key in patch and patch[key] is not None:
                setattr(arch, key, _revalidate(arch, key, patch[key]))
        if patch.get("confirm"):
            arch.confirmed = True
        self.archs.save(arch)
        if patch.get("confirm"):
            project = self.projects.get(project_id)
            from app.models.project import HistoryEventKind
            from app.services import history_service
            history_service.append(project, HistoryEventKind.STATUS_CHANGED, "Architecture confirmed.")
            self.projects.store.save(project)
            # Architecture confirmed → unlock the Build tab/stage.
            try:
                self.projects.ensure_stage(project_id, "build")
            except Exception:
                pass
        return arch

    # ------------------------------ recheck (P8) ------------------------------
    def recheck(self, project_id: str, patch: dict | None = None) -> EcuArchitecture:
        """Regenerate the architecture honouring the reviewer's check/uncheck and
        comments. Items the user unchecked are treated as rejected and excluded
        from the new proposal; user notes and selections are carried over onto
        surviving items. The result is left unconfirmed for another review pass.
        """
        arch = self.archs.load(project_id)
        if not arch:
            raise NoArchitecture("Generate the architecture first.")

        # 1) fold in the latest selections / notes the reviewer just made
        patch = patch or {}
        for key in ("swcs", "rte", "bsw", "mcal"):
            if patch.get(key) is not None:
                setattr(arch, key, _revalidate(arch, key, patch[key]))
        if isinstance(patch.get("layerNotes"), dict):
            arch.layerNotes.update({str(k): str(v or "") for k, v in patch["layerNotes"].items()})
        if "ide" in patch and patch["ide"] is not None:
            arch.ide = str(patch["ide"]).strip() or None
        if "toolchain" in patch and isinstance(patch["toolchain"], list):
            arch.toolchain = [str(t).strip() for t in patch["toolchain"] if str(t).strip()]
        overall = str(patch.get("comment") or arch.layerNotes.get("review") or "").strip()
        if overall:
            arch.layerNotes["review"] = overall

        # 2) capture reviewer feedback before regenerating
        def _named(items):
            return [(getattr(i, "name", "") or "") for i in items]

        rejected = {n.lower() for n in
                    _named([x for x in arch.swcs if not x.selected])
                    + _named([x for x in arch.bsw if not x.selected])
                    + _named([x for x in arch.mcal if not x.selected]) if n}
        prior_notes = {}
        prior_selected = {}
        for coll in (arch.swcs, arch.bsw, arch.mcal):
            for i in coll:
                nm = (getattr(i, "name", "") or "").lower()
                if not nm:
                    continue
                if getattr(i, "note", ""):
                    prior_notes[nm] = i.note
                prior_selected[nm] = getattr(i, "selected", True)

        # 3) regenerate with the feedback in context (real providers can adapt;
        #    the mock is post-filtered below so uncheck is always honoured)
        ctx = self._context(project_id)
        ctx["userFeedback"] = {
            "rejected": sorted(rejected),
            "notes": prior_notes,
            "comment": overall,
        }
        parts, prov = arch_ai.generate_architecture(
            ctx.get("ecuType") or "ECU", ctx.get("controller"),
            ctx.get("toolchain") or [], ctx)

        def _honor(items):
            out = []
            for i in items:
                nm = (getattr(i, "name", "") or "").lower()
                if nm in rejected:
                    continue  # user rejected this — do not re-add it
                if nm in prior_notes and hasattr(i, "note"):
                    i.note = prior_notes[nm]
                if nm in prior_selected and hasattr(i, "selected"):
                    i.selected = prior_selected[nm]
                out.append(i)
            return out

        arch.swcs = _honor(parts["swcs"])
        arch.rte = parts["rte"]
        arch.bsw = _honor(parts["bsw"])
        arch.mcal = _honor(parts["mcal"])
        arch.provider = getattr(prov, "name", "mock")
        arch.confirmed = False
        self.archs.save(arch)
        self._log(project_id, "arch_recheck",
                  len(arch.swcs) + len(arch.bsw) + len(arch.mcal), prov,
                  f"recheck: {len(rejected)} rejected, comment={'yes' if overall else 'no'}")
        return arch

    # --------------------------- generate artifacts ---------------------------
    def generate_artifacts(self, project_id: str) -> EcuArchitecture:
        arch = self.archs.load(project_id)
        if not arch or not arch.swcs:
            raise NoArchitecture("Generate the architecture before generating artifacts.")

        # The IDE project is generated for the chosen IDE/toolchain ONLY — no
        # generic Eclipse/CMake fallback. Require the choice from the
        # Architecture page before anything is written.
        ide_choice = (arch.ide or "").strip()
        hint = " ".join([ide_choice] + list(arch.toolchain)).strip()
        if not hint:
            raise IdeNotChosen(
                "Choose the IDE and toolchain on the Architecture page before "
                "generating the project — no generic project is created.")

        from app.ai import ide_ai
        from app.generate.arch_artifacts import generate_all, has_builtin_template

        ide_label = ide_choice or ", ".join(arch.toolchain)
        # For IDEs we have a built-in template (Keil, IAR, MPLAB, GHS,
        # Eclipse-family, CMake/Make/VS Code) use the template — it references
        # the REAL generated SWC sources (src/app/*.c) so they appear in the
        # project. Only ask GPT for IDEs we have no template for (GPT can't know
        # the generated file list, so it must never override the template).
        ai_files: dict[str, str] = {}
        prov = None
        if not has_builtin_template(hint):
            ai_files, prov = ide_ai.generate_ide_files(
                ide_label, list(arch.toolchain), arch.controller, arch.ecuType or "ECU")
            if not ai_files:
                ai_files = ide_ai.fallback_ide_files(
                    ide_label, arch.controller, arch.ecuType or "ECU")

        # No controller on the architecture (e.g. platform confirmed without one)?
        # Fall back to the approved controller, then the Project Setup
        # microcontroller — so the Keil <Device> and the K-Stack .kpa carry the
        # REAL part (e.g. NXP S32K144), never "GENERIC".
        if not (arch.controller or "").strip():
            part = None
            try:
                from app.store.controller_store import store as ctrl_store
                c = ctrl_store.load(project_id)
                part = c.approvedPart if c and getattr(c, "approvedPart", None) else None
            except Exception:  # noqa: BLE001
                part = None
            if not part:
                try:
                    part = self.projects.get(project_id).setup.microcontroller
                except Exception:  # noqa: BLE001
                    part = None
            if not part:
                # last resort: the platform recommendation's controller options
                try:
                    plat = self.ecus.load_platform(project_id)
                    if plat and plat.controllers:
                        part = next((c.name for c in plat.controllers if c.selected),
                                    plat.controllers[0].name)
                except Exception:  # noqa: BLE001
                    part = None
            if part and str(part).strip():
                arch.controller = str(part).strip()
                self.archs.save(arch)  # persist so Build page + sync see it too

        # Resolve the controller's vendor SDK / CMSIS device pack: check the local
        # pack store and (best-effort, offline-safe) the online Keil pack index,
        # so the generated project references the right SDK and tells the
        # engineer exactly what to install.
        sdk_info = None
        try:
            from app.services.sdk_service import SdkService
            sdk_info = SdkService().resolve(arch.controller or "").model_dump()
        except Exception:
            sdk_info = None

        workspace, artifacts = generate_all(
            arch, self.archs.project_dir(project_id), ai_ide_files=ai_files or None,
            sdk=sdk_info)

        # K-Stack Configurator input (.kpa): the FULL architecture — every SWC
        # (runnables/ports/PIM), every selected BSW/MCAL module (ModuleRefs +
        # Config XMLs) — written into the K-Stack workspace, with GenFolder
        # pointed at this project's src/bsw so generated code replaces the
        # stubs in place and the IDE project rebuilds directly.
        try:
            from pathlib import Path as _P
            from app.generate.kstack_project import write_kstack_project
            from app.services.build_env_service import kstack_workspace_for
            # only THIS project's uploaded DBC feeds the .kpa (never DBCs left
            # in the shared workspace by other projects)
            dbc_path = self.aux.raw_path(project_id, "dbc")
            ks_arts = write_kstack_project(
                arch, _P(workspace.projectPath), kstack_workspace_for(project_id), sdk=sdk_info,
                project_dbcs=[dbc_path] if dbc_path else [])
            artifacts.extend(ks_arts)
            if ks_arts:
                workspace.notes += (
                    f" K-Stack project: {ks_arts[-1].path} (GenFolder -> src/bsw)."
                )
        except Exception:  # noqa: BLE001 — never block artifact generation
            pass

        arch.workspace = workspace
        arch.artifacts = artifacts
        self.archs.save(arch)
        if ai_files:
            self._log(project_id, "ide_project_ai", len(ai_files), prov,
                      f"{len(ai_files)} IDE project files for {ide_label}")
        self.audit.log(project_id, AuditEvent(
            category=AuditCategory.ARTIFACT, action="arch_artifacts",
            detail=f"{len(artifacts)} files (ARXML/BSW/MCAL/workspace)"))
        return arch

    def _log(self, project_id, op, out_items, prov, detail) -> None:
        self.audit.log_ai(project_id, AiInteraction(
            provider=getattr(prov, "name", "mock"), operation=op, outputItems=out_items,
            request=getattr(prov, "last_request", ""), response=getattr(prov, "last_response", "")))
        self.audit.log(project_id, AuditEvent(category=AuditCategory.AI, action=op, detail=detail))


def _revalidate(arch: EcuArchitecture, key: str, value):
    """Coerce an incoming list back into the proper models via a round-trip."""
    from app.models.ecu_arch import BswModule, McalModule, RteConnection, Swc
    cls = {"swcs": Swc, "rte": RteConnection, "bsw": BswModule, "mcal": McalModule}[key]
    out = []
    for item in value:
        try:
            out.append(cls.model_validate(item))
        except Exception:
            continue
    return out
