import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClockPlanView, type ClockPlan } from "../Wizard/ClockPlanView";
import fixture from "./clockPlan.fixture.json";
import fixture20 from "./clockPlan20.fixture.json";

const plan = fixture as unknown as ClockPlan;
afterEach(() => vi.unstubAllGlobals());

describe("the clock plan", () => {
  it("shows crystal, PLL, domains and each peripheral's clock and prescaler, against the data sheet", () => {
    render(<ClockPlanView plan={plan} projectId="p1" />);
    expect(screen.getByRole("status")).toHaveTextContent("Every peripheral gets its clock: 5 needs met.");
    expect(screen.getByLabelText("Clock tree")).toHaveTextContent("Crystal 16 MHz → ÷1 → 16 MHz → ×30 → PLL (VCOOUT) VCO 480 MHz → ÷4 → 120 MHz");
    const rows = within(screen.getByRole("table", { name: "Peripherals" })).getAllByRole("row");
    expect(rows.find((r) => r.textContent?.includes("CAN Body_CAN"))).toHaveTextContent(
      "500 kbit/s40 MHz (PPLLCLK2 (clkc))prescaler 5, 16 time quanta (13 + 2, SJW 2), sample point 87.5 %");
    expect(rows.find((r) => r.textContent?.includes("CAN PT_CAN"))).toHaveTextContent("data phase: prescaler 1, 20 time quanta");
    expect(rows.find((r) => r.textContent?.includes("LIN LIN0"))).toHaveTextContent("% off (LIN allows 0.5 %)");
    expect(rows.find((r) => r.textContent?.includes("PWM HW_FanPwm"))).toHaveTextContent("prescaler 1, period 1600 counts");
    expect(screen.getByText(/Against the data sheet: 11 of 11 limits kept/)).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(/Crystal 16 MHz: assumed/);
    expect(screen.getByRole("group", { name: "Crystal" })).toHaveTextContent("Crystal 16 MHz, assumed: neither the HSIS nor you have stated it.");
    expect(screen.getByRole("link", { name: "RH850/F1KH, RH850/F1KM Data Sheet" })).toHaveAttribute("href", "https://www.farnell.com/datasheets/4165772.pdf");
  });

  it("asks the AI to re-check the plan against the data sheet and shows what it found", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      ...plan, review: { available: true, note: "One point to check.", issues: [{ severity: "warning", item: "LIN0", note: "RLIN3 clock source to confirm in the user manual." }] },
    }), { status: 200 })));
    render(<ClockPlanView plan={plan} projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: "Ask the AI to re-check against the data sheet" }));
    const r = await screen.findByLabelText("AI review");
    expect(r).toHaveTextContent("One point to check.");
    expect(r).toHaveTextContent("LIN0: RLIN3 clock source to confirm in the user manual.");
    expect(fetch).toHaveBeenCalledWith("/api/projects/p1/workspace/clock-plan", expect.objectContaining({ body: JSON.stringify({ review: true }) }));
  });

  it("asks for the crystal while it is only assumed, keeps the answer and plans the clock from it", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(fixture20), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ClockPlanView plan={plan} projectId="p1" />);
    const box = screen.getByRole("group", { name: "Crystal" });
    await userEvent.type(within(box).getByLabelText("Crystal frequency in MHz"), "30");
    await userEvent.click(within(box).getByRole("button", { name: "Plan the clock from it" }));
    expect(within(box).getByRole("alert")).toHaveTextContent("Give a crystal between 8 and 24 MHz (RH850/F1K).");   // the data sheet's range
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.clear(within(box).getByLabelText("Crystal frequency in MHz"));
    await userEvent.type(within(box).getByLabelText("Crystal frequency in MHz"), "20");
    await userEvent.click(within(box).getByRole("button", { name: "Plan the clock from it" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/p1/workspace/clock-plan", expect.objectContaining({ body: JSON.stringify({ crystal: 20e6, save: true }) }));
    expect(await screen.findByText(/entered by you/)).toBeInTheDocument();
    expect(screen.getByLabelText("Clock tree")).toHaveTextContent("Crystal 20 MHz");
    expect(screen.getByRole("note")).not.toHaveTextContent(/Crystal/);                                // the crystal is no longer assumed
  });
});
