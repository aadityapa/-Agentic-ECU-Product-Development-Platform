import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigCheck } from "../Wizard/ConfigCheck";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

describe("the configuration against the requirements, right after the project is made", () => {
  it("corrects what is certain in the project's files and brings up what is left", async () => {
    const fetchMock = vi.fn(async () => json({
      checked: 87, signals: 23, need: [], findings: [
        { severity: "fixed", module: "IoHwAb", item: "HW_SeatOccSw", parameter: "IoHwAbDigitalInput", expected: "an IoHwAbDigitalInput", actual: "none", note: "Digital, active low." },
        { severity: "error", module: "Adc", item: "channels", parameter: "AdcChannel", expected: "6 channels (one per analog input)", actual: "0", note: "Add their channels in K-Stack." },
        { severity: "warning", module: "IoHwAb", item: "HW_KillSw", parameter: "IoHwAbActiveLevel", expected: "active high or low, as the requirement states", actual: "", note: "Not stated." },
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConfigCheck projectId="p1" />);
    const dialog = await screen.findByRole("dialog", { name: "Not aligned with the requirements" });
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/p1/workspace/verify-hardware", expect.objectContaining({ method: "POST", body: JSON.stringify({ fix: true }) }));
    expect(within(dialog).getByText("2 points could not be aligned with the requirements")).toBeInTheDocument();
    expect(within(dialog).getByText("6 channels (one per analog input)")).toBeInTheDocument();
    expect(within(dialog).queryByText("HW_SeatOccSw")).toBeNull();                                         // corrected: not an open point
    expect(screen.getByRole("group", { name: "Configuration against the requirements" })).toHaveTextContent("87 values compared: 1 corrected, 1 error, 1 warning.");
  });

  it("says nothing when the project has nothing to check yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "none" }, 404)));
    const { container } = render(<ConfigCheck projectId="p2" />);
    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
