import { describe, it, expect } from "vitest";

// Guard (2026-12-07): a phase overview once shipped as a bulleted list of plain buttons because its classes had
// lost their CSS. Every ph-* (phases) and pi-* (project information) class the Tabs components use needs a rule.

// Node's fs, loaded by name: this project has no Node types, and Vitest's CSS handling would hand back empty text
type Fs = { readFileSync(p: string, e: string): string; readdirSync(p: string): string[]; statSync(p: string): { isDirectory(): boolean } };
const load = async (): Promise<{ fs: Fs; root: string }> => {
  const fs = (await import(/* @vite-ignore */ "node:" + "fs")) as Fs;
  // the tests normally run from the frontend folder
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd().split("\\").join("/");
  // run from the repository root, the sources are one folder down
  const root = fs.readdirSync(cwd).includes("src") ? `${cwd}/src/` : `${cwd}/frontend/src/`;
  return { fs, root };
};
const walk = (fs: Fs, dir: string, ext: RegExp): string[] =>
  fs.readdirSync(dir).flatMap((n) => {
    const p = `${dir.replace(/[\\/]$/, "")}/${n}`;
    return fs.statSync(p).isDirectory() ? walk(fs, p, ext) : ext.test(n) ? [p] : [];
  });

describe("phase view styles", () => {
  it("every ph-* and pi-* class used by the Tabs components has a CSS rule", async () => {
    const { fs, root } = await load();
    const used = new Set<string>();
    for (const f of walk(fs, `${root}components/Tabs`, /\.tsx$/))
      for (const m of fs.readFileSync(f, "utf8").matchAll(/\b(?:ph|pi)-[a-z0-9_-]+/g)) used.add(m[0]);
    expect(used.size).toBeGreaterThan(10);
    const rules = walk(fs, root, /\.css$/).map((f) => fs.readFileSync(f, "utf8")).join("\n");
    expect(rules).toContain(".ph-card");
    const missing = [...used].filter((cls) => {
      // a class built in code ("ph-dot--" + state) needs a rule for at least one of its states
      const re = cls.endsWith("-") ? new RegExp(`\\.${cls}[a-z]`) : new RegExp(`\\.${cls}(?![a-z0-9_-])`);
      return !re.test(rules);
    });
    expect(missing).toEqual([]);
  });
});
