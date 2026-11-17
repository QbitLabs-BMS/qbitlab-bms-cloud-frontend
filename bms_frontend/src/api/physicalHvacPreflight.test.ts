import { beforeEach, describe, expect, it, vi } from "vitest";
import { keycloak } from "@/keycloak";
import { api } from "./http";
import { preflightPhysicalHvacCommand, type PhysicalPreflightRequest } from "./physicalHvacPreflight";
vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: vi.fn() } }));
const scope = { tenantId: "t/a", siteId: "s b", hvacId: "h?" };
const point = "44444444-4444-4444-8444-444444444444";
const request: PhysicalPreflightRequest = { commandType: "SET_ON_OFF", value: false };
const eligible = { eligible: true, physicalPointId: null, minValue: null, maxValue: null, engineeringUnit: null, blockingReasons: [], advisory: true, equipmentReadinessEstablished: false };
beforeEach(() => { vi.resetAllMocks(); keycloak.authenticated = true; vi.mocked(keycloak.hasRealmRole).mockImplementation(role => role === "ADMIN"); vi.mocked(api).mockResolvedValue(eligible); });
describe("physical preflight verified envelope", () => {
  it.each(["ADMIN", "BMS_ADMIN"])("posts exact scoped no-store request for %s", async role => {
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    expect(await preflightPhysicalHvacCommand(scope, request)).toEqual(eligible);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/admin/tenants/t%2Fa/sites/s%20b/hvacs/h%3F/physical/commands/preflight", {
      method: "POST", handle403Redirect: false, headers: { "Cache-Control": "no-store" }, body: JSON.stringify(request),
    });
  });
  it.each(["ROOT_ADMIN", "SITE_MANAGER", "TECHNICIAN", "anonymous"])("denies %s before requesting", async role => {
    keycloak.authenticated = role !== "anonymous"; vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    await expect(preflightPhysicalHvacCommand(scope, request)).rejects.toMatchObject({ status: 403 }); expect(api).not.toHaveBeenCalled();
  });
  it.each([null, point])("accepts backend ON/OFF point identity %s without synthesizing one", async physicalPointId => {
    vi.mocked(api).mockResolvedValue({ ...eligible, physicalPointId });
    expect((await preflightPhysicalHvacCommand(scope, request)).physicalPointId).toBe(physicalPointId);
  });
  it("uses only the exact current setpoint without applying Simulator limits", async () => {
    vi.mocked(api).mockResolvedValue({ ...eligible, physicalPointId: point, minValue: 35, maxValue: 60, engineeringUnit: "°C", secret: "fixture-only" });
    const result = await preflightPhysicalHvacCommand(scope, { commandType: "SET_SETPOINT", value: 45 });
    expect(JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string)).toEqual({ commandType: "SET_SETPOINT", value: 45 });
    expect(result).not.toHaveProperty("secret");
  });
  it("accepts unknown string reason codes without a closed enum", async () => {
    const opaqueEntry = "UNKNOWN_FUTURE_REASON";
    vi.mocked(api).mockResolvedValue({ ...eligible, eligible: false, blockingReasons: [opaqueEntry] });
    expect((await preflightPhysicalHvacCommand(scope, request)).blockingReasons).toEqual([opaqueEntry]);
  });
  it.each([
    null, {}, { ...eligible, eligible: "true" }, { ...eligible, advisory: false },
    { ...eligible, equipmentReadinessEstablished: true }, { ...eligible, blockingReasons: {} },
    { ...eligible, physicalPointId: "bad" }, { ...eligible, minValue: NaN },
    { ...eligible, maxValue: Infinity }, { ...eligible, minValue: 50, maxValue: 10 },
    { ...eligible, engineeringUnit: {} }, { ...eligible, eligible: false, blockingReasons: [null] }, { ...eligible, eligible: false, blockingReasons: [{}] }, { ...eligible, blockingReasons: null }, { ...eligible, blockingReasons: ["unverified"] },
  ])("rejects malformed or inconsistent envelope", async response => {
    vi.mocked(api).mockResolvedValue(response);
    await expect(preflightPhysicalHvacCommand(scope, request)).rejects.toThrow("Invalid physical preflight response");
  });
  it.each([
    { physicalPointId: null }, { physicalPointId: point, minValue: 30 }, { physicalPointId: point, maxValue: 10 },
  ])("rejects eligible setpoint without usable point/limits", async patch => {
    vi.mocked(api).mockResolvedValue({ ...eligible, ...patch });
    await expect(preflightPhysicalHvacCommand(scope, { commandType: "SET_SETPOINT", value: 22 })).rejects.toThrow("Invalid");
  });
  it.each([401, 403, 409, 500])("sanitizes HTTP %s without retrying or submitting", async status => {
    vi.mocked(api).mockRejectedValue({ status, message: "private-error", body: "private-error" });
    try { await preflightPhysicalHvacCommand(scope, request); throw new Error("Expected rejection"); }
    catch (error) { expect(error).toMatchObject({ status }); expect(JSON.stringify(error)).not.toContain("private-error"); }
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("rejects nonfinite values and missing scope before requesting", async () => {
    await expect(preflightPhysicalHvacCommand(scope, { commandType: "SET_SETPOINT", value: NaN })).rejects.toThrow("Invalid");
    await expect(preflightPhysicalHvacCommand({ ...scope, hvacId: "" }, request)).rejects.toThrow("Invalid");
    expect(api).not.toHaveBeenCalled();
  });
});

