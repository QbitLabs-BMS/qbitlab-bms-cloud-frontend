import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { useEffect, useRef, type ReactNode } from "react";
import { BmsApi } from "@/api/bms";
import { publishHvacLifecycleChange } from "@/utils/hvacLifecycle";
import SiteHvacDetailsPage from "./SiteHvacDetailsPage";

const auth = vi.hoisted(() => ({ authenticated: true, root: false, roles: [] as string[] }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => (role === "ROOT_ADMIN" && auth.root) || auth.roles.includes(role),
} }));
vi.mock("@/api/bms", () => ({ BmsApi: { getCurrentUser: vi.fn(), getHvacsByTenantSite: vi.fn(), getReadableSiteEdgeAssignment: vi.fn() } }));
vi.mock("react-intersection-observer", () => ({ useInView: () => ({ ref: () => {}, inView: true }) }));
vi.mock("framer-motion", () => ({ motion: {
  div: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div>,
} }));
vi.mock("./HvacWsTable", () => ({ default: function Table({ onSelectHvac, selectedHvacId }: { onSelectHvac: (hvac: unknown) => void; selectedHvacId?: string }) {
  const restored = useRef(false);
  useEffect(() => {
    if (selectedHvacId === "h" && !restored.current) { restored.current = true; onSelectHvac({ hvacId: "h", unitName: "Selected Unit", externalDeviceId: "device", protocol: "SIMULATOR" }); }
  }, [selectedHvacId, onSelectHvac]);
  return <button onClick={() => onSelectHvac({ hvacId: "h", unitName: "Selected Unit", externalDeviceId: "device", protocol: "SIMULATOR" })}>Select test HVAC</button>;
} }));
vi.mock("@/components/Maintenance/HvacMaintenanceNotesPanel", () => ({ default: () => <p>Maintenance information</p> }));
vi.mock("@/components/Hvac/HvacCommandPanel", () => ({ default: ({ historyOnly }: { historyOnly?: boolean }) => historyOnly ? <p>Read-only command history</p> : null }));
vi.mock("@/components/Hvac/HvacAiInsightPanel", () => ({ default: () => <p>AI insights</p> }));

beforeEach(() => {
  vi.clearAllMocks(); auth.authenticated = true; auth.root = false; auth.roles = [];
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", hvacName: "Selected Unit", lifecycleStatus: "ACTIVE" }]);
  vi.mocked(BmsApi.getReadableSiteEdgeAssignment).mockResolvedValue({
    edgeControllerId: "edge", edgeKey: "key", edgeName: "Edge", siteId: "site",
  } as Awaited<ReturnType<typeof BmsApi.getReadableSiteEdgeAssignment>>);
});
afterEach(cleanup);

function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}{location.search}</output>; }

async function showSite(roles: string[], query = "") {
  vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ keycloakUserId: "user", roles });
  render(<MemoryRouter initialEntries={[`/tenants/tenant/sites/site${query}`]}><Location /><Routes>
    <Route path="/tenants/:tenantId/sites/:siteId" element={<SiteHvacDetailsPage />} />
    <Route path="/admin/tenants/tenant/sites/site/edge-controller" element={<p>Scoped edge destination</p>} />
    <Route path="*" element={null} />
  </Routes></MemoryRouter>);
  // Wait for both asynchronous page loads to settle before checking absence.
  await screen.findByRole("button", { name: "Select test HVAC" });
  await vi.waitFor(() => expect(screen.queryByText("Loading edge controller assignment...")).toBeNull());
}

