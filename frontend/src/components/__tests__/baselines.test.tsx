import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BaselinePanel } from "../Tabs/BaselinePanel";
import { MilestonesSection } from "../Tabs/MilestonesSection";
import { StageBaselineBar } from "../Tabs/StageBaselineBar";
import type { Baseline, BaselineState, Milestone, Signature } from "../../api/baselinesClient";

const ms = (name: string, order: number, extra: Partial<Milestone> = {}): Milestone => ({
  id: `m${order}`, name, date: "", status: "planned", order, baselines: 0, open: true, locked: false, why: "", ...extra,
});

const bl = (id: string, version: string, extra: Partial<Baseline> = {}): Baseline => ({
  id, version, label: `SYS-BL v${version}`, milestoneId: "m1", milestone: "B-sample", status: "approved", kind: "minor",
  reason: "Freeze", reviewer: "Lead", createdBy: "Asha", createdAt: "2026-12-08T10:00:00Z", approvedBy: "Lead",
  approvedAt: "2026-12-08T11:00:00Z", comment: "", waiver: "", gates: [], files: {}, latest: false, superseded: false,
  usedBy: [], itemCount: 12, ...extra,
});

const gates = (ok: boolean) => [
  { area: "board", label: "Board (Project setup)", percent: 100, ok: true, text: "Board fixed and chosen" },
  { area: "analysis", label: "Analysis", percent: ok ? 100 : 75, ok, text: ok ? "No open points" : "3 of 4 points closed" },
];

const state = (over: Partial<BaselineState> = {}): BaselineState => ({
  milestones: [ms("A-sample", 0, { status: "closed", open: false, why: "Closed: a later milestone already has a baseline." }),
    ms("B-sample", 1, { status: "active", baselines: 2, locked: true }), ms("SOP", 2)],
  baselines: [],
  stages: {
    hwdesign: { label: "Hardware Design", baselineId: null, baselineLabel: "", milestone: "", at: "", newer: null, newerLabel: "" },
    swdesign: { label: "Software Design", baselineId: null, baselineLabel: "", milestone: "", at: "", newer: null, newerLabel: "" },
    vv: { label: "Validation & Verification", baselineId: null, baselineLabel: "", milestone: "", at: "", newer: null, newerLabel: "" },
  },
  crs: [], draftChangedSinceLatest: null, gates: gates(true), gatesOk: true, inReview: null,
  nextVersion: { minor: "1.0", major: "2.0" }, latestMilestoneId: "m1", ...over,
});

type Route = (init?: RequestInit, url?: string) => unknown;
function serve(routes: Record<string, Route>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const key = Object.keys(routes).find((k) => {
      const [m, path] = k.split(" ");
      return m === method && url.split("?")[0].endsWith(path);
    });
    if (!key) return new Response(JSON.stringify({ detail: `No route ${method} ${url}` }), { status: 404 });
    const out = routes[key](init, url);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200 });
  });
}

beforeEach(() => { vi.restoreAllMocks(); });

const sig = (over: Partial<Signature> = {}): Signature => ({
  id: "SIG-001", baselineId: "BL-001", label: "SYS-BL v1.0", signerId: "rita", signerName: "Rita", role: "engineer",
  meaning: "approved", comment: "Released", at: "2026-12-08T11:00:00Z", method: "password", fingerprint: "f".repeat(64),
  hash: "a".repeat(64), ...over,
});
const verification = (status: "valid" | "changed" | "invalid") => ({
  baselineId: "BL-001", fingerprint: "f".repeat(64), status,
  text: { valid: "Signature valid", changed: "Content changed after signing", invalid: "A signature record was altered" }[status],
  signatures: [{ id: "SIG-001", signerName: "Rita", meaning: "approved", at: "", hashOk: true, sealOk: status !== "invalid", contentOk: status !== "changed", valid: status === "valid" }],
});

