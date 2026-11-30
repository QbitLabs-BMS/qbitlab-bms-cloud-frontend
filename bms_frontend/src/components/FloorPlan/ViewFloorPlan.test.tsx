import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import ViewFloorPlan from "./ViewFloorPlan";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import type RegisteredPlan from "./Model/RegisteredPlan";
import type { BuildingScene } from "./Model/geometry";
import type { FloorPlanPlacement } from "./types/floorplan.types";

const api = vi.hoisted(() => ({
  getFloorPlansByTenantSite: vi.fn(), getHvacsByTenantSite: vi.fn(),
  getHvacFloorPlanDetails: vi.fn(), getFloorPlanPlacements: vi.fn(),
  getFloorPlanFileUrl: vi.fn(() => "image"), saveFloorPlanPlacements: vi.fn(),
  deleteFloorPlanPlacement: vi.fn(), unlockStaleFloorPlanPlacement: vi.fn(),
}));
vi.mock("@/api/bms", () => ({ BmsApi: api }));
vi.mock("@/hooks/useProtectedImageUrl", () => ({ useProtectedImageUrl: () => ({ resolvedImageUrl: "image", imageLoadError: null, imageLoading: false }) }));

const fixture = vi.hoisted(() => ({ source: false, role: "ADMIN", verified: true }));
const source = { revision: 3, width: 400, height: 300, sha256: "a".repeat(64),
  coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" } as const,
};
vi.mock("@/utils/siteNavigation", () => ({ hasNavigationRole: (...roles: string[]) => roles.includes(fixture.role) }));
vi.mock("./Model/FloorPlanModelPanel", () => ({
  default: ({ children }: { children: (source: BuildingScene["source"]) => ReactNode }) =>
    children(fixture.source ? source : undefined),
}));
vi.mock("./Model/RegisteredPlan", () => ({
  default: function MockRegisteredPlan({ imageRef, onPick, onReady, children }: ComponentProps<typeof RegisteredPlan>) {
    useEffect(() => { onReady?.(fixture.verified); }, [onReady]);
    return (
      <div>
        <img src="/raster.png" alt="Original floor plan" ref={imageRef} onClick={fixture.verified ? onPick : undefined} />
        {typeof children === "function" ? children(fixture.verified) : children}
      </div>
    );
  },
}));

const placement: FloorPlanPlacement = { itemId: "h1", itemType: "HVAC", itemName: "HVAC-MSR", x: 20, y: 30, locked: false };
const sourcePlacement: FloorPlanPlacement = {
  ...placement,
  coordinateFrame: "SOURCE_IMAGE_PERCENT_V1",
  sourceRevision: 3,
  alignmentStatus: "CURRENT_SOURCE",
};
beforeEach(() => {
  vi.resetAllMocks();
  fixture.source = false;
  fixture.verified = true;
  fixture.role = "ADMIN";
  vi.spyOn(window, "confirm").mockReturnValue(true);
  api.getFloorPlanFileUrl.mockReturnValue("image");
  api.getFloorPlansByTenantSite.mockResolvedValue([{ floorPlanId: "p", name: "Plan" }]);
  api.getHvacsByTenantSite.mockResolvedValue([{ hvacId: "h1", hvacName: "HVAC-MSR", protocol: "SIMULATOR" }, { hvacId: "h2", hvacName: "Other" }]);
  api.getHvacFloorPlanDetails.mockResolvedValue([{ hvacId: "h1", unitType: "AHU", status: "ONLINE", temperature: 22.1, lastSeenAt: "2026-11-01T00:00:00Z" }]);
  api.getFloorPlanPlacements.mockResolvedValue([placement]);
  api.saveFloorPlanPlacements.mockImplementation(async (_tenant, _site, _plan, requested) => requested);
  api.deleteFloorPlanPlacement.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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

async function sourceImage() {
  const image = await screen.findByAltText("Original floor plan");
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 400, 300));
  return image;
}

it("repositions a current placement in raster coordinates and confirms before locking", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([sourcePlacement]);
  open();
  const image = await sourceImage();
  const imageBounds = image.parentElement!;
  const marker = canvasMarker(screen.getAllByTitle("Lock item")[1]);
  expect(marker.parentElement).toBe(imageBounds);
  drag(marker, imageBounds, 210, 170);
  expect(marker).toHaveStyle({ left: "50%", top: "50%" });
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(within(marker).getByTitle("Lock item"));
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  await waitFor(() => expect(within(marker).getByTitle("Lock item")).toBeEnabled());
  fireEvent.click(within(marker).getByTitle("Lock item"));
  await within(marker).findByTitle("Unlock item");
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledExactlyOnceWith("t", "s", "p", [{
    ...sourcePlacement, x: 50, y: 50, locked: true, alignmentConfirmed: true,
  }]);
});

it("picks a new item on the verified source and persists visual settings before locking", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([]);
  open();
  const image = await sourceImage();
  fireEvent.click(screen.getByRole("button", { name: /HVAC-MSR/ }));
  fireEvent.click(image, { clientX: 130, clientY: 80 });
  fireEvent.click(screen.getByRole("button", { name: "Placement settings for HVAC-MSR" }));
  fireEvent.change(screen.getByLabelText("Rotation (°)"), { target: { value: "360" } });
  fireEvent.click(screen.getByTitle("Lock item"));
  expect(screen.getByRole("alert")).toHaveTextContent("Enter rotation");
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Rotation (°)"), { target: { value: "90" } });
  fireEvent.change(screen.getByLabelText("Mounting elevation (m)"), { target: { value: "2.25" } });
  await waitFor(() => expect(screen.getByTitle("Lock item")).toBeEnabled());
  fireEvent.click(screen.getByTitle("Lock item"));
  await waitFor(() => expect(api.saveFloorPlanPlacements).toHaveBeenCalledExactlyOnceWith("t", "s", "p", [{
    ...sourcePlacement, x: 30, y: 20, locked: true, alignmentConfirmed: true, rotationDegrees: 90, mountingElevationMeters: 2.25,
  }]));
  await waitFor(() => expect(screen.queryByLabelText("Rotation (°)")).not.toBeInTheDocument());
});

