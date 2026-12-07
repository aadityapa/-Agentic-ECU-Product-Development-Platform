import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentPanel } from "../Agent/AgentPanel";
import { AgentAdmin } from "../Agent/AgentAdmin";
import { AgentModelField } from "../Agent/AgentModelField";
import type { Project } from "../../types/project";

afterEach(() => vi.unstubAllGlobals());

const sonnet = { provider: "anthropic", id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", use: "Everyday tasks, balanced cost", inPerM: 2, outPerM: 10 };
const haiku = { provider: "anthropic", id: "claude-haiku-5-5", label: "Claude Haiku 5.5", use: "Quick lookups, lowest cost", inPerM: 0.1, outPerM: 0.5 };
const opus = { provider: "anthropic", id: "claude-opus-5-5", label: "Claude Opus 5.5", use: "Hardest changes, higher cost", inPerM: 4, outPerM: 20 };
const sol = { provider: "openai", id: "gpt-6.2-sol", label: "GPT-6.2 Sol", use: "Everyday tasks, balanced cost", inPerM: 2, outPerM: 10, ready: false };
const astra = { provider: "openai", id: "gpt-6.2-astra", label: "GPT-6.2 Astra", use: "OpenAI's most capable, highest cost", inPerM: 8, outPerM: 40 };
const access = {
  username: "asha", role: "engineer", agent: true, models: [sonnet, haiku], notAllowed: [opus], defaultModel: "claude-sonnet-5-5",
  monthlyLimitUsd: 20, usedUsd: 0.8, keyMode: "direct", keyConfigured: true, globalInstructions: "", memoryMode: "suggest", maxSteps: 25, tools: {},
};
const proposal = {
  id: "aaaaaaaaaaaa", task: "Remap PWM_OUT_M1 to eGTM", status: "awaiting_approval", model: "claude-sonnet-5-5", user: "asha",
  createdAt: "2026-12-07T01:31:00Z", finishedAt: "2026-12-07T01:32:00Z",
  transcript: [{ role: "user", text: "Remap PWM_OUT_M1 to eGTM" }, { role: "agent", text: "PWM_OUT_M1 moves to GTM_TOM0_3." }],
  steps: [{ tool: "read_file", args: { path: "Config/Port.xml" }, ok: true, summary: "" },
    { tool: "propose_edit", args: { path: "Config/Port.xml" }, ok: true, summary: "Proposed." }],
  proposal: { edits: [{ id: 1, kind: "edit", root: "project_folder", path: "Config/Port.xml", old: "TAUD0_TO2", new: "GTM_TOM0_3", reason: "Use eGTM" }],
    memory: [{ kind: "decision", text: "PWM outputs use eGTM TOM0." }] },
  usage: { input: 18000, output: 1200, usd: 0.07 }, answer: "PWM_OUT_M1 moves to GTM_TOM0_3.", error: "", check: "", applied: null,
};
const state = (runs: unknown[] = [{ ...proposal, edits: 1 }]) => ({
  settings: { model: "", instructions: "Prefer eGTM over TAUD.", memoryEnabled: true, maxSteps: null },
  model: "claude-sonnet-5-5",
  memory: [{ id: "m1", kind: "naming", text: "DIO_<SIGNAL>_<DIR>", at: "", source: "manual" }],
  runs, access,
});
const project = { id: "p1", name: "Mirror ECU" } as unknown as Project;

function serve(routes: Record<string, (init?: RequestInit) => unknown>) {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 404 });
    const out = h(init);
    return out === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(out), { status: 200 });
  });
  vi.stubGlobal("fetch", f);
  return f;
}

