import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FolderPicker } from "../Wizard/FolderPicker";
import { workspaceClient, type FolderList } from "../../api/workspaceClient";

const at = (path: string, folders: string[], parent: string | null): FolderList =>
  ({ path, parent, folders, drives: ["C:\\", "D:\\"], home: "C:\\Users\\me", message: "" });

beforeEach(() => { vi.restoreAllMocks(); });

describe("FolderPicker", () => {
  it("walks the folders of the computer and returns the chosen one", async () => {
    const folders = vi.spyOn(workspaceClient, "folders").mockImplementation(async (p: string) =>
      p === "D:\\" ? at("D:\\", ["NXP", "Projects"], "")
        : p === "D:\\Projects" ? at("D:\\Projects", ["ABS"], "D:\\")
        : at("C:\\Users\\me", ["Documents"], "C:\\Users"));
    const onPick = vi.fn();
    render(<FolderPicker title="SIP package path" start="" onPick={onPick} onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "SIP package path" });
    expect(await within(dialog).findByText("C:\\Users\\me")).toBeInTheDocument();      // starts in the home folder
    await userEvent.click(within(dialog).getByRole("button", { name: "D:" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: /Projects/ }));
    expect(await within(dialog).findByText("D:\\Projects")).toBeInTheDocument();
    expect(folders).toHaveBeenCalledWith("D:\\Projects");
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose this folder" }));
    expect(onPick).toHaveBeenCalledWith("D:\\Projects");
  });

  it("creates a folder and shows why a folder cannot be read", async () => {
    vi.spyOn(workspaceClient, "folders").mockResolvedValue({ ...at("D:\\Locked", [], "D:\\"), message: "This folder cannot be opened (Access is denied)." });
    const make = vi.spyOn(workspaceClient, "newFolder").mockResolvedValue(at("D:\\Locked\\SIP", [], "D:\\Locked"));
    render(<FolderPicker title="Pick" start="D:\\Locked" onPick={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Access is denied");
    await userEvent.click(screen.getByRole("button", { name: "New folder" }));
    await userEvent.type(screen.getByLabelText("New folder name"), "SIP{Enter}");
    expect(make).toHaveBeenCalledWith("D:\\Locked", "SIP");
    expect(await screen.findByText("D:\\Locked\\SIP")).toBeInTheDocument();
  });
});
