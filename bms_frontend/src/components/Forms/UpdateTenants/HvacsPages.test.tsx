import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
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

function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}{location.search}</output>; }

async function showListing(query = "") {
  render(<MemoryRouter initialEntries={[`/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs${query}`]}>
    <Location /><Routes>
      <Route path="/admin/tenants/query/:tenantId/sites/:siteId/hvacs" element={<HvacsPages />} />
      <Route path={`/admin/tenants/query/${tenantId}/sites`} element={<p>Scoped Sites parent</p>} />
      <Route path="*" element={null} />
    </Routes>
  </MemoryRouter>);
  await screen.findByText("HVAC-MO");
}

describe("HVAC listing navigation", () => {
  it.each(["ROOT_ADMIN", "ADMIN", "BMS_ADMIN"])("keeps site-level Edge management out of the HVAC listing for %s", async (role) => {
    auth.roles = [role];
    await showListing();
    expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
    expect(screen.getByText("SIMULATOR")).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Delete" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Monitoring & Details" })).toBeVisible();
  });
  it("returns to the current tenant's sites on direct entry", async () => {
    await showListing();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("Scoped Sites parent")).toBeInTheDocument();
  });
  it("identifies the HVAC requested by Details and retains its existing edit action", async () => {
    await showListing("?hvacId=hvac");
    expect(screen.getByText("HVAC-MO").closest(".ring-2")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
  });
  it("links Fault Mapping with all scope parameters and a scoped return", async () => {
    await showListing();
    fireEvent.click(screen.getByRole("button", { name: "Fault Mapping" }));
    const destination = new URL(screen.getByTestId("location").textContent!, "https://test.invalid");
    expect(destination.pathname).toBe(`/tenants/${tenantId}/sites/${siteId}/hvacs/hvac/fault-mapping`);
    expect(destination.searchParams.get("returnTo")).toBe(`/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs?hvacId=hvac`);
  });
});