describe("Baseline area", () => {
  it("shows the draft status, the gates and holds Create until a waiver is written when a gate fails", async () => {
    const st = state({ gates: gates(false), gatesOk: false });
    let sent: Record<string, unknown> | null = null;
    serve({
      "GET /baselines": () => st,
      "POST /baselines": (init) => {
        sent = JSON.parse(String(init?.body));
        return { baseline: bl("BL-001", "1.0", { status: "review", waiver: "early" }),
          state: state({ baselines: [bl("BL-001", "1.0", { status: "review", waiver: "early", latest: true })], inReview: "BL-001" }) };
      },
    });
    const u = userEvent.setup();
    render(<BaselinePanel projectId="p1" />);
    expect(await screen.findByTestId("draft-status")).toHaveTextContent("No baseline yet");
    await u.click(screen.getByRole("button", { name: "Create baseline" }));
    const form = screen.getByRole("form", { name: "Create baseline" });
    expect(within(form).getByText("3 of 4 points closed")).toBeInTheDocument();
    // A-sample is closed: milestones only move forward
    const opt = within(form).getByRole("option", { name: /A-sample/ }) as HTMLOptionElement;
    expect(opt.disabled).toBe(true);
    expect(opt.textContent).toMatch(/only move forward/);
    await u.type(within(form).getByPlaceholderText(/B-sample freeze/), "B-sample freeze");
    const create = within(form).getByRole("button", { name: /Create SYS-BL v1.0/ });
    expect(create).toBeDisabled();
    await u.type(within(form).getByPlaceholderText(/taken anyway/), "early");
    expect(create).toBeEnabled();
    await u.click(create);
    expect(sent).toMatchObject({ milestoneId: "m1", reason: "B-sample freeze", kind: "minor", waiver: "early" });
    const row = await screen.findByTestId("baseline-BL-001");
    expect(row).toHaveTextContent("In review");
    expect(row).toHaveTextContent("Waiver: early");
  });

  it("signs a baseline in review (Approved, with the name when sign-in is off) and compares with the draft", async () => {
    let sent: Record<string, unknown> | null = null;
    serve({
      "GET /baselines": () => state({
        baselines: [bl("BL-001", "1.0", { status: "review", latest: true })], inReview: "BL-001",
        draftChangedSinceLatest: { since: "BL-001", label: "SYS-BL v1.0", added: 1, changed: 1, removed: 0, any: true },
      }),
      "GET /auth/status": () => ({ enabled: false, setupNeeded: false, user: null }),
      "POST /baselines/BL-001/sign": (init) => {
        sent = JSON.parse(String(init?.body));
        return { signature: {}, state: state({ baselines: [bl("BL-001", "1.0", { latest: true, signatures: [sig()] })] }) };
      },
      "GET /baselines/BL-001/signatures/verify": () => verification("valid"),
      "GET /baselines/compare": () => ({
        fromId: "BL-001", toId: "draft", fromLabel: "SYS-BL v1.0", toLabel: "Live draft", added: 1, changed: 1, removed: 0,
        items: [{ key: "sig:HW_Wiper", kind: "sig", kindLabel: "Signal", label: "HW_Wiper", change: "added", before: "", after: "hsOut · X1.9", stages: ["hwdesign", "swdesign", "vv"] }],
        impact: { hwdesign: { count: 1, kinds: { Signal: 1 } }, swdesign: { count: 1, kinds: { Signal: 1 } }, vv: { count: 0, kinds: {} } },
      }),
    });
    const u = userEvent.setup();
    render(<BaselinePanel projectId="p1" />);
    expect(await screen.findByTestId("draft-status")).toHaveTextContent("changed since SYS-BL v1.0: 1 added, 1 changed");
    await u.click(screen.getByRole("button", { name: "See the changes" }));
    const diff = await screen.findByTestId("baseline-diff");
    expect(diff).toHaveTextContent("HW_Wiper");
    expect(diff).toHaveTextContent("Not affected");
    await u.click(screen.getByRole("button", { name: "Sign…" }));
    const dlg = await screen.findByRole("dialog", { name: "Sign SYS-BL v1.0" });
    expect(within(dlg).getByText(/not a certificate-based digital signature/)).toBeInTheDocument();
    const go = within(dlg).getByRole("button", { name: "Sign: Approved" });
    expect(go).toBeDisabled();
    await u.type(await within(dlg).findByLabelText(/Your name/), "Asha");
    await u.click(go);
    expect(sent).toEqual({ meaning: "approved", comment: "", name: "Asha" });
    expect(await screen.findByRole("status")).toHaveTextContent("Signature valid");
    expect(await screen.findByTestId("baseline-BL-001")).toHaveTextContent("Approved");
  });
});