describe("the Agent tab", () => {
  it("shows the last run's proposal and applies it only on approval", async () => {
    const f = serve({
      "GET /api/projects/p1/agent": () => state(),
      "GET /api/projects/p1/agent/runs/aaaaaaaaaaaa": () => proposal,
      "POST /api/projects/p1/agent/runs/aaaaaaaaaaaa/approve": () => ({ ...proposal, status: "applied", check: "Parameter check: no findings.",
        applied: { at: "", by: "asha", files: [{ root: "project_folder", path: "Config/Port.xml", new: false }], undoable: true } }),
    });
    render(<AgentPanel project={project} />);
    const prop = await screen.findByRole("region", { name: "Proposed changes" });
    expect(prop).toHaveTextContent("Config/Port.xml");
    expect(prop).toHaveTextContent("TAUD0_TO2");
    expect(prop).toHaveTextContent("GTM_TOM0_3");
    expect(prop).toHaveTextContent("PWM outputs use eGTM TOM0.");
    expect(within(prop).getByText("Not applied")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Steps" })).toHaveTextContent("waiting for your approval before writing");
    expect(screen.getByText("Prefer eGTM over TAUD.")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Project memory" })).toHaveTextContent("DIO_<SIGNAL>_<DIR>");
    expect(f).not.toHaveBeenCalledWith(expect.stringContaining("/approve"), expect.anything());

    await userEvent.click(screen.getByRole("button", { name: "Approve and apply" }));
    expect(await screen.findByLabelText("Check after apply")).toHaveTextContent("no findings");
    expect(screen.getByRole("button", { name: "Undo this run" })).toBeInTheDocument();
    expect(f).toHaveBeenCalledWith("/api/projects/p1/agent/runs/aaaaaaaaaaaa/approve", expect.objectContaining({ method: "POST" }));
  });

  it("sends a task, follows the run, and asks for changes as a follow-up", async () => {
    let polls = 0;
    const f = serve({
      "GET /api/projects/p1/agent": () => state([]),
      "POST /api/projects/p1/agent/runs": (init) => {
        const body = JSON.parse(String(init?.body));
        return body.followUpOf ? { ...proposal, id: "bbbbbbbbbbbb", status: "answered", proposal: { edits: [], memory: [] },
          transcript: [{ role: "user", text: body.task }, { role: "agent", text: "Using TOM1." }] }
          : { ...proposal, status: "running", steps: [], transcript: [{ role: "user", text: body.task }] };
      },
      "GET /api/projects/p1/agent/runs/aaaaaaaaaaaa": () => (++polls > 1 ? proposal : { ...proposal, status: "running" }),
    });
    render(<AgentPanel project={project} />);
    expect(await screen.findByText(/No task yet/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Task for the agent"), "Remap PWM_OUT_M1 to eGTM");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("button", { name: "Approve and apply" }, { timeout: 3000 })).toBeInTheDocument();
    expect(f).toHaveBeenCalledWith("/api/projects/p1/agent/runs", expect.objectContaining({ body: JSON.stringify({ task: "Remap PWM_OUT_M1 to eGTM" }) }));

    await userEvent.click(screen.getByRole("button", { name: "Ask for changes" }));
    await userEvent.type(screen.getByLabelText("What should change in the proposal?"), "Use TOM1");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Using TOM1.")).toBeInTheDocument();
    expect(f).toHaveBeenCalledWith("/api/projects/p1/agent/runs",
      expect.objectContaining({ body: JSON.stringify({ task: "Use TOM1", followUpOf: "aaaaaaaaaaaa" }) }));
  });

  it("lists only the allowed models and says when the agent is off for the engineer", async () => {
    serve({ "GET /api/projects/p1/agent": () => ({ ...state([]), access: { ...access, agent: false } }) });
    render(<AgentPanel project={project} />);
    expect(await screen.findByText(/The agent is turned off for your account/)).toBeInTheDocument();
    const sel = screen.getByRole("combobox", { name: "Model" });
    expect(within(sel).getAllByRole("option").map((o) => o.textContent)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("adds and clears project memory", async () => {
    let mem = [{ id: "m1", kind: "naming", text: "DIO_<SIGNAL>_<DIR>", at: "", source: "manual" }];
    const f = serve({
      "GET /api/projects/p1/agent": () => ({ ...state([]), memory: mem }),
      "POST /api/projects/p1/agent/memory": (init) => { const b = JSON.parse(String(init?.body)); mem = [...mem, { id: "m2", ...b, at: "", source: "manual" }]; return mem[1]; },
      "DELETE /api/projects/p1/agent/memory": () => { mem = []; return undefined; },
    });
    render(<AgentPanel project={project} />);
    await screen.findByRole("list", { name: "Project memory" });
    await userEvent.click(screen.getByRole("button", { name: "+ Add" }));
    await userEvent.type(screen.getByLabelText("Memory text"), "P08_4 is the debug UART");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("P08_4 is the debug UART")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear memory" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, clear" }));
    await waitFor(() => expect(screen.queryByText("P08_4 is the debug UART")).toBeNull());
    expect(f).toHaveBeenCalledWith("/api/projects/p1/agent/memory", expect.objectContaining({ method: "DELETE" }));
  });
});

describe("the model dropdown when creating a project", () => {
  it("offers the allowed models, picks the default and shows the others as not allowed", async () => {
    serve({ "GET /api/ai/access": () => ({ ...access, models: [sonnet, haiku, sol], notAllowed: [opus, astra] }) });
    const onChange = vi.fn();
    render(<AgentModelField value="" onChange={onChange} />);
    const sel = await screen.findByRole("combobox", { name: "AI model for this project" });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("claude-sonnet-5-5"));
    const opts = within(sel).getAllByRole("option");
    expect(opts.map((o) => o.textContent)).toEqual([
      "claude-sonnet-5-5 · everyday tasks, balanced cost (default)",
      "claude-haiku-5-5 · quick lookups, lowest cost",
      "claude-opus-5-5 · not allowed for you, ask your admin",
      "gpt-6.2-sol · everyday tasks, balanced cost · key not set",
      "gpt-6.2-astra · not allowed for you, ask your admin",
    ]);
    expect(opts[2]).toBeDisabled();
    expect(opts[4]).toBeDisabled();
    expect(sel.querySelectorAll("optgroup")[1].getAttribute("label")).toBe("OpenAI (GPT)");
    expect(screen.getByText("Your limit this month: $0.80 of $20.00 used.")).toBeInTheDocument();
  });
});

describe("AI models and access (administrator)", () => {
  const keys = {
    anthropic: { provider: "anthropic", label: "Anthropic (Claude)", configured: true, source: "stored", sourceText: "Entered here, kept on the server", last4: "9f2a", secretId: "" },
    openai: { provider: "openai", label: "OpenAI (GPT)", configured: true, source: "env", sourceText: "From the server's environment", last4: "77c1", secretId: "" },
    openrouter: { provider: "openrouter", label: "OpenRouter (all models, one key)", configured: false, source: "", sourceText: "Not set", last4: "", secretId: "" },
  };
  const adminState = () => ({
      config: { keyMode: "direct", models: { "claude-sonnet-5-5": true, "claude-opus-5-5": true, "claude-haiku-5-5": true }, defaultModel: "claude-sonnet-5-5",
        maxOutputTokens: 8000, maxSteps: 25, spendCapPerRunUsd: 1, tools: { read_project: true, edit_files: true }, snapshot: true,
        checkAfterApply: true, memoryMode: "suggest", globalInstructions: "", newUser: { agent: true, models: ["claude-sonnet-5-5"], monthlyLimitUsd: 20 }, users: {} },
      keys, providers: { anthropic: "Anthropic (Claude)", openai: "OpenAI (GPT)", openrouter: "OpenRouter (all models, one key)" },
      models: [sonnet, opus, haiku, { ...astra, ready: true }], tools: { read_project: "Read the project", edit_files: "Edit project files" }, lockedTools: ["read_project"],
      users: [{ username: "boss", name: "Boss", role: "admin", agent: true, models: [], monthlyLimitUsd: null, usedUsd: 2.1, custom: false },
        { username: "asha", name: "Asha", role: "engineer", agent: true, models: ["claude-sonnet-5-5"], monthlyLimitUsd: 20, usedUsd: 0.8, custom: false }],
  });

  it("shows the key's source and last characters only, and saves model access per user", async () => {
    const admin = adminState();
    const f = serve({ "GET /api/admin/ai": () => admin, "PUT /api/admin/ai": () => admin });
    render(<AgentAdmin onClose={() => {}} />);
    expect(await screen.findByText("sk-ant-••••••••9f2a")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "asha Claude Opus 5.5" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    const put = f.mock.calls.find(([u, i]) => u === "/api/admin/ai" && i?.method === "PUT")!;
    const body = JSON.parse(String(put[1]!.body));
    expect(body.users.asha.models).toEqual(["claude-sonnet-5-5", "claude-opus-5-5"]);
    expect(body.users.boss).toBeUndefined();
  });

  it("shows one key per provider, and one OpenRouter key when the admin picks that mode", async () => {
    const admin = adminState();
    const f = serve({
      "GET /api/admin/ai": () => admin,
      "PUT /api/admin/ai": (i) => ({ ...admin, config: JSON.parse(String(i!.body)) }),
      "PUT /api/admin/ai/key": () => ({ ...keys.openrouter, configured: true, source: "stored", last4: "beef" }),
    });
    render(<AgentAdmin onClose={() => {}} />);
    expect(await screen.findByText("sk-••••••••77c1")).toBeInTheDocument();
    expect(screen.getByText("sk-ant-••••••••9f2a")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "OpenAI (GPT) API key" })).toBeNull();
    expect(screen.getByText(/environment provides this key/)).toBeInTheDocument();
    expect(screen.getAllByText("OpenAI (GPT)").length).toBeGreaterThan(0);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Key mode" }), "openrouter");
    expect(screen.queryByText("sk-ant-••••••••9f2a")).toBeNull();
    await userEvent.type(screen.getByLabelText("OpenRouter (all models, one key) API key"), "sk-or-test-beef");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText("sk-or-••••••••beef")).toBeInTheDocument();
    const keyPut = f.mock.calls.find(([u]) => u === "/api/admin/ai/key")!;
    expect(JSON.parse(String(keyPut[1]!.body))).toEqual({ provider: "openrouter", key: "sk-or-test-beef" });
    expect(screen.getByLabelText("OpenRouter (all models, one key) API key")).toHaveValue("");

    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    const put = f.mock.calls.find(([u, i]) => u === "/api/admin/ai" && i?.method === "PUT")!;
    expect(JSON.parse(String(put[1]!.body)).keyMode).toBe("openrouter");
  });
});
