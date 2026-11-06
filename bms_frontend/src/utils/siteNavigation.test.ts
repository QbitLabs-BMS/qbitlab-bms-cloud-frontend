import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasNavigationRole, hvacReturn, sitesParent } from "./siteNavigation";

const auth = vi.hoisted(() => ({ authenticated: true, roles: [] as string[] }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => auth.roles.includes(role),
} }));
beforeEach(() => { auth.authenticated = true; auth.roles = ["BMS_ADMIN"]; });

describe("permission-compatible scoped navigation", () => {
  it("uses explicit Sites parents for admin and user contexts", () => {
    expect(sitesParent("t", true).path).toBe("/admin/tenants/query/t/sites");
    expect(sitesParent("t").path).toBe("/user/tenants/t/sites");
  });
  it("accepts a same-scope admin list and retains the selected HVAC", () => {
    expect(hvacReturn("t", "s", "h", "/admin/tenants/query/t/sites/s/hvacs?hvacId=h").path)
      .toBe("/admin/tenants/query/t/sites/s/hvacs?hvacId=h");
  });
  it("retains the device mapping parent when entered from device mapping", () => {
    expect(hvacReturn("t", "s", "h", "/admin/tenants/t/sites/s/hvac-device-mapping").path)
      .toBe("/admin/tenants/t/sites/s/hvac-device-mapping");
  });
  it.each([
    "https://evil.test/user/tenants/t/sites/s/hvacs", "//evil.test/",
    "/user/tenants/other/sites/s/hvacs", "/user/tenants/t/sites/other/hvacs",
    "/user/tenants/t/sites/s/hvacs?hvacId=other", "/user/tenants/t/sites/s/hvacs?next=https://evil.test",
    "/user/tenants/t/sites/s/hvacs#other", "/user/tenants/t/sites/s/hvacs/../energy",
  ])("rejects an untrusted return route: %s", (requested) => {
    expect(hvacReturn("t", "s", "h", requested).path).toBe("/user/tenants/t/sites/s/hvacs?hvacId=h");
  });
  it("does not send technicians to admin-only pages", () => {
    auth.roles = ["TECHNICIAN"];
    expect(hvacReturn("t", "s", "h", "/admin/tenants/t/sites/s/hvac-device-mapping").path)
      .toBe("/user/tenants/t/sites/s/hvacs?hvacId=h");
  });
  it("uses Dashboard for SITE_MANAGER instead of forbidden HVAC or Sites pages", () => {
    auth.roles = ["SITE_MANAGER"];
    expect(hvacReturn("t", "s", "h", "/user/tenants/t/sites/s/hvacs").path).toBe("/dashboard");
    expect(sitesParent("t", true).path).toBe("/dashboard");
  });
  it("does not invent ROOT_ADMIN inheritance for other routes", () => {
    auth.roles = ["ROOT_ADMIN"];
    expect(hasNavigationRole("ADMIN", "BMS_ADMIN")).toBe(false);
    expect(hvacReturn("t", "s", "h").path).toBe("/access-denied");
  });
  it("requires authentication", () => {
    auth.authenticated = false;
    expect(hasNavigationRole("BMS_ADMIN")).toBe(false);
    expect(sitesParent("t").path).toBe("/access-denied");
  });
});
