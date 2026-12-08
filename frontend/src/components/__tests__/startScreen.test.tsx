import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmptyWorkspace } from "../EmptyWorkspace";
import { UserMenu } from "../UserMenu";
import { authClient } from "../../api/authClient";
import { projectClient } from "../../api/projectClient";
import type { ProjectSummary } from "../../types/project";

const noop = () => {};
const asha = { username: "asha", name: "Asha Rao", email: "asha@karnex.in", role: "engineer" as const };
const boss = { username: "boss", name: "Boss", role: "admin" as const };
const row = (p: Partial<ProjectSummary>): ProjectSummary => ({
  id: p.name ?? "x", name: "x", status: "in_progress", ecuType: null, updatedAt: new Date().toISOString(),
  stage: "Architecture", stagesDone: 2, stagesTotal: 6, ...p,
});

beforeEach(() => { vi.restoreAllMocks(); });

describe("Start screen", () => {
  it("lists the signed-in engineer's projects as cards and the working list, and opens one", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: asha });
    vi.spyOn(projectClient, "list").mockResolvedValue([
      row({ id: "p1", name: "Asha BCM", customer: "Acme Motors", mcu: "TC4D7",
        workflow: [{ id: "requirements", label: "Requirements", state: "done" }, { id: "clarifications", label: "Clarifications", state: "active" }],
        // the same measure as the phase tabs: specifications 100, analysis 33 (no requirement read yet), sync follows analysis (33), HW Signals 100, architecture 0, baseline 0 -> 44 %
        progress: { setup: { mode: "edit", board: true, functions: 0, signals: 0 }, documents: { total: 2, analysed: 2 } } }),
      row({ id: "p2", name: "Asha ABS", status: "validated", stagesDone: 6, stage: "" }),
    ]);
    const onOpen = vi.fn();
    const onNew = vi.fn();
    render(<EmptyWorkspace onCreateNew={onNew} onOpenExisting={noop} onImportRequirements={noop}
      onCreateRequirementsManually={noop} onOpenProject={onOpen} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "My projects" })).toBeInTheDocument();
    const cards = await screen.findByRole("list", { name: "Projects" });
    const bcm = within(cards).getByRole("button", { name: /Asha BCM/ });
    expect(bcm).toHaveTextContent("Acme Motors");
    expect(bcm).toHaveTextContent("TC4D7");
    expect(bcm).toHaveTextContent("Owner");
    expect(bcm).toHaveTextContent(/Next: Architecture · 2\/6/);
    expect(within(bcm).getByLabelText("System Engineering: 44% done")).toBeInTheDocument();
    expect(within(bcm).getByLabelText("Hardware Design: 0% done")).toBeInTheDocument();       // tracked: nothing designed yet
    expect(within(bcm).getByLabelText("Project Status Report: not tracked yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /Working list/ }));
    const working = screen.getByRole("list", { name: "Working list" });
    expect(within(working).getByText("Asha BCM")).toBeInTheDocument();
    expect(within(working).queryByText("Asha ABS")).not.toBeInTheDocument();     // validated: not in the working list
    await userEvent.click(screen.getByRole("tab", { name: /All mine/ }));
    await userEvent.click(screen.getByText("Asha ABS"));
    expect(onOpen).toHaveBeenCalledWith("p2");
    await userEvent.click(screen.getByRole("button", { name: "New project" }));
    expect(onNew).toHaveBeenCalled();
    // the other ways to begin stay, grouped in order
    expect(screen.getByRole("heading", { name: /Project$/ })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Requirements$/ })).not.toBeInTheDocument();     // removed (engineer, 2026-12-08)
    expect(screen.queryByRole("heading", { name: /How a project goes/ })).not.toBeInTheDocument();   // removed (engineer, 2026-12-07)
  });

  it("searches by name, customer and MCU", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: asha });
    vi.spyOn(projectClient, "list").mockResolvedValue([
      row({ id: "p1", name: "Asha BCM", customer: "Acme Motors", mcu: "TC4D7" }),
      row({ id: "p2", name: "Asha ABS", mcu: "S32K144" }),
    ]);
    render(<EmptyWorkspace onCreateNew={noop} onOpenExisting={noop} onImportRequirements={noop} onCreateRequirementsManually={noop} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    await screen.findByText("Asha ABS");
    const search = screen.getByRole("searchbox", { name: "Search projects" });
    await userEvent.type(search, "acme");
    expect(screen.getByText("Asha BCM")).toBeInTheDocument();
    expect(screen.queryByText("Asha ABS")).not.toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, "s32k");
    expect(screen.getByText("Asha ABS")).toBeInTheDocument();
    expect(screen.queryByText("Asha BCM")).not.toBeInTheDocument();
    await userEvent.type(search, "zz");
    expect(screen.getByText("No project matches.")).toBeInTheDocument();
  });

  it("shows an empty state with a way to create the first project", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: asha });
    vi.spyOn(projectClient, "list").mockResolvedValue([]);
    const onNew = vi.fn();
    render(<EmptyWorkspace onCreateNew={onNew} onOpenExisting={noop} onImportRequirements={noop} onCreateRequirementsManually={noop} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByText("No projects yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Create your first project" }));
    expect(onNew).toHaveBeenCalled();
  });

  it("shows the administrator whose each project is", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: boss });
    vi.spyOn(projectClient, "list").mockResolvedValue([row({ id: "p1", name: "Ravi ABS", owner: "ravi", ownerName: "Ravi" })]);
    render(<EmptyWorkspace onCreateNew={noop} onOpenExisting={noop} onImportRequirements={noop} onCreateRequirementsManually={noop} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "All projects" })).toBeInTheDocument();
    expect(await screen.findByText("Ravi")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Ravi ABS/ })).toHaveTextContent("Administrator");
  });

  it("lists only what the server gives the signed-in user (projects of others never appear)", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: asha });
    const list = vi.spyOn(projectClient, "list").mockResolvedValue([row({ id: "p1", name: "Asha BCM" })]);
    render(<EmptyWorkspace onCreateNew={noop} onOpenExisting={noop} onImportRequirements={noop} onCreateRequirementsManually={noop} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByText("Asha BCM")).toBeInTheDocument();
    expect(list).toHaveBeenCalled();
    expect(screen.getByText("1 project")).toBeInTheDocument();
    expect(screen.queryByText(/administrator you see every/)).not.toBeInTheDocument();
  });

  it("deletes a draft from its card after asking; other projects have no Delete button", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: asha });
    vi.spyOn(projectClient, "list").mockResolvedValue([
      row({ id: "p1", name: "Asha BCM" }),
      row({ id: "p2", name: "Old VCU", status: "draft", stagesDone: 0, stage: "Requirements" }),
    ]);
    const del = vi.spyOn(projectClient, "delete").mockResolvedValue(undefined);
    const onOpen = vi.fn();
    render(<EmptyWorkspace onCreateNew={noop} onOpenExisting={noop} onOpenProject={onOpen} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByText("Old VCU")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete draft Asha BCM" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Delete draft Old VCU" }));
    expect(del).not.toHaveBeenCalled();                                   // asked first
    const ask = screen.getByRole("group", { name: "Delete draft Old VCU?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(del).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delete draft Old VCU" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Delete draft Old VCU?" })).getByRole("button", { name: "Delete" }));
    expect(del).toHaveBeenCalledWith("p2");
    await vi.waitFor(() => expect(screen.queryByText("Old VCU")).not.toBeInTheDocument());
    expect(screen.getByText("Asha BCM")).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();                                // deleting never opens the project
  });
});

describe("UserMenu", () => {
  it("shows who is signed in and signs out", async () => {
    const logout = vi.spyOn(authClient, "logout").mockResolvedValue(undefined);
    const out = vi.fn();
    render(<UserMenu user={asha} onSignedOut={out} />);
    const btn = screen.getByRole("button", { name: "Signed in as Asha Rao" });
    expect(btn).toHaveTextContent("AR");
    expect(btn).toHaveTextContent("Engineer");
    await userEvent.click(btn);
    expect(screen.getByRole("menu")).toHaveTextContent("asha@karnex.in");
    await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(logout).toHaveBeenCalled();
    await vi.waitFor(() => expect(out).toHaveBeenCalled());
  });
});