describe("physical extended numeric preflight", () => {
  it.each(["SET_FAN_SPEED", "SET_VENDOR_POINT"] as const)("posts exact %s request and uses returned units/limits", async commandType => {
    const request = commandType === "SET_VENDOR_POINT" ? { commandType, value: 123.5, physicalPointId: point } : { commandType, value: 123.5 };
    vi.mocked(api).mockResolvedValue({ ...eligible, physicalPointId: point, minValue: 100, maxValue: 200, engineeringUnit: "rpm" });
    const result = await preflightPhysicalHvacCommand(scope, request);
    expect(JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string)).toEqual(request);
    expect(result).toMatchObject({ physicalPointId: point, minValue: 100, maxValue: 200, engineeringUnit: "rpm" });
  });
  it.each(["SET_FAN_SPEED", "SET_VENDOR_POINT"] as const)("rejects eligible %s without returned qualified ID", async commandType => {
    const request = commandType === "SET_VENDOR_POINT" ? { commandType, value: 22, physicalPointId: point } : { commandType, value: 22 };
    await expect(preflightPhysicalHvacCommand(scope, request)).rejects.toThrow("Invalid");
  });
  it("rejects a vendor-point response substituting another qualified point", async () => {
    vi.mocked(api).mockResolvedValue({ ...eligible, physicalPointId: "55555555-5555-4555-8555-555555555555" });
    await expect(preflightPhysicalHvacCommand(scope, { commandType: "SET_VENDOR_POINT", value: 22, physicalPointId: point })).rejects.toThrow("Invalid");
  });
  it.each(["", "not-a-point"])("rejects missing or malformed vendor-point identity %s before POST", async physicalPointId => {
    await expect(preflightPhysicalHvacCommand(scope, { commandType: "SET_VENDOR_POINT", value: 22, physicalPointId })).rejects.toThrow("Invalid"); expect(api).not.toHaveBeenCalled();
  });
  it.each(["SET_FAN_SPEED", "SET_VENDOR_POINT"] as const)("rejects %s value outside returned limits", async commandType => {
    vi.mocked(api).mockResolvedValue({ ...eligible, physicalPointId: point, minValue: 50, maxValue: 100 });
    const request = commandType === "SET_VENDOR_POINT" ? { commandType, value: 22, physicalPointId: point } : { commandType, value: 22 };
    await expect(preflightPhysicalHvacCommand(scope, request)).rejects.toThrow("Invalid");
  });
});
