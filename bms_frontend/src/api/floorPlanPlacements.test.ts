import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BmsApi } from "./bms";
import type { FloorPlanPlacement, UpsertFloorPlanPlacementRequest } from "@/components/FloorPlan/types/floorplan.types";

vi.mock("@/keycloak", () => ({
  keycloak: { token: "test-token", updateToken: async () => true },
}));
vi.mock("@/utils/config", () => ({ BACKEND_URL: "https://placement.invalid" }));

const url = "https://placement.invalid/api/tenants/t/sites/s/floor-plans/p/placements";
const legacy: FloorPlanPlacement = {
  itemId: "hvac-1",
  itemType: "HVAC",
  itemName: "AHU",
  x: 20,
  y: 30,
  locked: true,
  coordinateFrame: "LEGACY_WRAPPER_PERCENT",
  sourceRevision: null,
  alignmentStatus: "UNVERIFIED_LEGACY",
};
const source: FloorPlanPlacement = {
  ...legacy,
  itemId: "hvac-2",
  locked: false,
  coordinateFrame: "SOURCE_IMAGE_PERCENT_V1",
  sourceRevision: 3,
  alignmentStatus: "CURRENT_SOURCE",
};
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it("preserves omission, explicit null and verified alignment in the placement array", async () => {
  fetchMock.mockResolvedValue(Response.json([legacy, source]));
  const sourceRequest = { ...source, alignmentConfirmed: true as const, rotationDegrees: 90, mountingElevationMeters: null };

  await expect(BmsApi.saveFloorPlanPlacements("t", "s", "p", [legacy, sourceRequest])).resolves.toEqual([legacy, source]);

  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
    method: "PUT",
    headers: expect.objectContaining({ "Content-Type": "application/json" }),
  }));
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(body[0]).toEqual({
    itemId: "hvac-1", itemType: "HVAC", itemName: "AHU", x: 20, y: 30, locked: true,
    coordinateFrame: "LEGACY_WRAPPER_PERCENT", sourceRevision: null,
  });
  expect(body[1]).toEqual({
    ...body[0], itemId: "hvac-2", locked: false, coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: 3,
    alignmentConfirmed: true, rotationDegrees: 90, mountingElevationMeters: null,
  });
});

it.each([{ rotationDegrees: -1 }, { rotationDegrees: 360 }, { rotationDegrees: NaN },
  { mountingElevationMeters: -1 }, { mountingElevationMeters: 101 }, { mountingElevationMeters: Infinity },
])("does not send out-of-range placement values (%j)", async (attributes) => {
  await expect(BmsApi.saveFloorPlanPlacements("t", "s", "p", [{ ...source, ...attributes }])).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("calls scoped stale recovery with the existing placement identity", async () => {
  const recovered = { ...source, sourceRevision: 2, alignmentStatus: "STALE_SOURCE" };
  fetchMock.mockResolvedValue(Response.json(recovered));
  await expect(BmsApi.unlockStaleFloorPlanPlacement("t", "s", "p", "hvac-2", "HVAC")).resolves.toEqual(recovered);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${url}/hvac-2/unlock-stale?itemType=HVAC`,
    expect.objectContaining({ method: "POST" }));
});

it("rejects a runtime null lock value before sending a request", async () => {
  const invalid = { ...legacy, locked: null } as unknown as UpsertFloorPlanPlacementRequest;
  await expect(BmsApi.saveFloorPlanPlacements("t", "s", "p", [invalid])).rejects.toThrow("lock state must be a boolean");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("requests a fresh placement read for reconciliation", async () => {
  fetchMock.mockResolvedValue(Response.json([legacy]));
  await expect(BmsApi.getFloorPlanPlacements("t", "s", "p", true)).resolves.toEqual([legacy]);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
    method: "GET",
    headers: expect.objectContaining({ "Cache-Control": "no-cache" }),
  }));
});
