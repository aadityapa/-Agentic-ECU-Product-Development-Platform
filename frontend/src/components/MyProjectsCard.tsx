import { useEffect, useMemo, useState } from "react";
import type { ProjectStatus, ProjectSummary } from "../types/project";
import type { User } from "../api/authClient";
import { projectClient } from "../api/projectClient";
import { PHASES } from "./Tabs/phaseRegistry";
import { phaseMeasure } from "./Tabs/areaMeasures";

const STATUS_LABEL: Record<ProjectStatus, string> = {
  draft: "Draft",
  analyzing: "Analyzing",
  in_progress: "In progress",
  validated: "Validated",
  error: "Error",
};

/** Still to be worked on: not validated and not every stage done. */
export function isWorking(p: ProjectSummary): boolean {
  if (p.status === "validated") return false;
  return !(p.stagesTotal && (p.stagesDone ?? 0) >= p.stagesTotal);
}

function ago(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 31) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString();
}

/** The signed-in user's part in a project: the server sends an engineer only the projects they own;
 *  the administrator gets everyone's, with whose each one is. */
export function roleIn(p: ProjectSummary, user: User | null): string | null {
  if (!user) return null;
  if (user.role !== "admin") return "Owner";
  return p.owner && p.owner === user.username ? "Owner" : "Administrator";
}

/** Matches the search text against name, customer, MCU / ECU and owner. */
export function matches(p: ProjectSummary, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [p.name, p.customer, p.mcu, p.ecuType, p.ownerName ?? p.owner].some((v) => (v ?? "").toLowerCase().includes(s));
}

function PhaseProgress({ p }: { p: ProjectSummary }) {
  return (
    <span className="myproj__phases" role="list" aria-label="Progress per phase">
      {PHASES.map((ph) => {
        // the same measure as the phase tabs inside the project (areaMeasures.ts)
        const m = phaseMeasure(ph, { data: p.progress, workflow: p.workflow, ecuType: p.ecuType });
        const pct = m ?? 0;
        const text = m === null ? `${ph.label}: not tracked yet` : `${ph.label}: ${m}% done`;
        return (
          <span key={ph.id} role="listitem" className={`myproj__ph ${m === null ? "myproj__ph--none" : ""}`} title={text} aria-label={text}>
            <span style={{ width: `${pct}%` }} />
          </span>
        );
      })}
    </span>
  );
}

interface Props {
  user: User | null;
  onOpen?: (id: string) => void;
  onCreateNew?: () => void;
  onOpenExisting?: () => void;
}

