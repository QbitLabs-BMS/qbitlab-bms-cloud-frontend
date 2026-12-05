import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import ViewFloorPlan from "./ViewFloorPlan";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import type RegisteredPlan from "./Model/RegisteredPlan";
import { decodeFloorPlanDraft, type BuildingScene, type FloorPlanDraft } from "./Model/geometry";
import { snapToWall } from "@/components/Equipment/equipmentPlacement";
import type { FloorPlanPlacement } from "./types/floorplan.types";
import { floorPlanEquipmentDragType } from "./Pages/FloorPlanItemsPanel";

const api = vi.hoisted(() => ({
  getFloorPlansByTenantSite: vi.fn(), getHvacsByTenantSite: vi.fn(),
  getHvacFloorPlanDetails: vi.fn(), getFloorPlanPlacements: vi.fn(),
  getFloorPlanFileUrl: vi.fn(() => "image"), saveFloorPlanPlacements: vi.fn(),
  deleteFloorPlanPlacement: vi.fn(), unlockStaleFloorPlanPlacement: vi.fn(),
}));
vi.mock("@/api/bms", () => ({ BmsApi: api }));
vi.mock("@/hooks/useProtectedImageUrl", () => ({ useProtectedImageUrl: () => ({ resolvedImageUrl: "image", imageLoadError: null, imageLoading: false }) }));

const fixture = vi.hoisted(() => ({ source: false, role: "ADMIN", verified: true, published: undefined as FloorPlanDraft | undefined }));
const source = { revision: 3, width: 400, height: 300, sha256: "a".repeat(64),
  coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" } as const,
};
vi.mock("@/utils/siteNavigation", () => ({ hasNavigationRole: (...roles: string[]) => roles.includes(fixture.role) }));
vi.mock("./Model/FloorPlanModelPanel", () => ({
  default: ({ children }: { children: (source: BuildingScene["source"], published?: FloorPlanDraft) => ReactNode }) =>
    children(fixture.source ? source : undefined, fixture.published),
}));
vi.mock("./Model/RegisteredPlan", () => ({
  default: function MockRegisteredPlan({ imageRef, onPick, onReady, children, fallback }: ComponentProps<typeof RegisteredPlan>) {
    useEffect(() => { onReady?.(fixture.verified); }, [onReady]);
    return fixture.verified ? (
      <div>
        <img src="/raster.png" alt="Original floor plan" ref={imageRef} onClick={fixture.verified ? onPick : undefined} />
        {typeof children === "function" ? children(fixture.verified) : children}
      </div>
    ) : fallback;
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
  fixture.published = undefined;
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
  return button.parentElement!.parentElement!.parentElement!.parentElement!.parentElement!;
}

function drag(marker: HTMLElement, wrapper: HTMLElement, x: number, y: number) {
  Object.assign(marker, { setPointerCapture: vi.fn() });
  const bounds = wrapper.querySelector("img")!.getBoundingClientRect();
  fireEvent.pointerDown(marker, { pointerId: 1, button: 0,
    clientX: bounds.left + bounds.width * parseFloat(marker.style.left) / 100,
    clientY: bounds.top + bounds.height * parseFloat(marker.style.top) / 100,
  });
  fireEvent.pointerMove(wrapper, { pointerId: 1, clientX: x, clientY: y });
  fireEvent.pointerUp(wrapper, { pointerId: 1 });
}

function deferredSave() {
  let resolve!: (value: FloorPlanPlacement[]) => void;
  api.saveFloorPlanPlacements.mockImplementationOnce(() => new Promise<FloorPlanPlacement[]>((done) => { resolve = done; }));
  return (value: FloorPlanPlacement[]) => act(async () => { resolve(value); });
}

it("enriches the matching popup while retaining the general list and placement controls", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([sourcePlacement]);
  open();
  await sourceImage();
  const lock = screen.getByTitle("Lock item");
  const marker = canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" }));
  fireEvent.mouseEnter(marker);
  expect(await screen.findByText("AHU")).toBeInTheDocument();
  expect(screen.getByText("ONLINE")).toBeInTheDocument();
  expect(screen.getByText("22.1°C")).toBeInTheDocument();
  expect(screen.getByText(new Date("2026-11-01T00:00:00Z").toLocaleString())).toBeInTheDocument();
  expect(screen.getAllByText("No device ID").length).toBeGreaterThan(0);
  expect(screen.getByText("Other")).toBeInTheDocument();
  expect(api.getHvacFloorPlanDetails).toHaveBeenCalledWith("t", "s");
  fireEvent.click(lock);
  await waitFor(() => expect(api.saveFloorPlanPlacements).toHaveBeenCalledWith("t", "s", "p", [{ ...sourcePlacement, locked: true }]));
  const unlock = await screen.findByTitle("Unlock item");
  const remove = screen.getByTitle("Remove from floor plan");
  expect(remove).toBeDisabled();
  fireEvent.click(remove);
  expect(api.deleteFloorPlanPlacement).not.toHaveBeenCalled();
  fireEvent.click(unlock);
  await waitFor(() => expect(remove).toBeEnabled());
  fireEvent.click(remove);
  await waitFor(() => expect(api.deleteFloorPlanPlacement).toHaveBeenCalledWith("t", "s", "p", "h1", "HVAC"));
});

it("shows one fallback plan and preserves historical placements without creating wrapper coordinates", async () => {
  const legacy = { ...placement, rotationDegrees: 90, mountingElevationMeters: 2.4 };
  api.getFloorPlanPlacements.mockResolvedValue([legacy]);
  open();
  const image = await screen.findByAltText("Floor plan");
  expect(screen.getAllByAltText(/floor plan/i)).toHaveLength(1);
  expect(screen.getByText(/verified placement is unavailable/i)).toBeVisible();
  expect(screen.getByText(/X: 20.0%/)).toBeVisible();
  expect(screen.getByText(/90° · 2.4 m/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Other/ }));
  fireEvent.click(image, { clientX: 80, clientY: 180 });
  expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument();
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
});

async function sourceImage() {
  const image = await screen.findByAltText("Original floor plan");
  await waitFor(() => expect(screen.queryByText(/requires the original floor plan image/)).not.toBeInTheDocument());
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 400, 300));
  return image;
}

