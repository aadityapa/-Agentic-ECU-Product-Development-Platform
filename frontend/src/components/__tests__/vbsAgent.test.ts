import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VBSAGENT_TOKEN, VbsAgent, VbsAgentError, vbsAgentText } from "../../api/vbsAgent";
import { BenchBridge, chooseRoute } from "../../api/vbsTransport";

const AGENT = "http://127.0.0.1:5087";
const BRIDGE = "http://127.0.0.1:5088";

const HELLO = {
  product: "Karnex VBS", agent: "VbsAgent", version: "1.0.51", automationVersion: "1.0.0", api: 1, paired: false, licensed: true,
  license: { valid: true, status: "Active", edition: "Pro", expiry: "2027-01-07", daysRemaining: 30, headline: "Pro (30 days left)" },
  gui: { running: false },
};

type Reply = unknown | { __status: number; body: unknown } | (() => never);
interface Call { key: string; body: unknown; headers: Record<string, string>; init?: RequestInit }

function serve(routes: Record<string, (body: unknown) => Reply>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ key, body, headers: (init?.headers ?? {}) as Record<string, string>, init });
    const h = routes[key];
    if (!h) throw new TypeError("Failed to fetch");              // nothing listening, or blocked by CORS
    const out = h(body) as { __status?: number; body?: unknown };
    const status = out && typeof out === "object" && "__status" in out ? out.__status! : 200;
    const data = out && typeof out === "object" && "__status" in out ? out.body : out;
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}

beforeEach(() => { try { window.localStorage.clear(); } catch { /* no storage */ } });
afterEach(() => vi.unstubAllGlobals());

describe("VbsAgent", () => {
  it("hello: not running, too old (403 forbidden), site not allowed, not paired, paired", async () => {
    serve({});
    expect((await new VbsAgent().status()).status).toBe("not-running");

    serve({ [`GET ${AGENT}/api/hello`]: () => ({ __status: 403, body: { error: { code: "forbidden", message: "Browser requests are not accepted." } } }) });
    const old = await new VbsAgent().status();
    expect(old.status).toBe("too-old");
    expect(old.error?.message).toMatch(/too old for browser access.*Bench Bridge/);

    serve({ [`GET ${AGENT}/api/hello`]: () => ({ __status: 403, body: { ok: false, error: { code: "origin_not_allowed", message: "Origin not allowed" } } }) });
    const site = await new VbsAgent().status();
    expect(site.status).toBe("origin-not-allowed");
    expect(site.error?.message).toMatch(/allowedOrigins in %LOCALAPPDATA%\\KarnexVbs\\agent\.json/);

    const calls = serve({ [`GET ${AGENT}/api/hello`]: () => HELLO });
    const np = await new VbsAgent().status();
    expect(np.status).toBe("not-paired");
    expect(np.hello?.version).toBe("1.0.51");
    expect((calls[0].init as { targetAddressSpace?: string }).targetAddressSpace).toBe("loopback");

    window.localStorage.setItem(VBSAGENT_TOKEN, "tok");
    serve({ [`GET ${AGENT}/api/hello`]: () => ({ ...HELLO, paired: true }) });
    expect((await new VbsAgent().status()).status).toBe("paired");
    // an agent that answers but speaks no API version is an old one
    serve({ [`GET ${AGENT}/api/hello`]: () => ({ product: "Karnex VBS", version: "1.0.50" }) });
    expect((await new VbsAgent().status()).status).toBe("too-old");
  });

  it("pairs: shows the code, polls, keeps the token when approved", async () => {
    let polls = 0;
    const calls = serve({
      [`POST ${AGENT}/api/pair`]: () => ({ pairingId: "p-1", code: "123456" }),
      [`GET ${AGENT}/api/pair/p-1`]: () => (++polls < 2 ? { status: "pending" } : { status: "approved", token: "secret-token" }),
    });
    const a = new VbsAgent();
    const shown: string[] = [];
    await a.pair((c) => shown.push(c), 0);
    expect(shown).toEqual(["123456"]);
    expect(calls[0].body).toEqual({ client: "Karnex AI Studio" });
    expect(a.token).toBe("secret-token");
    expect(window.localStorage.getItem(VBSAGENT_TOKEN)).toBe("secret-token");
  });

  it("pairing denied, expired, pending elsewhere and rate limited", async () => {
    serve({ [`POST ${AGENT}/api/pair`]: () => ({ pairingId: "p", code: "1" }), [`GET ${AGENT}/api/pair/p`]: () => ({ status: "denied" }) });
    await expect(new VbsAgent().pair(() => undefined, 0)).rejects.toThrow(/refused on the PC/);
    serve({ [`POST ${AGENT}/api/pair`]: () => ({ pairingId: "p", code: "1" }), [`GET ${AGENT}/api/pair/p`]: () => ({ status: "expired" }) });
    await expect(new VbsAgent().pair(() => undefined, 0)).rejects.toThrow(/not confirmed in time/);
    serve({ [`POST ${AGENT}/api/pair`]: () => ({ __status: 409, body: { ok: false, error: { code: "pairing_pending", message: "x" } } }) });
    await expect(new VbsAgent().pair(() => undefined, 0)).rejects.toThrow(/Another pairing window/);
    serve({ [`POST ${AGENT}/api/pair`]: () => ({ __status: 429, body: { ok: false, error: { code: "rate_limited", message: "x" } } }) });
    await expect(new VbsAgent().pair(() => undefined, 0)).rejects.toThrow(/Too many pairing attempts/);
    expect(window.localStorage.getItem(VBSAGENT_TOKEN)).toBeNull();
  });

  it("calls a tool with the Bearer token; 401 forgets the token", async () => {
    window.localStorage.setItem(VBSAGENT_TOKEN, "tok");
    const calls = serve({
      [`POST ${AGENT}/tools/vbs_info`]: () => ({ ok: true, tool: "vbs_info", result: { version: "1.0.51" } }),
      [`POST ${AGENT}/tools/project_get`]: () => ({ __status: 404, body: { ok: false, tool: "project_get", error: { code: "not_found", message: "No such project", hint: "h" } } }),
      [`POST ${AGENT}/tools/hardware_list`]: () => ({ __status: 401, body: { ok: false, error: { code: "not_paired", message: "Pair first" } } }),
    });
    const a = new VbsAgent();
    const env = await a.call("vbs_info", { x: 1 });
    expect(env).toMatchObject({ ok: true, via: "agent", result: { version: "1.0.51" } });
    expect(calls[0].headers.Authorization).toBe("Bearer tok");
    expect(calls[0].body).toEqual({ x: 1 });
    expect((await a.call("project_get", {})).error).toMatchObject({ code: "not_found", hint: "h" });
    const gone = await a.call("hardware_list", {});
    expect(gone.ok).toBe(false);
    expect(gone.error?.code).toBe("not_paired");
    expect(a.token).toBeNull();
    expect(window.localStorage.getItem(VBSAGENT_TOKEN)).toBeNull();
    serve({});
    expect((await a.call("vbs_info", {})).error?.code).toBe("unreachable");
  });

  it("writes files with their sha256 into the chosen folder; forget drops the token", async () => {
    window.localStorage.setItem(VBSAGENT_TOKEN, "tok");
    const calls = serve({
      [`POST ${AGENT}/api/files`]: () => ({ written: ["README.md"], kept: [], refused: [{ path: "../x", reason: "outside the folder" }] }),
      [`DELETE ${AGENT}/api/pair`]: () => ({ ok: true }),
    });
    const a = new VbsAgent();
    const r = await a.files("C:\\Bench\\05_TestEnv\\VEH-SIM", [{ path: "README.md", base64: btoa("hello") }]);
    expect(r).toEqual({ folder: "C:\\Bench\\05_TestEnv\\VEH-SIM", written: ["README.md"], kept: [], refused: [{ path: "../x", reason: "outside the folder" }] });
    const sent = calls[0].body as { folder: string; files: { path: string; contentBase64: string; sha256: string }[] };
    expect(sent.folder).toBe("C:\\Bench\\05_TestEnv\\VEH-SIM");
    expect(sent.files[0].contentBase64).toBe(btoa("hello"));
    expect(sent.files[0].sha256).toMatch(/^(2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824)?$/);
    await a.forget();
    expect(calls[1].key).toBe(`DELETE ${AGENT}/api/pair`);
    expect(a.token).toBeNull();
  });

  it("error texts", () => {
    expect(vbsAgentText("forbidden", "Browser requests are not accepted.")).toMatch(/too old/);
    expect(new VbsAgentError(401, null).code).toBe("not_paired");
  });
});

