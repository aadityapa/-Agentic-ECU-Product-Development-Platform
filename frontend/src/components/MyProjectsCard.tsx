import { useEffect, useMemo, useState } from "react";
import type { ProjectStatus, ProjectSummary } from "../types/project";
import type { User } from "../api/authClient";
import { projectClient } from "../api/projectClient";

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

/** Right side of the Start screen: the signed-in user's projects, and the ones still being worked on.
 *  The server sends each engineer only their own projects; the administrator gets everyone's, with whose. */
export function MyProjectsCard({ user, onOpen }: { user: User | null; onOpen?: (id: string) => void }) {
  const [items, setItems] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"working" | "all">("working");
  const [q, setQ] = useState("");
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
  const shown = (tab === "working" ? working : all).filter((p) => {
    const s = q.trim().toLowerCase();
    return !s || p.name.toLowerCase().includes(s) || (p.ecuType ?? "").toLowerCase().includes(s)
      || (p.ownerName ?? p.owner ?? "").toLowerCase().includes(s);
  });

  return (
    <aside className="myproj" aria-labelledby="myproj-h">
      <div className="myproj__head">
        <h3 id="myproj-h" className="myproj__h">{admin ? "All projects" : "My projects"}</h3>
        {items && <span className="myproj__count">{all.length} project{all.length === 1 ? "" : "s"}</span>}
      </div>
      {admin && <p className="myproj__note">As administrator you see every engineer's projects. Engineers see only their own.</p>}
      <div className="myproj__tabs" role="tablist" aria-label="Project lists">
        <button type="button" role="tab" aria-selected={tab === "working"} className={`myproj__tab ${tab === "working" ? "is-on" : ""}`}
          onClick={() => setTab("working")}>Working list <span className="myproj__n">{working.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === "all"} className={`myproj__tab ${tab === "all" ? "is-on" : ""}`}
          onClick={() => setTab("all")}>{admin ? "All" : "All mine"} <span className="myproj__n">{all.length}</span></button>
      </div>
      {all.length > 5 && (
        <input className="wiz__input myproj__search" type="search" placeholder="Find a project" aria-label="Find a project"
          value={q} onChange={(e) => setQ(e.target.value)} />
      )}

      {!items && <p className="myproj__empty">Loading…</p>}
      {error && <p className="myproj__empty" role="alert">The projects could not be loaded. ({error})</p>}
      {items && !error && shown.length === 0 && (
        <p className="myproj__empty">
          {q ? "No project matches." : tab === "working"
            ? (all.length ? "Nothing in progress: every project is validated." : "No projects yet. Create one on the left.")
            : "No projects yet. Create one on the left."}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="myproj__list" aria-label={tab === "working" ? "Working list" : "Projects"}>
          {shown.map((p) => {
            const total = p.stagesTotal ?? 0;
            const done = Math.min(p.stagesDone ?? 0, total);
            return (
              <li key={p.id}>
                <button type="button" className="myproj__row" onClick={() => onOpen?.(p.id)} title={`Open ${p.name}`}>
                  <span className="myproj__top">
                    <span className="myproj__name">{p.name}</span>
                    <span className={`badge badge--${p.status}`}>{STATUS_LABEL[p.status] ?? p.status}</span>
                  </span>
                  <span className="myproj__meta">
                    {p.ecuType ?? "ECU not chosen"} · {ago(p.updatedAt)}
                    {admin && <> · <span className="myproj__owner">{p.ownerName ?? p.owner ?? "no owner"}</span></>}
                  </span>
                  {tab === "working" && total > 0 && (
                    <span className="myproj__stage">
                      <span className="myproj__bar" aria-hidden><span style={{ width: `${Math.round((done / total) * 100)}%` }} /></span>
                      <span>Next: {p.stage || "done"} · {done}/{total}</span>
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