/** The home page after sign-in: the projects the signed-in user may open, as cards. */
export function MyProjectsCard({ user, onOpen, onCreateNew, onOpenExisting }: Props) {
  const [items, setItems] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"working" | "all">("all");
  const [q, setQ] = useState("");
  // deleting a draft: asked once on the card, then removed from the list
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [delError, setDelError] = useState("");
  const doDelete = async (id: string) => {
    setBusyId(id); setDelError("");
    try {
      await projectClient.delete(id);
      setItems((cur) => (cur ?? []).filter((p) => p.id !== id));
      setConfirmId(null);
    } catch (e) {
      setDelError(`The draft could not be deleted. (${e instanceof Error ? e.message : String(e)})`);
    } finally { setBusyId(null); }
  };
  useEffect(() => {
    let alive = true;
    projectClient.list()
      .then((r) => { if (alive) setItems(Array.isArray(r) ? r : []); })
      .catch((e) => { if (alive) { setItems([]); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [user?.username]);

  const admin = user?.role === "admin";
  const all = items ?? [];
  const working = useMemo(() => all.filter(isWorking), [all]);
  const shown = (tab === "working" ? working : all).filter((p) => matches(p, q));

  return (
    <section className="myproj" aria-labelledby="myproj-h">
      <div className="myproj__head">
        <h3 id="myproj-h" className="myproj__h">{admin ? "All projects" : "My projects"}</h3>
        {items && <span className="myproj__count">{all.length} project{all.length === 1 ? "" : "s"}</span>}
        <span className="myproj__actions">
          {onOpenExisting && <button type="button" className="btn" onClick={onOpenExisting}>Open…</button>}
          {onCreateNew && <button type="button" className="btn btn--primary" onClick={onCreateNew}>New project</button>}
        </span>
      </div>
      {admin && <p className="myproj__note">As administrator you see every engineer's projects. Engineers see only their own.</p>}
      <div className="myproj__tools">
        <input className="wiz__input myproj__search" type="search" placeholder="Search by name, customer or MCU" aria-label="Search projects"
          value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="myproj__tabs" role="tablist" aria-label="Project lists">
          <button type="button" role="tab" aria-selected={tab === "all"} className={`myproj__tab ${tab === "all" ? "is-on" : ""}`}
            onClick={() => setTab("all")}>{admin ? "All" : "All mine"} <span className="myproj__n">{all.length}</span></button>
          <button type="button" role="tab" aria-selected={tab === "working"} className={`myproj__tab ${tab === "working" ? "is-on" : ""}`}
            onClick={() => setTab("working")}>Working list <span className="myproj__n">{working.length}</span></button>
        </div>
      </div>

      {!items && <p className="myproj__empty">Loading…</p>}
      {error && <p className="myproj__empty" role="alert">The projects could not be loaded. ({error})</p>}
      {items && !error && shown.length === 0 && (
        <div className="myproj__none">
          <p className="myproj__empty">
            {q ? "No project matches." : tab === "working"
              ? (all.length ? "Nothing in progress: every project is validated." : "No projects yet.")
              : "No projects yet."}
          </p>
          {!q && all.length === 0 && onCreateNew && (
            <button type="button" className="btn btn--primary" onClick={onCreateNew}>Create your first project</button>
          )}
        </div>
      )}
      {delError && <p className="myproj__empty" role="alert">{delError}</p>}
      {shown.length > 0 && (
        <ul className="myproj__grid" aria-label={tab === "working" ? "Working list" : "Projects"}>
          {shown.map((p) => {
            const total = p.stagesTotal ?? 0;
            const done = Math.min(p.stagesDone ?? 0, total);
            const role = roleIn(p, user);
            const draft = p.status === "draft";       // only a draft can be deleted from its card (engineer, 2026-12-08)
            return (
              <li key={p.id} className={draft ? "myproj__item myproj__item--draft" : "myproj__item"}>
                <button type="button" className="myproj__card" onClick={() => onOpen?.(p.id)} title={`Open ${p.name}`}>
                  <span className="myproj__top">
                    <span className="myproj__name">{p.name}</span>
                    <span className={`badge badge--${p.status}`}>{STATUS_LABEL[p.status] ?? p.status}</span>
                  </span>
                  <span className="myproj__facts">
                    {p.customer && <span>{p.customer}</span>}
                    {p.projectStatus && <span className="myproj__phase" title="Project status">{p.projectStatus}</span>}
                    <span>{p.mcu ?? p.ecuType ?? "MCU not chosen"}</span>
                    {role && <span className="myproj__role">{role}</span>}
                    {admin && <span className="myproj__owner">{p.ownerName ?? p.owner ?? "no owner"}</span>}
                  </span>
                  <PhaseProgress p={p} />
                  <span className="myproj__meta">
                    {total > 0 && <>Next: {p.stage || "done"} · {done}/{total} · </>}
                    Updated {ago(p.updatedAt)}
                  </span>
                </button>
                {draft && (confirmId === p.id ? (
                  <span className="myproj__confirm" role="group" aria-label={`Delete draft ${p.name}?`}>
                    <span className="myproj__ask">Delete this draft? This cannot be undone.</span>
                    <button type="button" className="btn btn--sm btn--danger" disabled={busyId === p.id} onClick={() => doDelete(p.id)}>
                      {busyId === p.id ? "Deleting…" : "Delete"}
                    </button>
                    <button type="button" className="btn btn--sm" disabled={busyId === p.id} onClick={() => setConfirmId(null)}>Cancel</button>
                  </span>
                ) : (
                  <button type="button" className="myproj__del" title="Delete this draft" aria-label={`Delete draft ${p.name}`}
                    onClick={() => { setDelError(""); setConfirmId(p.id); }}>
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5" />
                    </svg>
                    Delete
                  </button>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
