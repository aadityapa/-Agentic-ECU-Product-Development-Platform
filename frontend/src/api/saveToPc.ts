// Saves a project's folder from the server onto the engineer's PC (the hosted site).
// The browser writes the files itself into the folder the engineer picks: a web page may only
// write into a folder the user chose in the browser's own folder window.
import { kvGet, kvSet } from "../components/Wizard/wizardDraft";

const BASE = "/api";
/** Location value of a folder chosen with Browse: the browser holds the folder and tells only its name. */
export const PICKED = "browser:";
const FOLDER = "projectFolder";
const PROJECT = (projectId: string) => `projectFolder:${projectId}`;

/** A folder of the PC the browser may write into. */
export interface ProjectDir {
  name: string;
  queryPermission?(o: { mode: string }): Promise<string>;
  requestPermission?(o: { mode: string }): Promise<string>;
  values?(): AsyncIterator<unknown>;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<ProjectDir>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(d: Blob | string): Promise<void>; close(): Promise<void> }> }>;
}
type Picker = (o?: { mode?: string; id?: string }) => Promise<ProjectDir>;
const picker = (): Picker | null => (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker ?? null;

let chosen: ProjectDir | null = null;
/** The project folders used in this page, by project. */
const inUse = new Map<string, ProjectDir>();
/** Projects whose folder the engineer wants to choose again: the browser's folder window is shown for them. */
const askAgain = new Set<string>();

/** Browse on the first step: the folder window of the browser. The folder is remembered for saving. */
export async function pickProjectFolder(): Promise<string | null> {
  const pick = picker();
  if (!pick) throw new Error("This browser has no folder window. Use Chrome or Edge, or type the path.");
  try { chosen = await pick({ mode: "readwrite", id: "karnex-project" }); }
  catch (e) { if ((e as Error)?.name === "AbortError") return null; throw e; }
  void kvSet(FOLDER, chosen);
  return chosen.name;
}

const mayWrite = async (h: ProjectDir): Promise<boolean> => {
  try {
    const mode = { mode: "readwrite" };
    return (await h.queryPermission?.(mode)) === "granted" || (await h.requestPermission?.(mode)) === "granted";
  } catch { return false; }
};
/** The folder is still there (it was not deleted or moved since the browser last used it). */
const stillThere = async (h: ProjectDir): Promise<boolean> => {
  try { await h.values?.().next(); return true; } catch { return false; }
};

/** The folder chosen with Browse, when it is the one the project goes into and writing is still allowed. */
async function chosenFolder(clientRoot: string): Promise<ProjectDir | null> {
  const h = chosen ?? (await kvGet<ProjectDir>(FOLDER));
  if (!h || clientRoot.split(/[\\/]/)[0] !== h.name) return null;
  return (await mayWrite(h)) ? h : null;
}

export interface ProjectFiles {
  folder: string; clientRoot: string; files: { path: string; size: number }[];
  /** Folders a save leaves alone (K-Stack on this PC keeps its project there). */
  skip?: string[];
}

/** Chrome and Edge can write into a folder of the PC; other browsers get the zip. */
export const canSaveToFolder = (): boolean => !!picker();
export const zipUrl = (projectId: string): string => `${BASE}/projects/${projectId}/workspace/files.zip`;

const lastPart = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

export async function listProjectFiles(projectId: string): Promise<ProjectFiles> {
  const r = await fetch(`${BASE}/projects/${projectId}/workspace/files`);
  if (!r.ok) throw new Error(`The project files could not be listed (${r.status}).`);
  return r.json();
}

/**
 * The project's own folder on this PC, as a folder the page may write into. In this order: the
 * folder used for this project before; the folder chosen with Browse on the first step (the
 * project folder is made inside it); else the browser's folder window (the engineer picks the
 * folder the project is stored in, or the project folder itself). null: the engineer cancelled.
 * Call it straight from a click: the browser shows its windows only then.
 */
export async function projectFolderOnPc(projectId: string, clientRoot: string, ask = true): Promise<ProjectDir | null> {
  const folder = lastPart(clientRoot);
  const again = askAgain.has(projectId);
  const kept = again ? null : inUse.get(projectId) ?? (await kvGet<ProjectDir>(PROJECT(projectId)));
  if (kept && (await mayWrite(kept)) && (await stillThere(kept))) { inUse.set(projectId, kept); return kept; }
  let base: ProjectDir | null = null;
  const top = again ? null : await chosenFolder(clientRoot);
  if (top && folder) base = await top.getDirectoryHandle(folder, { create: true });
  if (!base && ask) {
    const pick = picker();
    if (!pick) throw new Error("This browser cannot write into a folder. Use Chrome or Edge, or download the zip.");
    let dir: ProjectDir;
    try { dir = await pick({ mode: "readwrite", id: "karnex-project" }); }
    catch (e) { if ((e as Error)?.name === "AbortError") return null; throw e; }
    base = !folder || dir.name === folder ? dir : await dir.getDirectoryHandle(folder, { create: true });
  }
  if (base) { inUse.set(projectId, base); void kvSet(PROJECT(projectId), base); askAgain.delete(projectId); }
  return base;
}

/** Use another folder for this project the next time (the one kept was wrong, or is gone): the
 *  browser's folder window is shown again, also when a folder was chosen with Browse on the first step. */
export function forgetProjectFolder(projectId: string): void {
  inUse.delete(projectId);
  askAgain.add(projectId);
  void kvSet(PROJECT(projectId), null);
}

/** A folder inside the project folder ("02_KStack/Input"), made when it is not there. */
export async function makeProjectFolder(base: ProjectDir, rel: string): Promise<ProjectDir> {
  let d = base;
  for (const p of rel.split("/").filter(Boolean)) d = await d.getDirectoryHandle(p, { create: true });
  return d;
}

/** Write one file inside the project folder ("02_KStack/Name.kpa"); its folders are made. */
export async function writeProjectFile(base: ProjectDir, rel: string, data: Blob | string): Promise<void> {
  const parts = rel.split("/").filter(Boolean);
  const d = await makeProjectFolder(base, parts.slice(0, -1).join("/"));
  const w = await (await d.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
  await w.write(data);
  await w.close();
}

/** One file of the project as the server keeps it. */
export async function projectFileFromServer(projectId: string, path: string): Promise<Blob> {
  const r = await fetch(`${BASE}/projects/${projectId}/workspace/files/content?path=${encodeURIComponent(path)}`);
  if (!r.ok) throw new Error(`${path} could not be read from the server (${r.status}).`);
  return r.blob();
}

/**
 * Writes every project file into the project's folder on this PC (asking for the folder when the
 * browser has none for this project yet). Folders K-Stack on this PC keeps its project in are left
 * as they are. `clientRoot` is the project folder as AI Studio knows it (its last part is the
 * folder's name). null: the engineer cancelled the folder window.
 */
export async function saveProjectToPc(
  projectId: string, clientRoot: string, onProgress?: (done: number, total: number) => void,
): Promise<{ written: number; into: string; left: string[] } | null> {
  const base = await projectFolderOnPc(projectId, clientRoot);          // first: the browser's windows need the click
  if (!base) return null;
  const list = await listProjectFiles(projectId);
  const skip = list.skip ?? [];
  const files = list.files.map((f) => f.path).filter((p) => !skip.some((s) => p.startsWith(s)));
  let done = 0;
  onProgress?.(0, files.length);
  // a few at a time: fast, without flooding the server
  const queue = [...files];
  try {
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
        await writeProjectFile(base, p, await projectFileFromServer(projectId, p));
        onProgress?.(++done, files.length);
      }
    }));
  } catch (e) {
    if ((e as Error)?.name === "NotFoundError") {
      forgetProjectFolder(projectId);
      throw new Error("The folder used for this project before is no longer there. Press Save again and choose the folder.");
    }
    throw e;
  }
  return { written: done, into: base.name, left: skip.map((s) => s.replace(/\/$/, "")) };
}