it.each([false, true])("stages a sidebar drop (historical placement: %s) only within the verified image and floor scope", async (historical) => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue(historical ? [placement] : []);
  api.saveFloorPlanPlacements.mockResolvedValue([{ ...sourcePlacement, x: 25, y: 50, locked: true }]);
  open();
  const image = await sourceImage();
  const source = historical ? screen.getByText("HVAC-MSR", { exact: true }).closest("[draggable]")! :
    screen.getByRole("button", { name: /HVAC-MSR/ });
  expect(source).toHaveAttribute("draggable", "true");
  const dataTransfer = { types: [floorPlanEquipmentDragType], setData: vi.fn(), getData: vi.fn() };
  fireEvent.dragStart(source, { dataTransfer });
  expect(dataTransfer.setData).toHaveBeenCalledWith(floorPlanEquipmentDragType, '["p","h1"]');
  function drop(clientX: number, floorPlanId: string) {
    dataTransfer.getData.mockReturnValue(JSON.stringify([floorPlanId, "h1"]));
    const event = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX, clientY: 170 });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    fireEvent(image, event);
  }
  drop(5, "p");
  drop(110, "other-floor");
  expect(screen.queryByText("Unsaved position")).toBeNull();
  drop(110, "p");
  const marker = canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" }));
  expect(marker).toHaveStyle({ left: "25%", top: "50%" });
  expect(marker).toHaveTextContent("Unsaved position");
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
  await screen.findByTitle("Unlock item");
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledWith("t", "s", "p", [{ ...sourcePlacement,
    x: 25, y: 50, locked: true, alignmentConfirmed: true,
  }]);
  drag(marker, image.parentElement!, 210, 170);
  expect(marker).toHaveStyle({ left: "25%", top: "50%" });
  expect(marker).not.toHaveTextContent("Unsaved position");
});

