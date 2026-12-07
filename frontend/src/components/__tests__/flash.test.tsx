import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlashPage } from "../Flash/FlashPage";
import { KFLASH_TOKEN, KFlashAgent, KFlashError, negativeResponse, parseSse } from "../../api/kflashAgent";
import type { Project } from "../../types/project";

const project = { id: "p1", name: "Body ECU" } as unknown as Project;
const BASE = "http://127.0.0.1:5086";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

function serve(routes: Record<string, (body: unknown, init?: RequestInit) => Response | unknown>) {
  const calls: { key: string; body: unknown; headers: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url).replace(BASE, "").split("?")[0];
    const key = `${init?.method ?? "GET"} ${u}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ key, body, headers: (init?.headers ?? {}) as Record<string, string> });
    const h = routes[key];
    if (!h) return json({ error: `no route ${key}`, code: "no_endpoint" }, 404);
    const r = h(body, init);
    return r instanceof Response ? r : json(r);
  }));
  return calls;
}

const kp = {
  id: "Body_ECU", name: "Body ECU", connected: false,
  network: { hardwareOem: "Virtual", hardwareChannelId: 1, mode: "CAN", baud: 500000, channel: "Virtual Virtual CAN Bus Ch0" },
  diagnostic: { interface: "Bits11Normal", txId: "7E0", rxId: "7E8", functionalId: "7DF" },
  security: { dll: null, variant: "" },
  files: [{ index: 1, fileName: "App.hex", format: "IntelHex", bytes: 2048 }],
  image: { segments: [{ index: 1, address: "0x00008000", size: 2048, crc32: "9F5EDD58", source: "App.hex" }] },
  sequence: { name: "UDS", steps: [{ stepIndex: 1, name: "Default Session", actionType: "DIAGNOSTIC_REQUEST", actionCommand: "10 01", expectedResult: "50 01" }] },
};
const plan = {
  planHash: "3c59d9f4", canStart: true, problems: [], warnings: ["Virtual bus: the flash goes to the built-in simulated ECU, not to real hardware."],
  channel: "Virtual Virtual CAN Bus Ch0", transport: "CAN ISO-TP Normal", txId: "7E0", rxId: "7E8", stepsEnabled: 13, transferBytes: 2048,
  image: { segments: kp.image.segments },
  requests: [{ stepIndex: 7, name: "Erase Memory", actionType: "ERASE_MEMORY", segment: 1, request: "31 01 FF 00 44 00 00 80 00 00 00 08 00", expectedResult: "71 01 FF 00", mandatory: true }],
};
const paired = { product: "K-Flash", version: "2.0.0", api: 1, paired: true, licensed: true };

function routesFor(extra: Record<string, (body: unknown) => Response | unknown> = {}) {
  return {
    "GET /api/auth/status": () => ({ enabled: true, setupNeeded: false, user: { username: "at", name: "A. Tester", role: "engineer" } }),
    "GET /api/hello": () => paired,
    "GET /api/projects": () => [{ id: "Body_ECU", name: "Body ECU", hardware: "Virtual", mode: "CAN" }],
    "GET /api/hardware/channels": () => [{ vendor: "Virtual", available: true, channels: [{ displayName: "Virtual CAN Bus Ch1", hardwareOem: "Virtual", hardwareChannelId: 1 }] }],
    "GET /api/projects/Body_ECU": () => kp,
    "POST /api/projects/Body_ECU/flash/preflight": () => plan,
    ...extra,
  };
}

async function openProject() {
  const u = userEvent.setup();
  render(<FlashPage project={project} agent={new KFlashAgent()} />);
  await u.click(screen.getByRole("button", { name: "Find K-Flash" }));
  await waitFor(() => expect(screen.getByLabelText("K-Flash project")).toBeInTheDocument());
  await u.selectOptions(screen.getByLabelText("K-Flash project"), "Body_ECU");
  await waitFor(() => expect(screen.getByLabelText("Request ID")).toHaveValue("7E0"));
  return u;
}

describe("K-Flash client", () => {
  it("parses Server-Sent Events and skips keep-alive comments", () => {
    expect(parseSse(": keep-alive")).toBeNull();
    const ev = parseSse('id: 115\nevent: step.started\ndata: {"id":115,"type":"step.started","data":{"stepIndex":1,"name":"Default Session"}}');
    expect(ev).toEqual({ id: 115, type: "step.started", data: { stepIndex: 1, name: "Default Session" } });
  });

  it("names UDS negative responses", () => {
    expect(negativeResponse("7F 27 35")).toBe("NRC 35 invalidKey (service 27)");
    expect(negativeResponse("50 01")).toBeNull();
  });

  it("pairs, keeps the token in localStorage only, and sends it as Bearer", async () => {
    let polls = 0;
    const calls = serve({
      "POST /api/pair": () => ({ pairingId: "pp1", code: "123456", expiresInSeconds: 300 }),
      "GET /api/pair/pp1": () => (++polls < 2 ? { status: "pending" } : { status: "approved", token: "tok-1" }),
      "GET /api/projects": () => [],
    });
    const k = new KFlashAgent();
    const codes: string[] = [];
    await k.pair((c) => codes.push(c), { pollMs: 1 });
    expect(codes).toEqual(["123456"]);
    expect(window.localStorage.getItem(KFLASH_TOKEN)).toBe("tok-1");
    expect(calls[0].body).toEqual({ client: "Karnex AI Studio" });
    await k.projects();
    expect(calls[calls.length - 1].headers.Authorization).toBe("Bearer tok-1");
  });

  it("forgets the token on 401 and carries code and field of errors", async () => {
    window.localStorage.setItem(KFLASH_TOKEN, "old");
    serve({
      "GET /api/projects": () => json({ error: "Not paired", code: "not_paired" }, 401),
      "PUT /api/projects/x/diagnostic": () => json({ error: "txId must be a hex CAN ID (0-7FF for 11-bit)", code: "invalid", field: "txId" }, 400),
    });
    const k = new KFlashAgent();
    await expect(k.projects()).rejects.toMatchObject({ status: 401, code: "not_paired" });
    expect(window.localStorage.getItem(KFLASH_TOKEN)).toBeNull();
    await expect(k.setDiagnostic("x", { txId: "ZZZ" })).rejects.toMatchObject({ status: 400, field: "txId" });
  });

  it("refuses to start a flash without a plan hash and a name", () => {
    const k = new KFlashAgent();
    expect(() => k.startFlash("x", "", "A. Tester")).toThrow(KFlashError);
    expect(() => k.startFlash("x", "abc", "  ")).toThrow(KFlashError);
  });

  it("watches a job's event stream to the end", async () => {
    window.localStorage.setItem(KFLASH_TOKEN, "tok");
    const sse = [
      'id: 1\nevent: step.started\ndata: {"data":{"stepIndex":1,"name":"Default Session"}}\n\n',
      ": keep-alive\n\n",
      'id: 2\nevent: progress\ndata: {"data":{"percent":50}}\n\n',
      'id: 3\nevent: job.finished\ndata: {"data":{"state":"Passed"}}\n\n',
    ].join("");
    serve({
      "GET /api/flash-jobs/j1/events": () => new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      "GET /api/flash-jobs/j1": () => ({ id: "j1", projectId: "x", state: "Passed" }),
    });
    const seen: string[] = [];
    const final = await new KFlashAgent().watchJob("j1", (e) => seen.push(e.type));
    expect(seen).toEqual(["step.started", "progress", "job.finished"]);
    expect(final.state).toBe("Passed");
  });
});

describe("Flashing tab", () => {
  it("offers Start K-Flash when the agent does not answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).startsWith(BASE)) throw new TypeError("Failed to fetch");
      return json({ enabled: false, setupNeeded: false, user: null });
    }));
    const u = userEvent.setup();
    render(<FlashPage project={project} agent={new KFlashAgent()} />);
    await u.click(screen.getByRole("button", { name: "Find K-Flash" }));
    expect(await screen.findByRole("button", { name: "Start K-Flash" })).toBeInTheDocument();
  });

  it("shows the plan word for word and flashes only after the engineer confirms", async () => {
    window.localStorage.setItem(KFLASH_TOKEN, "tok");
    const calls = serve(routesFor({
      "POST /api/projects/Body_ECU/flash-jobs": () => json({ jobId: "j1", state: "Running" }, 202),
      "GET /api/flash-jobs/j1/events": () => new Response('id: 9\nevent: job.finished\ndata: {"data":{"state":"Passed"}}\n\n', { status: 200 }),
      "GET /api/flash-jobs/j1": () => ({ id: "j1", projectId: "Body_ECU", state: "Passed", elapsedSeconds: 1.1, progress: { percent: 100 },
        steps: [{ stepIndex: 1, name: "Default Session", verdict: "Passed", request: "10 01", response: "50 01 00 32 01 F4" }] }),
    }));
    const u = await openProject();
    await u.click(screen.getByRole("button", { name: "Check the plan" }));
    expect(await screen.findByText(plan.warnings[0])).toBeInTheDocument();
    expect(screen.getByText("31 01 FF 00 44 00 00 80 00 00 00 08 00")).toBeInTheDocument();

    const go = screen.getByRole("button", { name: "Flash" });
    expect(go).toBeDisabled();
    await waitFor(() => expect(screen.getByLabelText("Confirmed by")).toHaveValue("A. Tester"));
    expect(calls.some((c) => c.key.endsWith("/flash-jobs"))).toBe(false);
    await u.click(screen.getByLabelText("I checked the plan"));
    expect(go).toBeEnabled();
    await u.click(go);

    await waitFor(() => expect(screen.getByTestId("flash-job")).toHaveTextContent("Job j1 · Passed"));
    expect(screen.getByText("50 01 00 32 01 F4")).toBeInTheDocument();
    const start = calls.find((c) => c.key === "POST /api/projects/Body_ECU/flash-jobs");
    expect(start?.body).toEqual({ planHash: "3c59d9f4", confirmedBy: "A. Tester" });
  });

  it("does not offer the flash when the plan has problems", async () => {
    window.localStorage.setItem(KFLASH_TOKEN, "tok");
    serve(routesFor({
      "POST /api/projects/Body_ECU/flash/preflight": () => ({ ...plan, canStart: false, problems: ["No flash file is loaded."] }),
    }));
    const u = await openProject();
    await u.click(screen.getByRole("button", { name: "Check the plan" }));
    expect(await screen.findByText("No flash file is loaded.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Flash" })).toBeNull();
  });

  it("drops the plan when K-Flash answers plan_changed, so the engineer must look again", async () => {
    window.localStorage.setItem(KFLASH_TOKEN, "tok");
    const calls = serve(routesFor({
      "POST /api/projects/Body_ECU/flash-jobs": () => json({ error: "The project changed after the plan was made.", code: "plan_changed" }, 409),
    }));
    const u = await openProject();
    await u.click(screen.getByRole("button", { name: "Check the plan" }));
    await screen.findByTestId("plan");
    await u.click(screen.getByLabelText("I checked the plan"));
    await u.click(screen.getByRole("button", { name: "Flash" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the new plan and confirm again");
    expect(screen.queryByTestId("plan")).toBeNull();
    expect(calls.filter((c) => c.key.endsWith("/flash-jobs"))).toHaveLength(1);
  });

  it("changing a setting needs a new plan", async () => {
    window.localStorage.setItem(KFLASH_TOKEN, "tok");
    serve(routesFor());
    const u = await openProject();
    await u.click(screen.getByRole("button", { name: "Check the plan" }));
    await screen.findByTestId("plan");
    await u.clear(screen.getByLabelText("Request ID"));
    await u.type(screen.getByLabelText("Request ID"), "7e1");
    expect(screen.getByText("Save the settings first.")).toBeInTheDocument();
    expect(screen.queryByTestId("plan")).toBeNull();
    expect(screen.getByRole("button", { name: "Check the plan" })).toBeDisabled();
  });
});
