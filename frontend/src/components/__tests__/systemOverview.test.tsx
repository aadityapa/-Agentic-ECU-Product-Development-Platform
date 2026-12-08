import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SystemOverview } from "../Wizard/SystemOverview";
import type { Application } from "../../api/workspaceClient";

const app = (id: string, name: string, extra: Partial<Application> = {}): Application => ({
  id, name, inputs: [], outputs: [], note: "", document: "", where: "", ...extra,
});

describe("System architecture overview", () => {
  it("shows the whole system first (every hardwired signal with its pin, every feature, the buses), then one diagram per feature", () => {
    render(<SystemOverview ecuName="BCM" projectName="Truck BCM"
      apps={[
        app("a1", "Central locking", { inputs: [{ name: "HW_DoorSwFL", via: "hw", pin: "J1-A11" }], outputs: [{ name: "LockCmd", via: "can" }] }),
        app("a2", "Exterior lighting"),
      ]}
      wired={{ inputs: [{ name: "HW_DoorSwFL", via: "hw", pin: "J1-A11" }, { name: "HW_HoodSw", via: "hw", pin: "J1-A12" }], outputs: [{ name: "HW_LockMotor", via: "hw", pin: "J2-B2" }] }}
      buses={[{ name: "Vehicle CAN", kind: "CAN" }]} />);
    const whole = screen.getByRole("img", { name: "BCM: complete system" });
    expect(whole).toHaveTextContent("Hardwired inputs (2)");          // HW_HoodSw too, though no feature uses it yet
    expect(whole).toHaveTextContent("HW_HoodSw · J1-A12");
    expect(whole).toHaveTextContent("Hardwired outputs (1)");
    expect(whole).toHaveTextContent("ECU software: 2 features");
    expect(whole).toHaveTextContent("CAN: Vehicle CAN");
    expect(within(screen.getByRole("region", { name: "System architecture overview" })).getAllByRole("img")).toHaveLength(3);
  });

  it("Export to PDF prints the overview in a window of its own", async () => {
    const doc = { write: vi.fn(), close: vi.fn() };
    const win = { document: doc, focus: vi.fn(), print: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(win as unknown as Window);
    render(<SystemOverview ecuName="BCM" projectName="Truck BCM" apps={[app("a1", "Central locking")]} buses={[]} />);
    await userEvent.click(screen.getByRole("button", { name: "Export to PDF" }));
    expect(doc.write).toHaveBeenCalledWith(expect.stringContaining("<title>Truck BCM - System architecture overview</title>"));
    expect(doc.write).toHaveBeenCalledWith(expect.stringContaining("size:A4 landscape"));
  });

  it("asks for features first when none is ticked", () => {
    render(<SystemOverview ecuName="BCM" projectName="Truck BCM" apps={[]} buses={[]} />);
    expect(screen.getByText(/No feature ticked yet/)).toBeInTheDocument();
  });

  it("every page says which baseline it shows, in the PDF too", async () => {
    const doc = { write: vi.fn(), close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue({ document: doc, focus: vi.fn(), print: vi.fn() } as unknown as Window);
    render(<SystemOverview ecuName="BCM" projectName="Truck BCM" apps={[app("a1", "Central locking"), app("a2", "Wipers")]} buses={[]}
      version="SYS-BL v1.0 · approved 2026-12-08" />);
    expect(screen.getAllByText("Truck BCM · System architecture · SYS-BL v1.0 · approved 2026-12-08")).toHaveLength(3);   // whole system + 2 features
    await userEvent.click(screen.getByRole("button", { name: "Export to PDF" }));
    const html = doc.write.mock.calls[0][0] as string;
    expect(html.split("SYS-BL v1.0 · approved 2026-12-08").length - 1).toBe(4);       // the title and each page
  });
});
