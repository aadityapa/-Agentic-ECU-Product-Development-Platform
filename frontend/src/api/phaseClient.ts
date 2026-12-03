// Lightweight client for the later-phase endpoints (code, build, simulation,
// testing, governance, traceability, reports). Keeps panels thin.

const BASE = "/api/projects";

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const d = await res.text().catch(() => res.statusText);
    throw new Error(`API ${res.status}: ${d}`);
  }
  const t = await res.text();
  return (t && t !== "null" ? JSON.parse(t) : null) as T;
}

const get = <T>(pid: string, path: string) =>
  fetch(`${BASE}/${pid}/${path}`).then((r) => j<T>(r));
const post = <T>(pid: string, path: string) =>
  fetch(`${BASE}/${pid}/${path}`, { method: "POST" }).then((r) => j<T>(r));

export const phaseClient = {
  // Phase 13
  getCode: (p: string) => get<any>(p, "code"),
  genCode: (p: string) => post<any>(p, "code/generate"),
  // Phase 14
  getToolchain: (p: string) => get<any>(p, "toolchain"),
  genToolchain: (p: string) => post<any>(p, "toolchain/generate"),
  // Phase 15
  getSim: (p: string) => get<any>(p, "simulation"),
  genSim: (p: string) => post<any>(p, "simulation/generate"),
  // Phase 16
  getBuild: (p: string) => get<any>(p, "build"),
  runBuild: (p: string, kind: "base" | "full" = "base") =>
    post<any>(p, `build/run?kind=${kind}`),
  // Phase 17
  getTests: (p: string) => get<any>(p, "tests"),
  genTests: (p: string) => post<any>(p, "tests/generate"),
  recordTest: (p: string, cid: string, status: string) =>
    fetch(`${BASE}/${p}/tests/${cid}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, actual: status }),
    }).then((r) => j<any>(r)),
  // Phase 18
  getGov: (p: string) => get<any>(p, "governance"),
  genGov: (p: string) => post<any>(p, "governance/generate"),
  // Phase 19
  getTrace: (p: string) => get<any>(p, "traceability"),
  // Phase 23
  summary: (p: string) => get<{ summary: string }>(p, "report/summary"),
  async downloadDelivery(p: string) {
    const res = await fetch(`${BASE}/${p}/delivery`);
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${p}_delivery.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
