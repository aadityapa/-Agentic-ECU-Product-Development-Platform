import { describe, expect, it } from "vitest";
import { compilersFound, parseScan, platformVersions, scanSummary, versionOf, withScan } from "../../api/pcTools";
import type { WorkspaceOptions } from "../../api/workspaceClient";

const list = JSON.stringify({ computer: "PC-7", at: "2026-12-05T16:40:00", tools: [
  { kind: "kstack", id: "kstack", label: "K-Stack", path: "C:\\Program Files\\KSTACK Configurator\\kstackconfigurator.exe", version: "2.0.0.0" },
  { kind: "platform", id: "aurix", label: "AURIX Development Studio", path: "C:\\Infineon\\AURIX-Studio-1.10.40\\AURIX-Studio.exe", version: "" },
  { kind: "compiler", id: "GCC (TriCore)", label: "GCC (TriCore)", path: "C:\\Infineon\\AURIX-Studio-1.10.40\\tools\\tricore-gcc11\\bin\\tricore-elf-gcc.exe", version: "" },
  { kind: "virus", path: "x" },
] });
const options: WorkspaceOptions = {
  defaultLocation: "", folders: [], canBrowse: false, hosted: true, kstack: [],
  platforms: [{ id: "aurix", label: "AURIX Development Studio", path: "", found: false, vendors: ["Infineon"], note: "" }],
};

describe("Check this PC", () => {
  it("reads the scan of the PC and fills the tool lists from it", () => {
    const scan = parseScan(list);
    expect(scan.tools).toHaveLength(3);
    const o = withScan(options, scan);
    expect(o.kstack[0]).toMatchObject({ found: true, label: "KSTACK Configurator (2.0)" });
    expect(o.platforms[0]).toMatchObject({ found: true, path: "C:\\Infineon\\AURIX-Studio-1.10.40\\AURIX-Studio.exe" });
    expect(platformVersions(scan, "aurix")).toEqual(["1.10.40"]);
    expect(Object.keys(compilersFound(scan))).toEqual(["GCC (TriCore)"]);
    expect(scanSummary(scan)).toContain("1 K-Stack, 1 IDE, 1 compiler");
    expect(withScan(options, null)).toBe(options);
  });
  it("takes the version from the folder name, else from the program", () => {
    expect(versionOf({ path: "C:\\NXP\\S32DS.3.5\\eclipse\\s32ds.exe", version: "1.0.0.0" })).toBe("3.5");
    expect(versionOf({ path: "C:\\Tools\\ide\\ide.exe", version: "9.60.2.0 build" })).toBe("9.60.2");
    expect(() => parseScan("hello")).toThrow(/did not answer a list of tools/);
  });
});
