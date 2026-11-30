import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import ViewFloorPlan from "./ViewFloorPlan";
import type { FloorPlanPlacement } from "./types/floorplan.types";

const api = vi.hoisted(() => ({
  getFloorPlansByTenantSite: vi.fn(), getHvacsByTenantSite: vi.fn(),
  getHvacFloorPlanDetails: vi.fn(), getFloorPlanPlacements: vi.fn(),
  getFloorPlanFileUrl: vi.fn(() => "image"), saveFloorPlanPlacements: vi.fn(),
  deleteFloorPlanPlacement: vi.fn(),
}));
vi.mock("@/api/bms", () => ({ BmsApi: api }));
vi.mock("@/hooks/useProtectedImageUrl", () => ({ useProtectedImageUrl: () => ({ resolvedImageUrl: "image", imageLoadError: null, imageLoading: false }) }));

const placement: FloorPlanPlacement = { itemId: "h1", itemType: "HVAC", itemName: "HVAC-MSR", x: 20, y: 30, locked: false };
const sourcePlacement: FloorPlanPlacement = {
  ...placement,
  coordinateFrame: "SOURCE_IMAGE_PERCENT_V1",
  sourceRevision: 3,
  alignmentStatus: "CURRENT_SOURCE",
};
beforeEach(() => {
  vi.resetAllMocks();
  api.getFloorPlanFileUrl.mockReturnValue("image");
  api.getFloorPlansByTenantSite.mockResolvedValue([{ floorPlanId: "p", name: "Plan" }]);
  api.getHvacsByTenantSite.mockResolvedValue([{ hvacId: "h1", hvacName: "HVAC-MSR", protocol: "SIMULATOR" }, { hvacId: "h2", hvacName: "Other" }]);
  api.getHvacFloorPlanDetails.mockResolvedValue([{ hvacId: "h1", unitType: "AHU", status: "ONLINE", temperature: 22.1, lastSeenAt: "2026-11-01T00:00:00Z" }]);
  api.getFloorPlanPlacements.mockResolvedValue([placement]);
  api.saveFloorPlanPlacements.mockImplementation(async (_tenant, _site, _plan, requested) => requested);
  api.deleteFloorPlanPlacement.mockResolvedValue(undefined);
});
afterEach(cleanup);

function open() {
  render(<MemoryRouter initialEntries={["/floor/t/s"]}><Link to="/floor/t/new">Change site</Link><Routes><Route path="/floor/:tenantId/:siteId" element={<ViewFloorPlan />} /></Routes></MemoryRouter>);
}

function canvasMarker(button: HTMLElement) {
  return button.parentElement!.parentElement!.parentElement!;
}

function drag(marker: HTMLElement, wrapper: HTMLElement, x: number, y: number) {
  Object.assign(marker, { setPointerCapture: vi.fn() });
  fireEvent.pointerDown(marker, { pointerId: 1 });
  fireEvent.pointerMove(wrapper, { pointerId: 1, clientX: x, clientY: y });
  fireEvent.pointerUp(wrapper, { pointerId: 1 });
}

function deferredSave() {
  let resolve!: (value: FloorPlanPlacement[]) => void;
  api.saveFloorPlanPlacements.mockImplementationOnce(() => new Promise<FloorPlanPlacement[]>((done) => { resolve = done; }));
  return (value: FloorPlanPlacement[]) => act(async () => { resolve(value); });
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
  const unlock = await within(marker).findByTitle("Unlock item");
  const remove = within(marker).getByTitle("Remove from floor plan");
  expect(remove).toBeDisabled();
  fireEvent.click(remove);
  expect(api.deleteFloorPlanPlacement).not.toHaveBeenCalled();
  fireEvent.click(unlock);
  await waitFor(() => expect(remove).toBeEnabled());
  fireEvent.click(remove);
  await waitFor(() => expect(api.deleteFloorPlanPlacement).toHaveBeenCalledWith("t", "s", "p", "h1", "HVAC"));
});

