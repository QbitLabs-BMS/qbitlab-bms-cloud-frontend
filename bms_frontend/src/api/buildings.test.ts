import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BmsApi } from "./bms";
import { buildingsApi, canManageBuildings, canUploadLegacyFloor, type LevelRequest } from "./buildings";

const auth = vi.hoisted(() => ({ role: "BMS_ADMIN" }));
vi.mock("@/keycloak", () => ({
  keycloak: { authenticated: true, token: "fixture-token", updateToken: async () => true, hasRealmRole: (role: string) => role === auth.role },
}));
vi.mock("@/utils/config", () => ({ BACKEND_URL: "https://building.invalid" }));
const scope = { tenantId: "tenant", siteId: "site" };
const site = "https://building.invalid/api/tenants/tenant/sites/site";
const building = `${site}/buildings/tower`;
const fetchMock = vi.fn();
const level = {
  levelKey: "B1", name: "Basement", levelType: "BASEMENT", levelNumber: -1, elevationMeters: -3.2,
  floorToFloorHeightMeters: 3.2, defaultWallHeightMeters: 3, offsetXMeters: 1, offsetYMeters: 2,
  orientationDegrees: 90, alignmentStatus: "CALIBRATED", alignmentConfirmed: true, floorPlanId: "plan",
} satisfies LevelRequest;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it("writes a full replacement level request with authenticated site scope", async () => {
  fetchMock.mockResolvedValue(Response.json({ ...level, levelId: "lower" }));
  await buildingsApi.saveLevel(scope, "tower", "lower", level);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${building}/levels/lower`, expect.objectContaining({
    method: "PATCH", body: JSON.stringify(level), headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json" },
  }));
});

it.each(["individual", "combined"] as const)("submits %s uploads with native multipart field names", async (kind) => {
  const file = new File(["fixture"], "floor.png", { type: "image/png" });
  const response = { floorPlanId: "new-plan", name: "Example", sourceRevision: 2, sha256: "hash" };
  fetchMock.mockResolvedValue(Response.json(response));
  const operation = kind === "combined" ? buildingsApi.uploadDrawing(scope, "tower", "Example", file)
    : buildingsApi.uploadLevel(scope, "tower", "lower", "Example", file);
  await expect(operation).resolves.toEqual(response);
  const [[url, { body, headers, method }]] = fetchMock.mock.calls;
  expect(url).toBe(`${building}/${kind === "combined" ? "drawings" : "levels/lower/floor-plan"}`);
  expect(method).toBe("POST");
  expect(headers).toEqual({ Authorization: "Bearer fixture-token" });
  expect([...body.keys()].sort()).toEqual(["file", "name"]);
  expect(body.get("name")).toBe("Example");
  expect(body.get("file").name).toBe("floor.png");
});

it("reads scoped binary originals and submits revision-qualified source pixels", async () => {
  fetchMock.mockResolvedValueOnce(new Response("raw", { headers: { "Content-Type": "image/png" } }));
  const blob = await buildingsApi.original(scope, "drawing");
  expect(blob.type).toBe("image/png");
  expect(fetchMock.mock.calls[0][0]).toBe(`${site}/floor-plans/drawing/original-file`);
  fetchMock.mockResolvedValueOnce(Response.json({ message: "Drawing revision changed" }, { status: 409 }));
  const rectangle = { x: 72, y: 94, width: 189, height: 248 };
  await expect(buildingsApi.confirmRegion(scope, "tower", "drawing", rectangle, "lower", 3))
    .rejects.toMatchObject({ status: 409, message: "Drawing revision changed" });
  expect(fetchMock.mock.calls[1][0]).toBe(`${building}/drawings/drawing/regions`);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ...rectangle, levelId: "lower", expectedSourceRevision: 3, confirmed: true });
});

it("moves placement through one POST with target revision, confirmation and compatible V26 attributes", async () => {
  const placement = {
    itemId: "hvac", itemType: "HVAC", itemName: "AHU", x: 36, y: 48, locked: false,
    coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: 5, alignmentConfirmed: true,
    rotationDegrees: 25, mountingElevationMeters: 0.6, widthMeters: 0.75,
    wallId: null, wallModelRevisionId: null,
  } as const;
  fetchMock.mockResolvedValue(Response.json({ message: "Source placement is locked" }, { status: 409 }));
  await expect(BmsApi.moveFloorPlanPlacement("tenant", "site", "origin", "target", placement)).rejects.toMatchObject({ status: 409 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [[url, { body, method }]] = fetchMock.mock.calls;
  expect(url).toBe(`${site}/floor-plans/origin/placements/hvac/move`);
  expect(method).toBe("POST");
  expect(JSON.parse(body)).toEqual({ targetFloorPlanId: "target", placement });
});

it.each([
  ["BMS_ADMIN", true, true], ["ADMIN", true, false], ["ROOT_ADMIN", true, true],
  ["TECHNICIAN", false, false], ["SITE_MANAGER", false, false],
] as const)("%s sees the appropriate upload entry points", (role, manages, legacy) => {
  auth.role = role;
  expect(canManageBuildings()).toBe(manages);
  expect(canUploadLegacyFloor()).toBe(legacy);
});

it("keeps legacy and registered floors selectable while omitting full combined originals", async () => {
  const plans = ["original", "legacy-floor", "registered-crop"].map(floorPlanId => ({ floorPlanId, name: floorPlanId }));
  fetchMock.mockResolvedValueOnce(Response.json(plans)).mockResolvedValueOnce(Response.json([
    { virtual: true, levels: [{ floorPlanId: "legacy-floor" }] },
    { virtual: false, levels: [{ floorPlanId: "registered-crop" }, { floorPlanId: null }] },
  ]));
  await expect(BmsApi.getFloorPlansByTenantSite("tenant", "site")).resolves.toEqual(plans.slice(1));
});

it("applies the distinct V27 multipart and combined-source byte caps before decoding", async () => {
  const { inspectUpload } = await import("@/components/FloorPlan/FloorPlanUploadValidation");
  const oversized = new File(["fixture"], "floor.png");
  Object.defineProperty(oversized, "size", { value: 20_000_001, configurable: true });
  await expect(inspectUpload(oversized, true)).resolves.toMatchObject({ failures: [expect.stringContaining("20,000,000")] });
  Object.defineProperty(oversized, "size", { value: 30 * 1024 * 1024 + 1 });
  await expect(inspectUpload(oversized, false)).resolves.toMatchObject({ failures: [expect.stringContaining("31,457,280")] });
});