describe("Baseline without a milestone (KARNEX, 2026-12-08)", () => {
  it("says milestones are made in Project setup and leads there; Create baseline waits for one", async () => {
    serve({ "GET /baselines": () => state({ milestones: [], latestMilestoneId: null }) });
    const onOpen = vi.fn();
    render(<BaselinePanel projectId="p1" onOpen={onOpen} />);
    const note = await screen.findByRole("note", { name: "No milestone yet" });
    expect(note).toHaveTextContent("milestones are created in Project setup");
    expect(screen.getByRole("button", { name: "Create baseline" })).toBeDisabled();
    await userEvent.click(within(note).getByRole("button", { name: "Go to Project setup" }));
    expect(onOpen).toHaveBeenCalledWith("setup");
  });
});

describe("Milestones in Project setup", () => {
  it("offers the usual milestones when there are none", async () => {
    let called = false;
    serve({
      "GET /baselines": () => state({ milestones: [], latestMilestoneId: null }),
      "POST /baselines/milestones/defaults": () => { called = true; return state({ latestMilestoneId: null }); },
    });
    const u = userEvent.setup();
    render(<MilestonesSection projectId="p1" />);
    await u.click(await screen.findByRole("button", { name: /A-sample, B-sample, C-sample, SOP/ }));
    expect(called).toBe(true);
    expect(await screen.findByTestId("milestone-SOP")).toBeInTheDocument();
  });

  it("explains the forward-only rule and locks milestones that hold baselines", async () => {
    serve({ "GET /baselines": () => state() });
    render(<MilestonesSection projectId="p1" />);
    expect(await screen.findByText(/only move forward/)).toBeInTheDocument();
    const b = screen.getByTestId("milestone-B-sample");
    expect(within(b).getByRole("button", { name: "Delete B-sample" })).toBeDisabled();
    expect(within(b).getByRole("button", { name: "Move B-sample up" })).toBeDisabled();
    expect(screen.getByTestId("milestone-A-sample")).toHaveTextContent("Closed: a later milestone already has a baseline.");
    // SOP may not move before B-sample, which holds baselines
    expect(within(screen.getByTestId("milestone-SOP")).getByRole("button", { name: "Move SOP up" })).toBeDisabled();
  });
});