it("places, saves, locks, unlocks, repositions and relocks in wrapper percentages", async () => {
  api.getFloorPlanPlacements.mockResolvedValue([]);
  open();
  const image = await screen.findByAltText("Floor plan");
  const wrapper = image.parentElement!.parentElement!;
  vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 600));
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
  fireEvent.click(screen.getByRole("button", { name: /HVAC-MSR/ }));
  fireEvent.click(image, { clientX: 80, clientY: 180 });

  expect(screen.getByText("Unsaved position")).toBeInTheDocument();
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save position" }));
  await waitFor(() => expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument());
  const legacy = { ...placement, coordinateFrame: "LEGACY_WRAPPER_PERCENT" };
  expect(api.saveFloorPlanPlacements).toHaveBeenNthCalledWith(1, "t", "s", "p", [legacy]);

  const marker = canvasMarker(screen.getAllByTitle("Lock item")[1]);
  expect(marker.parentElement).toBe(wrapper);
  expect(marker).toHaveStyle({ left: "20%", top: "30%" });
  fireEvent.click(within(marker).getByTitle("Lock item"));
  await within(marker).findByTitle("Unlock item");
  drag(marker, wrapper, 200, 300);
  expect(marker).toHaveStyle({ left: "20%", top: "30%" });
  fireEvent.click(within(marker).getByTitle("Unlock item"));
  await within(marker).findByTitle("Lock item");
  expect(api.saveFloorPlanPlacements).toHaveBeenNthCalledWith(2, "t", "s", "p", [{ ...legacy, locked: true }]);
  expect(api.saveFloorPlanPlacements).toHaveBeenNthCalledWith(3, "t", "s", "p", [legacy]);

  drag(marker, wrapper, 200, 300);
  expect(marker).toHaveStyle({ left: "50%", top: "50%" });
  expect(screen.getByText("Unsaved position")).toBeInTheDocument();
  fireEvent.click(within(marker).getByTitle("Lock item"));
  await within(marker).findByTitle("Unlock item");
  expect(api.saveFloorPlanPlacements).toHaveBeenNthCalledWith(4, "t", "s", "p", [{ ...legacy, x: 50, y: 50, locked: true }]);
});

it("uses the image bounds to render and reposition source-image placements", async () => {
  api.getFloorPlanPlacements.mockResolvedValue([sourcePlacement]);
  open();
  const image = await screen.findByAltText("Floor plan");
  const imageBounds = image.parentElement!;
  const wrapper = imageBounds.parentElement!;
  vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 600));
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
  const marker = canvasMarker(screen.getAllByTitle("Lock item")[1]);
  expect(marker.parentElement).toBe(imageBounds);
  expect(marker).toHaveStyle({ left: "20%", top: "30%" });
  drag(marker, wrapper, 200, 150);
  expect(marker).toHaveStyle({ left: "50%", top: "50%" });
  fireEvent.click(within(marker).getByTitle("Lock item"));
  await within(marker).findByTitle("Unlock item");
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledExactlyOnceWith("t", "s", "p", [{ ...sourcePlacement, x: 50, y: 50, locked: true }]);
});

it("reports a stale source revision inline without editing or changing frames", async () => {
  api.getFloorPlanPlacements.mockResolvedValue([{ ...sourcePlacement, alignmentStatus: "STALE_SOURCE" }]);
  open();
  fireEvent.click((await screen.findAllByTitle("Lock item"))[1]);
  expect(await screen.findByRole("alert")).toHaveTextContent("older floor plan image");
  expect(screen.getByAltText("Floor plan")).toBeVisible();
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
});

