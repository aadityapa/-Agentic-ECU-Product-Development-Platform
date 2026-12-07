import { useEffect, useState } from "react";
import {
  isReleaseState, pickForFlash, releasesClient, type Release, type ReleaseBuild, type ReleaseState,
} from "../../api/releasesClient";
import "./baselines.css";

// Software Design > Release software: every software release is marked with the System Engineering baseline its build
// was made from ("<Milestone> · SYS-BL vX.Y"). A release is made from a passed build whose baseline is Approved; its
// version is the one the build compiled in (Karnex_Release.c), its files carry the baseline in their names, and its
// release notes are written as Word and PDF. A release never changes.

const day = (iso: string) => (iso ? iso.replace("T", " ").replace(/:\d\dZ?$/, "").replace("Z", "") : "");
const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} B`);

/** "Built from B-sample · SYS-BL v1.2", or the rebuild prompt when Software Design moved to a newer baseline. */
export function BuildBaselineChip({ projectId, onOpen }: { projectId: string; onOpen?: (area: string) => void }) {
  const [state, setState] = useState<ReleaseState | null>(null);
  useEffect(() => {
    let alive = true;
    releasesClient.get(projectId).then((s) => { if (alive && isReleaseState(s)) setState(s); }).catch(() => undefined);
    return () => { alive = false; };
  }, [projectId]);
  if (!state) return null;
  const last = state.builds[0];
  const mark = state.mark;
  const built = last?.baseline;
  const moved = !!last && !!mark.baselineId && built?.baselineId !== mark.baselineId;
  return (
    <div className="bl-stage" data-testid="build-baseline">
      <div className="bl-row">
        <span className="bl-chip" data-testid="build-baseline-chip">
          {!last ? <>Not built yet · the next build is made from <strong>{mark.text}</strong></>
            : built?.traceable ? <>Built from <strong>{built.text}</strong>{last.swVersion ? ` · version ${last.swVersion}` : ""}</>
              : <>Last build: <strong>No baseline</strong> (not traceable)</>}
        </span>
        {onOpen && <button type="button" className="bl-link" onClick={() => onOpen("release")}>Release software</button>}
      </div>
      {moved && (
        <p className="bl-banner" role="status">
          Software Design now works on {mark.text}; the last build was made from {built?.traceable ? built.text : "no baseline"}. Rebuild to build from it.
        </p>
      )}
    </div>
  );
}

function CreateRelease({ projectId, build, onDone, onCancel }: {
  projectId: string; build: ReleaseBuild; onDone: (s: ReleaseState) => void; onCancel: () => void;
}) {
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form className="bl-form bl-card" aria-label="Create release" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true); setError("");
      try { onDone((await releasesClient.create(projectId, build.id, notes)).state); } catch (x) { setError(x instanceof Error ? x.message : String(x)); } finally { setBusy(false); }
    }}>
      <h3>Create release from build {build.id}</h3>
      <div className="bl-grid">
        <label className="bl-field">Version (compiled into this build)
          <input className="bl-input" value={build.swVersion ?? ""} readOnly aria-readonly="true" />
        </label>
        <label className="bl-field">Baseline (from the build)
          <input className="bl-input" value={build.baseline?.text ?? "No baseline"} readOnly aria-readonly="true" />
        </label>
        <label className="bl-field bl-field--wide">Release notes
          <textarea className="bl-input" rows={3} value={notes} placeholder="What changed, known issues" onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>
      <p className="bl-note">A release never changes once created. Its files are copied with the baseline in their names, with their sha256.</p>
      {error && <p className="bl-error" role="alert">{error}</p>}
      <div className="bl-row">
        <button type="submit" className="bl-btn bl-btn--primary" disabled={busy}>Create release {build.swVersion}</button>
        <button type="button" className="bl-btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function ReleaseRow({ projectId, r, onFlash }: { projectId: string; r: Release; onFlash: (r: Release) => void }) {
  return (
    <li className="bl-bl" data-testid={`release-${r.version}`}>
      <div className="bl-bl__top">
        <strong className="bl-bl__label">Release {r.version}</strong>
        <span className="bl-chip">{r.baseline.text}</span>
        <span className={`bl-verify bl-verify--${r.signature.status}`}>{r.signature.text}</span>
        <span className="bl-tag">{r.id}</span>
      </div>
      <p className="bl-bl__meta">
        {day(r.createdAt)}{r.createdBy ? ` by ${r.createdBy}` : ""} · build {r.build.id} ({r.build.configuration}{r.build.toolchain ? `, ${r.build.toolchain}` : ""})
        · fingerprint {r.baseline.short}{r.previous ? ` · after ${r.previous}` : ""}
      </p>
      {r.notes && <p className="bl-note">{r.notes}</p>}
      <ul className="bl-files" aria-label={`Files of release ${r.version}`}>
        {[...r.files, ...(r.notesFiles ?? [])].map((f) => (
          <li key={f.name}>
            <span className="bl-tag">{f.kind.toUpperCase()}</span>
            <span className="bl-files__name">{f.name}</span>
            <small className="bl-files__meta">{size(f.size)} · sha256 {f.sha256.slice(0, 12)}…</small>
            <span className="bl-files__acts"><a className="bl-link" href={releasesClient.fileUrl(projectId, r.id, f.name)} download={f.name}>Download</a></span>
          </li>
        ))}
      </ul>
      {(r.flashes ?? []).length > 0 && (
        <ul className="bl-crs" aria-label={`Flashes of release ${r.version}`}>
          {r.flashes!.map((x) => <li key={`${x.at}${x.jobId}`}>Flashed {day(x.at)} · {x.state || "?"}{x.jobId ? ` · job ${x.jobId}` : ""}{x.by ? ` · ${x.by}` : ""}</li>)}
        </ul>
      )}
      <div className="bl-row">
        <button type="button" className="bl-btn" onClick={() => onFlash(r)}>Flash this release</button>
      </div>
    </li>
  );
}

export function ReleasePanel({ projectId, onOpen }: { projectId: string; onOpen: (area: string) => void }) {
  const [state, setState] = useState<ReleaseState | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState("");
  const [from, setFrom] = useState<ReleaseBuild | null>(null);

  useEffect(() => {
    let alive = true;
    releasesClient.get(projectId).then((s) => { if (alive && isReleaseState(s)) { setState(s); setVersion(s.nextVersion); } })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [projectId]);

  if (!state) return <section className="bl">{error ? <p className="bl-error">{error}</p> : <p className="bl-note">Loading releases…</p>}</section>;
  const saveVersion = async () => {
    setError("");
    try { const s = await releasesClient.setNextVersion(projectId, version); setState(s); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const flash = (r: Release) => {
    pickForFlash({ projectId, releaseId: r.id, version: r.version, baseline: r.baseline.label, milestone: r.baseline.milestone });
    onOpen("flashing");
  };
  return (
    <section className="bl" data-testid="release-panel">
      <header className="bl-head">
        <div>
          <h2 className="bl-title">Release software</h2>
          <p className="bl-note">
            Every release is marked with the System Engineering baseline its build was made from; the ECU software carries
            it too (Karnex_Release.c: baseline, milestone, version, fingerprint).
          </p>
        </div>
      </header>
      <div className={`bl-draft ${state.mark.traceable ? "" : "is-changed"}`} data-testid="release-mark">
        Software Design works on <strong>{state.mark.text}</strong>
        {state.mark.traceable ? "" : ": builds are not traceable until Software Design selects an approved baseline."}
      </div>
      <div className="bl-card">
        <h3>Version for the next build</h3>
        <div className="bl-row">
          <input className="bl-input" aria-label="Version for the next build" value={version} onChange={(e) => setVersion(e.target.value)} />
          <button type="button" className="bl-btn" disabled={version === state.nextVersion} onClick={saveVersion}>Save</button>
          <span className="bl-note">The build compiles it into Karnex_Release.c; a release takes the version of its build.</span>
        </div>
        {error && <p className="bl-error" role="alert">{error}</p>}
      </div>

      <div className="bl-card">
        <h3>Builds</h3>
        {state.builds.length === 0 ? <p className="bl-note">No build yet. Build in IDE &amp; Workspace.</p> : (
          <table className="bl-table" aria-label="Builds">
            <thead><tr><th>Build</th><th>Status</th><th>Version</th><th>Baseline</th><th /></tr></thead>
            <tbody>
              {state.builds.map((b) => (
                <tr key={b.id}>
                  <td>{b.id}<br /><small className="bl-files__meta">{day(b.at)} · {b.configuration}</small></td>
                  <td>{b.status}</td>
                  <td>{b.swVersion || "—"}</td>
                  <td>{b.baseline?.traceable ? b.baseline.text : "No baseline"}</td>
                  <td>{b.eligible ? <small className="bl-files__meta">{b.eligible}</small>
                    : <button type="button" className="bl-btn bl-btn--primary" onClick={() => setFrom(b)}>Create release</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {from && <CreateRelease projectId={projectId} build={from} onCancel={() => setFrom(null)} onDone={(s) => { setState(s); setFrom(null); }} />}

      {state.releases.length === 0 ? <p className="bl-empty">No release yet.</p> : (
        <ul className="bl-list" aria-label="Releases">
          {state.releases.map((r) => <ReleaseRow key={r.id} projectId={projectId} r={r} onFlash={flash} />)}
        </ul>
      )}
    </section>
  );
}