it("keeps a keyboard placement available for adjustment before save", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([]);
  open();
  await sourceImage();
  const card = screen.getByRole("button", { name: /HVAC-MSR/ });
  fireEvent.click(card);
  fireEvent.change(screen.getByLabelText("X (% from left)"), { target: { value: "31" } });
  fireEvent.change(screen.getByLabelText("Y (% from top)"), { target: { value: "42" } });
  fireEvent.click(screen.getByRole("button", { name: "Set position" }));
  const marker = canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" }));
  expect(marker).toHaveStyle({ left: "31%", top: "42%" });
  expect(card).toBeEnabled();
  expect(card).toHaveAttribute("draggable", "false");
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
});

it("repositions a current placement in raster coordinates and confirms before locking", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([sourcePlacement]);
  open();
  const image = await sourceImage();
  const imageBounds = image.parentElement!;
  const marker = canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" }));
  expect(marker.parentElement).toBe(imageBounds);
  drag(marker, imageBounds, 210, 170);
  expect(marker).toHaveStyle({ left: "50%", top: "50%" });
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Save and Lock" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
  await screen.findByTitle("Unlock item");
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
  fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Enter rotation");
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Rotation (°)"), { target: { value: "90" } });
  fireEvent.change(screen.getByLabelText("Mounting elevation (m)"), { target: { value: "2.25" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save and Lock" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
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
  expect(image).toBeVisible();
  expect(screen.getAllByAltText(/floor plan/i)).toEqual([image]);
  expect(screen.getByText(/X: 20.0%/)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Align equipment: HVAC-MSR" }));
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Unlock to place" }));
  await screen.findByText(/Click the verified floor plan/);
  expect(api.saveFloorPlanPlacements).toHaveBeenLastCalledWith("t", "s", "p", [{ ...legacy, locked: false }]);
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(1);

  const saveAndLock = screen.getByRole("button", { name: "Save and Lock" });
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
  expect(canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" }))).toHaveStyle({ left: "50%", top: "50%" });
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
  fireEvent.click(screen.getByRole("button", { name: "Unlock to place" }));
  const alert = await screen.findByRole("alert");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await screen.findByText(/Click the verified floor plan/);
  expect(api.unlockStaleFloorPlanPlacement).toHaveBeenCalledExactlyOnceWith("t", "s", "p", "h1", "HVAC");
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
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
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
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
  const image = fixture.verified ? await sourceImage() : await screen.findByAltText("Floor plan");
  fireEvent.click(screen.getByRole("button", { name: /HVAC-MSR/ }));
  fireEvent.click(image, { clientX: 210, clientY: 170 });
  expect(screen.queryByText("Unsaved position")).not.toBeInTheDocument();
  expect(api.saveFloorPlanPlacements).not.toHaveBeenCalled();
});

it("keeps the persisted position and lock on a failed save, then replays only after reconciliation", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([sourcePlacement]);
  api.saveFloorPlanPlacements.mockRejectedValueOnce(new Error("Connection lost"));
  const complete = deferredSave();
  open();
  const image = await sourceImage();
  const wrapper = image.parentElement!;
  const marker = canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" }));
  drag(marker, wrapper, 210, 170);
  fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Failed to save floor plan placement");
  expect(image).toBeVisible();
  expect(marker).toHaveStyle({ left: "20%", top: "30%" });
  expect(screen.getByTitle("Lock item")).toBeVisible();
  const retry = within(alert).getByRole("button", { name: "Retry" });
  fireEvent.click(retry);
  fireEvent.click(retry);
  await waitFor(() => expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(2));
  expect(api.getFloorPlanPlacements).toHaveBeenLastCalledWith("t", "s", "p", true);
  expect(marker).toHaveStyle({ left: "20%", top: "30%" });
  expect(screen.getByTitle("Lock item")).toBeDisabled();
  const saved = { ...sourcePlacement, x: 50, y: 50, locked: true };
  expect(api.saveFloorPlanPlacements).toHaveBeenLastCalledWith("t", "s", "p", [{ ...saved, alignmentConfirmed: true }]);
  await complete([saved]);
  expect(marker).toHaveStyle({ left: "50%", top: "50%" });
  expect(screen.getByTitle("Unlock item")).toBeEnabled();
});

it.each([
  { latest: { ...placement, locked: true }, title: "Unlock item", conflict: false },
  { latest: { ...placement, x: 70 }, title: "Lock item", conflict: true },
])("reconciles the latest server placement before retry (conflict: $conflict)", async ({ latest, title, conflict }) => {
  api.getFloorPlanPlacements.mockResolvedValueOnce([placement]).mockResolvedValueOnce([latest]);
  api.saveFloorPlanPlacements.mockRejectedValueOnce(new Error("Request outcome unknown"));
  open();
  fireEvent.click(await screen.findByTitle("Lock item"));
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByTitle(title)).toBeEnabled());
  expect(screen.getByText(new RegExp(`X: ${latest.x.toFixed(1)}%`))).toBeVisible();
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(1);
  if (conflict) expect(screen.getByRole("alert")).toHaveTextContent("changed on the server");
  else expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps the marker on a failed removal and reconciles an already-applied deletion", async () => {
  api.getFloorPlanPlacements.mockResolvedValueOnce([placement]).mockResolvedValueOnce([]);
  api.deleteFloorPlanPlacement.mockRejectedValueOnce(new Error("Connection lost"));
  open();
  const remove = await screen.findByTitle("Remove from floor plan");
  fireEvent.click(remove);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Failed to remove floor plan placement");
  expect(remove).toBeVisible();
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(remove).not.toBeInTheDocument());
  expect(screen.getByAltText("Floor plan")).toBeVisible();
  expect(api.deleteFloorPlanPlacement).toHaveBeenCalledTimes(1);
});

