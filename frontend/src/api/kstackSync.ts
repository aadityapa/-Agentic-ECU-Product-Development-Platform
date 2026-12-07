// Sync from K-Stack: after the studio has pushed a configuration, the engineer fixes things by hand in the
// K-Stack workspace. A sync reads the project back through the local agent (every container's parameters and
// references, the application SWCs and their connectors), runs K-Stack's validation, and lets AI Studio's
// server compare that with the baseline of the last push (backend api/kstack_sync.py). The engineer then adopts
// K-Stack's edits as the new baseline, so the next push does not send the studio's values over them.
// A sync only reads: nothing in K-Stack is changed by it.
import type { AgentFinding, AgentProject, AgentValidation, KStackAgent } from "./kstackAgent";

/** Key → value of everything read from K-Stack. `path#param`, `path#>ref`, `path#` (container), `SWC/...`. */
export type KStackValues = Record<string, string>;

export interface SyncChange {
  key: string; module: string; path: string; field: string; kind: "parameter" | "reference" | "container" | "swc";
  change: "added" | "removed" | "changed"; before: string | null; after: string | null;
  /** What the studio would send now; null: the studio does not send this. */
  studio: string | null;
  conflict: boolean; overwritten: boolean; kept: boolean; fixes: string[];
}
export interface SyncError extends AgentFinding { status: "new" | "open" | "resolved" }
export interface SyncSummary { edited: number; conflicts: number; resolved: number; open: number; new: number; overwritten: number }
export interface SyncSettings { beforePush: boolean; onOpen: boolean; autoAdopt: boolean }
export interface SyncHistory { at: string; kind: "push" | "sync" | "adopt"; note: string }
export interface SyncState {
  baseline: { takenAt: string; reason: string; kstackProject: string | null; values: number; findings: number } | null;
  keep: Record<string, string>; settings: SyncSettings; history: SyncHistory[]; last: { at: string; summary: SyncSummary } | null;
}
export interface SyncResult {
  at: string; hasBaseline: boolean; baselineAt: string | null; summary: SyncSummary; changes: SyncChange[]; errors: SyncError[];
  adopted: { adopted: number; studio: number; later: number } | null; state: SyncState;
}
/** A finished sync: the comparison, and what was read (needed to adopt). */
export interface Synced { result: SyncResult; values: KStackValues; findings: AgentFinding[]; read: number }
export type Choice = "kstack" | "studio" | "later";

// ------------------------------------------------------------------ AI Studio's server
async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) {
    let why = "";
    try { why = ((await r.json()) as { detail?: string }).detail ?? ""; } catch { /* not JSON */ }
    throw new Error(why || `AI Studio answered ${r.status}.`);
  }
  return (await r.json()) as T;
}
export const syncClient = {
  state: (projectId: string) => call<SyncState>(`/api/projects/${projectId}/kstack-sync`),
  settings: (projectId: string, s: Partial<SyncSettings>) => call<SyncState>(`/api/projects/${projectId}/kstack-sync/settings`, "PUT", s),
  compare: (projectId: string, kstackProject: string, values: KStackValues, findings: AgentFinding[]) =>
    call<SyncResult>(`/api/projects/${projectId}/kstack-sync/compare`, "POST", { kstackProject, values, findings }),
  adopt: (projectId: string, values: KStackValues, findings: AgentFinding[], choices: Record<string, Choice>) =>
    call<{ adopted: number; studio: number; later: number; keep: number; state: SyncState }>(`/api/projects/${projectId}/kstack-sync/adopt`, "POST", { values, findings, choices }),
  baseline: (projectId: string, kstackProject: string, values: KStackValues, findings: AgentFinding[], aliases: Record<string, string> = {}) =>
    call<SyncState>(`/api/projects/${projectId}/kstack-sync/baseline`, "POST", { kstackProject, values, findings, aliases }),
};

