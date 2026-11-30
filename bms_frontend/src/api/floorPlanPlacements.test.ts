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

it("sends only ordinary placement fields in a JSON array and returns acknowledged placements", async () => {
  fetchMock.mockResolvedValue(Response.json([legacy, source]));
  const legacyRequest = { ...legacy, alignmentConfirmed: null };
  const sourceRequest = { ...source, alignmentConfirmed: true };

  await expect(BmsApi.saveFloorPlanPlacements("t", "s", "p", [legacyRequest, sourceRequest])).resolves.toEqual([legacy, source]);

  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
    method: "PUT",
    headers: expect.objectContaining({ "Content-Type": "application/json" }),
    body: '[{"itemId":"hvac-1","itemType":"HVAC","itemName":"AHU","x":20,"y":30,"locked":true,"coordinateFrame":"LEGACY_WRAPPER_PERCENT","sourceRevision":null},{"itemId":"hvac-2","itemType":"HVAC","itemName":"AHU","x":20,"y":30,"locked":false,"coordinateFrame":"SOURCE_IMAGE_PERCENT_V1","sourceRevision":3}]',
  }));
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
