// Saves a project's folder from the server onto the engineer's PC (the hosted site).
// The browser writes the files itself into the folder the engineer picks: a web page may only
// write into a folder the user chose in the browser's own folder window.
const BASE = "/api";

interface DirHandle {
  name: string;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(d: Blob): Promise<void>; close(): Promise<void> }> }>;
}
type Picker = (o?: { mode?: string; id?: string }) => Promise<DirHandle>;
const picker = (): Picker | null => (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker ?? null;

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
  let dir: DirHandle;
  try { dir = await pick({ mode: "readwrite", id: "karnex-project" }); }
  catch (e) { if ((e as Error)?.name === "AbortError") return null; throw e; }
  const list = await listProjectFiles(projectId);
  const base = dir.name === list.folder || dir.name === lastPart(list.clientRoot)
    ? dir : await dir.getDirectoryHandle(list.folder, { create: true });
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
  return { written: done, into: base === dir ? dir.name : `${dir.name}\\${list.folder}` };
}