describe("Stage baseline bar", () => {
  it("says there is no approved baseline yet and links to the Baseline area", async () => {
    serve({ "GET /baselines": () => state() });
    const go = vi.fn();
    const u = userEvent.setup();
    render(<StageBaselineBar projectId="p1" stage="hwdesign" onOpenBaseline={go} />);
    expect(await screen.findByTestId("stage-baseline")).toHaveTextContent("No approved baseline yet");
    await u.click(screen.getByRole("button", { name: "Open Baseline" }));
    expect(go).toHaveBeenCalled();
  });

  it("shows the stage's baseline, disables older ones and adopts a newer one as a change request", async () => {
    const base = state({ baselines: [bl("BL-003", "1.2", { latest: true }), bl("BL-002", "1.1"), bl("BL-001", "1.0")] });
    base.stages.swdesign = { label: "Software Design", baselineId: "BL-002", baselineLabel: "SYS-BL v1.1", milestone: "B-sample", at: "", newer: "BL-003", newerLabel: "SYS-BL v1.2" };
    let sent: Record<string, unknown> | null = null;
    serve({
      "GET /baselines": () => base,
      "GET /baselines/compare": () => ({ fromId: "BL-002", toId: "BL-003", fromLabel: "SYS-BL v1.1", toLabel: "SYS-BL v1.2", added: 0, changed: 1, removed: 0,
        items: [{ key: "sig:HW_Horn", kind: "sig", kindLabel: "Signal", label: "HW_Horn", change: "changed", before: "X1.5", after: "X1.9", stages: ["hwdesign", "swdesign", "vv"] }],
        impact: { hwdesign: { count: 1, kinds: {} }, swdesign: { count: 1, kinds: {} }, vv: { count: 1, kinds: {} } } }),
      "PUT /baselines/stages/swdesign": (init) => {
        sent = JSON.parse(String(init?.body));
        const next = state({ baselines: base.baselines });
        next.stages.swdesign = { label: "Software Design", baselineId: "BL-003", baselineLabel: "SYS-BL v1.2", milestone: "B-sample", at: "", newer: null, newerLabel: "" };
        return { cr: { id: "CR-002" }, state: next };
      },
    });
    const u = userEvent.setup();
    const changed: string[] = [];
    render(<StageBaselineBar projectId="p1" stage="swdesign" onOpenBaseline={() => undefined} onChanged={(id) => changed.push(id)} />);
    expect(await screen.findByTestId("stage-baseline-chip")).toHaveTextContent("B-sample · Working on SYS-BL v1.1");
    const older = screen.getByRole("option", { name: /SYS-BL v1.0/ }) as HTMLOptionElement;
    expect(older.disabled).toBe(true);
    expect(older.textContent).toMatch(/cannot go back/);
    expect(screen.getByRole("status")).toHaveTextContent("A newer approved baseline exists: SYS-BL v1.2");
    await u.click(screen.getByRole("button", { name: "See the impact and adopt" }));
    expect(await screen.findByTestId("baseline-diff")).toHaveTextContent("HW_Horn");
    const adopt = screen.getByRole("button", { name: "Adopt as change request" });
    expect(adopt).toBeDisabled();
    await u.type(screen.getByRole("textbox", { name: "Reason for the change request" }), "Horn pin moved");
    await u.click(adopt);
    expect(sent).toEqual({ baselineId: "BL-003", reason: "Horn pin moved" });
    expect(await screen.findByTestId("stage-baseline-chip")).toHaveTextContent("Working on SYS-BL v1.2");
    // the screen below (System specification analysis …) reads the new baseline
    expect(changed).toEqual(["BL-003"]);
  });
});

describe("Frozen files of a baseline", () => {
  it("lists the frozen documents and network files with open and download links", async () => {
    const sha = "a".repeat(64);
    serve({
      "GET /baselines": () => state({ baselines: [bl("BL-001", "1.0", { latest: true })] }),
      "GET /baselines/BL-001/files": () => [
        { kind: "document", name: "VCU_FS.docx", sha256: sha, size: 2048, version: 2, detail: "version 2", available: true },
        { kind: "network", name: "Body.dbc", sha256: "b".repeat(64), size: 100, fileKind: "dbc", channel: "CAN0", detail: "DBC CAN0", available: false },
      ],
    });
    const u = userEvent.setup();
    render(<BaselinePanel projectId="p1" />);
    await u.click(await screen.findByRole("button", { name: "Frozen files" }));
    const list = await screen.findByRole("list", { name: "Frozen files of BL-001" });
    expect(list).toHaveTextContent("VCU_FS.docx");
    expect(list).toHaveTextContent("version 2 · 2 kB");
    expect(within(list).getByRole("link", { name: "Download" })).toHaveAttribute("href", `/api/projects/p1/baselines/BL-001/files/${sha}`);
    expect(within(list).getByRole("link", { name: "Open" })).toHaveAttribute("href", `/api/projects/p1/baselines/BL-001/files/${sha}?inline=1`);
    expect(list).toHaveTextContent("Body.dbc");
    expect(list).toHaveTextContent("copy missing");
  });
});

