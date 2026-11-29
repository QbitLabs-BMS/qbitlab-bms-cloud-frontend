import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { api } from "@/api/http";
import SitesPage from "./SitesPage";

const auth = vi.hoisted(() => ({ authenticated: true, roles: ["BMS_ADMIN"] }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => auth.roles.includes(role),
} }));
vi.mock("@/api/bms", () => ({ BmsApi: {} }));
vi.mock("@/api/http", () => ({ api: vi.fn() }));
vi.mock("./AddHvacModal", () => ({ default: () => null }));
vi.mock("./UpdateSiteModal", () => ({ default: () => null }));
vi.mock("./ConfirmDeleteSiteModel", () => ({ default: () => null }));
beforeEach(() => {
  vi.clearAllMocks(); auth.authenticated = true; auth.roles = ["BMS_ADMIN"];
  vi.mocked(api).mockResolvedValue([{ siteId: "one", siteName: "Site One" }, { siteId: "two", siteName: "Site Two" }]);
});
afterEach(cleanup);
async function open() {
  render(<MemoryRouter initialEntries={["/admin/tenants/query/t/sites"]}><Routes>
    <Route path="/admin/tenants/query/:tenantId/sites" element={<SitesPage />} />
    <Route path="/admin/tenants/t/sites/two/edge-controller" element={<p>Site Two Edge setup</p>} />
    <Route path="/admin/tenants/t/sites/two/floor-plans/view" element={<p>Site Two floor plans</p>} />
    <Route path="/admin/update-tenant" element={<p>Tenant list</p>} />
  </Routes></MemoryRouter>);
  await screen.findByText("Site Two");
}
function openSiteManage() {
  const trigger = screen.getByRole("button", { name: "Manage Site Two" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 12, 96, 44));
  fireEvent.click(trigger);
}
it.each(["ROOT_ADMIN", "ADMIN", "BMS_ADMIN"])("places one Edge action per site for authenticated %s", async (role) => {
  auth.roles = [role];
  await open();
  expect(screen.getAllByRole("button", { name: "View HVACs" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "View Plans" })).toHaveLength(2);
  openSiteManage();
  for (const name of ["Add HVAC", "Device Mapping", "Simulator HVACs", "Add Floor Plan", "Edit Site", "Delete Site"]) {
    expect(screen.getByRole("menuitem", { name })).toBeVisible();
  }
  fireEvent.click(screen.getByRole("menuitem", { name: "Edge Controller" }));
  expect(await screen.findByText("Site Two Edge setup")).toBeInTheDocument();
  expect(api).toHaveBeenCalledWith("/api/tenants/query/t/sites");
});
it("acceptance correction keeps View Plans visible and routes it to the scoped floor plans", async () => {
  await open();
  expect(screen.queryByRole("button", { name: "View Floor Plans" })).toBeNull();
  expect(screen.getByRole("button", { name: "Manage Site Two" })).toBeVisible();
  fireEvent.click(screen.getAllByRole("button", { name: "View Plans" })[1]);
  expect(await screen.findByText("Site Two floor plans")).toBeVisible();
});
it.each(["SITE_MANAGER", "TECHNICIAN", "FACILITY_MANAGER"])("hides Edge navigation from %s", async (role) => {
  auth.roles = [role]; await open();
  openSiteManage();
  expect(screen.queryByRole("menuitem", { name: "Edge Controller" })).toBeNull();
});
it("requires an authenticated session", async () => {
  auth.authenticated = false; await open();
  openSiteManage();
  expect(screen.queryByRole("menuitem", { name: "Edge Controller" })).toBeNull();
});
it("keeps the correct existing tenant-list parent", async () => {
  await open(); fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByText("Tenant list")).toBeInTheDocument();
});