// ------------------------------------------------------------------ K-Stack, through the agent
interface Node { path: string; shortName: string; type?: string; children?: Node[] }
interface Container { parameters?: { name: string; value?: unknown }[]; references?: { name: string; target?: string; value?: string }[]; refs?: { name: string; target?: string; value?: string }[] }
interface SwcList { components?: { name: string; generated?: boolean }[] }
interface SwcPort { name: string; direction?: string; interface?: string; initValue?: unknown }
interface SwcRunnable { name: string; trigger?: string; period?: unknown; task?: string }
interface SwcComponent { name: string; category?: string; ports?: SwcPort[]; runnables?: SwcRunnable[] }

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** A few calls at a time: quick, without flooding the agent. */
async function each<T>(items: T[], work: (item: T) => Promise<void>, width = 6): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) await work(items[i]);
  }));
}

/** Every node of a module in K-Stack (depth 0 is the whole tree; 12 when an agent stops short). */
async function nodesOf(k: KStackAgent, id: string, module: string): Promise<Node[]> {
  let best: Node[] = [];
  for (const depth of [0, 12]) {
    let tree: Node | Node[];
    try { tree = await k.get<Node | Node[]>(`/api/projects/${id}/tree?path=${encodeURIComponent(module)}&depth=${depth}`); } catch { return best; }
    const all: Node[] = [];
    const walk = (n: Node) => { if (n && typeof n.path === "string" && n.path) all.push(n); (n?.children ?? []).forEach(walk); };
    (Array.isArray(tree) ? tree : [tree]).forEach(walk);
    if (all.length > best.length) best = all;
    if (all.some((n) => (n.children ?? []).length)) break;
  }
  return best;
}

/**
 * K-Stack's project as one flat map: each container of each module with its parameters and references, and
 * (agents with feature `swc`) the application SWCs, their ports, runnables and connectors. Generated service
 * components (IoHwAb, NvM …) are K-Stack's own and left out.
 */
export async function readKStack(k: KStackAgent, id: string, modules: string[], swc: boolean,
  say?: (note: string, fraction: number) => void): Promise<KStackValues> {
  const out: KStackValues = {};
  const nodes: Node[] = [];
  for (const [i, m] of modules.entries()) {
    say?.(`Reading the ${m} tree (${i + 1} of ${modules.length}).`, 0.05 + 0.15 * (i / Math.max(1, modules.length)));
    nodes.push(...(await nodesOf(k, id, m)));
  }
  let done = 0;
  await each(nodes, async (n) => {
    out[`${n.path}#`] = text(n.type ?? "");
    try {
      const c = await k.get<Container>(`/api/projects/${id}/container?path=${encodeURIComponent(n.path)}`);
      for (const p of c.parameters ?? []) out[`${n.path}#${p.name}`] = text(p.value);
      for (const r of c.references ?? c.refs ?? []) out[`${n.path}#>${r.name}`] = text(r.target ?? r.value);
    } catch { /* gone meanwhile */ }
    done += 1;
    if (done % 50 === 0 || done === nodes.length) say?.(`Read ${done} of ${nodes.length} containers.`, 0.2 + 0.6 * (done / nodes.length));
  });
  if (swc) {
    say?.("Reading the application SWCs and their connectors.", 0.82);
    try {
      const list = await k.get<SwcList>(`/api/projects/${id}/swc`);
      const mine = (list.components ?? []).filter((c) => !c.generated);
      await each(mine, async (c) => {
        try {
          const d = await k.get<SwcComponent>(`/api/projects/${id}/swc/components/${encodeURIComponent(c.name)}`);
          out[`SWC/${c.name}#`] = text(d.category);
          for (const p of d.ports ?? []) out[`SWC/${c.name}#port:${p.name}`] = [p.direction, p.interface, text(p.initValue)].filter(Boolean).join(" ");
          for (const r of d.runnables ?? []) out[`SWC/${c.name}#runnable:${r.name}`] = [r.trigger, text(r.period) && `${text(r.period)} ms`, r.task].filter(Boolean).join(" ");
        } catch { /* gone meanwhile */ }
      });
      const cons = await k.get<{ provide: string; require: string; interface?: string }[]>(`/api/projects/${id}/swc/connectors`);
      for (const c of Array.isArray(cons) ? cons : []) out[`SWC/connector#${c.require}`] = c.provide;
    } catch { /* an agent without SWC reads */ }
  }
  return out;
}

