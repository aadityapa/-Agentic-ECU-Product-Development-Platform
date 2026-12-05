// "Check this PC": K-Stack, the IDEs and the compilers found on the engineer's computer.
// On the engineer's own PC the backend searches the drives. On the hosted site the server cannot
// see the PC, so the engineer runs a small checker there and gives the page the list it wrote.
import type { ToolOption, WorkspaceOptions } from "./workspaceClient";

export interface FoundTool { kind: "kstack" | "platform" | "compiler"; id: string; label: string; path: string; version: string }
export interface ToolScan { computer?: string; at?: string; complete?: boolean; tools: FoundTool[] }

const KEY = "karnexPcTools";
const BASE = "/api";
export const checkerUrl = `${BASE}/workspace/find-tools.bat`;

/** Version of a found program: what the program states, else what its folder is named after. */
export function versionOf(t: { path: string; version?: string }): string {
  const stated = (t.version ?? "").trim().match(/^\d+(?:\.\d+){1,3}/)?.[0] ?? "";
  const folder = t.path.replace(/[\\/][^\\/]*$/, "").match(/(\d{4}-\d{2}|\d+\.\d+(?:\.\d+)*)(?!.*(\d{4}-\d{2}|\d+\.\d+))/)?.[1] ?? "";
  // a file version such as 1.0.0.0 says less than "S32DS.3.5" in the folder name
  const short = stated.split(".").slice(0, Math.max(2, stated.replace(/(\.0)+$/, "").split(".").length)).join(".");
  return folder || short || "";
}

export function parseScan(text: string): ToolScan {
  let v: unknown;
  try { v = JSON.parse(text.replace(/^﻿/, "")); } catch { throw new Error("This is not the list the checker wrote (ecu-tools.json)."); }
  const tools = (v as ToolScan)?.tools;
  if (!Array.isArray(tools)) throw new Error("This is not the list the checker wrote (ecu-tools.json).");
  return {
    computer: String((v as ToolScan).computer ?? ""), at: String((v as ToolScan).at ?? ""), complete: (v as ToolScan).complete !== false,
    tools: tools.filter((t) => t && typeof t.path === "string" && ["kstack", "platform", "compiler"].includes(t.kind))
      .map((t) => ({ kind: t.kind, id: String(t.id ?? ""), label: String(t.label ?? ""), path: t.path, version: String(t.version ?? "") })),
  };
}

/** The hosted site keeps the PC's list in the browser of that PC. */
export function savedScan(): ToolScan | null {
  try { const raw = window.localStorage.getItem(KEY); return raw ? parseScan(raw) : null; } catch { return null; }
}
export function keepScan(s: ToolScan): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not kept */ }
}

/** The scan a set of options goes with: the backend's own (PC app) or the browser's (hosted site). */
export const scanFor = (o: WorkspaceOptions | null): ToolScan | null =>
  !o ? null : o.hosted ? savedScan() : ((o.scanned as ToolScan | null | undefined) ?? null);

/** Options with everything a scan found: more K-Stack installations, IDEs marked installed. */
export function withScan(o: WorkspaceOptions, scan: ToolScan | null): WorkspaceOptions {
  if (!scan) return o;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const kstack: ToolOption[] = [...o.kstack];
  for (const t of scan.tools.filter((x) => x.kind === "kstack")) {
    if (kstack.some((k) => same(k.path, t.path))) continue;
    const folder = t.path.replace(/[\\/][^\\/]*$/, "").split(/[\\/]/).pop() || "K-Stack";
    const v = versionOf(t);
    kstack.push({ id: `pc${kstack.length}`, label: v && !folder.includes(v) ? `${folder} (${v})` : folder, path: t.path, found: true, vendors: [], note: "" });
  }
  const platforms = o.platforms.map((p) => {
    if (p.found) return p;
    const hit = scan.tools.find((t) => t.kind === "platform" && t.id === p.id);
    return hit ? { ...p, found: true, path: hit.path } : p;
  });
  return { ...o, kstack, platforms };
}

/** Installed versions of an IDE, newest folder first. */
export const platformVersions = (scan: ToolScan | null, id: string): string[] =>
  [...new Set((scan?.tools ?? []).filter((t) => t.kind === "platform" && t.id === id).map(versionOf).filter(Boolean))];

/** Installed compilers: name -> versions found. */
export function compilersFound(scan: ToolScan | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of scan?.tools ?? []) {
    if (t.kind !== "compiler") continue;
    const v = versionOf(t);
    out[t.label] ??= [];
    if (v && !out[t.label].includes(v)) out[t.label].push(v);
  }
  return out;
}

