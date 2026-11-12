import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { deleteDiscoveredDevice, updateDiscoveredDevice, discoveredDeviceError } from "./discoveredDevices";
const session = vi.hoisted(() => ({ authenticated: true, role: "ADMIN" }));
vi.mock("../keycloak", () => ({ keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: (role: string) => role === session.role } }));
vi.mock("./http", () => ({ api: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); session.authenticated = true; session.role = "ADMIN"; });
describe("discovered-device management API", () => {
  it.each(["ADMIN", "ROOT_ADMIN"])("sends only allowed metadata for %s", async role => {
    session.role = role;
    await updateDiscoveredDevice("t/a", "s/b", "d/c", { adminDisplayName: "Override", adminDescription: "Description", expectedMetadataVersion: 2, protocol: "BAD" } as Parameters<typeof updateDiscoveredDevice>[3]);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/admin/tenants/t%2Fa/sites/s%2Fb/hvac-device-mapping/discovered-devices/d%2Fc", {
      method: "PUT", handle403Redirect: false,
      body: JSON.stringify({ adminDisplayName: "Override", adminDescription: "Description", expectedMetadataVersion: 2 }),
    });
  });
  it("uses the opaque scoped record ID and version query for deletion", async () => {
    await deleteDiscoveredDevice("t", "s", "record/1", 0);
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/admin/tenants/t/sites/s/hvac-device-mapping/discovered-devices/record%2F1?expectedMetadataVersion=0", { method: "DELETE", handle403Redirect: false });
  });
  it.each(["BMS_ADMIN", "TECHNICIAN"])("rejects unauthorized %s", async role => {
    session.role = role;
    await expect(deleteDiscoveredDevice("t", "s", "d", 1)).rejects.toMatchObject({ status: 403 });
    expect(api).not.toHaveBeenCalled();
  });
  it("rejects missing versions and unauthenticated callers", async () => {
    await expect(deleteDiscoveredDevice("t", "s", "d", NaN)).rejects.toMatchObject({ status: 400 });
    session.authenticated = false;
    await expect(deleteDiscoveredDevice("t", "s", "d", 1)).rejects.toMatchObject({ status: 403 });
    expect(api).not.toHaveBeenCalled();
  });
  it.each([400, 401, 403, 404, 409])("explains HTTP %s", status => {
    expect(discoveredDeviceError({ status })).toMatch(/Invalid|session|authorized|not found|protected dependencies/);
  });
});
