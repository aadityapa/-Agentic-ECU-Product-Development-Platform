// Test specification and test scripts, one specification per feature (backend: api/test_spec.py).

/** One step of a test: the sheet, the Python script and the CAPL module are all written from these. */
export type TestStep =
  | { k: "set"; s: string; v: number | string; ms?: number | string; raw?: boolean }
  | { k: "req" | "exp"; s: string; v: number | string; ms?: number; first?: boolean }
  | { k: "stay"; s: string; v: number | string; ms: number }
  | { k: "meas"; s: string; v: number; tol: number }
  | { k: "wait"; ms: number | string; why?: string }
  | { k: "stop"; m: string }
  | { k: "cyc"; m: string; ms: number; lo: number; hi: number; n: number }
  | { k: "dtc"; c: string; txt: string }
  | { k: "man"; t: string };

export interface SpecTest {
  id: string;
  type: "Functional" | "Network" | "Hardware";
  title: string;
  /** [reference, the requirement's words] */
  req: [string, string];
  manual: boolean;
  pre: TestStep[];
  steps: TestStep[];
  exp: TestStep[];
  pass: string[];
}

export interface SpecSignal { where: string; via: string; unit: string; enum: Record<string, string>; pin: string; pinFrom: string; msg: string }
export interface ScriptFile { file: string; text: string; lines: Record<string, number> }

export interface FeatureSpec {
  code: string;
  name: string;
  document: string;
  asil: string;
  requirements: number;
  tests: SpecTest[];
  signals: Record<string, SpecSignal>;
  scripts: { py: ScriptFile; capl: ScriptFile };
}

export interface TestSpecification {
  features: FeatureSpec[];
  library: { py: { file: string; text: string }; capl: { file: string; text: string } };
}

/** What the wizard sends before the project exists. */
export interface TestSpecBody {
  features: unknown[];
  signals: unknown[];
  pins: unknown[];
  networks?: unknown[];
}

export type SpecSource = { kind: "draft"; body: TestSpecBody } | { kind: "project"; projectId: string };
export type DownloadKind = "zip" | "xlsx" | "py" | "capl";

async function check(r: Response): Promise<Response> {
  if (!r.ok) {
    let detail = r.statusText;
    try {
      const t = await r.text();
      try { detail = (JSON.parse(t) as { detail?: string }).detail ?? t; } catch { detail = t; }
    } catch { /* keep the status text */ }
    throw new Error(typeof detail === "string" && detail ? detail : `API ${r.status}`);
  }
  return r;
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const testSpecClient = {
  load(src: SpecSource): Promise<TestSpecification> {
    const r = src.kind === "draft" ? post("/api/test-spec", src.body) : fetch(`/api/projects/${encodeURIComponent(src.projectId)}/test-spec`);
    return r.then(check).then((x) => x.json() as Promise<TestSpecification>);
  },

  /** The file as the server writes it, and the name it gives it. */
  async file(src: SpecSource, kind: DownloadKind, code = "", name = ""): Promise<{ blob: Blob; filename: string }> {
    const q = new URLSearchParams({ kind, code, name }).toString();
    const r = await check(src.kind === "draft"
      ? await post(`/api/test-spec/download?${q}`, src.body)
      : await fetch(`/api/projects/${encodeURIComponent(src.projectId)}/test-spec/download?${q}`));
    const cd = r.headers.get("content-disposition") ?? "";
    const filename = /filename="([^"]+)"/.exec(cd)?.[1] ?? `tests.${kind === "capl" ? "can" : kind}`;
    return { blob: await r.blob(), filename };
  },
};

/** Saves a file the browser holds. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
