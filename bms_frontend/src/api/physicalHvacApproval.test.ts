import { beforeEach, describe, expect, it, vi } from "vitest";
import { keycloak } from "@/keycloak";
import { api } from "./http";
import { BmsApi } from "./bms";
vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: vi.fn() } }));
const scope = { tenantId: "t/a", siteId: "s b", hvacId: "hvac", commandId: "c?" };
const response = { ...scope, protocol: "MODBUS_RTU", commandType: "SET_ON_OFF", status: "PENDING" };
beforeEach(() => { vi.resetAllMocks(); keycloak.authenticated = true; vi.mocked(keycloak.hasRealmRole).mockImplementation(role => role === "ADMIN"); vi.mocked(api).mockResolvedValue(response); });
describe("physical approval API", () => {
  it.each(["ADMIN", "BMS_ADMIN"])("allows %s with exact encoded bodyless POST", async role => {
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    expect(await BmsApi.approvePhysicalHvacCommand(scope)).toEqual(response);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/admin/tenants/t%2Fa/sites/s%20b/physical/commands/c%3F/approval", { method: "POST", handle403Redirect: false });
  });
  it.each(["ROOT_ADMIN", "SITE_MANAGER", "TECHNICIAN", "anonymous"])("denies %s before request", async role => {
    keycloak.authenticated = role !== "anonymous"; vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    await expect(BmsApi.approvePhysicalHvacCommand(scope)).rejects.toEqual({ status: 403 }); expect(api).not.toHaveBeenCalled();
  });
  it.each(["tenantId", "siteId", "hvacId", "commandId"])("rejects missing scope %s", async field => {
    await expect(BmsApi.approvePhysicalHvacCommand({ ...scope, [field]: "" })).rejects.toThrow("Invalid approval scope"); expect(api).not.toHaveBeenCalled();
  });
  it.each(["tenantId", "siteId", "hvacId", "commandId"])("rejects mismatched response %s", async field => {
    vi.mocked(api).mockResolvedValue({ ...response, [field]: "other" });
    await expect(BmsApi.approvePhysicalHvacCommand(scope)).rejects.toThrow("could not be confirmed"); expect(api).toHaveBeenCalledTimes(1);
  });
  it.each([null, { ...response, protocol: "SIMULATOR" }, { ...response, protocol: "UNKNOWN" }, { ...response, status: null }])("rejects invalid response", async row => {
    vi.mocked(api).mockResolvedValue(row); await expect(BmsApi.approvePhysicalHvacCommand(scope)).rejects.toThrow("could not be confirmed");
  });
  it.each([401, 403, 409, 500])("sanitizes HTTP %s without retrying", async status => {
    vi.mocked(api).mockRejectedValue({ status, message: "private-error", body: "private-error" });
    try { await BmsApi.approvePhysicalHvacCommand(scope); throw new Error("Expected rejection"); }
    catch (error) { expect(error).toMatchObject({ status }); expect(JSON.stringify(error)).not.toContain("private-error"); }
    expect(api).toHaveBeenCalledTimes(1);
  });
});
