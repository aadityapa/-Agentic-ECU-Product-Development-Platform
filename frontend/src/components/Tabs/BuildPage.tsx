import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "../../types/project";
import { buildEnvClient, type BuildEnv, type IdeSyncResult, type OpenResult } from "../../api/buildEnvClient";

// Build phase. We do NOT compile in-app. We detect the installed IDE / toolchain
// / K-Stack, show the generated project + ARXML paths, and open the tools so the
// engineer drives the base build. A second build (after K-Stack generates
// BSW/MCAL) is done in the IDE. Flashing to real hardware is a later stage.
//
// No generic fallback: when no IDE/toolchain was chosen for the project,
// `needsIde` sends the engineer to the Architecture page. The project is
// generated for the chosen IDE specifically (AI-generated files when the IDE
// has no built-in template) — even if that IDE is not installed here.
export function BuildPage({ project }: { project: Project }) {
  const [env, setEnv] = useState<BuildEnv | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openResult, setOpenResult] = useState<OpenResult | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<IdeSyncResult | null>(null);

  const detect = useCallback(async () => {
    setDetecting(true);
    setError(null);
    try {
      setEnv(await buildEnvClient.detect(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDetecting(false);
    }
  }, [project.id]);

  useEffect(() => {
    void detect();
  }, [detect]);

  const syncIde = async () => {
    setSyncing(true);
    setError(null);
    setSyncResult(null);
    try {
      setSyncResult(await buildEnvClient.syncIde(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  };

  // ref guard: a fast double-click could fire before the disabled state
  // re-renders, launching the IDE twice — block re-entry synchronously.
  const openingRef = useRef(false);
  const openTools = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    setOpenResult(null);
    try {
      setOpenResult(await buildEnvClient.open(project.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      openingRef.current = false;
      setOpening(false);
    }
  };

  const ides = env?.tools.filter((t) => t.category === "ide") ?? [];
  const compilers = env?.tools.filter((t) => t.category === "toolchain") ?? [];
  const kstack = env?.tools.find((t) => t.category === "kstack");
  const chosenIde = ides.find((t) => t.selected);
  const missing = env?.missing ?? [];
  const needsIde = env?.needsIde ?? false;

  return (
    <div className="build">
      <div className="build__head">
        <div>
          <h2 className="build__title">Build</h2>
          <p className="build__sub">
            Detect your installed IDE, toolchain and K-Stack, then open them. You load the ARXML and
            drive the base build; a second build after K-Stack generates BSW/MCAL.
          </p>
        </div>
        <div className="build__actions">
          <button className="btn" onClick={() => void detect()} disabled={detecting}>
            {detecting ? "Detecting…" : "Re-detect"}
          </button>
          <button
            className="btn"
            onClick={() => void syncIde()}
            disabled={syncing || !env?.hasArtifacts || needsIde}
            title="After K-Stack generated BSW/MCAL into src/bsw, update the chosen IDE's project to include every generated file."
          >
            {syncing ? "Syncing…" : "Sync IDE project"}
          </button>
          <button
            className="btn btn--primary"
            onClick={() => void openTools()}
            disabled={opening || !env?.hasArtifacts || needsIde}
            title={
              needsIde
                ? "Choose the IDE & toolchain on the Architecture page first."
                : env?.hasArtifacts
                  ? ""
                  : "Generate architecture artifacts first."
            }
          >
            {opening ? "Opening…" : "Open IDE + K-Stack"}
          </button>
        </div>
      </div>

      {error && <p className="an__error">{error}</p>}

      {syncResult && (
        <div className={syncResult.updated && syncResult.ideRunning ? "build__warn" : "build__result"}>
          {syncResult.message} {syncResult.updated ? `(${syncResult.files} project entries)` : ""}
        </div>
      )}

      {!env?.hasArtifacts && (
        <div className="build__warn">
          No generated project yet. Go to Architecture, generate the design and its artifacts, then
          come back here.
        </div>
      )}

      {needsIde && (
        <div className="build__warn">
          No IDE/toolchain chosen for this project. Choose them on the{" "}
          <strong>Architecture</strong> page and regenerate the project — it is generated for that
          IDE specifically (AI-generated when the IDE isn't built in). No generic Eclipse project is
          created.
        </div>
      )}

      {missing.length > 0 && env?.hasArtifacts && !needsIde && (
        <div className="build__warn">
          Missing required tool{missing.length > 1 ? "s" : ""}: <strong>{missing.join(", ")}</strong>.
          Install {missing.length > 1 ? "them" : "it"} (or set <code>KSTACK_PATH</code> in
          <code> backend/.env</code> for K-Stack), then re-detect. Your project files are still
          generated for the chosen IDE — you can open the project folder manually meanwhile.
        </div>
      )}

      {env && (
        <div className="build__paths">
          <div className="build__row">
            <span className="build__k">Controller</span>
            <span className="build__v">{env.controller || "—"}</span>
          </div>
          <div className="build__row">
            <span className="build__k">Toolchain</span>
            <span className="build__v">{env.toolchain.join(", ") || "—"}</span>
          </div>
          <div className="build__row">
            <span className="build__k">Chosen IDE</span>
            <span className="build__v">
              {chosenIde
                ? chosenIde.label
                : needsIde
                  ? "not set — choose on the Architecture page"
                  : "—"}
            </span>
          </div>
          <div className="build__row">
            <span className="build__k">Project</span>
            <span className="build__v build__mono">{env.projectPath || "—"}</span>
          </div>
          <div className="build__row">
            <span className="build__k">ARXML</span>
            <span className="build__v build__mono">{env.arxmlPath || "—"}</span>
          </div>
          <div className="build__row">
            <span className="build__k">K-Stack → BSW/MCAL</span>
            <span className="build__v build__mono">{env.kstackBswPath || "—"}</span>
          </div>
          <div className="build__row">
            <span className="build__k">K-Stack workspace</span>
            <span className="build__v build__mono">{env.kstackWorkspace || "—"}</span>
          </div>
          <div className="build__row">
            <span className="build__k">K-Stack project (.kpa)</span>
            <span className="build__v build__mono">{env.kstackProject || "—"}</span>
          </div>
        </div>
      )}

      <div className="build__grid">
        <ToolCard title="IDE / toolchain" tools={ides} />
        <ToolCard title="Compilers & build tools" tools={compilers} />
        {kstack && <ToolCard title="K-Stack (BSW/MCAL generator)" tools={[kstack]} />}
      </div>

      {openResult && (
        <div className="build__result">
          {openResult.opened.length > 0 && (
            <p className="build__ok">Opened: {openResult.opened.join(", ")}.</p>
          )}
          {openResult.errors.map((e, i) => (
            <p key={i} className="an__error">{e}</p>
          ))}
          <p className="build__hint">
            In the IDE: load the ARXML from the path above and start the base build. After K-Stack
            generates BSW/MCAL into the BSW path, run the second build in the IDE.
          </p>
        </div>
      )}
    </div>
  );
}

function ToolCard({ title, tools }: { title: string; tools: { id: string; label: string; installed: boolean; path: string | null; selected: boolean; note: string }[] }) {
  return (
    <div className="build__card">
      <div className="build__cardhead">{title}</div>
      {tools.length === 0 && <p className="build__empty">None.</p>}
      {tools.map((t) => (
        <div key={t.id} className={`build__tool ${t.selected ? "is-selected" : ""}`}>
          <span className={`build__dot ${t.installed ? "is-on" : "is-off"}`} aria-hidden />
          <div className="build__toolbody">
            <div className="build__toolname">
              {t.label}
              {t.selected && <span className="build__badge">chosen</span>}
              <span className={`build__state ${t.installed ? "is-on" : "is-off"}`}>
                {t.installed ? "installed" : "not found"}
              </span>
            </div>
            {t.path && <div className="build__toolpath">{t.path}</div>}
            {t.note && <div className="build__toolnote">{t.note}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}
