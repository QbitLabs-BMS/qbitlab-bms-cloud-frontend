import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import Sidebar from "./Sidebar";
vi.mock("./nav.config", async () => {
  const { Fan } = await import("lucide-react");
  return { navItems: [{ label: "Devices", icon: Fan, children: [
    { label: "First", icon: Fan, path: "/first" },
    { label: "Second", icon: Fan, path: "/second" },
  ] }] };
});
afterEach(cleanup);
it("preserves navigation spacing and icon sizes across active route changes", async () => {
  render(<MemoryRouter initialEntries={["/first"]}><Sidebar /></MemoryRouter>);
  const first = await screen.findByRole("link", { name: "First" });
  const second = screen.getByRole("link", { name: "Second" });
  const group = screen.getByRole("button", { name: "Devices" });
  expect(group).toHaveClass("w-full", "flex", "px-3", "bg-slate-900", "text-white");
  expect(first).toHaveClass("flex", "gap-3", "pl-6", "pr-3", "text-yellow-500");
  expect(first.querySelector("svg")).toHaveClass("h-4", "w-4", "text-slate-300");
  fireEvent.click(second);
  expect(second).toHaveClass("flex", "gap-3", "pl-6", "pr-3", "text-yellow-500");
  expect(first).toHaveClass("flex", "gap-3", "pl-6", "pr-3", "text-slate-200");
  expect(group).toHaveAttribute("aria-expanded", "true");
});
