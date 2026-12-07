import { useEffect, useState } from "react";
import {
  baselinesClient, isState, STAGE_LABEL, type Baseline, type BaselineState, type Milestone, type StageId,
} from "../../api/baselinesClient";
import { isReleaseState, releasesClient, type Release } from "../../api/releasesClient";
import "./baselines.css";

// Project Status Report > Milestones: the project's milestones (configured in Project setup) in order, each with its
// date and status, the time left to it, its System Engineering baselines, which stages work on them, and the change
// requests and pending adoptions that concern it.

const DAY = 86_400_000;

/** Whole days from today to a YYYY-MM-DD date (negative: overdue); null without a date. */
export function daysTo(date: string, today: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  if (!m) return null;
  const target = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - now) / DAY);
}

export function timeText(m: Milestone, today?: Date): string {
  if (m.status === "closed") return m.date ? `Closed · target was ${m.date}` : "Closed";
  const d = daysTo(m.date, today);
  if (d === null) return "No target date";
  if (d === 0) return "Due today";
  return d > 0 ? `${d} day${d === 1 ? "" : "s"} left` : `${-d} day${d === -1 ? "" : "s"} overdue`;
}

/** Share of the time from the previous milestone's date (or the earliest baseline) to this one that has passed. */
function elapsed(m: Milestone, prev: Milestone | undefined, first: string, today: Date): number | null {
  const end = daysTo(m.date, today);
  if (end === null) return null;
  const startDays = prev ? daysTo(prev.date, today) : first ? daysTo(first.slice(0, 10), today) : null;
  if (startDays === null || end - startDays <= 0) return end <= 0 ? 100 : null;
  return Math.max(0, Math.min(100, Math.round((-startDays / (end - startDays)) * 100)));
}

const when = (iso: string) => (iso ? iso.slice(0, 10) : "");

export function MilestonesOverview({ projectId, onOpen, today }: {
  projectId: string; onOpen: (area: string) => void; today?: Date;
}) {
  const [state, setState] = useState<BaselineState | null>(null);
  const [error, setError] = useState("");
  const [releases, setReleases] = useState<Release[]>([]);
  useEffect(() => {
    let alive = true;
    releasesClient.get(projectId).then((r) => { if (alive && isReleaseState(r)) setReleases(r.releases); }).catch(() => undefined);
    return () => { alive = false; };
  }, [projectId]);
  useEffect(() => {
    let alive = true;
    baselinesClient.get(projectId).then((s) => { if (alive && isState(s)) setState(s); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [projectId]);

  if (error) return <p className="bl-error" role="alert">{error}</p>;
  if (!state) return <p className="bl-note">Loading milestones…</p>;
  const now = today ?? new Date();
  const ms = state.milestones;
  const byId: Record<string, Baseline> = Object.fromEntries(state.baselines.map((b) => [b.id, b]));
  const first = state.baselines.map((b) => b.createdAt).filter(Boolean).sort()[0] ?? "";
  const stages = Object.keys(STAGE_LABEL) as StageId[];

  return (
    <section className="bl" data-testid="milestones-overview">
      <header className="bl-head">
        <div>
          <h2 className="bl-title">Milestones</h2>
          <p className="bl-note">
            The project's milestones from Project setup, with the System Engineering baselines taken in each and the
            stages working on them.
          </p>
        </div>
        <span className="bl-row">
          <button type="button" className="bl-btn" onClick={() => onOpen("setup")}>Edit milestones in Project setup</button>
          <a className="bl-btn" href={baselinesClient.milestonesExportUrl(projectId, "docx")} download>Export Word</a>
          <a className="bl-btn" href={baselinesClient.milestonesExportUrl(projectId, "pdf")} download>Export PDF</a>
        </span>
      </header>
      {ms.length === 0 ? (
        <p className="bl-empty">No milestones yet. Add them in Project setup.</p>
      ) : (
        <ol className="bl-list" aria-label="Milestones">
          {ms.map((m, i) => {
            const bls = state.baselines.filter((b) => b.milestoneId === m.id);
            const ids = new Set(bls.map((b) => b.id));
            const using = stages.filter((s) => state.stages[s]?.baselineId && ids.has(state.stages[s].baselineId!));
            const pending = stages.filter((s) => state.stages[s]?.newer && ids.has(state.stages[s].newer!));
            const crs = state.crs.filter((c) => ids.has(c.to));
            const days = daysTo(m.date, now);
            const pct = m.status === "closed" ? 100 : elapsed(m, ms[i - 1], first, now);
            const late = m.status !== "closed" && days !== null && days < 0;
            return (
              <li key={m.id} className={`bl-mso bl-mso--${m.status}`} data-testid={`ms-${m.name}`}>
                <div className="bl-bl__top">
                  <span className="bl-ms__no">{i + 1}</span>
                  <strong className="bl-bl__label">{m.name}</strong>
                  <span className={`bl-status bl-status--ms-${m.status}`}>{m.status}</span>
                  {m.date && <span className="bl-tag">{m.date}</span>}
                  <span className={`bl-mso__time ${late ? "is-late" : ""}`}>{timeText(m, now)}</span>
                </div>
                {pct !== null && (
                  <span className="bl-mso__bar" aria-label={`${m.name}: ${pct}% of the time to the target date passed`} role="img">
                    <i className={late ? "is-late" : ""} style={{ width: `${pct}%` }} />
                  </span>
                )}
                {bls.length === 0 ? <p className="bl-note">No baseline in this milestone yet.</p> : (
                  <table className="bl-table" aria-label={`Baselines in ${m.name}`}>
                    <thead><tr><th>Baseline</th><th>Status</th><th>Approved</th><th>Stages on it</th></tr></thead>
                    <tbody>
                      {bls.map((b) => (
                        <tr key={b.id}>
                          <td>{b.label}</td>
                          <td>{b.status === "review" ? "In review" : b.status === "rejected" ? "Rejected" : b.superseded ? "Approved · superseded" : "Approved"}
                            {b.signatures?.length ? ` · ${b.signatures.length} signature${b.signatures.length === 1 ? "" : "s"}` : ""}</td>
                          <td>{when(b.approvedAt) || "—"}</td>
                          <td>{b.usedBy.length ? b.usedBy.map((s) => STAGE_LABEL[s]).join(", ") : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {using.length > 0 && (
                  <p className="bl-note">Working on this milestone: {using.map((s) => `${STAGE_LABEL[s]} (${state.stages[s].baselineLabel})`).join(", ")}.</p>
                )}
                {pending.length > 0 && (
                  <p className="bl-banner" role="status">
                    Open: {pending.map((s) => `${STAGE_LABEL[s]} still on ${state.stages[s].baselineLabel || "the live draft"}, ${state.stages[s].newerLabel} not adopted`).join("; ")}.
                  </p>
                )}
                {releases.some((r) => r.baseline.milestoneId === m.id) && (
                  <p className="bl-note" data-testid={`ms-releases-${m.name}`}>
                    Software releases: {releases.filter((r) => r.baseline.milestoneId === m.id)
                      .map((r) => `${r.version} (${r.baseline.label}, ${r.createdAt.slice(0, 10)})`).join("; ")}.
                  </p>
                )}
                {crs.length > 0 && (
                  <ul className="bl-crs" aria-label={`Change requests into ${m.name}`}>
                    {crs.map((c) => (
                      <li key={c.id}><strong>{c.id}</strong> {STAGE_LABEL[c.stage]}: {c.fromLabel || "none"} → {byId[c.to]?.label ?? c.toLabel}. {c.reason} <small>{c.by} · {when(c.at)}</small></li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
