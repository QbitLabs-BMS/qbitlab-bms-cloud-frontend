import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { keycloak } from "../keycloak";
import { createPhysicalExecutionSession, getPhysicalExecutionStatus, setPhysicalExecution } from "./physicalExecution";
vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("../keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: vi.fn() } }));
const scope = { tenantId: "t/a", siteId: "s b", edgeControllerId: "e?" };
const status = { ...scope, requestedEnabled: true, backendEligible: false, eligibilityScope: "BACKEND_PREFLIGHT_ONLY", blockingGates: ["GATE"] };
const base = "/api/admin/tenants/t%2Fa/sites/s%20b/edge-assignments/e%3F/physical-execution";
beforeEach(() => { vi.resetAllMocks(); keycloak.authenticated = true; vi.mocked(keycloak.hasRealmRole).mockReturnValue(true); vi.mocked(api).mockResolvedValue(status); });
describe("physical execution API", () => {
  it("uses a scoped authenticated no-store status GET", async () => {
    expect(await getPhysicalExecutionStatus(scope)).toEqual(status);
    expect(api).toHaveBeenCalledWith(base, { handle403Redirect: false, headers: { "Cache-Control": "no-store" } });
  });
  it.each([true, false])("uses explicit bodyless PUT %s", async enabled => {
    await setPhysicalExecution(scope, enabled);
    expect(api).toHaveBeenCalledWith(`${base}/${enabled ? "enable" : "disable"}`, { method: "PUT", handle403Redirect: false });
  });
  it.each(["ADMIN", "BMS_ADMIN", "anonymous"])("rejects mutations for %s without requests", async role => {
    vi.mocked(keycloak.hasRealmRole).mockImplementation(name => name === role);
    keycloak.authenticated = role !== "anonymous";
    await expect(setPhysicalExecution(scope, true)).rejects.toEqual({ status: 403 });
    await expect(createPhysicalExecutionSession(scope)).rejects.toEqual({ status: 403 });
    expect(api).not.toHaveBeenCalled();
  });
  it.each([
    { tenantId: "other" }, { siteId: "other" }, { edgeControllerId: "other" },
    { requestedEnabled: "true" }, { backendEligible: null }, { eligibilityScope: "READY" }, { blockingGates: [{}] },
  ])("rejects invalid or mismatched status %j", async patch => {
    vi.mocked(api).mockResolvedValue({ ...status, ...patch });
    await expect(getPhysicalExecutionStatus(scope)).rejects.toThrow("Invalid");
  });
  it("creates only session metadata and strips unrelated fields", async () => {
    const session = { ...scope, generationId: "12345678-1234-1234-1234-123456789abc", credentialEpoch: 1 };
    vi.mocked(api).mockResolvedValue({ ...session, edgeSecret: "never-render" });
    expect(await createPhysicalExecutionSession(scope)).toEqual(session);
    expect(api).toHaveBeenCalledWith(`${base}/session`, { method: "POST", handle403Redirect: false });
  });
  it.each([{ generationId: "bad" }, { credentialEpoch: 0 }, { credentialEpoch: 1.5 }, { siteId: "other" }])("validates session %j", async patch => {
    vi.mocked(api).mockResolvedValue({ ...scope, generationId: "12345678-1234-1234-1234-123456789abc", credentialEpoch: 1, ...patch });
    await expect(createPhysicalExecutionSession(scope)).rejects.toThrow("Invalid");
  });
});