it("shows one primary plan and guides a locked legacy placement through unlock, confirmation and save-and-lock", async () => {
  const legacy = { ...placement, locked: true, coordinateFrame: "LEGACY_WRAPPER_PERCENT" as const };
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([legacy]);
  open();
  const image = await sourceImage();
  const reference = screen.getByText("Legacy placement reference");
  const wrapper = screen.getByAltText("Floor plan");
  expect(image).toBeVisible();
  expect(wrapper).not.toBeVisible();
  fireEvent.click(reference);
  expect(wrapper).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Align equipment: HVAC-MSR" }));
  expect(wrapper).not.toBeVisible();
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Unlock to align" }));
  await screen.findByText(/Pick a position for HVAC-MSR/);
  expect(api.saveFloorPlanPlacements).toHaveBeenLastCalledWith("t", "s", "p", [{ ...legacy, locked: false }]);
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(1);

  const saveAndLock = screen.getByRole("button", { name: "Confirm, save and lock" });
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(saveAndLock);
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(saveAndLock).toBeEnabled());
  fireEvent.click(saveAndLock);
  await waitFor(() => expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument());
  expect(api.saveFloorPlanPlacements).toHaveBeenLastCalledWith("t", "s", "p", [{
    ...sourcePlacement, x: 50, y: 50, locked: true, alignmentConfirmed: true,
  }]);
  expect(screen.queryByText("Legacy placement reference")).not.toBeInTheDocument();
  expect(canvasMarker(screen.getAllByTitle("Unlock item")[1])).toHaveStyle({ left: "50%", top: "50%" });
});

it("reconciles a lost stale unlock response and realigns under the same identity", async () => {
  fixture.source = true;
  const stale = { ...sourcePlacement, locked: true, sourceRevision: 2, alignmentStatus: "STALE_SOURCE" as const };
  api.getFloorPlanPlacements.mockResolvedValueOnce([stale]).mockResolvedValueOnce([{ ...stale, locked: false }]);
  api.unlockStaleFloorPlanPlacement.mockRejectedValueOnce(new Error("Lost response"));
  open();
  const image = await sourceImage();
  expect(screen.queryByRole("button", { name: /Placement settings/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Align equipment: HVAC-MSR" }));
  fireEvent.click(screen.getByRole("button", { name: "Unlock to align" }));
  const alert = await screen.findByRole("alert");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await screen.findByText(/Pick a position for HVAC-MSR/);
  expect(api.unlockStaleFloorPlanPlacement).toHaveBeenCalledExactlyOnceWith("t", "s", "p", "h1", "HVAC");
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
  await waitFor(() => expect(api.saveFloorPlanPlacements).toHaveBeenCalledExactlyOnceWith("t", "s", "p", [{
    ...sourcePlacement, x: 50, y: 50, alignmentConfirmed: true,
  }]));
});

it("keeps alignment unavailable to technicians", async () => {
  fixture.source = true;
  fixture.role = "TECHNICIAN";
  api.getFloorPlanPlacements.mockResolvedValue([{ ...placement, locked: true }]);
  open();
  await sourceImage();
  expect(screen.queryByRole("button", { name: /Align equipment/ })).toBeNull();
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  expect(api.unlockStaleFloorPlanPlacement).not.toHaveBeenCalled();
});

it("writes an explicit clear and preserves an omitted attribute after refresh", async () => {
  fixture.source = true;
  const saved = { ...sourcePlacement, rotationDegrees: 135, mountingElevationMeters: 2.5 };
  const cleared = { ...saved, rotationDegrees: null };
  api.getFloorPlanPlacements.mockResolvedValueOnce([saved]).mockResolvedValueOnce([cleared]);
  api.saveFloorPlanPlacements.mockResolvedValueOnce([cleared]);
  open();
  await sourceImage();
  fireEvent.click(screen.getByRole("button", { name: "Placement settings for HVAC-MSR" }));
  expect(screen.getByLabelText("Rotation (°)")).toHaveValue(135);
  fireEvent.change(screen.getByLabelText("Rotation (°)"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save position" }));
  await waitFor(() => expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument());
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledExactlyOnceWith("t", "s", "p", [{ ...sourcePlacement, rotationDegrees: null }]);
  cleanup();
  open();
  await sourceImage();
  fireEvent.click(screen.getByRole("button", { name: "Placement settings for HVAC-MSR" }));
  expect(screen.getByLabelText("Rotation (°)")).toHaveValue(null);
  expect(screen.getByLabelText("Mounting elevation (m)")).toHaveValue(2.5);
});

it.each(["unverified image", "technician"])("blocks source picks (%s)", async (reason) => {
  fixture.source = true;
  fixture.role = reason === "technician" ? "TECHNICIAN" : "ADMIN";
  fixture.verified = reason === "technician";
  api.getFloorPlanPlacements.mockResolvedValueOnce([]);
  open();
  const image = await sourceImage();
  fireEvent.click(screen.getByRole("button", { name: /HVAC-MSR/ }));
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument();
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
