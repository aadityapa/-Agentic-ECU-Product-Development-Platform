import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReprogrammingCard } from "../Reprogramming/ReprogrammingCard";
import { FlashPage } from "../Flash/FlashPage";
import { KFLASH_TOKEN, KFlashAgent } from "../../api/kflashAgent";
import { flashDifferences, type ForFlash, type KFlashPayload, type Procedure, type ReprogStep } from "../../api/reprogrammingClient";
import type { Project } from "../../types/project";

const BASE = "http://127.0.0.1:5086";
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

function serve(routes: Record<string, (body: unknown) => Response | unknown>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url).replace(BASE, "").split("?")[0];
    const key = `${init?.method ?? "GET"} ${u}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ key, body });
    const h = routes[key];
    if (!h) return json({ error: `no route ${key}`, detail: `no route ${key}` }, 404);
    const r = h(body);
    return r instanceof Response ? r : json(r);
  }));
  return calls;
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const step = (name: string, cmd: string, exp: string, source: ReprogStep["source"], extra: Partial<ReprogStep> = {}): ReprogStep =>
  ({ name, actionType: "DIAGNOSTIC_REQUEST", actionCommand: cmd, expectedResult: exp, isMandatory: true, enabled: true, forEachSegment: false, source, ...extra });

const params = {
  protocol: "UDS ISO 14229", bus: "CAN", interface: "Bits11Normal", txId: "7E0", rxId: "7E8", functionalId: "7DF", securityLevel: "11",
  p2Ms: 50, p2StarMs: 5000, s3Ms: 5000, checksum: "CRC32", paddingByte: "", eraseRoutine: "FF 00", checkRoutine: "02 02",
  dependencyRoutine: "FF 01", reset: "11 01",
} as Procedure["params"];

const base: Procedure = {
  status: "none", statusLabel: "Not defined", label: "Reprogramming procedure v1", approved: false, required: null, source: "",
  version: 0, bootloader: "", params, steps: [], openPoints: [], scan: null, approval: null, history: [], updatedAt: "", updatedBy: "",
  kflash: null, problems: [],
};
const specSteps = [
  step("Programming Session", "10 02", "50 02", { kind: "spec", doc: "BCM_Spec.docx", where: "BCM_Spec.docx §7.4", text: "enter the programming session (10 02)" }),
  step("Security Access", "27 11", "67 12", { kind: "spec", doc: "BCM_Spec.docx", where: "BCM_Spec.docx §7.4", text: "security access level 0x11" }, { actionType: "SECURITY_ACCESS" }),
  step("Write Fingerprint", "2E F1 5A 00 00 00 00 00 00 00 00 00", "6E F1 5A", { kind: "spec", doc: "BCM_Spec.docx", where: "BCM_Spec.docx §7.5", text: "fingerprint" }),
  step("Check Memory", "31 01 02 02 ${crc32}", "71 01 02 02 00", { kind: "template" }, { forEachSegment: true }),
];

describe("Reprogramming procedure in System Engineering → Analysis", () => {
  it("asks whether the ECU needs reprogramming when the specification has no procedure, and drafts it on yes", async () => {
    const tpl = [step("Default Session", "10 01", "50 01", { kind: "template" }), step("Programming Session", "10 02", "50 02", { kind: "template" })];
    const calls = serve({
      "GET /api/projects/p1/reprogramming": () => base,
      "POST /api/projects/p1/reprogramming/scan": () => ({ ...base, scan: { at: "2026-12-08T03:00:00Z", documents: ["BCM_Spec.docx"], found: false, method: "built-in", relevant: 0, hits: 0, inContext: [] } }),
      "POST /api/projects/p1/reprogramming/required": () => ({ ...base, status: "draft", statusLabel: "Draft", required: true, source: "template", version: 1,
        bootloader: "Karnex standard UDS bootloader", steps: tpl, openPoints: [{ id: "OP-01", text: "Give the diagnostic request and response CAN IDs of the bootloader.", status: "open", answer: "", by: "", at: "" }] }),
    });
    const u = userEvent.setup();
    render(<ReprogrammingCard projectId="p1" />);
    await u.click(await screen.findByRole("button", { name: "Read the specification" }));
    expect(await screen.findByTestId("reprog-question")).toHaveTextContent("Does this ECU need reprogramming");
    expect(screen.getByTestId("reprog-scan")).toHaveTextContent("no bootloader or reprogramming procedure is described");
    await u.click(screen.getByRole("button", { name: "Yes, define the procedure" }));
    expect(await screen.findByTestId("reprog-status")).toHaveTextContent("Draft");
    expect(calls.find((c) => c.key === "POST /api/projects/p1/reprogramming/required")?.body).toEqual({ required: true, note: "" });
    const table = screen.getByRole("table", { name: "Procedure steps" });
    expect(within(table).getAllByText("Standard UDS")).toHaveLength(2);
    expect(screen.getByText(/Drafted from the/)).toHaveTextContent("Karnex standard UDS bootloader");
    expect(screen.getByText(/Give the diagnostic request and response CAN IDs/)).toBeInTheDocument();
  });

  it("links each step to the specification, sends it to the customer and records the approval", async () => {
    const draft: Procedure = { ...base, status: "draft", statusLabel: "Draft", required: true, source: "spec", version: 1, bootloader: "As in the customer specification",
      steps: specSteps, openPoints: [{ id: "OP-01", text: "Write Fingerprint: confirm the fingerprint data.", status: "open", answer: "", by: "", at: "" }],
      scan: { at: "2026-12-08T03:00:00Z", documents: ["BCM_Spec.docx"], found: true, method: "built-in", relevant: 9, hits: 12, inContext: ["BCM_Spec.docx"] } };
    const sent: Procedure = { ...draft, status: "sent", statusLabel: "Awaiting customer",
      approval: { sentAt: "2026-12-08T03:10:00Z", sentBy: "Asha", to: "A. Rao", decision: "", approver: "", reference: "", comment: "", at: "", recordedBy: "" } };
    const approved: Procedure = { ...sent, status: "approved", statusLabel: "Customer approved", approved: true,
      approval: { ...sent.approval!, decision: "approved", approver: "A. Rao (OEM)", reference: "MAIL-2291", at: "2026-12-08T04:00:00Z", recordedBy: "Asha" } };
    const calls = serve({
      "GET /api/projects/p1/reprogramming": () => draft,
      "POST /api/projects/p1/reprogramming/open-points/OP-01": () => ({ ...draft, openPoints: [{ ...draft.openPoints[0], status: "accepted", by: "Asha" }] }),
      "POST /api/projects/p1/reprogramming/send": () => sent,
      "POST /api/projects/p1/reprogramming/approval": () => approved,
    });
    const u = userEvent.setup();
    render(<ReprogrammingCard projectId="p1" />);
    const table = await screen.findByRole("table", { name: "Procedure steps" });
    expect(within(table).getAllByText("BCM_Spec.docx §7.4")).toHaveLength(2);
    expect(screen.getByTestId("reprog-scan")).toHaveTextContent("Found in the specification: BCM_Spec.docx");
    expect(screen.getByRole("link", { name: "Export Word" })).toHaveAttribute("href", "/api/projects/p1/reprogramming/export?format=docx");

    await u.click(screen.getByRole("button", { name: "Accept assumption" }));
    await waitFor(() => expect(screen.getByText(/all closed/)).toBeInTheDocument());
    expect(calls.find((c) => c.key.endsWith("/open-points/OP-01"))?.body).toEqual({ status: "accepted" });

    await u.click(screen.getByRole("button", { name: "Send for customer approval" }));
    await waitFor(() => expect(screen.getByTestId("reprog-status")).toHaveTextContent("Awaiting customer"));
    const record = screen.getByRole("button", { name: "Record approval" });
    expect(record).toBeDisabled();
    await u.type(screen.getByLabelText("Customer approver"), "A. Rao (OEM)");
    await u.type(screen.getByLabelText("Approval reference"), "MAIL-2291");
    await u.click(record);
    expect(await screen.findByTestId("reprog-approved")).toHaveTextContent("A. Rao (OEM)");
    expect(calls.find((c) => c.key.endsWith("/approval"))?.body).toEqual({ decision: "approved", approver: "A. Rao (OEM)", reference: "MAIL-2291", comment: "" });
  });
});

const payload = (steps: ReprogStep[], name = "SYS-BL v1.1 · Reprogramming procedure v1"): KFlashPayload => ({
  sequence: { name, steps: steps.map(({ source: _s, concept: _c, ...k }) => k) },
  diagnostic: { interface: "Bits11Normal", txId: "7E0", rxId: "7E8", functionalId: "7DF", p2Ms: 50, p2StarMs: 5000, s3ClientMs: 5000 },
  bus: "CAN", securityLevel: "11", checksum: "CRC32",
});

describe("K-Flash sequence from the baseline", () => {
  it("lists what differs between the procedure and the K-Flash project", () => {
    const want = payload(specSteps);
    const have = { name: "UDS", steps: [step("Programming Session", "10 02", "50 02", undefined), step("Security Access", "27 01", "67 02", undefined, { actionType: "SECURITY_ACCESS" })] };
    expect(flashDifferences(want, have, { txId: "7E0", rxId: "7E8", functionalId: "7DF", interface: "Bits11Normal", p2Ms: 50, p2StarMs: 2000 })).toEqual([
      "step 2 Security Access: request 27 01 → 27 11, expected 67 02 → 67 12",
      "+ step 3 Write Fingerprint (2E F1 5A 00 00 00 00 00 00 00 00 00)",
      "+ step 4 Check Memory (31 01 02 02 ${crc32})",
      "P2* 2000 → 5000",
    ]);
    expect(flashDifferences(want, want.sequence, want.diagnostic)).toEqual([]);
  });

  it("takes the sequence from the stage's baseline and writes it into the K-Flash project", async () => {
    window.localStorage.setItem(KFLASH_TOKEN, "tok");
    let kp = {
      id: "Body_ECU", name: "Body ECU", connected: false, network: { hardwareOem: "Virtual", hardwareChannelId: 1, mode: "CAN", baud: 500000 },
      diagnostic: { interface: "Bits11Normal", txId: "7E0", rxId: "7E8", functionalId: "7DF", p2Ms: 50, p2StarMs: 2000 },
      security: { dll: null, variant: "" }, files: [], image: { segments: [] },
      sequence: { name: "UDS", steps: [{ stepIndex: 1, name: "Programming Session", actionType: "DIAGNOSTIC_REQUEST", actionCommand: "10 02", expectedResult: "50 02" }] },
    };
    const want = payload(specSteps);
    const ff: ForFlash = { stage: "swdesign", stageBaselineId: "BL-002", default: "BL-002", options: [
      { ref: "BL-002", label: "SYS-BL v1.1", baselineStatus: "approved", stageBaseline: true, procedureStatus: "approved", procedureLabel: "Customer approved",
        approved: true, version: 1, approval: { sentAt: "", sentBy: "", to: "", decision: "approved", approver: "A. Rao", reference: "MAIL-2291", comment: "", at: "", recordedBy: "" },
        traced: true, usable: true, kflash: want },
      { ref: "BL-001", label: "SYS-BL v1.0", baselineStatus: "approved", stageBaseline: false, procedureStatus: "none", procedureLabel: "Not defined",
        approved: false, version: 0, approval: null, traced: true, usable: false, kflash: null },
    ] };
    const calls = serve({
      "GET /api/auth/status": () => ({ enabled: false, setupNeeded: false, user: null }),
      "GET /api/projects/p1/reprogramming/for-flash": () => ff,
      "GET /api/hello": () => ({ product: "K-Flash", version: "2.0.0", api: 1, paired: true, licensed: true }),
      "GET /api/projects": () => [{ id: "Body_ECU", name: "Body ECU" }],
      "GET /api/hardware/channels": () => [],
      "GET /api/projects/Body_ECU": () => kp,
      "PUT /api/projects/Body_ECU/sequence": (b) => { kp = { ...kp, sequence: b as typeof kp.sequence }; return b; },
      "PUT /api/projects/Body_ECU/diagnostic": (b) => { kp = { ...kp, diagnostic: { ...kp.diagnostic, ...(b as object) } }; return kp.diagnostic; },
    });
    const u = userEvent.setup();
    render(<FlashPage project={{ id: "p1", name: "Body ECU" } as unknown as Project} agent={new KFlashAgent()} stage="swdesign" />);
    await u.click(screen.getByRole("button", { name: "Find K-Flash" }));
    await waitFor(() => expect(screen.getByLabelText("K-Flash project")).toBeInTheDocument());
    await u.selectOptions(screen.getByLabelText("K-Flash project"), "Body_ECU");

    await waitFor(() => expect(screen.getByLabelText("Sequence from")).toHaveValue("BL-002"));
    expect(screen.getByTestId("kfl-seq-pill")).toHaveTextContent("Differs from SYS-BL v1.1");
    expect(screen.getByTestId("kfl-seq-diffs")).toHaveTextContent("P2* 2000 → 5000");
    await u.click(screen.getByRole("button", { name: "Write sequence into K-Flash project" }));
    await waitFor(() => expect(screen.getByTestId("kfl-seq-pill")).toHaveTextContent("Matches SYS-BL v1.1"));
    const put = calls.find((c) => c.key === "PUT /api/projects/Body_ECU/sequence")?.body as { name: string; steps: unknown[] };
    expect(put.name).toBe("SYS-BL v1.1 · Reprogramming procedure v1");
    expect(put.steps).toHaveLength(4);
    expect(calls.find((c) => c.key === "PUT /api/projects/Body_ECU/diagnostic")?.body).toMatchObject({ txId: "7E0", p2StarMs: 5000 });

    await u.selectOptions(screen.getByLabelText("Sequence from"), "BL-001");
    expect(screen.getByTestId("kfl-seq-pill")).toHaveTextContent("No procedure in SYS-BL v1.0");
    await u.selectOptions(screen.getByLabelText("Sequence from"), "manual");
    expect(screen.getByTestId("kfl-seq-pill")).toHaveTextContent("Manual · not traced to the specification");
  });
});
