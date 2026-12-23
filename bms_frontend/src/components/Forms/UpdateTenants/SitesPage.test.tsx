import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { api } from "@/api/http";
import SitesPage from "./SitesPage";
import { tenantSiteManagementApi } from "@/api/tenantSiteManagement";

const auth = vi.hoisted(() => ({ authenticated: true, roles: ["BMS_ADMIN"] }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => auth.roles.includes(role),
} }));
vi.mock("@/api/bms", () => ({ BmsApi: {} }));
vi.mock("@/api/http", () => ({ api: vi.fn() }));
vi.mock("@/api/tenantSiteManagement", async (original) => {
  const actual = await original<typeof import("@/api/tenantSiteManagement")>();
  return { ...actual, tenantSiteManagementApi: {
    getLifecycle: vi.fn(), getDeletionEligibility: vi.fn(), delete: vi.fn(),
  } };
});
vi.mock("./AddHvacModal", () => ({ default: () => null }));
vi.mock("./UpdateSiteModal", () => ({ default: () => null }));
vi.mock("./ConfirmDeleteSiteModel", () => ({
  default: ({ open, eligible, onConfirmDelete }: { open: boolean; eligible: boolean; onConfirmDelete: () => void }) =>
    open ? <button disabled={!eligible} onClick={onConfirmDelete}>Confirm permanent site deletion</button> : null,
}));
beforeEach(() => {
  vi.clearAllMocks(); auth.authenticated = true; auth.roles = ["BMS_ADMIN"];
  vi.mocked(api).mockResolvedValue([{ siteId: "one", siteName: "Site One" }, { siteId: "two", siteName: "Site Two" }]);
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockImplementation(async ({ tenantId, siteId }) => ({
    tenantId, siteId: siteId ?? null, lifecycleStatus: "ACTIVE",
    moduleAssignmentStates: { HVAC: "ENABLED", REFRIGERATION: null },
    effectiveModuleStates: { HVAC: "ENABLED", REFRIGERATION: "SITE_MODULE_NOT_ASSIGNED" },
    permittedActions: ["EDIT_SITE", "DELETE_SITE"],
  }));
  vi.mocked(tenantSiteManagementApi.getDeletionEligibility).mockResolvedValue({
    tenantId: "t", siteId: "two", dependencyFree: true, deletionAvailable: true, blockerCodes: [],
  });
  vi.mocked(tenantSiteManagementApi.delete).mockResolvedValue(undefined);
});
afterEach(cleanup);
async function open() {
  render(<MemoryRouter initialEntries={["/admin/tenants/query/t/sites"]}><Routes>
    <Route path="/admin/tenants/query/:tenantId/sites" element={<SitesPage />} />
    <Route path="/refrigeration/tenants/:tenantId/sites/:siteId" element={<RefrigerationDestination />} />
    <Route path="/admin/tenants/t/sites/two/edge-controller" element={<p>Site Two Edge setup</p>} />
    <Route path="/admin/tenants/t/sites/two/floor-plans/view" element={<p>Site Two floor plans</p>} />
    <Route path="/admin/update-tenant" element={<p>Tenant list</p>} />
  </Routes></MemoryRouter>);
  await screen.findByText("Site Two");
}
function RefrigerationDestination() {
  const location = useLocation();
  return <p>Refrigeration destination {location.search}</p>;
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
  fireEvent.click(screen.getByRole("menuitem", { name: "HVAC Edge Controller" }));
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
  expect(screen.queryByRole("menuitem", { name: "HVAC Edge Controller" })).toBeNull();
});
it("requires an authenticated session", async () => {
  auth.authenticated = false; await open();
  openSiteManage();
  expect(screen.queryByRole("menuitem", { name: "HVAC Edge Controller" })).toBeNull();
});
it("keeps the correct existing tenant-list parent", async () => {
  await open(); fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByText("Tenant list")).toBeInTheDocument();
});

it("requires permitted action, eligibility and explicit confirmation before deletion", async () => {
  await open();
  openSiteManage();
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete Site" }));
  const confirm = await screen.findByRole("button", { name: "Confirm permanent site deletion" });
  expect(tenantSiteManagementApi.getDeletionEligibility).toHaveBeenCalledWith({ tenantId: "t", siteId: "two" });
  expect(confirm).toBeEnabled();
  expect(tenantSiteManagementApi.delete).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(confirm); });
  await vi.waitFor(() => expect(tenantSiteManagementApi.delete).toHaveBeenCalledWith({ tenantId: "t", siteId: "two" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm permanent site deletion" })).toBeNull());
});

it("keeps management available but hides HVAC operations when effective HVAC is inactive", async () => {
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockImplementation(async ({ tenantId, siteId }) => ({
    tenantId, siteId: siteId ?? null, lifecycleStatus: "INACTIVE",
    moduleAssignmentStates: { HVAC: "ENABLED", REFRIGERATION: "ENABLED" },
    effectiveModuleStates: { HVAC: "SITE_INACTIVE", REFRIGERATION: "SITE_INACTIVE" },
    permittedActions: ["EDIT_SITE", "ACTIVATE_SITE"],
  }));
  await open();
  expect(screen.queryByRole("button", { name: "View HVACs" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Lifecycle & Modules" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Edit Site" })).toHaveLength(2);
  expect(screen.getAllByText(/Operational actions unavailable · site inactive/)).toHaveLength(4);
});

it("shows only HVAC operations for an HVAC-only site", async () => {
  await open();
  expect(screen.getAllByRole("button", { name: "View HVACs" })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "View Refrigerators" })).toBeNull();
  expect(screen.getAllByText("Not assigned")).toHaveLength(2);
});

