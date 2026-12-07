import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BuildBaselineChip, ReleasePanel } from "../Tabs/ReleasePanel";
import { FlashReleaseLine, recordReleaseFlash } from "../Tabs/FlashReleaseLine";
import { flashPick, type BuildMark, type Release, type ReleaseBuild, type ReleaseState } from "../../api/releasesClient";

const mark = (label = "SYS-BL v1.2", over: Partial<BuildMark> = {}): BuildMark => ({
  baselineId: label === "SYS-BL v1.2" ? "BL-002" : "BL-003", label, milestone: "B-sample", milestoneId: "m1",
  fingerprint: "ab12cd34".padEnd(64, "0"), short: "ab12cd34", status: "approved", text: `B-sample · ${label}`, traceable: true, ...over,
});
const none: BuildMark = { baselineId: "", label: "No baseline", milestone: "", milestoneId: "", fingerprint: "", short: "", status: "", text: "No baseline", traceable: false };

const build = (over: Partial<ReleaseBuild> = {}): ReleaseBuild => ({
  id: "20261208-101500-abc123", at: "2026-12-08T10:15:00", status: "passed", configuration: "Release", toolchain: "TASKING",
  ide: "AURIX Studio", errors: 0, warnings: 2, baseline: mark(), swVersion: "1.2.0", eligible: "", ...over,
});

const release = (over: Partial<Release> = {}): Release => ({
  id: "REL-001", version: "1.2.0", createdAt: "2026-12-08T11:00:00Z", createdBy: "Asha", notes: "Horn fix", baseline: mark(),
  signature: { status: "valid", text: "Signature valid", signers: ["Rita (approved)"] },
  build: { id: "20261208-101500-abc123", at: "", configuration: "Release", toolchain: "TASKING", ide: "", errors: 0, warnings: 2 },
  crs: [], previous: "", files: [{ name: "VCU_1.2.0_SYS-BL-v1.2.hex", kind: "hex", size: 2048, sha256: "e".repeat(64) }],
  notesFiles: [{ name: "Release_Notes_1.2.0_SYS-BL-v1.2.pdf", kind: "pdf", size: 4000, sha256: "f".repeat(64) }], flashes: [], ...over,
});

const state = (over: Partial<ReleaseState> = {}): ReleaseState => ({ nextVersion: "1.2.0", mark: mark(), builds: [], releases: [], ...over });

type Route = (init?: RequestInit) => unknown;
function serve(routes: Record<string, Route>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const key = Object.keys(routes).find((k) => { const [m, p] = k.split(" "); return m === method && url.split("?")[0].endsWith(p); });
    if (!key) return new Response(JSON.stringify({ detail: `No route ${method} ${url}` }), { status: 404 });
    const out = routes[key](init);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  });
}

beforeEach(() => { vi.restoreAllMocks(); sessionStorage.clear(); });