it("prevents duplicate saves and ignores an acknowledgement after switching plans", async () => {
  api.getFloorPlansByTenantSite.mockResolvedValue([{ floorPlanId: "p", name: "Plan" }, { floorPlanId: "new", name: "New plan" }]);
  const otherPlacement = { ...placement, x: 70 };
  api.getFloorPlanPlacements.mockResolvedValueOnce([placement]).mockResolvedValueOnce([otherPlacement]);
  const complete = deferredSave();
  open();
  const sideLock = await screen.findByTitle("Lock item");
  fireEvent.click(sideLock);
  fireEvent.click(sideLock);
  expect(api.saveFloorPlanPlacements).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "new" } });
  await screen.findByAltText("Floor plan");
  await complete([{ ...placement, locked: true }]);
  expect(screen.getByText(/X: 70.0%/)).toBeVisible();
  expect(screen.queryByTitle("Unlock item")).not.toBeInTheDocument();
});

it("retains an HVAC without matching details", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([sourcePlacement]);
  api.getHvacFloorPlanDetails.mockResolvedValue([{ hvacId: "other", temperature: 99 }]);
  open();
  const marker = canvasMarker(await screen.findByRole("button", { name: "HVAC-MSR" }));
  fireEvent.mouseEnter(marker);
  expect(await screen.findByText("SIMULATOR")).toBeInTheDocument();
  expect(screen.queryByText("99.0°C")).not.toBeInTheDocument();
  expect(screen.getByText("Other")).toBeInTheDocument();
});

