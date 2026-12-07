// Software releases marked with their System Engineering baseline. Server: app/api/releases.py, app/services/release_service.py.

/** The baseline a build was made from (Software Design's selected baseline when it ran). */
export interface BuildMark {
  baselineId: string; label: string; milestone: string; milestoneId: string; fingerprint: string; short: string;
  status: string; text: string; traceable: boolean;
}

export interface ReleaseBuild {
  id: string; at: string; status: string; configuration: string; toolchain: string; ide: string;
  errors: number; warnings: number; outputs?: string[]; baseline?: BuildMark | null; swVersion?: string;
  /** '' when a release can be made from this build, else why not */
  eligible: string;
}

export interface ReleaseFile { name: string; source?: string; kind: string; size: number; sha256: string }

export interface FlashRecord { at: string; by: string; jobId: string; state: string; channel: string; release: string; baseline: string; milestone: string; fingerprint: string }

export interface Release {
  id: string; version: string; createdAt: string; createdBy: string; notes: string; baseline: BuildMark;
  signature: { status: string; text: string; signers: string[] };
  build: { id: string; at: string; configuration: string; toolchain: string; ide: string; errors: number; warnings: number };
  crs: { id: string; stage: string; fromLabel: string; toLabel: string; reason: string }[];
  previous: string; files: ReleaseFile[]; notesFiles: ReleaseFile[]; flashes?: FlashRecord[];
}

export interface ReleaseState { nextVersion: string; mark: BuildMark; builds: ReleaseBuild[]; releases: Release[] }

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = "";
    try {
      const b = await r.json();
      detail = typeof b.detail === "string" ? b.detail : "";
    } catch { /* no JSON */ }
    throw new Error(detail || `Request failed (${r.status}).`);
  }
  return r.json() as Promise<T>;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}/releases`;
const send = (url: string, method: string, body: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const releasesClient = {
  get: (id: string) => fetch(base(id)).then((r) => json<ReleaseState>(r)),
  setNextVersion: (id: string, version: string) => send(`${base(id)}/next-version`, "PUT", { version }).then((r) => json<ReleaseState>(r)),
  create: (id: string, buildId: string, notes: string) =>
    send(base(id), "POST", { buildId, notes }).then((r) => json<{ release: Release; state: ReleaseState }>(r)),
  fileUrl: (id: string, rid: string, name: string) => `${base(id)}/${encodeURIComponent(rid)}/files/${encodeURIComponent(name)}`,
  recordFlash: (id: string, rid: string, job: { jobId: string; state: string; channel?: string }) =>
    send(`${base(id)}/${encodeURIComponent(rid)}/flashes`, "POST", job).then((r) => json<FlashRecord>(r)),
};

export function isReleaseState(s: unknown): s is ReleaseState {
  const v = s as ReleaseState | null;
  return !!v && Array.isArray(v.releases) && Array.isArray(v.builds) && !!v.mark;
}

// ---- the release chosen for flashing (Release area -> Flash): kept for this browser tab only
const FLASH_KEY = "karnex.flash.release";
export interface FlashPick { projectId: string; releaseId: string; version: string; baseline: string; milestone: string }

export function pickForFlash(p: FlashPick | null): void {
  try {
    if (p) sessionStorage.setItem(FLASH_KEY, JSON.stringify(p)); else sessionStorage.removeItem(FLASH_KEY);
  } catch { /* storage off: the flash is simply not linked to the release */ }
}

export function flashPick(projectId: string): FlashPick | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(FLASH_KEY) || "null") as FlashPick | null;
    return v && v.projectId === projectId ? v : null;
  } catch {
    return null;
  }
}
