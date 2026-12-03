import { describe, it, expect } from "vitest";
import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SimPanel } from "../Sim/SimPanel";
import { evaluate, initialSim, type SimState } from "../Sim/simModel";
import { assignPins, channelsOf, newCan } from "../Wizard/wizardModel";
import { board, req } from "./wizardFixtures";

const channels = channelsOf(assignPins(board, req({ di: 2, hsOut: 2 }), [newCan(0)], [], {}));

function Harness({ onShock = () => {} }: { onShock?: () => void }) {
  const [state, setState] = useState<SimState>(() => initialSim(board, channels));
  return <SimPanel variant={board} channels={channels} state={state} result={evaluate(state, board, channels)} onChange={setState} onShock={onShock} />;
}

describe("SimPanel", () => {
  it("starts healthy and lists inputs in signal order", () => {
    render(<Harness />);
    expect(screen.getByText("No fault detected")).toBeInTheDocument();
    const names = screen.getAllByRole("button", { name: /switch$/ }).map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["IP-1 switch", "IP-2 switch"]);
  });

  it("shows a short to ground only once the output is switched on", async () => {
    render(<Harness />);
    await userEvent.selectOptions(screen.getByLabelText("Fault on OUT_1"), "short_gnd");
    expect(screen.getByText("No fault detected")).toBeInTheDocument();
    expect(screen.getByText(/cannot be seen in this state/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "OUT_1 output" }));
    const faults = screen.getByText(/Faults the ECU detects \(1\)/).closest("section")!;
    expect(within(faults).getByText(/over-current, driver switched off/)).toBeInTheDocument();
  });

  it("switches the outputs off when the battery leaves the operating range", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "All on" }));
    expect(screen.getAllByText("On").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByLabelText("Ignition on"));
    expect(screen.getByText(/Ignition off/)).toBeInTheDocument();
  });

  it("offers the ISO shock pulses and fires one", async () => {
    let fired = 0;
    render(<Harness onShock={() => fired++} />);
    await userEvent.click(screen.getByRole("button", { name: "Shock" }));
    expect(screen.getByRole("img", { name: /500 metres per second squared for 6 milliseconds/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Fire shock" }));
    expect(fired).toBe(1);
    expect(screen.getByText(/does not calculate stress/)).toBeInTheDocument();
  });

  it("reports a bus fault", async () => {
    render(<Harness />);
    await userEvent.selectOptions(screen.getByLabelText(/Fault on Vehicle CAN/), "short");
    expect(screen.getAllByText(/No communication: bus lines shorted/).length).toBeGreaterThan(0);
    expect(screen.getByText("Bus off")).toBeInTheDocument();
  });
});
