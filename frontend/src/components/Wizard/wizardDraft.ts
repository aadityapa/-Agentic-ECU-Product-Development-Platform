/**
 * The new-project set-up as it stands, kept for the browser tab: a refresh (or a dropped
 * connection) brings the engineer back to the same step with everything entered so far.
 * Values go to sessionStorage; the chosen files (documents, DBC, LDF, CDD) to IndexedDB.
 */
const KEY = "karnexWizardDraft";
const OPEN = "karnexWizardOpen";
const DB = "karnexStudio";
const STORE = "kv";
const FILES = "wizardFiles";

export type WizardDraft = Record<string, unknown>;

const session = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };

export function loadDraft(): WizardDraft | null {
  try {
    const raw = session()?.getItem(KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" ? (v as WizardDraft) : null;
  } catch { return null; }
}

export function saveDraft(d: WizardDraft): void {
  const s = session();
  if (!s) return;
  try { s.setItem(KEY, JSON.stringify(d)); }
  catch {
    // too large for the tab's storage: keep it without what the analysis read (it can be run again)
    try { s.setItem(KEY, JSON.stringify({ ...d, scan: null, analysis: null, reqPhase: "add", runs: [], issues: [] })); } catch { /* not kept */ }
  }
}

/** The wizard is open in this tab (so a refresh opens it again). */
export const wizardOpen = (): boolean => session()?.getItem(OPEN) === "1";
export function setWizardOpen(open: boolean): void {
  try { if (open) session()?.setItem(OPEN, "1"); else session()?.removeItem(OPEN); } catch { /* not kept */ }
}

function db(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") { resolve(null); return; }
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

/** A value kept in the browser's database (it can hold files and folder handles). */
export async function kvGet<T>(key: string): Promise<T | null> {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const r = d.transaction(STORE, "readonly").objectStore(STORE).get(key);
      r.onsuccess = () => resolve((r.result as T) ?? null);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
export async function kvSet(key: string, v: unknown): Promise<void> {
  const d = await db();
  if (!d) return;
  try {
    const os = d.transaction(STORE, "readwrite").objectStore(STORE);
    if (v == null) os.delete(key); else os.put(v, key);
  } catch { /* not kept */ }
}

const filesKey = (projectId?: string | null) => (projectId ? `${FILES}:${projectId}` : FILES);
/** The files chosen in the wizard (documents, DBC, LDF, CDD), per project once it has one. */
export const loadFiles = <T,>(projectId?: string | null): Promise<T | null> => kvGet<T>(filesKey(projectId));
export const saveFiles = (v: unknown, projectId?: string | null): Promise<void> => kvSet(filesKey(projectId), v);

// ---- the set-up's files, kept with the project on the server too ----
// They were kept only in this browser (above), so another PC or browser had the set-up without its files: Analysis said
// "Every file is obsolete" and Sync had nothing (KARNEX, 2026-12-09, BYD_VCU). The server keeps each file once, under
// an id made from its name, size and date, with a list of which file is where; any browser builds them again from it
// with the same name, size and date, so the analysis done for them still counts.
type KeptRow = File | { file: File; channel: string };
export type KeptLists = Partial<Record<"reqDocs" | "reqOld" | "dbc" | "ldf" | "cdd" | "otherFiles", KeptRow[]>>;
const LISTS = ["reqDocs", "reqOld", "dbc", "ldf", "cdd", "otherFiles"] as const;
const PLAIN = new Set(["reqDocs", "reqOld"]);   // lists of files; the others are files on a bus (channel)

/** The id the server keeps a file under: from its name, size and date (the same file is sent once). */
export function fileId(f: { name: string; size: number; lastModified: number }): string {
  const s = `${f.name}|${f.size}|${f.lastModified}`;
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `f${(h2 >>> 0).toString(36).padStart(7, "0")}${(h1 >>> 0).toString(36).padStart(7, "0")}`;
}

const onServer = new Map<string, Set<string>>();     // project -> the file ids the server has
const keeping = new Map<string, Promise<boolean>>(); // one keep at a time per project
const fileOf = (r: KeptRow): File => (r instanceof File ? r : r.file);

/** Sends the files the server does not have yet, then the lists. False when the server could not keep them. */
export function keepServerFiles(projectId: string, lists: KeptLists): Promise<boolean> {
  const run = async (again = true): Promise<boolean> => {
    try {
      const base = `/api/projects/${projectId}/wizard-files`;
      let have = onServer.get(projectId);
      if (!have) {
        const r = await fetch(base);
        if (!r.ok) return false;
        have = new Set<string>(((await r.json()) as { have?: string[] }).have ?? []);
        onServer.set(projectId, have);
      }
      const manifest: Record<string, unknown[]> = {};
      for (const key of LISTS) {
        manifest[key] = [];
        for (const row of lists[key] ?? []) {
          const f = fileOf(row);
          const id = fileId(f);
          if (!have.has(id)) {
            const up = await fetch(`${base}/blob/${id}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: f });
            if (!up.ok) return false;
            have.add(id);
          }
          manifest[key].push({ id, name: f.name, size: f.size, lastModified: f.lastModified, type: f.type,
            ...(row instanceof File ? {} : { channel: row.channel }) });
        }
      }
      const r = await fetch(base, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ manifest }) });
      if (r.ok) return true;
      // the server no longer has a file this browser sent: ask it what it has and send again, once
      onServer.delete(projectId);
      return r.status === 409 && again ? run(false) : false;
    } catch { return false; }
  };
  const next = (keeping.get(projectId) ?? Promise.resolve(true)).then(() => run(), () => run());
  keeping.set(projectId, next);
  return next;
}

/** The files as the server keeps them, built again; null when it keeps none for this project. */
export async function serverFiles(projectId: string): Promise<KeptLists | null> {
  try {
    const base = `/api/projects/${projectId}/wizard-files`;
    const r = await fetch(base);
    if (!r.ok) return null;
    const { manifest, have } = (await r.json()) as { manifest: Record<string, { id: string; name: string; size: number; lastModified: number; type?: string; channel?: string }[]> | null; have?: string[] };
    if (!manifest) return null;
    onServer.set(projectId, new Set(have ?? []));
    const out: KeptLists = {};
    for (const key of LISTS) {
      const rows: KeptRow[] = [];
      for (const row of manifest[key] ?? []) {
        const b = await fetch(`${base}/blob/${row.id}`);
        if (!b.ok) continue;
        const file = new File([await b.blob()], row.name, { type: row.type ?? "", lastModified: row.lastModified });
        rows.push(PLAIN.has(key) ? file : { file, channel: row.channel ?? "" });
      }
      out[key] = rows;
    }
    return out;
  } catch { return null; }
}

/** A set-up whose files no browser kept on the server yet, but whose documents the project imported (Done on System
 *  architecture, Create project): the analysed files, built again from those documents with the name, size and date
 *  the analysis read (`known`: "name|size|date" lines), so the analysis still counts. Null when none is found. */
export async function filesFromDocuments(projectId: string, known: string[]): Promise<File[] | null> {
  try {
    const dates = new Map<string, number>();
    for (const k of known) {
      const m = /^(.*)\|(\d+)\|(\d+)$/.exec(k);
      if (m) dates.set(`${m[1]}|${m[2]}`, Number(m[3]));
    }
    if (!dates.size) return null;
    const r = await fetch(`/api/projects/${projectId}/documents`);
    if (!r.ok) return null;
    const docs = (await r.json()) as { id: string; filename: string; sizeBytes: number; mimeType?: string | null }[];
    const out: File[] = [];
    const seen = new Set<string>();
    for (const d of docs) {
      const k = `${d.filename}|${d.sizeBytes}`;
      if (!dates.has(k) || seen.has(k)) continue;
      const b = await fetch(`/api/projects/${projectId}/documents/${d.id}/original`);
      if (!b.ok) continue;
      seen.add(k);
      out.push(new File([await b.blob()], d.filename, { type: d.mimeType ?? "", lastModified: dates.get(k) }));
    }
    return out.length ? out : null;
  } catch { return null; }
}

// ---- kept with the project on the server: "Open existing project" goes back to the same step ----
export async function serverDraft(projectId: string): Promise<WizardDraft | null> {
  try {
    const r = await fetch(`/api/projects/${projectId}/wizard-draft`);
    if (!r.ok) return null;
    const d = (await r.json())?.draft;
    return d && typeof d === "object" ? (d as WizardDraft) : null;
  } catch { return null; }
}
export async function keepServerDraft(projectId: string, draft: WizardDraft): Promise<void> {
  await fetch(`/api/projects/${projectId}/wizard-draft`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft }) });
}
export async function dropServerDraft(projectId: string): Promise<void> {
  try { await fetch(`/api/projects/${projectId}/wizard-draft`, { method: "DELETE" }); } catch { /* it is overwritten next time */ }
}

/** The set-up is finished or cancelled: nothing to come back to. */
export function clearDraft(): void {
  try { session()?.removeItem(KEY); } catch { /* nothing kept */ }
  setWizardOpen(false);
  void saveFiles(null);
}