describe("Build baseline chip", () => {
  it("says which baseline the last build was made from", async () => {
    serve({ "GET /releases": () => state({ builds: [build()] }) });
    render(<BuildBaselineChip projectId="p1" />);
    expect(await screen.findByTestId("build-baseline-chip")).toHaveTextContent("Built from B-sample · SYS-BL v1.2 · version 1.2.0");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("asks to rebuild when Software Design moved to a newer baseline, and flags builds without one", async () => {
    serve({ "GET /releases": () => state({ mark: mark("SYS-BL v1.3"), builds: [build()] }) });
    render(<BuildBaselineChip projectId="p1" />);
    expect(await screen.findByRole("status")).toHaveTextContent("Software Design now works on B-sample · SYS-BL v1.3; the last build was made from B-sample · SYS-BL v1.2. Rebuild");
    vi.restoreAllMocks();
    serve({ "GET /releases": () => state({ mark: none, builds: [build({ baseline: none })] }) });
    render(<BuildBaselineChip projectId="p2" />);
    await waitFor(() => expect(screen.getAllByTestId("build-baseline-chip")[1]).toHaveTextContent("No baseline (not traceable)"));
  });
});

describe("Release software area", () => {
  it("creates a release from a passed build with the version and baseline locked, then lists its files", async () => {
    let sent: Record<string, unknown> | null = null;
    serve({
      "GET /releases": () => state({ builds: [build(), build({ id: "b-failed", status: "failed", eligible: "The build did not pass." })] }),
      "POST /releases": (init) => { sent = JSON.parse(String(init?.body)); return { release: release(), state: state({ releases: [release()] }) }; },
    });
    const u = userEvent.setup();
    render(<ReleasePanel projectId="p1" onOpen={() => undefined} />);
    expect(await screen.findByTestId("release-mark")).toHaveTextContent("Software Design works on B-sample · SYS-BL v1.2");
    expect(screen.getByText("The build did not pass.")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Create release" }));
    const form = screen.getByRole("form", { name: "Create release" });
    expect(within(form).getByLabelText("Version (compiled into this build)")).toHaveValue("1.2.0");
    expect(within(form).getByLabelText("Version (compiled into this build)")).toHaveAttribute("readonly");
    expect(within(form).getByLabelText("Baseline (from the build)")).toHaveValue("B-sample · SYS-BL v1.2");
    await u.type(within(form).getByLabelText("Release notes"), "Horn fix");
    await u.click(within(form).getByRole("button", { name: "Create release 1.2.0" }));
    expect(sent).toEqual({ buildId: "20261208-101500-abc123", notes: "Horn fix" });
    const row = await screen.findByTestId("release-1.2.0");
    expect(row).toHaveTextContent("B-sample · SYS-BL v1.2");
    expect(row).toHaveTextContent("Signature valid");
    expect(within(row).getAllByRole("link", { name: "Download" })[0]).toHaveAttribute("href", "/api/projects/p1/releases/REL-001/files/VCU_1.2.0_SYS-BL-v1.2.hex");
    expect(row).toHaveTextContent("Release_Notes_1.2.0_SYS-BL-v1.2.pdf");
  });

  it("saves the version for the next build and shows the server's refusal", async () => {
    let put: Record<string, unknown> | null = null;
    serve({
      "GET /releases": () => state(),
      "PUT /releases/next-version": (init) => {
        put = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ detail: "Release 1.2.0 exists already: choose a new version." }), { status: 409 });
      },
    });
    const u = userEvent.setup();
    render(<ReleasePanel projectId="p1" onOpen={() => undefined} />);
    const box = await screen.findByLabelText("Version for the next build");
    await u.clear(box);
    await u.type(box, "1.2.1");
    await u.click(screen.getByRole("button", { name: "Save" }));
    expect(put).toEqual({ version: "1.2.1" });
    expect(await screen.findByRole("alert")).toHaveTextContent("exists already");
  });

  it("hands a release to Flash, which shows it and records the job in the release's flash log", async () => {
    let flashed: Record<string, unknown> | null = null;
    serve({
      "GET /releases": () => state({ releases: [release()] }),
      "POST /releases/REL-001/flashes": (init) => { flashed = JSON.parse(String(init?.body)); return {}; },
    });
    const open = vi.fn();
    const u = userEvent.setup();
    render(<ReleasePanel projectId="p1" onOpen={open} />);
    await u.click(await screen.findByRole("button", { name: "Flash this release" }));
    expect(open).toHaveBeenCalledWith("flashing");
    expect(flashPick("p1")).toMatchObject({ releaseId: "REL-001", version: "1.2.0", baseline: "SYS-BL v1.2" });
    render(<FlashReleaseLine projectId="p1" />);
    expect(screen.getByTestId("flash-release")).toHaveTextContent("Flashing release 1.2.0 · B-sample · SYS-BL v1.2");
    await recordReleaseFlash("p1", { id: "J7", state: "Succeeded", channel: "CAN0" });
    expect(flashed).toEqual({ jobId: "J7", state: "Succeeded", channel: "CAN0" });
    await u.click(screen.getByRole("button", { name: "Not this release" }));
    expect(flashPick("p1")).toBeNull();
  });
});

describe("Milestones screen shows the releases", () => {
  it("lists each milestone's software releases", async () => {
    const { MilestonesOverview } = await import("../Tabs/MilestonesOverview");
    serve({
      "GET /releases": () => state({ releases: [release()] }),
      "GET /baselines": () => ({
        milestones: [{ id: "m1", name: "B-sample", date: "", status: "active", order: 0, baselines: 1, open: true, locked: true, why: "" }],
        baselines: [], stages: { hwdesign: {}, swdesign: {}, vv: {} }, crs: [], draftChangedSinceLatest: null, gates: [], gatesOk: true,
        inReview: null, nextVersion: { minor: "1.0", major: "1.0" }, latestMilestoneId: "m1",
      }),
    });
    render(<MilestonesOverview projectId="p1" onOpen={() => undefined} />);
    expect(await screen.findByTestId("ms-releases-B-sample")).toHaveTextContent("Software releases: 1.2.0 (SYS-BL v1.2, 2026-12-08).");
  });
});
