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
