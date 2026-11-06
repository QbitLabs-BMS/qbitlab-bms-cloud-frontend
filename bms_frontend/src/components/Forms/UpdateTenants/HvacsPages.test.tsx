import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { BmsApi } from "@/api/bms";
import HvacsPages from "./HvacsPages";

const auth = vi.hoisted(() => ({ authenticated: true, roles: [] as string[] }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => auth.roles.includes(role),
} }));
vi.mock("@/api/bms", () => ({ BmsApi: { getHvacsByTenantSite: vi.fn() } }));
vi.mock("./UpdateHvacModal", () => ({ default: () => null }));
vi.mock("./ConfirmDeleteHvacModal", () => ({ default: () => null }));

const tenantId = "045f186d-dfc5-49a9-861e-97e0fd22a4df";
const siteId = "2e147972-3dc5-416e-bd34-5893f2a7a800";

beforeEach(() => {
  vi.clearAllMocks();
  auth.authenticated = true;
  auth.roles = [];
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([
    { hvacId: "hvac", hvacName: "HVAC-MO", protocol: "SIMULATOR" },
  ] as Awaited<ReturnType<typeof BmsApi.getHvacsByTenantSite>>);
});
afterEach(cleanup);

async function showListing() {
  render(<MemoryRouter initialEntries={[`/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs`]}>
    <Routes>
      <Route path="/admin/tenants/query/:tenantId/sites/:siteId/hvacs" element={<HvacsPages />} />
      <Route path={`/admin/tenants/${tenantId}/sites/${siteId}/edge-controller`} element={<p>Scoped Edge Controller setup</p>} />
    </Routes>
  </MemoryRouter>);
  await screen.findByText("HVAC-MO");
}

describe("HVAC listing Edge Controller navigation", () => {
  it.each(["ROOT_ADMIN", "ADMIN", "BMS_ADMIN"])("allows authenticated %s and preserves route scope", async (role) => {
    auth.roles = [role];
    await showListing();
    expect(screen.getByRole("heading", { name: "HVAC Units" })).toBeVisible();
    expect(screen.getByText("SIMULATOR")).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Delete" })).toBeVisible();
    expect(BmsApi.getHvacsByTenantSite).toHaveBeenCalledExactlyOnceWith(tenantId, siteId);
    fireEvent.click(screen.getByRole("button", { name: "Edge Controller" }));
    expect(await screen.findByText("Scoped Edge Controller setup")).toBeVisible();
  });

  it.each(["TECHNICIAN", "SITE_MANAGER", "FACILITY_MANAGER", "ROLE_ROOT_ADMIN", "unknown"])(
    "hides the new button for %s", async (role) => {
      auth.roles = [role];
      await showListing();
      expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
      expect(screen.getByText("SIMULATOR")).toBeVisible();
    },
  );

  it("hides the button without a recognized realm role", async () => {
    await showListing();
    expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
  });

  it("requires authentication even when all allowed roles are present", async () => {
    auth.authenticated = false;
    auth.roles = ["ROOT_ADMIN", "ADMIN", "BMS_ADMIN"];
    await showListing();
    expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
  });
});
