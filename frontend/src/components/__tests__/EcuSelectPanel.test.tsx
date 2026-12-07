import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EcuSelectPanel } from "../Tabs/EcuSelectPanel";
import { ProjectProvider, useProject } from "../../state/projectStore";
import { ecuSelectClient, type EcuSelection } from "../../api/ecuSelectClient";
import type { Project } from "../../types/project";
import { board, ecu, req, vm } from "./wizardFixtures";

const project = { id: "p1", name: "Truck BCM", ecuType: null, setup: {}, workflow: [], tabAvailability: {}, history: [] } as unknown as Project;

const selection: EcuSelection = {
  projectId: "p1", ecuNo: 21, ecuName: "BCM – Body Control Module", category: "Body", requirement: req(),
  matches: [vm("low", { recommended: true })], recommendedVariantId: "low", variantId: "low",
  variantName: board.name, mcu: board.mcu, overridden: false, confirmedAt: "",
  hardware: {
    domain: "Body", functions: ["Central locking"],
    canChannels: [{ name: "Body CAN", bitrate: "500 kbit/s", canFd: false, terminated: true, protocol: "Application" }],
    linChannels: [], pins: [],
  },
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(ecuSelectClient, "variants").mockResolvedValue([board]);
  vi.spyOn(ecuSelectClient, "catalog").mockResolvedValue([ecu(21, "BCM – Body Control Module", "Body")]);
});

function OpenArea() { const { activeTab } = useProject(); return <output aria-label="Open area">{activeTab}</output>; }
const mount = () => render(<ProjectProvider><EcuSelectPanel project={project} /><OpenArea /></ProjectProvider>);

describe("EcuSelectPanel", () => {
  it("offers to set up hardware when the project has none: the button opens the Hardware board & HSIS area", async () => {
    vi.spyOn(ecuSelectClient, "get").mockResolvedValue(null);
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Set up hardware" }));
    expect(screen.getByRole("status", { name: "Open area" })).toHaveTextContent("board");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();      // no wizard over the window any more
  });

  it("shows the saved ECU, board, networks and the board drawing", async () => {
    vi.spyOn(ecuSelectClient, "get").mockResolvedValue(selection);
    mount();
    expect(await screen.findByRole("heading", { name: "BCM – Body Control Module" })).toBeInTheDocument();
    expect(screen.getByText(board.mcu)).toBeInTheDocument();
    expect(screen.getByText("Body CAN at 500 kbit/s")).toBeInTheDocument();
    expect(screen.getByText("Central locking")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Board" }));
    expect(screen.getByRole("img", { name: /circuit board/ })).toBeInTheDocument();
  });
});
