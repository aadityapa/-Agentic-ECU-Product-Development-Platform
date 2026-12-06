import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestSpecView } from "../Wizard/TestSpecView";
import fixture from "./testSpec.fixture.json";

afterEach(() => vi.unstubAllGlobals());

function serve() {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(fixture), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const draft = { kind: "draft" as const, body: { features: [], signals: [], pins: [] } };

describe("the test specification", () => {
  it("shows one specification per feature with real signals, values, criteria and the requirement", async () => {
    const fetchMock = serve();
    render(<TestSpecView source={draft} />);
    const feats = await screen.findByRole("complementary", { name: "Features" });
    expect(fetchMock).toHaveBeenCalledWith("/api/test-spec", expect.objectContaining({ method: "POST" }));
    expect(feats).toHaveTextContent("2 features · 20 tests");
    expect(screen.getByRole("tab", { name: /Test specification/ })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(screen.getByRole("button", { name: /TS_PWR_003/ }));
    const sheet = screen.getByRole("article", { name: "TS_PWR_003" });
    expect(sheet).toHaveTextContent("FS_01 · State transition T03 (PRE_READY → READY)");
    expect(sheet).toHaveTextContent("BMS_ContactorSts");
    expect(sheet).toHaveTextContent("VCU_VehSts.VCU_VehState == 3 (READY) within 100 ms");
    expect(sheet).toHaveTextContent("test_pwr.py::test_ts_pwr_003 · line 39");
    expect(sheet).toHaveTextContent("TS_PWR.can :: TS_PWR_003() · line 42");
    // scripts are not mixed into the specification
    expect(screen.queryByText(/def test_ts_pwr_003/)).toBeNull();
  });

  it("filters by test type and opens the script of a test in its own tab", async () => {
    serve();
    render(<TestSpecView source={draft} />);
    await screen.findByRole("complementary", { name: "Features" });
    await userEvent.click(within(screen.getByRole("group", { name: "Test type" })).getByRole("button", { name: "Hardware" }));
    expect(screen.getByRole("article", { name: "TS_PWR_015" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /TS_PWR_003/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /CAPL · CANoe/ }));
    expect(screen.getByRole("tab", { name: /Test automation scripts/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "TS_PWR_015()" })).toHaveClass("is-on");
    expect(document.querySelector(".tsv__code .is-hl")).toHaveTextContent(/testcase TS_PWR_015/);

    await userEvent.click(screen.getByRole("button", { name: "Back to the test sheet" }));
    expect(screen.getByRole("article", { name: "TS_PWR_015" })).toBeInTheDocument();
  });

  it("says so when a feature has nothing to test, and when the request fails", async () => {
    serve();
    const { unmount } = render(<TestSpecView source={{ kind: "project", projectId: "p1" }} />);
    await userEvent.click(await screen.findByRole("button", { name: /Empty feature/ }));
    expect(screen.getByText(/The documents state nothing this feature can be tested on yet/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/projects/p1/test-spec");
    unmount();

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Project not found" }), { status: 404 })));
    render(<TestSpecView source={{ kind: "project", projectId: "nope" }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Project not found");
  });
});