describe("Edge Controller navigation visibility", () => {
  it.each([["ROOT_ADMIN"], ["BMS_ADMIN", "ROOT_ADMIN"], []].map((roles) => ({ roles })))(
    "allows authenticated realm ROOT_ADMIN with backend roles $roles", async ({ roles }) => {
      auth.root = true;
      await showSite(roles);
      fireEvent.click(screen.getByRole("button", { name: "Edge Controller" }));
      expect(await screen.findByText("Scoped edge destination")).toBeVisible();
      expect(BmsApi.getReadableSiteEdgeAssignment).toHaveBeenCalledWith("tenant", "site");
    },
  );

  it.each(["ADMIN", "BMS_ADMIN", "ROLE_BMS_ADMIN"])("preserves %s visibility", async (role) => {
    auth.roles = [role.replace(/^ROLE_/, "")];
    await showSite([role]);
    expect(screen.getByRole("button", { name: "Edge Controller" })).toBeVisible();
  });

  it.each(["SITE_MANAGER", "TECHNICIAN", "FACILITY_MANAGER", "ROOT_ADMIN", "UNKNOWN"])(
    "does not grant navigation from backend %s without a matching admin permission", async (role) => {
      await showSite([role]);
      expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
    },
  );

  it("does not use backend ADMIN labels to bypass realm-role navigation checks", async () => {
    await showSite(["ADMIN"]);
    expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continuous Commissioning" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Command Audit" })).toBeNull();
  });

  it("requires authentication for the new ROOT_ADMIN visibility path", async () => {
    auth.root = true; auth.authenticated = false;
    await showSite(["ROOT_ADMIN"]);
    expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
  });

  it("does not broaden other site permissions for ROOT_ADMIN alone", async () => {
    auth.root = true;
    await showSite(["ROOT_ADMIN"]);
    expect(screen.getByRole("button", { name: "Edge Controller" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continuous Commissioning" })).toBeNull();
  });
});


describe("HVAC Details functions and Back navigation", () => {
  it("uses its Sites parent rather than browser history", async () => {
    auth.roles = ["TECHNICIAN"];
    await showSite(["TECHNICIAN"]);
    fireEvent.click(screen.getByRole("button", { name: "Back to Sites" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/user/tenants/tenant/sites");
  });
  it.each(["ADMIN", "BMS_ADMIN"])("keeps HVAC-specific functions available for %s", async (role) => {
    auth.roles = [role]; await showSite([role]);
    fireEvent.click(screen.getByRole("button", { name: "Select test HVAC" }));
    expect(screen.getByTestId("location")).toHaveTextContent("?hvacId=h");
    expect(screen.getByRole("button", { name: "Component Faults" })).toBeVisible();
    expect(screen.getByRole("button", { name: "HVAC Configuration" })).toBeVisible();
    expect(screen.getByText("Maintenance information")).toBeVisible();
    expect(screen.getByText("AI insights")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Fault Mapping" }));
    const url = new URL(screen.getByTestId("location").textContent!, "https://test.invalid");
    expect(url.pathname).toBe("/tenants/tenant/sites/site/hvacs/h/fault-mapping");
    expect(url.searchParams.get("externalDeviceId")).toBe("device");
    expect(url.searchParams.get("returnTo")).toBe("/user/tenants/tenant/sites/site/hvacs?hvacId=h");
  });
  it("restores selected Details panels on direct URL entry or remount", async () => {
    auth.roles = ["BMS_ADMIN"];
    await showSite(["BMS_ADMIN"], "?hvacId=h");
    expect(await screen.findByText("Maintenance information")).toBeVisible();
    expect(screen.getByRole("button", { name: "Fault Mapping" })).toBeVisible();
  });
  it("keeps technician faults and monitoring without exposing configuration or mapping", async () => {
    auth.roles = ["TECHNICIAN"]; await showSite(["TECHNICIAN"]);
    fireEvent.click(screen.getByRole("button", { name: "Select test HVAC" }));
    expect(screen.getByRole("button", { name: "Component Faults" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Fault Mapping" })).toBeNull();
    expect(screen.queryByRole("button", { name: "HVAC Configuration" })).toBeNull();
  });
});

function SitesDestination() {
  const { tenantId } = useParams();
  return <p>Sites management for {tenantId}</p>;
}

it.each([
  { role: "ADMIN", tenant: "tenant-a" },
  { role: "BMS_ADMIN", tenant: "tenant-b" },
])("returns $role to the same tenant's Sites management after direct entry and refresh", async ({ role, tenant }) => {
  auth.roles = [role];
  vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ keycloakUserId: "user", roles: [role] });
  const url = `/user/tenants/${tenant}/sites/site/hvacs?hvacId=h`;
  const openDetails = () => render(<MemoryRouter initialEntries={[url]}><Location /><Routes>
    <Route path="/user/tenants/:tenantId/sites/:siteId/hvacs" element={<SiteHvacDetailsPage />} />
    <Route path="/admin/tenants/query/:tenantId/sites" element={<SitesDestination />} />
    <Route path="/admin/update-tenant" element={<p>Tenants list</p>} />
    <Route path="/user/tenants/:tenantId/sites" element={<p>User Sites</p>} />
  </Routes></MemoryRouter>);
  // Reload from the URL alone: neither origin state nor prior browser history is required.
  const initial = openDetails();
  await screen.findByRole("button", { name: "Select test HVAC" });
  initial.unmount();
  openDetails();
  await screen.findByRole("button", { name: "Select test HVAC" });
  fireEvent.click(screen.getByRole("button", { name: "Back to Sites" }));
  expect(await screen.findByText(`Sites management for ${tenant}`)).toBeVisible();
  expect(screen.getByTestId("location").textContent).toBe(`/admin/tenants/query/${tenant}/sites`);
  expect(screen.queryByText("Tenants list")).toBeNull();
  expect(screen.queryByText("User Sites")).toBeNull();
});

it("opens explicitly selected decommissioned history outside the operational telemetry table", async () => {
  auth.roles = ["BMS_ADMIN"];
  const current = { hvacId: "h", hvacName: "Current HVAC", lifecycleStatus: "ACTIVE" } as const;
  const retired = { hvacId: "retired", hvacName: "Retired HVAC", lifecycleStatus: "DECOMMISSIONED" } as const;
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([current, retired, { ...retired, hvacId: "other", siteId: "other", hvacName: "Other site HVAC" }]);
  await showSite(["BMS_ADMIN"]);
  expect(await screen.findByText("Current HVAC")).toBeVisible();
  expect(screen.queryByText("Retired HVAC")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show decommissioned HVACs" }));
  fireEvent.click(await screen.findByRole("button", { name: "Historical Details" }));
  expect(screen.getByText("Read-only command history")).toBeVisible();
  expect(screen.queryByText("Other site HVAC")).toBeNull();
  expect(screen.queryByRole("button", { name: "Select test HVAC" })).toBeNull();
  expect(BmsApi.getHvacsByTenantSite).toHaveBeenLastCalledWith("tenant", "site", true, false);
});

it("drops an operational selection on decommission and exposes the asset only through history", async () => {
  auth.roles = ["BMS_ADMIN"];
  await showSite(["BMS_ADMIN"], "?hvacId=h");
  expect(await screen.findByText("Maintenance information")).toBeVisible();
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", hvacName: "Selected Unit", lifecycleStatus: "DECOMMISSIONED" }]);
  act(() => publishHvacLifecycleChange({ tenantId: "tenant", siteId: "site", hvacIds: ["h"], status: "DECOMMISSIONED" }));
  await vi.waitFor(() => expect(screen.queryByText("Maintenance information")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Show decommissioned HVACs" }));
  fireEvent.click(await screen.findByRole("button", { name: "Historical Details" }));
  expect(screen.getByText("Read-only command history")).toBeVisible();
});
