import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tenantSiteManagementApi } from "@/api/tenantSiteManagement";
import TenantSiteManagementModal from "./TenantSiteManagementModal";

vi.mock("@/api/tenantSiteManagement", async (original) => {
  const actual = await original<typeof import("@/api/tenantSiteManagement")>();
  return { ...actual, tenantSiteManagementApi: {
    getLifecycle: vi.fn(), getDeletionEligibility: vi.fn(), setLifecycle: vi.fn(), addModule: vi.fn(), setModuleState: vi.fn(),
  } };
});

const profile = {
  tenantId: "t", siteId: "s", lifecycleStatus: "ACTIVE" as const,
  moduleAssignmentStates: { HVAC: "ENABLED" as const, REFRIGERATION: null },
  effectiveModuleStates: { HVAC: "TENANT_INACTIVE" as const, REFRIGERATION: "SITE_MODULE_NOT_ASSIGNED" as const },
  permittedActions: ["INACTIVATE_SITE", "DISABLE_SITE_HVAC", "ADD_SITE_REFRIGERATION"],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockResolvedValue(profile);
  vi.mocked(tenantSiteManagementApi.getDeletionEligibility).mockResolvedValue({
    tenantId: "t", siteId: "s", dependencyFree: false, deletionAvailable: false,
    blockerCodes: ["PRIMARY_HVACS"],
  });
  vi.mocked(tenantSiteManagementApi.addModule).mockResolvedValue({} as never);
  vi.mocked(tenantSiteManagementApi.setLifecycle).mockResolvedValue(profile);
  vi.mocked(tenantSiteManagementApi.setModuleState).mockResolvedValue(profile);
});
afterEach(cleanup);

it("distinguishes assigned and effective states and exposes only permitted actions", async () => {
  render(<TenantSiteManagementModal open scope={{ tenantId: "t", siteId: "s" }} entityName="Site"
    onClose={vi.fn()} onChanged={vi.fn()} />);
  expect(await screen.findAllByText("Assigned:")).toHaveLength(2);
  expect(screen.getByText("tenant inactive")).toBeInTheDocument();
  expect(screen.getByText("site module not assigned")).toBeInTheDocument();
  expect(await screen.findByText("Permanent deletion is blocked.")).toBeInTheDocument();
  expect(screen.getByText("HVAC equipment still depends on this record.")).toBeInTheDocument();
  expect(screen.getByText("PRIMARY_HVACS")).toBeInTheDocument();
  expect(screen.getByText(/inactivate this site/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add module" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Enable" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Inactivate" }));
  await waitFor(() => expect(tenantSiteManagementApi.setLifecycle).toHaveBeenCalledWith(
    { tenantId: "t", siteId: "s" }, "INACTIVE"));
  fireEvent.click(screen.getByRole("button", { name: "Disable" }));
  await waitFor(() => expect(tenantSiteManagementApi.setModuleState).toHaveBeenCalledWith(
    { tenantId: "t", siteId: "s" }, "HVAC", "DISABLED"));
  fireEvent.click(screen.getByRole("button", { name: "Add module" }));
  await waitFor(() => expect(tenantSiteManagementApi.addModule).toHaveBeenCalledWith(
    { tenantId: "t", siteId: "s" }, "REFRIGERATION"));
});

it("adds Refrigeration to an existing tenant identity without duplicate onboarding", async () => {
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockResolvedValue({
    ...profile, siteId: null,
    effectiveModuleStates: { HVAC: "ENABLED", REFRIGERATION: "TENANT_MODULE_NOT_ASSIGNED" },
    permittedActions: ["ADD_TENANT_REFRIGERATION"],
  });
  render(<TenantSiteManagementModal open scope={{ tenantId: "existing" }} entityName="Existing Tenant"
    onClose={vi.fn()} onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add module" }));
  await waitFor(() => expect(tenantSiteManagementApi.addModule).toHaveBeenCalledWith(
    { tenantId: "existing" }, "REFRIGERATION"));
});

it("groups known dependencies and retains every technical identifier", async () => {
  vi.mocked(tenantSiteManagementApi.getDeletionEligibility).mockResolvedValue({
    tenantId: "t", siteId: "s", dependencyFree: false, deletionAvailable: false,
    blockerCodes: ["PRIMARY_BUILDINGS", "PRIMARY_BUILDING_LEVELS", "PRIMARY_FLOOR_PLANS",
      "PRIMARY_BMS_NOTIFICATIONS", "PRIMARY_ENERGY_METERS", "PRIMARY_EDGE_SITE_ASSIGNMENTS"],
  });
  render(<TenantSiteManagementModal open scope={{ tenantId: "t", siteId: "s" }} entityName="Site"
    onClose={vi.fn()} onChanged={vi.fn()} />);
  expect(await screen.findByText("Building configuration")).toBeInTheDocument();
  expect(screen.getByText("Building operations")).toBeInTheDocument();
  expect(screen.getByText("HVAC and controllers")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Technical dependency identifiers"));
  for (const code of ["PRIMARY_BUILDINGS", "PRIMARY_BUILDING_LEVELS", "PRIMARY_FLOOR_PLANS",
    "PRIMARY_BMS_NOTIFICATIONS", "PRIMARY_ENERGY_METERS", "PRIMARY_EDGE_SITE_ASSIGNMENTS"]) {
    expect(screen.getByText(code)).toBeInTheDocument();
  }
});

it("keeps unknown dependencies visible without weakening blocked deletion", async () => {
  vi.mocked(tenantSiteManagementApi.getDeletionEligibility).mockResolvedValue({
    tenantId: "t", siteId: "s", dependencyFree: false, deletionAvailable: false,
    blockerCodes: ["FUTURE_PROTECTED_RECORDS"],
  });
  render(<TenantSiteManagementModal open scope={{ tenantId: "t", siteId: "s" }} entityName="Site"
    onClose={vi.fn()} onChanged={vi.fn()} />);
  expect(await screen.findByText("Permanent deletion is blocked.")).toBeInTheDocument();
  expect(screen.getByText("Unrecognized dependency: FUTURE_PROTECTED_RECORDS")).toBeInTheDocument();
  expect(screen.getByText("FUTURE_PROTECTED_RECORDS")).toBeInTheDocument();
});

it("treats contradictory eligibility as unable to verify", async () => {
  vi.mocked(tenantSiteManagementApi.getDeletionEligibility).mockResolvedValue({
    tenantId: "t", siteId: "s", dependencyFree: false, deletionAvailable: true, blockerCodes: [],
  });
  render(<TenantSiteManagementModal open scope={{ tenantId: "t", siteId: "s" }} entityName="Site"
    onClose={vi.fn()} onChanged={vi.fn()} />);
  expect(await screen.findByText("Unable to verify permanent deletion.")).toBeInTheDocument();
  expect(screen.getByText(/remains unavailable/i)).toBeInTheDocument();
});

it("shows availability only for a consistent dependency-free response", async () => {
  vi.mocked(tenantSiteManagementApi.getDeletionEligibility).mockResolvedValue({
    tenantId: "t", siteId: null, dependencyFree: true, deletionAvailable: true, blockerCodes: [],
  });
  vi.mocked(tenantSiteManagementApi.getLifecycle).mockResolvedValue({
    ...profile, siteId: null, permittedActions: [],
  });
  render(<TenantSiteManagementModal open scope={{ tenantId: "t" }} entityName="Tenant"
    onClose={vi.fn()} onChanged={vi.fn()} />);
  expect(await screen.findByText("Permanent deletion is available.")).toBeInTheDocument();
  expect(screen.getByText(/permission and explicit confirmation/i)).toBeInTheDocument();
});