it("shows refrigeration actions for a refrigeration-only site and navigates to existing views", async () => {
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockImplementation(async ({ tenantId, siteId }) => ({
    tenantId, siteId: siteId ?? null, lifecycleStatus: "ACTIVE",
    moduleAssignmentStates: { HVAC: null, REFRIGERATION: "ENABLED" },
    effectiveModuleStates: { HVAC: "SITE_MODULE_NOT_ASSIGNED", REFRIGERATION: "ENABLED" },
    permittedActions: ["EDIT_SITE"],
  }));
  await open();
  expect(screen.queryByRole("button", { name: "View HVACs" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "View Refrigerators" })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Add Refrigerator" })).toHaveLength(2);
  openSiteManage();
  expect(screen.getByRole("menuitem", { name: "Refrigeration Edge Controllers" })).toBeVisible();
  fireEvent.click(screen.getByRole("menuitem", { name: "Wireless Sensors" }));
  expect(await screen.findByText("Refrigeration destination ?view=sensors")).toBeInTheDocument();
});

it("shows both module action sets for a combined site and keeps Edge Controller labels distinct", async () => {
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockImplementation(async ({ tenantId, siteId }) => ({
    tenantId, siteId: siteId ?? null, lifecycleStatus: "ACTIVE",
    moduleAssignmentStates: { HVAC: "ENABLED", REFRIGERATION: "ENABLED" },
    effectiveModuleStates: { HVAC: "ENABLED", REFRIGERATION: "ENABLED" },
    permittedActions: ["EDIT_SITE"],
  }));
  await open();
  expect(screen.getAllByRole("button", { name: "View HVACs" })).toHaveLength(2);
  openSiteManage();
  expect(screen.getByRole("menuitem", { name: "View Refrigerators" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "HVAC Edge Controller" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Refrigeration Edge Controllers" })).toBeVisible();
});

it("does not offer refrigerator registration without an existing management role", async () => {
  auth.roles = ["FACILITY_MANAGER"];
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockImplementation(async ({ tenantId, siteId }) => ({
    tenantId, siteId: siteId ?? null, lifecycleStatus: "ACTIVE",
    moduleAssignmentStates: { HVAC: null, REFRIGERATION: "ENABLED" },
    effectiveModuleStates: { HVAC: "SITE_MODULE_NOT_ASSIGNED", REFRIGERATION: "ENABLED" },
    permittedActions: ["EDIT_SITE"],
  }));
  await open();
  expect(screen.getAllByRole("button", { name: "View Refrigerators" })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Add Refrigerator" })).toBeNull();
});

it("uses the registration navigation intent for Add Refrigerator", async () => {
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockImplementation(async ({ tenantId, siteId }) => ({
    tenantId, siteId: siteId ?? null, lifecycleStatus: "ACTIVE",
    moduleAssignmentStates: { HVAC: null, REFRIGERATION: "ENABLED" },
    effectiveModuleStates: { HVAC: "SITE_MODULE_NOT_ASSIGNED", REFRIGERATION: "ENABLED" },
    permittedActions: [],
  }));
  await open();
  fireEvent.click(screen.getAllByRole("button", { name: "Add Refrigerator" })[1]);
  expect(await screen.findByText("Refrigeration destination ?view=equipment&action=register")).toBeInTheDocument();
});

it("keeps permanent deletion disabled when backend eligibility is blocked", async () => {
  vi.mocked(tenantSiteManagementApi.getDeletionEligibility).mockResolvedValue({
    tenantId: "t", siteId: "two", dependencyFree: false, deletionAvailable: false,
    blockerCodes: ["PRIMARY_BUILDINGS"],
  });
  await open();
  openSiteManage();
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete Site" }));
  expect(await screen.findByRole("button", { name: "Confirm permanent site deletion" })).toBeDisabled();
  expect(tenantSiteManagementApi.delete).not.toHaveBeenCalled();
});
