import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "../ErrorBoundary";

function Broken(): never {
  throw new Error("variant.connectors is not iterable");
}

describe("ErrorBoundary", () => {
  it("shows what failed and how to recover instead of a blank screen", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onClose = vi.fn();
    render(<ErrorBoundary what="The setup screen" onClose={onClose}><Broken /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toHaveTextContent("The setup screen could not be shown");
    expect(screen.getByText(/run start.bat again/)).toBeInTheDocument();
    expect(screen.getByText("variant.connectors is not iterable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});
