import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import SimulatorHvacsPage from "../Simulator/SimulatorHvacsPage";
import UserViewFloorPlan from "../Buildings/FloorPlans/UserViewFloorPlan";
import EnergyPowerDashboardPage from "../Energy/EnergyPowerDashboardPage";
import EnergyMeterMappingPage from "../Energy/EnergyMeterMappingPage";
import EnergyMeterPointMappingPage from "../Energy/EnergyMeterPointMappingPage";

const auth = vi.hoisted(() => ({ roles: ["BMS_ADMIN"] }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: (role: string) => auth.roles.includes(role) } }));
vi.mock("@/api/bms", () => ({ BmsApi: {
  getSimulatorHvacs: vi.fn(async () => []), getFloorPlansByTenantSite: vi.fn(async () => []), getHvacFloorPlanDetails: vi.fn(async () => []),
} }));
vi.mock("@/api/energy", () => ({ EnergyApi: { getEnergyOverview: vi.fn(async () => ({ trend: [] })), getEnergyMeters: vi.fn(async () => []) } }));
vi.mock("@/api/energyDiscovery", () => ({ EnergyDiscoveryApi: { getDiscoveredMeters: vi.fn(async () => []) } }));
vi.mock("@/api/http", () => ({ api: vi.fn(async () => null) }));
vi.mock("@/hooks/useProtectedImageUrl", () => ({ useProtectedImageUrl: () => ({ resolvedImageUrl: "", imageLoadError: false, imageLoading: false }) }));
vi.mock("react-intersection-observer", () => ({ useInView: () => ({ ref: () => {}, inView: false }) }));
vi.mock("framer-motion", () => ({ motion: {
  div: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div>,
  section: ({ children, className }: { children: ReactNode; className?: string }) => <section className={className}>{children}</section>,
} }));
function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}</output>; }
function open(url: string) {
  render(<MemoryRouter initialEntries={["/unrelated", url]}><Location /><Routes>
    <Route path="/simulator/:tenantId/:siteId" element={<SimulatorHvacsPage tenantId="t" siteId="s" />} />
    <Route path="/floor/:tenantId/:siteId" element={<UserViewFloorPlan />} />
    <Route path="/admin/tenants/:tenantId/sites/:siteId/energy" element={<EnergyPowerDashboardPage />} />
    <Route path="/user/tenants/:tenantId/sites/:siteId/energy" element={<EnergyPowerDashboardPage />} />
    <Route path="/mapping/:tenantId/:siteId" element={<EnergyMeterMappingPage />} />
    <Route path="/points/:tenantId/:siteId/:energyMeterId" element={<EnergyMeterPointMappingPage />} />
    <Route path="*" element={null} />
  </Routes></MemoryRouter>);
}
beforeEach(() => { auth.roles = ["BMS_ADMIN"]; });
afterEach(cleanup);

it("keeps Simulator Back interactive and returns to this tenant's sites", async () => {
  open("/simulator/t/s");
  const back = await screen.findByRole("button", { name: "Back to Sites" });
  expect(back.closest(".pointer-events-none")).toBeNull();
  fireEvent.click(back);
  expect(screen.getByTestId("location")).toHaveTextContent("/admin/tenants/query/t/sites");
});
it("uses the Sites parent for a direct-entry empty floor-plan page", async () => {
  open("/floor/t/s");
  fireEvent.click(await screen.findByRole("button", { name: "Back to Sites" }));
  expect(screen.getByTestId("location")).toHaveTextContent("/user/tenants/t/sites");
});
it.each(["admin", "user"])("returns %s Energy to its explicit Sites parent", async (area) => {
  open(`/${area}/tenants/t/sites/s/energy`);
  fireEvent.click(await screen.findByRole("button", { name: "Back to Sites" }));
  expect(screen.getByTestId("location")).toHaveTextContent(area === "admin" ? "/admin/tenants/query/t/sites" : "/user/tenants/t/sites");
});
it("does not direct SITE_MANAGER from Energy to a forbidden Sites page", async () => {
  auth.roles = ["SITE_MANAGER"]; open("/admin/tenants/t/sites/s/energy");
  fireEvent.click(await screen.findByRole("button", { name: "Back to Dashboard" }));
  expect(screen.getByTestId("location")).toHaveTextContent("/dashboard");
});
it("does not expose Meter Mapping to a technician", async () => {
  auth.roles = ["TECHNICIAN"]; open("/user/tenants/t/sites/s/energy");
  await screen.findByRole("button", { name: "Back to Sites" });
  expect(screen.queryByRole("button", { name: "Meter Mapping" })).toBeNull();
});
it("returns Energy Mapping to the site Energy dashboard rather than previous history", async () => {
  open("/mapping/t/s");
  fireEvent.click(await screen.findByRole("button", { name: "Back to Energy Dashboard" }));
  expect(screen.getByTestId("location")).toHaveTextContent("/admin/tenants/t/sites/s/energy");
});
it("provides one point-mapping Back action with scoped parameters", async () => {
  open("/points/t/s/meter");
  const back = await screen.findByRole("button", { name: "Back to Energy Mapping" });
  expect(screen.getAllByRole("button", { name: /Back/ })).toHaveLength(1);
  fireEvent.click(back);
  expect(screen.getByTestId("location")).toHaveTextContent("/admin/tenants/t/sites/s/energy/mapping");
});
