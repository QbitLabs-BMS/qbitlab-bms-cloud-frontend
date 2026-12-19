import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { BmsApi } from "@/api/bms";
import TenantsPage from "./TenantsPage";
import { tenantSiteManagementApi } from "@/api/tenantSiteManagement";

vi.mock("@/api/bms", () => ({ BmsApi: { getMyTenants: vi.fn() } }));
vi.mock("@/api/tenantSiteManagement", async (original) => {
  const actual = await original<typeof import("@/api/tenantSiteManagement")>();
  return { ...actual, tenantSiteManagementApi: { getLifecycle: vi.fn() } };
});
vi.mock("./AddSiteModal", () => ({
  default: ({ open, tenantId }: { open: boolean; tenantId: string }) => open ? <p>Add site for {tenantId}</p> : null,
}));
vi.mock("./UpdateTenantModel", () => ({ default: () => null }));
vi.mock("./ConfirmDeleteTenantModel", () => ({ default: () => null }));
afterEach(cleanup);

it("acceptance correction moves Add Site into Manage and shows Created only for a valid date", async () => {
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockImplementation(async ({ tenantId }) => ({
    tenantId, siteId: null, lifecycleStatus: "ACTIVE",
    moduleAssignmentStates: { HVAC: "ENABLED", REFRIGERATION: null },
    effectiveModuleStates: { HVAC: "ENABLED", REFRIGERATION: "TENANT_MODULE_NOT_ASSIGNED" },
    permittedActions: ["EDIT_TENANT", "CREATE_SITE", "DELETE_TENANT"],
  }));
  vi.mocked(BmsApi.getMyTenants).mockResolvedValue({
    content: [
      { tenantId: "dated", tenantName: "Dated Tenant", createdAt: "2026-11-01T00:00:00Z" },
      { tenantId: "undated", tenantName: "Undated Tenant", createdAt: "" },
      { tenantId: "invalid", tenantName: "Invalid Date Tenant", createdAt: "unknown" },
    ],
  } as Awaited<ReturnType<typeof BmsApi.getMyTenants>>);

  render(<MemoryRouter><TenantsPage /></MemoryRouter>);
  await screen.findByRole("heading", { name: "Undated Tenant" });
  expect(screen.getAllByText("Created:")).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: /View Sites/ })).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Add Site" })).toBeNull();

  const trigger = screen.getByRole("button", { name: "Manage Undated Tenant" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 12, 96, 44));
  fireEvent.click(trigger);
  const menu = within(screen.getByRole("menu"));
  expect(menu.getByRole("menuitem", { name: "Edit Tenant" })).toBeVisible();
  expect(menu.getByRole("menuitem", { name: "Delete Tenant" })).toBeVisible();
  fireEvent.click(menu.getByRole("menuitem", { name: "Add Site" }));
  expect(screen.getByText("Add site for undated")).toBeVisible();
});