/** Errors and warnings of a validation (infos are not on the error list). */
export const counted = (v: AgentValidation | null | undefined): AgentFinding[] =>
  (v?.findings ?? []).filter((f) => /^(err|warn)/i.test(f.severity));

/** Read K-Stack, validate, and compare with the baseline. */
export async function syncFromKStack(k: KStackAgent, projectId: string, kstackId: string,
  say?: (note: string, fraction: number) => void): Promise<Synced> {
  say?.("Asking K-Stack for the project.", 0.01);
  const project = await k.get<AgentProject>(`/api/projects/${kstackId}`);
  const features = (await k.detect())?.features ?? [];
  const values = await readKStack(k, kstackId, project.modules ?? [], features.includes("swc"), say);
  say?.("K-Stack validates the configuration.", 0.88);
  const v = await k.post<AgentValidation>(`/api/projects/${kstackId}/validate`);
  const findings = counted(v);
  say?.("Comparing with the last push.", 0.96);
  const result = await syncClient.compare(projectId, kstackId, values, findings);
  return { result, values, findings, read: Object.keys(values).length };
}

/** After a push: K-Stack as the studio left it becomes the baseline. */
export async function recordPush(k: KStackAgent, projectId: string, kstackId: string, modules: string[], swc: boolean,
  validation: AgentValidation | null, say?: (note: string, fraction: number) => void, aliases: Record<string, string> = {}): Promise<number> {
  const values = await readKStack(k, kstackId, modules, swc, say);
  await syncClient.baseline(projectId, kstackId, values, counted(validation), aliases);
  return Object.keys(values).length;
}

// ------------------------------------------------------------------ the push
/** The key of an agent operation in the flat map; null for operations that are not values. */
export function opKey(op: { op: string; path?: string; name?: string }): string | null {
  if (!op.path || !op.name) return null;
  return op.op === "set" ? `${op.path}#${op.name}` : op.op === "ref" ? `${op.path}#>${op.name}` : null;
}
/** The push leaves values the engineer adopted from K-Stack: those operations are not sent. */
export function withoutKept<T extends { op: string; path?: string; name?: string }>(ops: T[], keep: Record<string, string> | undefined):
  { operations: T[]; kept: string[] } {
  if (!keep || !Object.keys(keep).length) return { operations: ops, kept: [] };
  const kept: string[] = [];
  const operations = ops.filter((o) => {
    const key = opKey(o);
    if (key && key in keep) { kept.push(key); return false; }
    return true;
  });
  return { operations, kept };
}
/** Edits the next push would send over, or that wait for a decision: the push asks first. */
export const undecided = (r: SyncResult) => r.changes.filter((c) => c.conflict || (c.overwritten && !c.kept));

/** A short label of a key for the tables: module, container and field. */
export function label(c: Pick<SyncChange, "path" | "field" | "kind">): { item: string; field: string } {
  const parts = c.path.split("/");
  if (c.kind === "swc") return { item: parts.slice(1).join("/"), field: c.field };
  return { item: parts.length > 2 ? parts[parts.length - 1] : parts.slice(1).join("/") || parts[0], field: c.field };
}

/**
 * After the network, diagnostics and SWC imports of a push: every value the engineer adopted from K-Stack is read
 * again and put back where an import changed it. Containers that are gone are inserted first (parents first), then
 * parameters and references; SWC connectors are connected again. Other SWC items (ports, runnables) are listed.
 */
