import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmptyWorkspace } from "../EmptyWorkspace";
import { authClient } from "../../api/authClient";

const noop = () => {};
const home = () => render(
  <EmptyWorkspace onCreateNew={noop} onOpenExisting={noop} onImportRequirements={noop} onCreateRequirementsManually={noop} />,
);
const asha = { username: "asha", name: "Asha", role: "engineer" as const };

beforeEach(() => { vi.restoreAllMocks(); });

describe("sign-in after Get started", () => {
  it("asks for the account before the start screen", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: null });
    const login = vi.spyOn(authClient, "login").mockRejectedValueOnce(new Error("User name or password is not right.")).mockResolvedValue(asha);
    home();
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("Create New Project")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("User name or email"), "asha");
    await userEvent.type(screen.getByLabelText("Password"), "wrong-one");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("User name or password is not right.");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Create New Project")).toBeInTheDocument();
    expect(screen.getByText("Asha")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Signed in as Asha" }));
    expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Accounts" })).not.toBeInTheDocument();   // not an administrator
    expect(login).toHaveBeenCalledWith("asha", "wrong-one");
  });

  it("lets the first visitor create the administrator, who can add engineers", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: true, user: null });
    const setup = vi.spyOn(authClient, "setup").mockResolvedValue({ username: "boss", name: "Boss", role: "admin" });
    vi.spyOn(authClient, "users").mockResolvedValue([{ username: "boss", name: "Boss", role: "admin" }]);
    const add = vi.spyOn(authClient, "addUser").mockResolvedValue(asha);
    home();
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "Create the administrator account" })).toBeInTheDocument();
    // registration asks for email, user name, first name and password
    await userEvent.type(screen.getByLabelText("User name"), "boss");
    await userEvent.type(screen.getByLabelText("Password"), "long-enough-1");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent("valid email");
    await userEvent.type(screen.getByLabelText("Email"), "boss@karnex.in");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent("first name");
    await userEvent.type(screen.getByLabelText("First name"), "Boss");
    await userEvent.type(screen.getByLabelText("Password again"), "different-1");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent("not the same");
    await userEvent.clear(screen.getByLabelText("Password again"));
    await userEvent.type(screen.getByLabelText("Password again"), "long-enough-1");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(setup).toHaveBeenCalledWith("boss", "long-enough-1", "Boss", "boss@karnex.in");
    await userEvent.click(await screen.findByRole("button", { name: "Signed in as Boss" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Accounts" }));
    await userEvent.type(screen.getByLabelText("New user's email"), "asha@karnex.in");
    await userEvent.type(screen.getByLabelText("New user name"), "asha");
    await userEvent.type(screen.getByLabelText("New user's first name"), "Asha");
    await userEvent.type(screen.getByLabelText("First password"), "first-pass-1");
    await userEvent.click(screen.getByRole("button", { name: "Add engineer" }));
    expect(add).toHaveBeenCalledWith("asha", "first-pass-1", "Asha", "asha@karnex.in");
  });

  it("lets a new engineer create their own account from the sign-in page", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, signupOpen: true, user: null });
    const signup = vi.spyOn(authClient, "signup").mockResolvedValue(asha);
    home();
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create an account" }));
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Email"), "asha@example.com");
    await userEvent.type(screen.getByLabelText("User name"), "asha");
    await userEvent.type(screen.getByLabelText("First name"), "Asha");
    await userEvent.type(screen.getByLabelText("Password"), "long-enough-1");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The two passwords are not the same.");
    await userEvent.type(screen.getByLabelText("Password again"), "long-enough-1");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Create New Project")).toBeInTheDocument();
    expect(signup).toHaveBeenCalledWith("asha", "long-enough-1", "Asha", "asha@example.com");
  });

  it("offers no sign-up when the administrator has turned it off", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, signupOpen: false, user: null });
    home();
    await userEvent.click(await screen.findByRole("button", { name: "Get started" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create an account" })).not.toBeInTheDocument();
  });

  it("goes straight on when already signed in", async () => {
    vi.spyOn(authClient, "status").mockResolvedValue({ enabled: true, setupNeeded: false, user: asha });
    home();
    await screen.findByRole("button", { name: "Get started" });
    await new Promise((r) => setTimeout(r, 0));
    await userEvent.click(screen.getByRole("button", { name: "Get started" }));
    expect(await screen.findByText("Create New Project")).toBeInTheDocument();
  });
});
