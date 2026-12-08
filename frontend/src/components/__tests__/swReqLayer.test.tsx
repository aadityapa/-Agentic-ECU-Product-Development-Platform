import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SwReqLayerPanel } from "../SwRequirements/SwReqLayerPanel";

const serve = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))));
beforeEach(() => vi.unstubAllGlobals());

describe("K-Stack: application layer from the software requirements", () => {
  it("shows each SWC's runnables, ports and Dem events with the requirements they come from", async () => {
    serve({ components: [], swRequirements: {
      used: 2, total: 3, note: "",
      swcs: [{ swc: "Power_Mode_Management_SWC", added: false, requirements: ["SWR_PWR_001", "SWR_PWR_003"], dem: ["Dem event for DTC P0A1F00"],
        runnables: [{ name: "Power_Mode_Management_Main_10ms", periodMs: 10, requirements: ["SWR_PWR_003"] }],
        ports: [{ name: "BMS_ContactorSts", direction: "require", via: "network", requirements: ["SWR_PWR_003"] },
          { name: "PwrState", direction: "provide", via: "RTE", requirements: [] }] }],
      findings: [{ level: "warning", swc: "Power_Mode_Management_SWC", port: "", text: "Main has periods 10 ms, 20 ms" },
        { level: "info", swc: "x", port: "y", text: "hidden" }],
    } });
    const open = vi.fn();
    render(<SwReqLayerPanel projectId="p1" onOpenTab={open} />);
    const card = await screen.findByRole("region", { name: "Application layer from the software requirements" });
    expect(card).toHaveTextContent("2 of 3 software requirements approved");
    const t = within(card).getByRole("table", { name: "SWCs from the software requirements" });
    expect(t).toHaveTextContent("Power_Mode_Management_Main_10ms · 10 ms (SWR_PWR_003)");
    expect(t).toHaveTextContent("BMS_ContactorSts · require · network (SWR_PWR_003)");
    expect(t).toHaveTextContent("PwrState · provide · RTE (not traced)");
    expect(t).toHaveTextContent("Dem event for DTC P0A1F00");
    const issues = within(card).getByRole("list", { name: "Software requirement findings" });
    expect(issues).toHaveTextContent("Main has periods 10 ms, 20 ms");
    expect(issues).not.toHaveTextContent("hidden");
    await userEvent.click(within(card).getByRole("button", { name: "Open Software requirements" }));
    expect(open).toHaveBeenCalledWith("swreq");
  });

  it("says the features plan it while nothing is approved, and shows nothing when the plan cannot be read", async () => {
    serve({ components: [], swRequirements: { used: 0, total: 4, note: "No software requirement is approved yet: K-Stack's application layer is planned from the features.", swcs: [], findings: [] } });
    const { unmount } = render(<SwReqLayerPanel projectId="p1" />);
    expect(await screen.findByRole("status")).toHaveTextContent("No software requirement is approved yet");
    unmount();
    serve({ detail: "Choose the ECU and hardware first." }, 400);
    const { container } = render(<SwReqLayerPanel projectId="p1" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });
});
