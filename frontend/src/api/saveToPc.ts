// Saves a project's folder from the server onto the engineer's PC (the hosted site).
// The browser writes the files itself into the folder the engineer picks: a web page may only
// write into a folder the user chose in the browser's own folder window.
import { kvGet, kvSet } from "../components/Wizard/wizardDraft";

const BASE = "/api";
/** Location value of a folder chosen with Browse: the browser holds the folder and tells only its name. */
export const PICKED = "browser:";
const FOLDER = "projectFolder";

interface DirHandle {
  name: string;
  queryPermission?(o: { mode: string }): Promise<string>;
  requestPermission?(o: { mode: string }): Promise<string>;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(d: Blob): Promise<void>; close(): Promise<void> }> }>;
}
type Picker = (o?: { mode?: string; id?: string }) => Promise<DirHandle>;
const picker = (): Picker | null => (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker ?? null;

let chosen: DirHandle | null = null;

/** Browse on the first step: the folder window of the browser. The folder is remembered for saving. */
export async function pickProjectFolder(): Promise<string | null> {
  const pick = picker();
  if (!pick) throw new Error("This browser has no folder window. Use Chrome or Edge, or type the path.");
  try { chosen = await pick({ mode: "readwrite", id: "karnex-project" }); }
  catch (e) { if ((e as Error)?.name === "AbortError") return null; throw e; }
  void kvSet(FOLDER, chosen);
  return chosen.name;
}

/** The folder chosen with Browse, when it is the one the project goes into and writing is still allowed. */
async function chosenFolder(clientRoot: string): Promise<DirHandle | null> {
  const h = chosen ?? (await kvGet<DirHandle>(FOLDER));
  if (!h || clientRoot.split(/[\\/]/)[0] !== h.name) return null;
  try {
    const mode = { mode: "readwrite" };
    if ((await h.queryPermission?.(mode)) === "granted" || (await h.requestPermission?.(mode)) === "granted") return h;
  } catch { /* ask again */ }
  return null;
}

export interface ProjectFiles { folder: string; clientRoot: string; files: { path: string; size: number }[] }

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
 * Asks for the folder and writes every project file into it. The engineer picks the folder the
 * project is stored in (the one typed on the first step); the project's own folder is made inside
 * it. Picking the project folder itself works too.
 */
export async function saveProjectToPc(
  projectId: string, onProgress?: (done: number, total: number) => void,
): Promise<{ written: number; into: string } | null> {
  const pick = picker();
  if (!pick) throw new Error("This browser cannot write into a folder. Use Chrome or Edge, or download the zip.");
  const list = await listProjectFiles(projectId);
  // the folder chosen with Browse on the first step is used without asking again
  let dir = await chosenFolder(list.clientRoot);
  if (!dir) {
    try { dir = await pick({ mode: "readwrite", id: "karnex-project" }); }
    catch (e) { if ((e as Error)?.name === "AbortError") return null; throw e; }
  }
  const top = dir;
  const base = dir.name === list.folder || dir.name === lastPart(list.clientRoot)
    ? top : await top.getDirectoryHandle(list.folder, { create: true });
  let done = 0;
  onProgress?.(0, list.files.length);
  const one = async (path: string) => {
    const r = await fetch(`${BASE}/projects/${projectId}/workspace/files/content?path=${encodeURIComponent(path)}`);
    if (!r.ok) throw new Error(`${path} could not be read from the server (${r.status}).`);
    const parts = path.split("/");
    let d = base;
    for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
    const w = await (await d.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write(await r.blob());
    await w.close();
    onProgress?.(++done, list.files.length);
  };
  // a few at a time: fast, without flooding the server
  const queue = list.files.map((f) => f.path);
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let p = queue.shift(); p !== undefined; p = queue.shift()) await one(p);
  }));
  return { written: done, into: base === top ? top.name : `${top.name}\\${list.folder}` };
}