it("keeps the persisted position and lock on a failed save, then replays only after reconciliation", async () => {
  api.saveFloorPlanPlacements.mockRejectedValueOnce(new Error("Connection lost"));
  const complete = deferredSave();
  open();
  const image = await screen.findByAltText("Floor plan");
  const wrapper = image.parentElement!.parentElement!;
  vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 600));
  const marker = canvasMarker(screen.getAllByTitle("Lock item")[1]);
  drag(marker, wrapper, 200, 300);
  fireEvent.click(within(marker).getByTitle("Lock item"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Failed to save floor plan placement");
  expect(image).toBeVisible();
  expect(marker).toHaveStyle({ left: "20%", top: "30%" });
  expect(within(marker).getByTitle("Lock item")).toBeVisible();
  const retry = within(alert).getByRole("button", { name: "Retry" });
  fireEvent.click(retry);
  fireEvent.click(retry);
  await waitFor(() => expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(2));
  expect(api.getFloorPlanPlacements).toHaveBeenLastCalledWith("t", "s", "p", true);
  expect(marker).toHaveStyle({ left: "20%", top: "30%" });
  expect(within(marker).getByTitle("Lock item")).toBeDisabled();
  const saved = { ...placement, x: 50, y: 50, locked: true };
  expect(api.saveFloorPlanPlacements).toHaveBeenLastCalledWith("t", "s", "p", [saved]);
  await complete([saved]);
  expect(marker).toHaveStyle({ left: "50%", top: "50%" });
  expect(within(marker).getByTitle("Unlock item")).toBeEnabled();
});

it.each([
  { latest: { ...placement, locked: true }, title: "Unlock item", conflict: false },
  { latest: { ...placement, x: 70 }, title: "Lock item", conflict: true },
])("reconciles the latest server placement before retry (conflict: $conflict)", async ({ latest, title, conflict }) => {
  api.getFloorPlanPlacements.mockResolvedValueOnce([placement]).mockResolvedValueOnce([latest]);
  api.saveFloorPlanPlacements.mockRejectedValueOnce(new Error("Request outcome unknown"));
  open();
  fireEvent.click((await screen.findAllByTitle("Lock item"))[1]);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getAllByTitle(title)[1]).toBeEnabled());
  expect(canvasMarker(screen.getAllByTitle(title)[1])).toHaveStyle({ left: `${latest.x}%` });
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(1);
  if (conflict) expect(screen.getByRole("alert")).toHaveTextContent("changed on the server");
  else expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps the marker on a failed removal and reconciles an already-applied deletion", async () => {
  api.getFloorPlanPlacements.mockResolvedValueOnce([placement]).mockResolvedValueOnce([]);
  api.deleteFloorPlanPlacement.mockRejectedValueOnce(new Error("Connection lost"));
  open();
  const marker = canvasMarker((await screen.findAllByTitle("Lock item"))[1]);
  fireEvent.click(within(marker).getByTitle("Remove from floor plan"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Failed to remove floor plan placement");
  expect(marker).toBeVisible();
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(marker).not.toBeInTheDocument());
  expect(screen.getByAltText("Floor plan")).toBeVisible();
  expect(api.deleteFloorPlanPlacement).toHaveBeenCalledTimes(1);
});

it("prevents duplicate saves and ignores an acknowledgement after switching plans", async () => {
  api.getFloorPlansByTenantSite.mockResolvedValue([{ floorPlanId: "p", name: "Plan" }, { floorPlanId: "new", name: "New plan" }]);
  const otherPlacement = { ...placement, x: 70 };
  api.getFloorPlanPlacements.mockResolvedValueOnce([placement]).mockResolvedValueOnce([otherPlacement]);
  const complete = deferredSave();
  open();
  const [sideLock, canvasLock] = await screen.findAllByTitle("Lock item");
  fireEvent.click(canvasLock);
  fireEvent.click(sideLock);
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "new" } });
  await screen.findByAltText("Floor plan");
  await complete([{ ...placement, locked: true }]);
  expect(canvasMarker(screen.getAllByTitle("Lock item")[1])).toHaveStyle({ left: "70%" });
  expect(screen.queryByTitle("Unlock item")).not.toBeInTheDocument();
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