/** One line for the screen: what the last check found. */
export function scanSummary(scan: ToolScan | null): string {
  if (!scan) return "";
  const n = (k: string) => scan.tools.filter((t) => t.kind === k).length;
  const names = [...new Set(scan.tools.map((t) => t.label))];
  const when = scan.at ? ` on ${scan.at.replace("T", " at ").slice(0, 19)}` : "";
  if (!scan.tools.length) return `Checked${when}: no K-Stack, IDE or compiler was found.`;
  return `Checked${scan.computer ? ` ${scan.computer}` : ""}${when}: ${n("kstack")} K-Stack, ${n("platform")} IDE, ${n("compiler")} compiler `
    + `installations (${names.slice(0, 6).join(", ")}${names.length > 6 ? "…" : ""}).${scan.complete === false ? " The search ran out of time; some drives were not finished." : ""}`;
}

/** PC app: the backend searches every drive (takes up to a few minutes). */
export async function checkThisComputer(): Promise<WorkspaceOptions> {
  const r = await fetch(`${BASE}/workspace/scan-tools`, { method: "POST" });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.detail ?? `The check failed (${r.status}).`);
  return r.json();
}

// ---- the browser itself searches a folder the engineer allows (hosted site) ----
interface Dir { name: string; kind: "directory"; entries(): AsyncIterable<[string, Dir | { kind: "file"; name: string }]> }
type DirPicker = (o?: { mode?: string; id?: string }) => Promise<Dir>;
const dirPicker = (): DirPicker | null => (window as unknown as { showDirectoryPicker?: DirPicker }).showDirectoryPicker ?? null;
export const canScanFolder = (): boolean => !!dirPicker();

interface Names { names: Record<string, [string, string, string]>; hints: Record<string, string>; skip: string[]; depth: number }

/** A program file, as the checker classifies it: null when it is none of the tools. */
export function classifyTool(file: string, folder: string, n: Names): [string, string, string] | null {
  const low = file.toLowerCase();
  const hit = n.names[low];
  if (hit) {
    const hint = n.hints[low];
    if (hint && !new RegExp(hint, "i").test(folder)) return null;
    if (low.startsWith("eclipse") && !/tasking/i.test(folder)) return ["platform", "eclipse", "Eclipse CDT"];
    return hit;
  }
  return /k-?stack.*configurator.*\.exe$/.test(low) ? ["kstack", "kstack", "K-Stack"] : null;
}

/**
 * Asks the browser's permission for one folder and searches it for K-Stack, IDEs and compilers.
 * The browser shows its own permission window; Windows system folders (Program Files, Windows)
 * cannot be opened by a web page. Returns null when the engineer cancels.
 */
export async function scanAllowedFolder(onProgress?: (folders: number, found: number) => void): Promise<ToolScan | null> {
  const pick = dirPicker();
  if (!pick) throw new Error("This browser cannot ask for a folder. Use Chrome or Edge, or the checker.");
  let root: Dir;
  try { root = await pick({ mode: "read", id: "karnex-tools" }); }
  catch (e) { if ((e as Error)?.name === "AbortError") return null; throw e; }
  const r = await fetch(`${BASE}/workspace/tool-names`);
  if (!r.ok) throw new Error(`The list of programs to look for could not be read (${r.status}).`);
  const n = (await r.json()) as Names;
  const skip = new Set(n.skip);
  const tools: FoundTool[] = [];
  let folders = 0;
  const walk = async (dir: Dir, path: string, depth: number) => {
    folders += 1;
    if (folders % 50 === 0) onProgress?.(folders, tools.length);
    const subs: Dir[] = [];
    try {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === "directory") { if (depth > 0 && !skip.has(name.toLowerCase())) subs.push(h as Dir); continue; }
        if (!name.toLowerCase().endsWith(".exe")) continue;
        const hit = classifyTool(name, path, n);
        if (hit) tools.push({ kind: hit[0] as FoundTool["kind"], id: hit[1], label: hit[2], path: `${path}\\${name}`, version: "" });
      }
    } catch { return; }                                   // a folder Windows does not let be read
    for (const s of subs) await walk(s, `${path}\\${s.name}`, depth - 1);
  };
  await walk(root, root.name, n.depth);
  onProgress?.(folders, tools.length);
  return { computer: "", at: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19), complete: true, tools };
}

/** Two scans of the same PC as one (a folder searched after another, or after the checker's list). */
export function mergeScans(a: ToolScan | null, b: ToolScan): ToolScan {
  const seen = new Set(b.tools.map((t) => t.path.toLowerCase()));
  return { ...b, computer: b.computer || a?.computer || "", tools: [...b.tools, ...(a?.tools ?? []).filter((t) => !seen.has(t.path.toLowerCase()))] };
}
