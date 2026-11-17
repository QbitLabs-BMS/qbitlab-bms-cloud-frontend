import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { keycloak } from "@/keycloak";
import { BmsApi, type PhysicalHvacCommandRequest } from "./bms";
vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: vi.fn() } }));
const point = "44444444-4444-4444-8444-444444444444";
const on: PhysicalHvacCommandRequest = { commandType: "SET_ON_OFF", payload: { value: false }, physicalIdempotencyKey: "example-onoff-0001" };
const response = { commandId: "command", tenantId: "t/a", siteId: "s b", hvacId: "hvac", commandType: "SET_ON_OFF", status: "PENDING" };
const submit = (req: PhysicalHvacCommandRequest = on) => BmsApi.createReadableHvacCommand("t/a", "s b", "hvac", req);
beforeEach(() => { vi.resetAllMocks(); keycloak.authenticated = true; vi.mocked(keycloak.hasRealmRole).mockImplementation(role => role === "ADMIN"); vi.mocked(api).mockResolvedValue(response); });
describe("physical command submission contract", () => {
  it.each(["ADMIN", "BMS_ADMIN"])("allows %s with encoded scope and exact Modbus ON/OFF body", async role => {
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    expect(await submit()).toEqual(response);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/tenants/t%2Fa/sites/s%20b/hvacs/hvac/commands", {
      method: "POST", body: JSON.stringify(on), headers: { "Content-Type": "application/json" }, handle403Redirect: false,
    });
  });
  it("preserves a BACnet point ID without sending browser-derived transport or authority fields", async () => {
    const req = { ...on, physicalPointId: point, protocol: "BACNET", externalDeviceId: "device", edgeSecret: "fixture-only", generationId: "ignore", mappingVersion: 5 };
    await submit(req);
    const options = vi.mocked(api).mock.calls[0][1]!;
    expect(JSON.parse(options.body as string)).toEqual({ ...on, physicalPointId: point });
  });
  it("sends exact setpoint value and point ID without Simulator bounds", async () => {
    const req: PhysicalHvacCommandRequest = { commandType: "SET_SETPOINT", payload: { value: 45 }, physicalPointId: point, physicalIdempotencyKey: "example-setpoint-0001" };
    vi.mocked(api).mockResolvedValue({ ...response, commandType: req.commandType });
    await submit(req);
    expect(JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string)).toEqual(req);
  });
  it.each(["ROOT_ADMIN", "SITE_MANAGER", "TECHNICIAN", "anonymous"])("denies %s without posting", async role => {
    keycloak.authenticated = role !== "anonymous";
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    await expect(submit()).rejects.toEqual({ status: 403 }); expect(api).not.toHaveBeenCalled();
  });
  it.each([
    { ...on, physicalIdempotencyKey: "" }, { ...on, payload: { value: 1 } },
    { ...on, physicalPointId: "bad" }, { ...on, commandType: "SET_SETPOINT", payload: { value: 21 } },
    { ...on, commandType: "SET_SETPOINT", payload: { value: NaN }, physicalPointId: point },
  ])("rejects malformed requests without posting", async req => {
    await expect(submit(req as PhysicalHvacCommandRequest)).rejects.toThrow("Invalid"); expect(api).not.toHaveBeenCalled();
  });
  it.each(["tenantId", "siteId", "hvacId", "commandType", "status"])("rejects mismatched response %s", async field => {
    vi.mocked(api).mockResolvedValue({ ...response, [field]: "other" });
    await expect(submit()).rejects.toThrow("could not be confirmed"); expect(api).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 409, 500])("sanitizes HTTP %s without retrying or replacing the idempotency key", async status => {
    vi.mocked(api).mockRejectedValue({ status, body: "sensitive-error", message: "sensitive-error" });
    await expect(submit()).rejects.toMatchObject({ status });
    expect(api).toHaveBeenCalledTimes(1);
    expect(JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string).physicalIdempotencyKey).toBe(on.physicalIdempotencyKey);
    try { await submit(); } catch (error) { expect(JSON.stringify(error)).not.toContain("sensitive-error"); }
  });
});

it.each(["COMPLETED", "UNKNOWN", "UNCERTAIN", undefined])("does not accept %s as a successful physical submission", async status => {
  vi.mocked(api).mockResolvedValue({ ...response, status });
  await expect(submit()).rejects.toThrow("could not be confirmed");
  expect(api).toHaveBeenCalledTimes(1);
});

describe("physical fan-speed API contract", () => {
  const fan: PhysicalHvacCommandRequest = { commandType: "SET_FAN_SPEED", payload: { value: 123.5 }, physicalPointId: point, physicalIdempotencyKey: "fan-speed-test-key" };
  it.each(["ADMIN", "BMS_ADMIN"])("sends exact scoped numeric request for %s without universal limits", async role => {
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    vi.mocked(api).mockResolvedValue({ ...response, commandType: "SET_FAN_SPEED" });
    await submit(fan);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/tenants/t%2Fa/sites/s%20b/hvacs/hvac/commands", {
      method: "POST", body: JSON.stringify(fan), headers: { "Content-Type": "application/json" }, handle403Redirect: false,
    });
  });
  it.each([
    { ...fan, physicalPointId: undefined }, { ...fan, physicalPointId: "bad" }, { ...fan, physicalIdempotencyKey: "" },
    { ...fan, payload: { value: NaN } }, { ...fan, payload: { value: Infinity } }, { ...fan, payload: { value: "high" } },
  ])("rejects missing point/key or nonnumeric value", async req => {
    await expect(submit(req as PhysicalHvacCommandRequest)).rejects.toThrow("Invalid"); expect(api).not.toHaveBeenCalled();
  });
  it.each(["ROOT_ADMIN", "SITE_MANAGER", "TECHNICIAN"])("denies fan-speed submission for %s", async role => {
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    await expect(submit(fan)).rejects.toEqual({ status: 403 }); expect(api).not.toHaveBeenCalled();
  });
  it("does not retry an ambiguous fan-speed failure or replace its key", async () => {
    vi.mocked(api).mockRejectedValue({ status: 500, body: "private-error" });
    await expect(submit(fan)).rejects.toMatchObject({ status: 500 });
    expect(api).toHaveBeenCalledTimes(1);
    expect(JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string)).toEqual(fan);
  });
});

describe("physical vendor-point API contract", () => {
  const vendor: PhysicalHvacCommandRequest = { commandType: "SET_VENDOR_POINT", payload: { value: 456.25 }, physicalPointId: point, physicalIdempotencyKey: "vendor-point-test-key" };
  it.each(["ADMIN", "BMS_ADMIN"])("sends exact %s vendor request through existing endpoint", async role => {
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    vi.mocked(api).mockResolvedValue({ ...response, commandType: "SET_VENDOR_POINT" });
    await submit(vendor);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/tenants/t%2Fa/sites/s%20b/hvacs/hvac/commands", {
      method: "POST", body: JSON.stringify(vendor), headers: { "Content-Type": "application/json" }, handle403Redirect: false,
    });
  });
  it.each([{ ...vendor, physicalPointId: undefined }, { ...vendor, physicalPointId: "bad" }, { ...vendor, payload: { value: NaN } }, { ...vendor, physicalIdempotencyKey: "" }])("rejects invalid vendor requests", async req => {
    await expect(submit(req as PhysicalHvacCommandRequest)).rejects.toThrow("Invalid"); expect(api).not.toHaveBeenCalled();
  });
});