it("does not show a late response from the previous site", async () => {
  fixture.source = true;
  api.getFloorPlanPlacements.mockResolvedValue([sourcePlacement]);
  let resolveOld!: (value: unknown) => void;
  api.getHvacFloorPlanDetails.mockImplementation((_tenant: string, site: string) => site === "s" ? new Promise((resolve) => { resolveOld = resolve; }) : Promise.resolve([{ hvacId: "h1", unitType: "New site" }]));
  open();
  await waitFor(() => expect(api.getHvacFloorPlanDetails).toHaveBeenCalledWith("t", "s"));
  fireEvent.click(screen.getByText("Change site"));
  const marker = canvasMarker(await screen.findByRole("button", { name: "HVAC-MSR" }));
  fireEvent.mouseEnter(marker);
  expect(await screen.findByText("New site")).toBeInTheDocument();
  resolveOld([{ hvacId: "h1", unitType: "Old site" }]);
  await waitFor(() => expect(screen.queryByText("Old site")).not.toBeInTheDocument());
  expect(screen.getByText("New site")).toBeInTheDocument();
});


it.each(["drag", "click", "numeric"] as const)("keeps the current wall and side when repositioning by %s", async method => {
  fixture.source = true;
  const geometry = {
    schemaVersion: "1.0", source, scale: { calibrated: true, metersPerPixel: 0.04 }, wallHeightMeters: 3,
    buildingBoundary: { polygon: [[10, 10], [390, 10], [390, 290], [10, 290]] },
    rooms: [{ id: "room", polygon: [[10, 10], [390, 10], [390, 290], [10, 290]] }],
    walls: [{ id: "wall", start: [40, 100], end: [360, 100], thicknessPx: 10 }],
    doors: [], windows: [], reviewConfirmed: true,
  };
  const published = decodeFloorPlanDraft({ geometry, sourceRevision: 3, sourceSha256: source.sha256,
    revisionId: "00000000-0000-4000-8000-000000000030", revisionNo: 1 }, 3);
  const wall = published.geometry.walls[0];
  const size: [number, number, number] = [1.2, 0.4, 0.2];
  const attached = snapToWall({ ...sourcePlacement, widthMeters: size[0], heightMeters: size[1], depthMeters: size[2],
    mountingElevationMeters: 1 }, published, wall, 1, size)!;
  fixture.published = published;
  api.getFloorPlanPlacements.mockResolvedValue([attached]);
  api.saveFloorPlanPlacements.mockImplementation(async (_tenant, _site, _plan, [request]) => [{ ...attached, ...request }]);
  open();
  const image = await sourceImage();
  const bounds = image.getBoundingClientRect();
  const clientX = bounds.left + bounds.width * 0.5;
  const clientY = bounds.top + bounds.height * 0.1;
  if (method === "drag") {
    drag(canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" })), image.parentElement!, clientX, clientY);
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Reposition: HVAC-MSR" }));
    if (method === "click") fireEvent.click(image, { clientX, clientY });
    else {
      fireEvent.change(screen.getByLabelText("X (% from left)"), { target: { value: "50" } });
      fireEvent.change(screen.getByLabelText("Y (% from top)"), { target: { value: "10" } });
      fireEvent.click(screen.getByRole("button", { name: "Set position" }));
    }
  }
  const marker = canvasMarker(screen.getByRole("button", { name: "HVAC-MSR" }));
  expect(parseFloat(marker.style.left)).toBeCloseTo(50);
  expect(parseFloat(marker.style.top)).toBeCloseTo(attached.y);
  fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
  await waitFor(() => expect(api.saveFloorPlanPlacements).toHaveBeenCalledExactlyOnceWith("t", "s", "p", [
    expect.objectContaining({ x: 50, y: attached.y, alignmentConfirmed: true }),
  ]));
  const [saved] = vi.mocked(api.saveFloorPlanPlacements).mock.calls[0][3];
  expect(saved.wallId).toBeUndefined();
  expect(saved.wallModelRevisionId).toBeUndefined();
});