describe("Milestones in Project Status Report", () => {
  it("shows each milestone with its date, time left, baselines, the stages on them and open adoptions", async () => {
    const { MilestonesOverview, daysTo, timeText } = await import("../Tabs/MilestonesOverview");
    const today = new Date(2026, 11, 8);
    expect(daysTo("2026-12-18", today)).toBe(10);
    expect(timeText(ms("SOP", 3, { date: "2026-12-01" }), today)).toBe("7 days overdue");
    const st = state({
      milestones: [ms("A-sample", 0, { status: "closed", date: "2026-10-01", baselines: 1 }),
        ms("B-sample", 1, { status: "active", date: "2026-12-18", baselines: 2, locked: true }), ms("SOP", 2, { date: "2026-12-01" })],
      baselines: [bl("BL-003", "1.2", { latest: true, approvedAt: "", status: "review" }),
        bl("BL-002", "1.1", { usedBy: ["swdesign"] }), bl("BL-001", "1.0", { milestoneId: "m0", milestone: "A-sample", usedBy: ["hwdesign"] })],
      crs: [{ id: "CR-001", stage: "swdesign", from: "", fromLabel: "", to: "BL-002", toLabel: "SYS-BL v1.1", reason: "First baseline for this stage", by: "Asha", at: "2026-12-08T10:00:00Z" }],
    });
    st.stages.swdesign = { label: "Software Design", baselineId: "BL-002", baselineLabel: "SYS-BL v1.1", milestone: "B-sample", at: "", newer: null, newerLabel: "" };
    st.stages.hwdesign = { label: "Hardware Design", baselineId: "BL-001", baselineLabel: "SYS-BL v1.0", milestone: "A-sample", at: "", newer: "BL-002", newerLabel: "SYS-BL v1.1" };
    serve({ "GET /baselines": () => st });
    const open = vi.fn();
    const u = userEvent.setup();
    render(<MilestonesOverview projectId="p1" onOpen={open} today={today} />);
    const b = await screen.findByTestId("ms-B-sample");
    expect(b).toHaveTextContent("2026-12-18");
    expect(b).toHaveTextContent("10 days left");
    const table = within(b).getByRole("table", { name: "Baselines in B-sample" });
    expect(table).toHaveTextContent("SYS-BL v1.2");
    expect(table).toHaveTextContent("In review");
    expect(table).toHaveTextContent("2026-12-08");          // v1.1 approved
    expect(table).toHaveTextContent("Software Design");
    expect(b).toHaveTextContent("Working on this milestone: Software Design (SYS-BL v1.1)");
    expect(within(b).getByRole("status")).toHaveTextContent("Hardware Design still on SYS-BL v1.0, SYS-BL v1.1 not adopted");
    expect(b).toHaveTextContent("CR-001");
    expect(screen.getByTestId("ms-A-sample")).toHaveTextContent("Closed · target was 2026-10-01");
    expect(screen.getByTestId("ms-SOP")).toHaveTextContent("7 days overdue");
    expect(screen.getByTestId("ms-SOP")).toHaveTextContent("No baseline in this milestone yet.");
    await u.click(screen.getByRole("button", { name: "Edit milestones in Project setup" }));
    expect(open).toHaveBeenCalledWith("setup");
  });
});