describe("chooseRoute", () => {
  const bridgeHello = { product: "Karnex Bench Bridge", version: "1.0.0", api: 1, paired: true, vbs: { reachable: true, via: "http", port: 5087 } };

  it("takes VbsAgent first and never asks the bridge", async () => {
    const calls = serve({ [`GET ${AGENT}/api/hello`]: () => HELLO, [`GET ${BRIDGE}/api/hello`]: () => bridgeHello });
    const c = await chooseRoute(new VbsAgent(), new BenchBridge());
    expect(c.route).toBe("agent");
    expect(c.agent).toBe("not-paired");
    expect(calls.some((x) => x.key.includes(BRIDGE))).toBe(false);
  });

  it("falls back to the Bench Bridge when VbsAgent is old or absent, and to none without either", async () => {
    serve({ [`GET ${AGENT}/api/hello`]: () => ({ __status: 403, body: { error: { code: "forbidden", message: "Browser requests are not accepted." } } }),
      [`GET ${BRIDGE}/api/hello`]: () => bridgeHello });
    const old = await chooseRoute(new VbsAgent(), new BenchBridge());
    expect(old).toMatchObject({ route: "bridge", agent: "too-old", bridge: "paired" });
    serve({ [`GET ${BRIDGE}/api/hello`]: () => ({ ...bridgeHello, paired: false }) });
    expect(await chooseRoute(new VbsAgent(), new BenchBridge())).toMatchObject({ route: "bridge", agent: "not-running", bridge: "not-paired" });
    serve({ [`GET ${AGENT}/api/hello`]: () => ({ __status: 403, body: { ok: false, error: { code: "origin_not_allowed", message: "no" } } }) });
    expect(await chooseRoute(new VbsAgent(), new BenchBridge())).toMatchObject({ route: "none", agent: "origin-not-allowed", bridge: "not-installed" });
  });
});