export async function restoreKept(k: KStackAgent, id: string, keep: Record<string, string>, say?: (note: string, fraction: number) => void):
  Promise<{ checked: number; restored: string[]; refused: string[]; skipped: string[] }> {
  const restored: string[] = [], refused: string[] = [], skipped: string[] = [];
  const keys = Object.keys(keep);
  const bsw = keys.filter((x) => !x.startsWith("SWC/"));
  const containers = [...new Set(bsw.map((x) => x.split("#")[0]))];
  const now = new Map<string, Container | null>();
  await each(containers, async (path) => {
    try { now.set(path, await k.get<Container>(`/api/projects/${id}/container?path=${encodeURIComponent(path)}`)); } catch { now.set(path, null); }
  });
  say?.(`Checked ${containers.length} container(s) of your adopted values.`, 0.4);
  type Op = { op: "insert" | "set" | "ref"; path?: string; parent?: string; type?: string; name?: string; value?: string; target?: string };
  const ops: Op[] = [];
  const inserted = new Set<string>();
  // containers first, shallow before deep
  for (const key of bsw.filter((x) => x.endsWith("#")).sort((a, b) => a.split("/").length - b.split("/").length)) {
    const path = key.slice(0, -1);
    if (now.get(path)) continue;
    const i = path.lastIndexOf("/");
    if (i < 0) continue;
    ops.push({ op: "insert", parent: path.slice(0, i), type: (keep[key] || "").split("/").pop() || undefined, name: path.slice(i + 1) });
    inserted.add(path);
  }
  for (const key of bsw.filter((x) => !x.endsWith("#"))) {
    const [path, field] = [key.slice(0, key.indexOf("#")), key.slice(key.indexOf("#") + 1)];
    const c = now.get(path);
    const want = keep[key];
    if (field.startsWith(">")) {
      const name = field.slice(1);
      const has = c ? (c.references ?? c.refs ?? []).find((r) => r.name === name) : undefined;
      if (c && has && text(has.target ?? has.value) === want) continue;
      ops.push({ op: "ref", path, name, target: want });
    } else {
      const has = c ? (c.parameters ?? []).find((p) => p.name === field) : undefined;
      if (c && has && text(has.value) === want) continue;
      ops.push({ op: "set", path, name: field, value: want });
    }
  }
  if (ops.length) {
    say?.(`Putting back ${ops.length} adopted value(s).`, 0.6);
    const out = await k.post<{ results?: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/batch`, { operations: ops, stopOnError: false });
    for (const r of out.results ?? []) {
      const o = ops[r.index];
      if (!o) continue;
      const what = o.op === "insert" ? `${o.parent}/${o.name}` : `${o.path} / ${o.name}`;
      if (r.ok) restored.push(what); else refused.push(`${what}: ${r.message ?? "refused"}`);
    }
  }
  // SWC: connectors are connected again; other items are listed
  const swc = keys.filter((x) => x.startsWith("SWC/"));
  const cons = swc.filter((x) => x.startsWith("SWC/connector#"));
  if (cons.length) {
    let have: { provide: string; require: string }[] = [];
    try { const r = await k.get<{ provide: string; require: string }[]>(`/api/projects/${id}/swc/connectors`); have = Array.isArray(r) ? r : []; } catch { /* no SWC calls */ }
    const sops: Record<string, string>[] = [];
    for (const key of cons) {
      const require = key.slice("SWC/connector#".length), provide = keep[key];
      const cur = have.find((c) => c.require === require);
      if (cur?.provide === provide) continue;
      if (cur) sops.push({ op: "disconnect", require });
      sops.push({ op: "connect", provide, require });
    }
    if (sops.length) {
      try {
        const out = await k.post<{ results?: { index: number; ok: boolean; message?: string }[] }>(`/api/projects/${id}/swc/batch`, { operations: sops, stopOnError: false });
        for (const r of out.results ?? []) {
          const o = sops[r.index];
          if (!o || o.op !== "connect") continue;
          if (r.ok) restored.push(`${o.require} -> ${o.provide}`); else refused.push(`${o.require} -> ${o.provide}: ${r.message ?? "refused"}`);
        }
      } catch (e) { refused.push(`SWC connectors: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
  return { checked: keys.length, restored, refused, skipped: skipped.slice(0, 10) };
}

// ------------------------------------------------------------------ "Sync from K-Stack" from the project header
const pending = new Set<string>();
export const SYNC_REQUEST = "kstack:sync-request";
/** Ask the project's K-Stack panel to sync (it may not be on the page yet: it takes the request when it mounts). */
export function requestSync(projectId: string): void {
  pending.add(projectId);
  window.dispatchEvent(new CustomEvent(SYNC_REQUEST, { detail: projectId }));
}
/** The panel takes a request waiting for its project, once. */
export function takeSyncRequest(projectId: string): boolean { return pending.delete(projectId); }
