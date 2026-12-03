import { useEffect, useState, type ReactNode } from "react";
import type { Project } from "../../types/project";
import type { EcuArchitecture, Swc, BswModule, McalModule } from "../../types/ecuArch";
import { ecuArchClient } from "../../api/ecuArchClient";
import { AiProgress } from "../AiProgress";
import { AiSuggestButton } from "../AiSuggestButton";

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

// AI-driven Architecture stage (replaces the legacy Architecture tab). Gated on a
// confirmed platform. The AI reviews manual entries → raises queries; once
// answered it generates an AUTOSAR-style layered architecture (SWCs with
// runnables/interfaces/PIM and AI-implemented logic, RTE, BSW, controller MCAL).
// Every module has a select toggle + its own manual box; the engineer includes/
// excludes and annotates each, chooses the target IDE & toolchain, then
// generates artifacts (a project for THAT IDE specifically — AI-generated when
// the IDE has no built-in template; never a generic Eclipse/CMake project).
export function ArchitecturePage({ project }: { project: Project }) {
  const [arch, setArch] = useState<EcuArchitecture | null>(null);
  const [phase, setPhase] = useState<"" | "queries" | "generate" | "artifacts">("");
  const [error, setError] = useState<string | null>(null);
  const [gate, setGate] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  // engineer's explicit target — required before IDE project generation
  const [ide, setIde] = useState("");
  const [tcText, setTcText] = useState("");

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    setPhase("queries");
    ecuArchClient
      .get(project.id)
      .then(async (existing) => {
        if (!alive) return;
        if (existing) {
          setArch(existing);
          setNotes(existing.layerNotes || {});
          setPhase("");
          return;
        }
        try {
          const a = await ecuArchClient.raiseQueries(project.id, ctrl.signal);
          if (alive) setArch(a);
        } catch (e) {
          if (!alive || isAbort(e)) return;
          const msg = e instanceof Error ? e.message : String(e);
          if (msg.includes("409") || /confirm the platform/i.test(msg))
            setGate("Confirm the platform + L1 requirements first (Clarifications page) — the architecture is generated from them.");
          else setError(msg);
        } finally {
          if (alive) setPhase("");
        }
      })
      .catch((e) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase("");
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  // Sync the IDE/toolchain inputs with the server values (only when the server
  // values change — local module edits must not reset what the user is typing).
  const serverIde = arch?.ide ?? "";
  const serverTc = (arch?.toolchain ?? []).join(", ");
  useEffect(() => {
    setIde(serverIde);
    setTcText(serverTc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverIde, serverTc]);

  const ideReady = ide.trim().length > 0;
  const targetPatch = () => ({
    ide: ide.trim(),
    toolchain: tcText.split(",").map((s) => s.trim()).filter(Boolean),
  });

  const patchSwc = (id: string, patch: Partial<Swc>) =>
    setArch((a) => (a ? { ...a, swcs: a.swcs.map((s) => (s.id === id ? { ...s, ...patch } : s)) } : a));
  const patchBsw = (id: string, patch: Partial<BswModule>) =>
    setArch((a) => (a ? { ...a, bsw: a.bsw.map((m) => (m.id === id ? { ...m, ...patch } : m)) } : a));
  const patchMcal = (id: string, patch: Partial<McalModule>) =>
    setArch((a) => (a ? { ...a, mcal: a.mcal.map((m) => (m.id === id ? { ...m, ...patch } : m)) } : a));

  const saveAnswers = async () => {
    const payload = Object.entries(answers)
      .filter(([, v]) => v && v.trim())
      .map(([index, answer]) => ({ index: Number(index), answer: answer.trim() }));
    if (payload.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      setArch(await ecuArchClient.answerQueries(project.id, payload));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    setPhase("generate");
    setError(null);
    try {
      const a = await ecuArchClient.generate(project.id);
      setArch(a);
      setNotes(a.layerNotes || {});
    } catch (e) {
      if (!isAbort(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhase("");
    }
  };

  const saveArch = async (confirm: boolean) => {
    if (!arch) return;
    setBusy(true);
    setError(null);
    try {
      setArch(
        await ecuArchClient.save(project.id, {
          layerNotes: notes,
          swcs: arch.swcs,
          bsw: arch.bsw,
          mcal: arch.mcal,
          ...targetPatch(),
          confirm,
        }),
      );
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveTarget = async () => {
    setBusy(true);
    setError(null);
    try {
      setArch(await ecuArchClient.save(project.id, targetPatch()));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const genArtifacts = async () => {
    if (!ideReady) {
      setError("Choose the IDE (and toolchain) above first — no generic project is generated.");
      return;
    }
    setPhase("artifacts");
    setError(null);
    try {
      // persist the target first so generation uses exactly what's on screen
      await ecuArchClient.save(project.id, targetPatch());
      setArch(await ecuArchClient.artifacts(project.id));
    } catch (e) {
      if (!isAbort(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhase("");
    }
  };

  const setNote = (layer: string, v: string) => {
    setNotes((n) => ({ ...n, [layer]: v }));
    setSaved(false);
  };

  if (gate) return <div className="arch"><h2 className="clar__title">Architecture</h2><p className="clar__gate">{gate}</p></div>;

  if (phase)
    return (
      <div className="arch">
        <h2 className="clar__title">Architecture</h2>
        <AiProgress
          label={
            phase === "queries"
              ? "Reviewing your inputs for clarification…"
              : phase === "generate"
                ? "Generating the layered architecture + SWC logic…"
                : `Generating the ${ide.trim() || "IDE"} project, SWC code and ARXML recommendations…`
          }
          expectedMs={phase === "artifacts" ? 8000 : 45000}
        />
      </div>
    );

  if (error) return <div className="arch"><h2 className="clar__title">Architecture</h2><p className="an__error">{error}</p></div>;
  if (!arch) return null;

  const hasOpenQueries = arch.queries.length > 0 && !arch.queriesResolved;
  const hasDesign = arch.swcs.length > 0;

  return (
    <div className="arch">
      <div className="clar__head">
        <div>
          <h2 className="clar__title">Architecture</h2>
          <p className="clar__sub">
            AUTOSAR-style layered architecture generated by the AI from your confirmed
            platform. {arch.controller ? `Controller: ${arch.controller}. ` : ""}
            {arch.toolchain.length ? `Toolchain: ${arch.toolchain.join(", ")}.` : ""} Tick what
            you need, untick what you don't, and add per-module notes.
          </p>
        </div>
      </div>

      {hasOpenQueries && (
        <div className="ecub">
          <div className="an__label"><span aria-hidden>✦</span> Before I design — a few clarifications ({arch.queries.length})</div>
          {arch.queries.map((q, i) => (
            <div key={i} className="clarq__item">
              <div className="clarq__q">? {q.question}</div>
              {q.suggestedAnswer && (
                <div className="clarq__ai"><span className="clarq__ai-tag">AI suggests</span><span className="clarq__ai-text">{q.suggestedAnswer}</span></div>
              )}
              <textarea
                className="clarq__input"
                placeholder="Your answer…"
                value={answers[i] ?? q.userAnswer ?? ""}
                onChange={(e) => setAnswers((a) => ({ ...a, [i]: e.target.value }))}
              />
              {q.suggestedAnswer && (
                <button className="clarq__use" type="button" onClick={() => setAnswers((a) => ({ ...a, [i]: q.suggestedAnswer }))}>Use AI suggestion</button>
              )}
            </div>
          ))}
          <div className="ecub__actions">
            <button className="btn btn--primary" onClick={saveAnswers} disabled={busy}>{busy ? "Saving…" : "Save answers"}</button>
          </div>
        </div>
      )}

      {!hasOpenQueries && !hasDesign && (
        <div className="ecub">
          <p className="ecub__hint">Inputs reviewed. Generate the layered architecture from your confirmed features, platform and answers.</p>
          <button className="btn btn--primary btn--ai" onClick={generate}>
            <span className="btn__spark" aria-hidden>✦</span> Generate architecture with AI
          </button>
        </div>
      )}

      {hasDesign && (
        <>
          <fieldset className="ecub__cat">
            <legend>Target IDE &amp; toolchain — required before project generation</legend>
            <p className="ecub__hint">
              The IDE project is generated for this exact IDE/toolchain — via AI (GPT) when it
              isn't a built-in template, even if the IDE isn't installed on this machine.
              No generic Eclipse/CMake project is created.
            </p>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 260 }}>
                <span>IDE</span>
                <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    value={ide}
                    placeholder="e.g. Keil MDK, IAR, STM32CubeIDE, TASKING…"
                    onChange={(e) => { setIde(e.target.value); setSaved(false); }}
                  />
                  <AiSuggestButton
                    projectId={project.id}
                    field="ide"
                    label="IDE"
                    currentValue={ide}
                    onApply={(v) => { setIde(v); setSaved(false); }}
                  />
                </span>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 260 }}>
                <span>Toolchain / compiler (comma-separated)</span>
                <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    value={tcText}
                    placeholder="e.g. ARM GCC, ARM Compiler 6"
                    onChange={(e) => { setTcText(e.target.value); setSaved(false); }}
                  />
                  <AiSuggestButton
                    projectId={project.id}
                    field="compiler"
                    label="Compiler / toolchain"
                    currentValue={tcText}
                    onApply={(v) => { setTcText(v); setSaved(false); }}
                  />
                </span>
              </label>
              <button className="btn" onClick={saveTarget} disabled={busy}>
                Save IDE &amp; toolchain
              </button>
            </div>
            {!ideReady && (
              <p className="ecub__hint" style={{ marginTop: 8 }}>
                ⚠ Choose the IDE first — project generation stays disabled until then.
              </p>
            )}
          </fieldset>

          <div className="ecub__actions" style={{ margin: "6px 0 12px" }}>
            {saved && <span className="chip chip--ok">Saved</span>}
            {arch.confirmed && <span className="chip chip--ok">confirmed</span>}
            <button className="btn" onClick={generate} disabled={busy}>Regenerate</button>
            <button className="btn" onClick={() => saveArch(false)} disabled={busy}>Save selections</button>
            <button className="btn btn--primary" onClick={() => saveArch(true)} disabled={busy}>Confirm architecture</button>
            <button
              className="btn btn--primary btn--ai"
              onClick={genArtifacts}
              disabled={busy || !ideReady}
              title={ideReady ? "" : "Choose the IDE & toolchain above first — no generic project is generated."}
            >
              <span className="btn__spark" aria-hidden>✦</span> Generate IDE project / SWC code / ARXML
            </button>
          </div>

          <ArchLayer title="Application layer — SWCs (logic implemented by AI)" note={notes.application ?? ""} onNote={(v) => setNote("application", v)}>
            {arch.swcs.map((s) => <SwcCard key={s.id} swc={s} onChange={(p) => patchSwc(s.id, p)} />)}
          </ArchLayer>

          <ArchLayer title="RTE" note={notes.rte ?? ""} onNote={(v) => setNote("rte", v)}>
            <ul className="arch__list">
              {arch.rte.map((c, i) => (
                <li key={i} className="arch__rte">{c.fromRef} <span aria-hidden>→</span> {c.toRef} <span className="ecub__opt">{c.kind}</span></li>
              ))}
              {arch.rte.length === 0 && <li className="an__none">No connections</li>}
            </ul>
          </ArchLayer>

          <ArchLayer title="BSW — ARXML recommendations (no code)" note={notes.bsw ?? ""} onNote={(v) => setNote("bsw", v)}>
            {arch.bsw.map((b) => <ModuleCard key={b.id} mod={b} tag={b.category} onChange={(p) => patchBsw(b.id, p)} />)}
          </ArchLayer>

          <ArchLayer title={`MCAL — ${arch.controller ?? "controller"} (ARXML recommendations)`} note={notes.mcal ?? ""} onNote={(v) => setNote("mcal", v)}>
            {arch.mcal.map((m) => <ModuleCard key={m.id} mod={m} onChange={(p) => patchMcal(m.id, p)} />)}
          </ArchLayer>

          {arch.workspace && (
            <fieldset className="ecub__cat">
              <legend>Generated artifacts &amp; workspace</legend>
              <p className="ecub__hint">{arch.artifacts.length} files written. {arch.workspace.notes}</p>
              <div className="arch__paths">
                <div><strong>IDE project:</strong> <code>{arch.workspace.projectPath}</code></div>
                <div><strong>K-Stack / BSW output path:</strong> <code>{arch.workspace.kstackBswPath}</code></div>
              </div>
              <ul className="arch__files">
                {arch.artifacts.slice(0, 80).map((a, i) => (
                  <li key={i}><span className="ecub__opt">{a.kind}</span> <code>{a.path}</code></li>
                ))}
              </ul>
            </fieldset>
          )}
        </>
      )}
    </div>
  );
}

function ArchLayer({ title, note, onNote, children }: { title: string; note: string; onNote: (v: string) => void; children: ReactNode }) {
  return (
    <fieldset className="ecub__cat">
      <legend>{title}</legend>
      <div className="arch__grid">{children}</div>
      <textarea className="ecub__note" placeholder="Add anything the AI missed in this layer…" value={note} onChange={(e) => onNote(e.target.value)} />
    </fieldset>
  );
}

function SwcCard({ swc, onChange }: { swc: Swc; onChange: (patch: Partial<Swc>) => void }) {
  return (
    <div className={`arch__card ${swc.selected ? "" : "arch__card--off"}`}>
      <div className="arch__card-head">
        <label className="arch__pick">
          <input type="checkbox" checked={swc.selected} onChange={(e) => onChange({ selected: e.target.checked })} />
          <strong>{swc.name}</strong>
        </label>
        {swc.feature && <span className="ecub__opt">{swc.feature}</span>}
      </div>
      <div className="arch__sub">Runnables &amp; logic</div>
      <ul className="arch__mini">
        {swc.runnables.map((r, i) => (
          <li key={i}>
            <div>{r.name} <span className="ecub__opt">{r.event}{r.periodMs ? ` ${r.periodMs}ms` : ""}</span></div>
            {r.logic && <div className="arch__logic">{r.logic}</div>}
            {r.code && <pre className="arch__code">{r.code}</pre>}
          </li>
        ))}
      </ul>
      <div className="arch__sub">Ports / interfaces</div>
      <ul className="arch__mini">
        {swc.ports.map((p, i) => (
          <li key={i}>{p.name} <span className="ecub__opt">{p.direction} · {p.kind}</span>{p.elements.length ? ` (${p.elements.join(", ")})` : ""}</li>
        ))}
      </ul>
      {swc.pim.length > 0 && (
        <>
          <div className="arch__sub">PIM</div>
          <ul className="arch__mini">
            {swc.pim.map((v, i) => <li key={i}>{v.name}: {v.type}{v.init ? ` = ${v.init}` : ""}</li>)}
          </ul>
        </>
      )}
      <textarea className="arch__note" placeholder="Manual entry for this SWC…" value={swc.note} onChange={(e) => onChange({ note: e.target.value })} />
    </div>
  );
}

function ModuleCard({
  mod,
  tag,
  onChange,
}: {
  mod: BswModule | McalModule;
  tag?: string;
  onChange: (patch: { selected?: boolean; note?: string }) => void;
}) {
  return (
    <div className={`arch__card ${mod.selected ? "" : "arch__card--off"}`}>
      <div className="arch__card-head">
        <label className="arch__pick">
          <input type="checkbox" checked={mod.selected} onChange={(e) => onChange({ selected: e.target.checked })} />
          <strong>{mod.name}</strong>
        </label>
        {tag && <span className="ecub__opt">{tag}</span>}
      </div>
      {mod.description && <div className="arch__desc">{mod.description}</div>}
      {mod.config.length > 0 && (
        <ul className="arch__mini">
          {mod.config.map((c, i) => <li key={i}>{c.name}: <code>{String(c.value)}</code></li>)}
        </ul>
      )}
      <textarea className="arch__note" placeholder="Manual entry for this module…" value={mod.note} onChange={(e) => onChange({ note: e.target.value })} />
    </div>
  );
}
