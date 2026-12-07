import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { isChunkLoadError } from "../../lazyWithReload";
import { Stage3DBoundary } from "../Wizard/Stage3DBoundary";

function Throws({ error }: { error: Error }): never {
  throw error;
}

describe("3D view recovery", () => {
  it("knows a part of an older deployment that is gone", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Board3D-DmNW45jp.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("asks for a reload when the 3D view's file belongs to an older deployment", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<Stage3DBoundary><Throws error={new TypeError("Failed to fetch dynamically imported module: /assets/Board3D-old.js")} /></Stage3DBoundary>);
    expect(screen.getByText(/newer version of the studio/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload the page" })).toBeInTheDocument();
  });

  it("keeps any other 3D failure inside the 3D panel, with Try again", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<div><p>Rest of the screen</p><Stage3DBoundary><Throws error={new Error("shader failed")} /></Stage3DBoundary></div>);
    expect(screen.getByText("Rest of the screen")).toBeInTheDocument();
    expect(screen.getByText(/3D view cannot be drawn right now/)).toBeInTheDocument();
    expect(screen.getByText("shader failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
