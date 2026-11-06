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
    <Route path="/admin/update-tenant" element={<p>Tenant list</p>} />
  </Routes></MemoryRouter>);
  await screen.findByText("Site Two");
}
it.each(["ROOT_ADMIN", "ADMIN", "BMS_ADMIN"])("places one Edge action per site for authenticated %s", async (role) => {
  auth.roles = [role];
  await open();
  expect(screen.getAllByRole("button", { name: "Edge Controller" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Edit Site" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Simulator HVACs" })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: "Edge Controller" })[1]);
  expect(await screen.findByText("Site Two Edge setup")).toBeInTheDocument();
  expect(api).toHaveBeenCalledWith("/api/tenants/query/t/sites");
});
it.each(["SITE_MANAGER", "TECHNICIAN", "FACILITY_MANAGER"])("hides Edge navigation from %s", async (role) => {
  auth.roles = [role]; await open();
  expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
});
it("requires an authenticated session", async () => {
  auth.authenticated = false; await open();
  expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
});
it("keeps the correct existing tenant-list parent", async () => {
  await open(); fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByText("Tenant list")).toBeInTheDocument();
});
