import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import ViewFloorPlan from "./ViewFloorPlan";

const api = vi.hoisted(() => ({
  getFloorPlansByTenantSite: vi.fn(), getHvacsByTenantSite: vi.fn(),
  getHvacFloorPlanDetails: vi.fn(), getFloorPlanPlacements: vi.fn(),
  getFloorPlanFileUrl: vi.fn(() => "image"), saveFloorPlanPlacements: vi.fn(),
  deleteFloorPlanPlacement: vi.fn(),
}));
vi.mock("@/api/bms", () => ({ BmsApi: api }));
vi.mock("@/hooks/useProtectedImageUrl", () => ({ useProtectedImageUrl: () => ({ resolvedImageUrl: "image", imageLoadError: null, imageLoading: false }) }));

const placement = { itemId: "h1", itemType: "HVAC", itemName: "HVAC-MSR", x: 20, y: 30, locked: false };
beforeEach(() => {
  vi.resetAllMocks();
  api.getFloorPlanFileUrl.mockReturnValue("image");
  api.getFloorPlansByTenantSite.mockResolvedValue([{ floorPlanId: "p", name: "Plan" }]);
  api.getHvacsByTenantSite.mockResolvedValue([{ hvacId: "h1", hvacName: "HVAC-MSR", protocol: "SIMULATOR" }, { hvacId: "h2", hvacName: "Other" }]);
  api.getHvacFloorPlanDetails.mockResolvedValue([{ hvacId: "h1", unitType: "AHU", status: "ONLINE", temperature: 22.1, lastSeenAt: "2026-11-01T00:00:00Z" }]);
  api.getFloorPlanPlacements.mockResolvedValue([placement]);
  api.saveFloorPlanPlacements.mockResolvedValue({});
  api.deleteFloorPlanPlacement.mockResolvedValue(undefined);
});
afterEach(cleanup);

function open() {
  render(<MemoryRouter initialEntries={["/floor/t/s"]}><Link to="/floor/t/new">Change site</Link><Routes><Route path="/floor/:tenantId/:siteId" element={<ViewFloorPlan />} /></Routes></MemoryRouter>);
}

it("enriches the matching popup while retaining the general list and placement controls", async () => {
  open();
  const lock = (await screen.findAllByTitle("Lock item"))[1];
  const marker = lock.parentElement!.parentElement!;
  fireEvent.mouseEnter(marker.parentElement!);
  expect(await screen.findByText("AHU")).toBeInTheDocument();
  expect(screen.getByText("ONLINE")).toBeInTheDocument();
  expect(screen.getByText("22.1°C")).toBeInTheDocument();
  expect(screen.getByText(new Date("2026-11-01T00:00:00Z").toLocaleString())).toBeInTheDocument();
  expect(screen.getAllByText("No device ID").length).toBeGreaterThan(0);
  expect(screen.getByText("Other")).toBeInTheDocument();
  expect(api.getHvacFloorPlanDetails).toHaveBeenCalledWith("t", "s");
  fireEvent.click(lock);
  await waitFor(() => expect(api.saveFloorPlanPlacements).toHaveBeenCalledWith("t", "s", "p", [{ ...placement, locked: true }]));
  fireEvent.click(within(marker).getByTitle("Remove from floor plan"));
  await waitFor(() => expect(api.deleteFloorPlanPlacement).toHaveBeenCalledWith("t", "s", "p", "h1", "HVAC"));
});

it("retains an HVAC without matching details", async () => {
  api.getHvacFloorPlanDetails.mockResolvedValue([{ hvacId: "other", temperature: 99 }]);
  open();
  const lock = (await screen.findAllByTitle("Lock item"))[1];
  fireEvent.mouseEnter(lock.parentElement!.parentElement!.parentElement!);
  expect(await screen.findByText("SIMULATOR")).toBeInTheDocument();
  expect(screen.queryByText("99.0°C")).not.toBeInTheDocument();
  expect(screen.getByText("Other")).toBeInTheDocument();
});

it("does not show a late response from the previous site", async () => {
  let resolveOld!: (value: unknown) => void;
  api.getHvacFloorPlanDetails.mockImplementation((_tenant: string, site: string) => site === "s" ? new Promise((resolve) => { resolveOld = resolve; }) : Promise.resolve([{ hvacId: "h1", unitType: "New site" }]));
  open();
  await waitFor(() => expect(api.getHvacFloorPlanDetails).toHaveBeenCalledWith("t", "s"));
  fireEvent.click(screen.getByText("Change site"));
  const lock = (await screen.findAllByTitle("Lock item"))[1];
  fireEvent.mouseEnter(lock.parentElement!.parentElement!.parentElement!);
  expect(await screen.findByText("New site")).toBeInTheDocument();
  resolveOld([{ hvacId: "h1", unitType: "Old site" }]);
  await waitFor(() => expect(screen.queryByText("Old site")).not.toBeInTheDocument());
  expect(screen.getByText("New site")).toBeInTheDocument();
});
