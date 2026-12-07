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
  it("lists the signed-in engineer's projects and the working list, and opens one", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: asha });
    vi.spyOn(projectClient, "list").mockResolvedValue([
      row({ id: "p1", name: "Asha BCM" }),
      row({ id: "p2", name: "Asha ABS", status: "validated", stagesDone: 6, stage: "" }),
    ]);
    const onOpen = vi.fn();
    render(<EmptyWorkspace onCreateNew={noop} onOpenExisting={noop} onImportRequirements={noop}
      onCreateRequirementsManually={noop} onOpenProject={onOpen} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "My projects" })).toBeInTheDocument();
    const working = await screen.findByRole("list", { name: "Working list" });
    expect(within(working).getByText("Asha BCM")).toBeInTheDocument();
    expect(within(working).queryByText("Asha ABS")).not.toBeInTheDocument();     // validated: not in the working list
    expect(within(working).getByText(/Next: Architecture · 2\/6/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /All mine/ }));
    expect(screen.getByText("Asha ABS")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Asha ABS"));
    expect(onOpen).toHaveBeenCalledWith("p2");
    // the actions are grouped in order
    expect(screen.getByRole("heading", { name: /Project$/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Requirements$/ })).toBeInTheDocument();
  });

  it("shows the administrator whose each project is", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: boss });
    vi.spyOn(projectClient, "list").mockResolvedValue([row({ id: "p1", name: "Ravi ABS", owner: "ravi", ownerName: "Ravi" })]);
    render(<EmptyWorkspace onCreateNew={noop} onOpenExisting={noop} onImportRequirements={noop} onCreateRequirementsManually={noop} />);
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "All projects" })).toBeInTheDocument();
    expect(await screen.findByText("Ravi")).toBeInTheDocument();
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
