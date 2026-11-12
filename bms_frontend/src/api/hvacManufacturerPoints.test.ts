import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { HvacManufacturerPointsApi as service, manufacturerPointError, type ManufacturerPointRequest } from "./hvacManufacturerPoints";
vi.mock("./http", () => ({ api: vi.fn() }));
const scope = { tenantId: "tenant", siteId: "site", hvacId: "hvac" };
const base = "/api/admin/tenants/tenant/sites/site/hvacs/hvac/point-mapping/points";
const request: ManufacturerPointRequest = { pointKey: "pressure", displayName: "Pressure", manufacturerRef: null, manufacturerMetadata: { nested: { value: [1, true] } }, description: null, engineeringUnit: "kPa", protocolRef: "holdingRegister:20", dataType: "float32", scaleFactor: null, valueOffset: null, byteOrder: null, wordOrder: "little", readable: true, writable: false, minValue: null, maxValue: 100, enabled: true };
beforeEach(() => vi.resetAllMocks());
describe("manufacturer point API", () => {
  it("lists an unpaginated array without query parameters", async () => {
    vi.mocked(api).mockResolvedValue([]);
    expect(await service.list(scope)).toEqual([]);
    expect(api).toHaveBeenCalledWith(base, { handle403Redirect: false });
  });
  it.each(["create", "replace"] as const)("%s sends all 17 fields including nulls and metadata", async (operation) => {
    const response = { ...request, id: "point" }; vi.mocked(api).mockResolvedValue(response);
    const result = operation === "create" ? await service.create(scope, request) : await service.replace(scope, "point", request);
    expect(result).toEqual(response);
    expect(api).toHaveBeenCalledWith(operation === "create" ? base : `${base}/point`, { handle403Redirect: false, method: operation === "create" ? "POST" : "PUT", body: JSON.stringify(request) });
    expect(Object.keys(JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string))).toHaveLength(17);
  });
  it("deletes without parsing a response body", async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    expect(await service.delete(scope, "point")).toBeUndefined();
    expect(api).toHaveBeenCalledWith(`${base}/point`, { handle403Redirect: false, method: "DELETE" });
  });
  it.each([400, 401, 403, 404, 409, 500])("preserves HTTP %s and handles an unspecified body", async (status) => {
    const failure = { status, body: "unexpected" }; vi.mocked(api).mockRejectedValue(failure);
    await expect(service.list(scope)).rejects.toEqual(failure);
    expect(manufacturerPointError(failure)).toBeTruthy();
  });
  it("handles network errors without status or JSON", () => expect(manufacturerPointError(new Error("network"))).toContain("request failed"));
});

it("shows backend field and address validation details", () => {
  expect(manufacturerPointError({ status: 400, body: { message: "Overlapping physical point address", errors: { protocolRef: "Reserved by legacy temperature" } } })).toContain("Reserved by legacy temperature");
});
