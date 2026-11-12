import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { setProductionSite } from "./productionSite";
const session = vi.hoisted(() => ({ authenticated: true, role: "ADMIN" }));
vi.mock("../keycloak", () => ({ keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: (role: string) => role === session.role } }));
vi.mock("./http", () => ({ api: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); session.authenticated = true; session.role = "ADMIN"; });
describe("PRODUCTION selection API", () => {
  it.each(["ADMIN", "ROOT_ADMIN"])("uses the authenticated client with scoped encoded identifiers for %s", async role => {
    session.role = role;
    await setProductionSite("tenant/a", "site/b", "edge/c");
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/admin/tenants/tenant%2Fa/sites/site%2Fb/edge-assignments/edge%2Fc/production-site", { method: "PUT", handle403Redirect: false });
  });
  it.each(["BMS_ADMIN", "TECHNICIAN", "SITE_MANAGER"])("rejects %s before requesting", async role => {
    session.role = role;
    await expect(setProductionSite("t", "s", "e")).rejects.toMatchObject({ status: 403 });
    expect(api).not.toHaveBeenCalled();
  });
  it("rejects an unauthenticated administrator", async () => {
    session.authenticated = false;
    await expect(setProductionSite("t", "s", "e")).rejects.toMatchObject({ status: 403 });
    expect(api).not.toHaveBeenCalled();
  });
});
