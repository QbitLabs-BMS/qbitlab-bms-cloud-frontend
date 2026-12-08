import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { keycloak } from "../keycloak";
import { createR1DemoCommand, requestR1State } from "./r1Demo";
vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("../keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: vi.fn() } }));
const id = "5172fff5-4857-11f1-98be-9ae775ca2678";
const activationId = "6172fff5-4857-11f1-98be-9ae775ca2678";
const state = { edgeControllerId: id, edgeKey: "test-key", epoch: 2, mode: "DEMO", gateState: "OPEN", activationId };
beforeEach(() => { vi.clearAllMocks(); keycloak.authenticated = true; vi.mocked(keycloak.hasRealmRole).mockReturnValue(true); });
describe("R1 DEMO API", () => {
  it.each(["state", "demo/activate", "demo/close"] as const)("uses the bodyless HTTPS %s contract and drops unexpected material", async (action) => {
    const wire = action === "demo/close" ? { ...state, gateState: "CLOSED", activationId: undefined } : state;
    vi.mocked(api).mockResolvedValue({ ...wire, r1Secret: "synthetic-never-retained" });
    const result = await requestR1State("tenant/id", "site", action);
    expect(result).not.toHaveProperty("r1Secret");
    expect(result.activationId).toBe(wire.activationId ?? null);
    expect(api).toHaveBeenCalledExactlyOnceWith(`/api/admin/tenants/tenant%2Fid/sites/site/edge-controller/r1-credential/${action}`,
      { method: action === "state" ? "GET" : "POST", requireHttps: true, handle403Redirect: false });
  });
  it.each(["ADMIN", "BMS_ADMIN", "TECHNICIAN", "SITE_MANAGER", "FACILITY_MANAGER", "logged-out"])("denies %s", async (role) => {
    keycloak.authenticated = role !== "logged-out";
    vi.mocked(keycloak.hasRealmRole).mockReturnValue(false);
    await expect(requestR1State("t", "s")).rejects.toThrow("ROOT_ADMIN");
    await expect(createR1DemoCommand("t", "s", { activationId, hvacId: id, commandType: "SET_ON_OFF", payload: { value: true } })).rejects.toThrow("ROOT_ADMIN");
    expect(api).not.toHaveBeenCalled();
  });
  it.each([true, false, 16, 30])("sends only the verified command payload (%s) with a UTC deadline", async (value) => {
    vi.mocked(api).mockImplementation(async (_path, options) => {
      const body = JSON.parse(options!.body as string);
      expect(body).toEqual({ activationId, hvacId: id, commandType: typeof value === "boolean" ? "SET_ON_OFF" : "SET_SETPOINT", payload: { value }, executionDeadlineUtc: expect.any(String) });
      expect(body.executionDeadlineUtc).toMatch(/Z$/);
      expect(Date.parse(body.executionDeadlineUtc) - Date.now()).toBeGreaterThan(110_000);
      expect(Date.parse(body.executionDeadlineUtc) - Date.now()).toBeLessThanOrEqual(120_000);
      return { commandId: id, activationId, status: "PENDING", executionDeadlineUtc: body.executionDeadlineUtc };
    });
    const command = typeof value === "boolean" ? { commandType: "SET_ON_OFF" as const, payload: { value } } : { commandType: "SET_SETPOINT" as const, payload: { value } };
    await expect(createR1DemoCommand("t", "s", { ...command, activationId, hvacId: id })).resolves.toMatchObject({ commandId: id, status: "PENDING" });
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/admin/tenants/t/sites/s/r1-demo-commands", expect.objectContaining({ requireHttps: true, method: "POST", handle403Redirect: false }));
  });
  it.each(["RESTART_HVAC", "SIMULATE_FAULT", "CLEAR_FAULT"] as const)("sends %s through R1 with an empty payload", async commandType => {
    vi.mocked(api).mockImplementation(async (_path, options) => {
      const body = JSON.parse(options!.body as string);
      expect(body.commandType).toBe(commandType);
      expect(body.payload).toEqual({});
      return { commandId: id, activationId, status: "PENDING", executionDeadlineUtc: body.executionDeadlineUtc };
    });
    await expect(createR1DemoCommand("t", "s", { activationId, hvacId: id, commandType, payload: {} }))
      .resolves.toMatchObject({ status: "PENDING" });
  });
  it("confirms the same UTC instant and rejects a genuinely changed deadline", async () => {
    const request = { activationId, hvacId: id, commandType: "SET_ON_OFF" as const, payload: { value: true } };
    vi.mocked(api).mockImplementationOnce(async (_path, options) => {
      const body = JSON.parse(options!.body as string);
      return { commandId: id, activationId, status: "PENDING",
        executionDeadlineUtc: body.executionDeadlineUtc.replace("Z", "+00:00") };
    });
    await expect(createR1DemoCommand("t", "s", request)).resolves.toMatchObject({ status: "PENDING" });
    vi.mocked(api).mockImplementationOnce(async (_path, options) => {
      const body = JSON.parse(options!.body as string);
      return { commandId: id, activationId, status: "PENDING",
        executionDeadlineUtc: new Date(Date.parse(body.executionDeadlineUtc) + 1000).toISOString() };
    });
    await expect(createR1DemoCommand("t", "s", request)).rejects.toThrow("Check history");
    expect(api).toHaveBeenCalledTimes(2);
  });
  it.each([NaN, Infinity, 15, 31])("rejects invalid setpoint %s before request", async (value) => {
    await expect(createR1DemoCommand("t", "s", { activationId, hvacId: id, commandType: "SET_SETPOINT", payload: { value } })).rejects.toThrow("Invalid");
    expect(api).not.toHaveBeenCalled();
  });
  it("rejects malformed activation responses without retry", async () => {
    vi.mocked(api).mockResolvedValue({ ...state, activationId: undefined });
    await expect(requestR1State("t", "s", "demo/activate")).rejects.toThrow("could not be confirmed");
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("sanitizes failed or malformed commands without retry", async () => {
    vi.mocked(api).mockResolvedValue({ secret: "synthetic" });
    await expect(createR1DemoCommand("t", "s", { activationId, hvacId: id, commandType: "SET_ON_OFF", payload: { value: true } })).rejects.toThrow("Check history");
    expect(api).toHaveBeenCalledTimes(1);
  });
});