describe("Electronic sign-off and exports", () => {
  it("asks for the password when sign-in is on, a reason to reject, and shows the server's refusal", async () => {
    let sent: Record<string, unknown> | null = null;
    serve({
      "GET /baselines": () => state({ baselines: [bl("BL-001", "1.0", { status: "review", latest: true })], inReview: "BL-001" }),
      "GET /auth/status": () => ({ enabled: true, setupNeeded: false, user: { username: "rita", name: "Rita", role: "engineer" } }),
      "POST /baselines/BL-001/sign": (init) => {
        sent = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ detail: "The signature was not made: User name or password is not right." }), { status: 403 });
      },
    });
    const u = userEvent.setup();
    render(<BaselinePanel projectId="p1" />);
    await u.click(await screen.findByRole("button", { name: "Sign…" }));
    const dlg = await screen.findByRole("dialog", { name: "Sign SYS-BL v1.0" });
    await u.click(within(dlg).getByLabelText(/Rejected:/));
    const pw = await within(dlg).findByLabelText(/Your password \(Rita\)/);
    expect(pw).toHaveAttribute("type", "password");
    await u.type(pw, "wrong");
    const go = within(dlg).getByRole("button", { name: "Sign: Rejected" });
    expect(go).toBeDisabled();                                  // a reason is needed to reject
    await u.type(within(dlg).getByLabelText("Reason (required)"), "Pin of HW_Horn is wrong");
    await u.click(go);
    expect(sent).toEqual({ meaning: "rejected", comment: "Pin of HW_Horn is wrong", password: "wrong" });
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("password is not right");
  });

  it("shows when the content changed after signing, and the export links", async () => {
    serve({
      "GET /baselines": () => state({ baselines: [bl("BL-001", "1.0", { latest: true, signatures: [sig()] })] }),
      "GET /baselines/BL-001/signatures/verify": () => verification("changed"),
    });
    render(<BaselinePanel projectId="p1" />);
    const row = await screen.findByTestId("baseline-BL-001");
    expect(await within(row).findByRole("status")).toHaveTextContent("Content changed after signing");
    expect(within(row).getByText(/Approved/, { selector: "strong" })).toBeInTheDocument();
    expect(row).toHaveTextContent("by Rita (engineer)");
    expect(within(row).queryByRole("button", { name: "Sign…" })).not.toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Export Word" })).toHaveAttribute("href", "/api/projects/p1/baselines/BL-001/export?format=docx");
    expect(within(row).getByRole("link", { name: "Export PDF" })).toHaveAttribute("href", "/api/projects/p1/baselines/BL-001/export?format=pdf");
  });

  it("offers just v1.0 for the first baseline and has the separation-of-duties switch", async () => {
    let put: Record<string, unknown> | null = null;
    serve({
      "GET /baselines": () => state({ nextVersion: { minor: "1.0", major: "1.0" } }),
      "PUT /baselines/settings": (init) => { put = JSON.parse(String(init?.body)); return state({ settings: { approverDiffers: true } }); },
    });
    const u = userEvent.setup();
    render(<BaselinePanel projectId="p1" />);
    await u.click(await screen.findByRole("button", { name: "Create baseline" }));
    const form = screen.getByRole("form", { name: "Create baseline" });
    expect(within(form).getAllByRole("option", { name: /^v1\.0/ }).map((o) => o.textContent)).toEqual(["v1.0"]);
    render(<MilestonesSection projectId="p1" />);
    const box = await screen.findByRole("checkbox", { name: /Approver must differ from the creator/ });
    expect(box).not.toBeChecked();
    await u.click(box);
    expect(put).toEqual({ approverDiffers: true });
    expect(await screen.findByRole("checkbox", { name: /Approver must differ/ })).toBeChecked();
  });

  it("exports the milestones as Word and PDF", async () => {
    const { MilestonesOverview } = await import("../Tabs/MilestonesOverview");
    serve({ "GET /baselines": () => state() });
    render(<MilestonesOverview projectId="p1" onOpen={() => undefined} />);
    expect(await screen.findByRole("link", { name: "Export Word" })).toHaveAttribute("href", "/api/projects/p1/baselines/milestones/export?format=docx");
    expect(screen.getByRole("link", { name: "Export PDF" })).toHaveAttribute("href", "/api/projects/p1/baselines/milestones/export?format=pdf");
  });
});
