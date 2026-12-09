import { useEffect, useState, type ReactNode } from "react";
import type { Project } from "../../types/project";
import type { EcuArchitecture, Swc, BswModule, McalModule } from "../../types/ecuArch";
import { ecuArchClient } from "../../api/ecuArchClient";
import { AiProgress } from "../AiProgress";

// Software architecture, built from what the earlier stages decided (KARNEX, 2026-12-09: "This architecture should be
// take all the inputs from the stages"): the hardware and features of Software Design's baseline, the software
// requirements (the same application layer K-Stack makes) and the IDE and compiler of Development Environment Setup.
// No AI and no questions: the page shows what it read, what is missing, and the layers to review (tick, untick,
// notes), then generates the IDE project, SWC code and ARXML for the IDE of Development Environment Setup.
export function ArchitecturePage({ project, onOpenTab }: { project: Project; onOpenTab?: (tab: string) => void }) {
  const [arch, setArch] = useState<EcuArchitecture | null>(null);
  const [phase, setPhase] = useState<"" | "build" | "artifacts">("");
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const build = async () => {
    setPhase("build");
    setError(null);
    try {
      const a = await ecuArchClient.fromStages(project.id);
      setArch(a);
      setNotes(a.layerNotes || {});
      setSaved(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhase("");
    }
  };

  useEffect(() => {
    let alive = true;
    ecuArchClient
      .get(project.id)
      .then((existing) => {
        if (!alive) return;
        // one made by the earlier AI flow (or none yet) is built again from the stages
        if (existing && existing.source === "stages") {
          setArch(existing);
          setNotes(existing.layerNotes || {});
        } else {
          void build();
        }
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const ideReady = !!(arch?.ide ?? "").trim();

  const patchSwc = (id: string, patch: Partial<Swc>) =>
    setArch((a) => (a ? { ...a, swcs: a.swcs.map((s) => (s.id === id ? { ...s, ...patch } : s)) } : a));
  const patchBsw = (id: string, patch: Partial<BswModule>) =>
    setArch((a) => (a ? { ...a, bsw: a.bsw.map((m) => (m.id === id ? { ...m, ...patch } : m)) } : a));
  const patchMcal = (id: string, patch: Partial<McalModule>) =>
    setArch((a) => (a ? { ...a, mcal: a.mcal.map((m) => (m.id === id ? { ...m, ...patch } : m)) } : a));

  const saveArch = async (confirm: boolean) => {
    if (!arch) return;
    setBusy(true);
    setError(null);
    try {
      setArch(await ecuArchClient.save(project.id, { layerNotes: notes, swcs: arch.swcs, bsw: arch.bsw, mcal: arch.mcal, confirm }));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const genArtifacts = async () => {
    if (!ideReady) return;
    setPhase("artifacts");
    setError(null);
    try {
      await ecuArchClient.save(project.id, { layerNotes: notes, swcs: arch!.swcs, bsw: arch!.bsw, mcal: arch!.mcal });
      setArch(await ecuArchClient.artifacts(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhase("");
    }
  };

  const setNote = (layer: string, v: string) => {
    setNotes((n) => ({ ...n, [layer]: v }));
    setSaved(false);
  };

  if (phase === "artifacts")
    return <div className="arch"><AiProgress label={`Generating the ${arch?.ide || "IDE"} project, SWC code and ARXML…`} expectedMs={8000} /></div>;
  if (!arch)
    return error ? <div className="arch"><p className="an__error">{error}</p></div>
      : <div className="arch"><p className="ecub__hint">Building the architecture from the earlier stages…</p></div>;

  const i = arch.inputs ?? {};
  const swr = i.swRequirements ?? { total: 0, approved: 0, used: 0 };
  const warn = (arch.findings ?? []).filter((f) => f.level !== "info");
  const info = (arch.findings ?? []).filter((f) => f.level === "info");

  return (
    <div className="arch">
      {error && <p className="an__error" role="alert">{error}</p>}
      <fieldset className="ecub__cat" aria-label="What the architecture is built from">
        <legend>Built from the earlier stages · no AI</legend>
        <ul className="arch__inputs">
          <li><b>Software requirements</b> (Software Design), the base of the application layer: {swr.used} in Software requirements
            ({swr.approved} approved){swr.total > swr.used ? `, ${swr.total - swr.used} left out` : ""}. Each SWC, runnable and port comes from them.
            {onOpenTab && <> <button type="button" className="clarq__use" onClick={() => onOpenTab("swreq")}>Open</button></>}</li>
          <li><b>Hardware</b> (System Engineering, {i.baseline || "the live draft"}): {[i.ecu, i.board, i.mcu, i.crystal && `crystal ${i.crystal}`].filter(Boolean).join(" · ") || "no ECU chosen yet"}
            {" · "}{i.signals ?? 0} finalized signals{i.can?.length ? ` · CAN ${i.can.join(", ")}` : ""}{i.lin?.length ? ` · LIN ${i.lin.join(", ")}` : ""}</li>
          <li><b>Features</b> ({i.baseline || "the live draft"}): {i.features?.length ? `${i.features.length}: ${i.features.join(", ")}` : "none"}</li>
          <li><b>IDE and compiler</b> (Development Environment Setup): {[arch.ide, arch.toolchain.join(", ")].filter(Boolean).join(" · ") || "not set up yet"}
            {onOpenTab && <> <button type="button" className="clarq__use" onClick={() => onOpenTab("devenv")}>Change</button></>}</li>
        </ul>
        {warn.length > 0 && (
          <details className="arch__findings">
            <summary>{warn.length} thing(s) to look at</summary>
            <ul>{warn.map((f, n) => <li key={n}>{f.text}</li>)}</ul>
          </details>
        )}
        {info.map((f, n) => <p key={n} className="ecub__hint">{f.text}</p>)}
        <div className="ecub__actions">
          <span className="ecub__hint">{arch.builtAt ? `Built ${arch.builtAt.replace("T", " ").slice(0, 16)} UTC.` : ""} Build again after a stage changes.</span>
          <button className="btn" onClick={() => void build()} disabled={busy || phase === "build"}>
            {phase === "build" ? "Building…" : "Build again from the stages"}</button>
        </div>
      </fieldset>

      <div className="ecub__actions" style={{ margin: "6px 0 12px" }}>
        {saved && <span className="chip chip--ok">Saved</span>}
        {arch.confirmed && <span className="chip chip--ok">confirmed</span>}
        <button className="btn" onClick={() => saveArch(false)} disabled={busy}>Save selections</button>
        <button className="btn btn--primary" onClick={() => saveArch(true)} disabled={busy}>Confirm architecture</button>
        <button className="btn btn--primary" onClick={genArtifacts} disabled={busy || !ideReady}
          title={ideReady ? "" : "Set up the IDE in Development Environment Setup first."}>
          Generate IDE project / SWC code / ARXML
        </button>
      </div>

      <ArchLayer title="Application layer — SWCs (from the software requirements)" note={notes.application ?? ""} onNote={(v) => setNote("application", v)}>
        {arch.swcs.map((s) => <SwcCard key={s.id} swc={s} onChange={(p) => patchSwc(s.id, p)} />)}
        {arch.swcs.length === 0 && <p className="an__none">No SWC yet: confirm software designs in System specification analysis; they go to Software requirements and build this layer.</p>}
      </ArchLayer>

      <ArchLayer title="RTE" note={notes.rte ?? ""} onNote={(v) => setNote("rte", v)}>
        <ul className="arch__list">
          {arch.rte.map((c, n) => (
            <li key={n} className="arch__rte">{c.fromRef} <span aria-hidden>→</span> {c.toRef} <span className="ecub__opt">{c.kind}</span></li>
          ))}
          {arch.rte.length === 0 && <li className="an__none">No connections</li>}
        </ul>
      </ArchLayer>

      <ArchLayer title="BSW — what the ECU needs for its hardware and requirements" note={notes.bsw ?? ""} onNote={(v) => setNote("bsw", v)}>
        {arch.bsw.map((b) => <ModuleCard key={b.id} mod={b} tag={b.category} onChange={(p) => patchBsw(b.id, p)} />)}
      </ArchLayer>

      <ArchLayer title={`MCAL — ${arch.controller ?? "controller"} (from the finalized hardware signals)`} note={notes.mcal ?? ""} onNote={(v) => setNote("mcal", v)}>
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
            {arch.artifacts.slice(0, 80).map((a, n) => (
              <li key={n}><span className="ecub__opt">{a.kind}</span> <code>{a.path}</code></li>
            ))}
          </ul>
        </fieldset>
      )}
    </div>
  );
}

function ArchLayer({ title, note, onNote, children }: { title: string; note: string; onNote: (v: string) => void; children: ReactNode }) {
  return (
    <fieldset className="ecub__cat">
      <legend>{title}</legend>
      <div className="arch__grid">{children}</div>
      <textarea className="ecub__note" placeholder="Add anything missing in this layer…" value={note} onChange={(e) => onNote(e.target.value)} />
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
