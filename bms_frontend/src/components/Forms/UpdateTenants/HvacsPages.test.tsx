import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { BmsApi } from "@/api/bms";
import HvacsPages from "./HvacsPages";

const auth = vi.hoisted(() => ({ authenticated: true, roles: [] as string[] }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => auth.roles.includes(role),
} }));
vi.mock("@/api/bms", () => ({
  BmsApi: { getHvacsByTenantSite: vi.fn(), getHvacSiteDetails: vi.fn(), getHvacLifecycle: vi.fn(), changeHvacLifecycle: vi.fn(), deleteHvac: vi.fn(), deleteHvacs: vi.fn(), getHvacDeletionEligibility: vi.fn() },
}));
vi.mock("@/components/Hvac/HvacCommandPanel", () => ({ default: ({ historyOnly }: { historyOnly?: boolean }) => historyOnly ? <p>Read-only command history</p> : null }));
vi.mock("./UpdateHvacModal", () => ({
  default: ({ form }: { form: { unitType: string; deviceId: string } }) => (
    <output aria-label="Existing HVAC configuration">{form.unitType || "Select unit type"} | {form.deviceId}</output>
  ),
}));

const tenantId = "045f186d-dfc5-49a9-861e-97e0fd22a4df";
const siteId = "2e147972-3dc5-416e-bd34-5893f2a7a800";

beforeEach(() => {
  vi.resetAllMocks();
  auth.authenticated = true;
  auth.roles = ["ADMIN"];
  vi.mocked(BmsApi.getHvacDeletionEligibility).mockImplementation(async (_tenant, _site, hvacId) => ({ hvacId, eligible: true }));
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([
    { hvacId: "hvac", hvacName: "HVAC-MO", protocol: "SIMULATOR", lifecycleStatus: "ACTIVE" },
  ] as Awaited<ReturnType<typeof BmsApi.getHvacsByTenantSite>>);
});
afterEach(cleanup);

function Location() {
  const location = useLocation();
  const navigate = useNavigate();
  return <>
    <output data-testid="location">{location.pathname}{location.search}</output>
    <button onClick={() => navigate(`/admin/tenants/query/${tenantId}/sites/other-site/hvacs`)}>Switch site</button>
  </>;
}

function openManage() {
  const trigger = screen.getByRole("button", { name: "Manage HVAC-MO" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 12, 96, 44));
  fireEvent.click(trigger);
  return within(screen.getByRole("menu"));
}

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

describe("acceptance correction for lifecycle lookup", () => {
  const listedSimulator = { hvacId: "hvac", hvacName: "HVAC-MO", protocol: "SIMULATOR" };
  const lifecycle = { hvacId: "hvac", tenantId, siteId, lifecycleStatus: "ACTIVE" } as const;

  beforeEach(() => {
    auth.roles = ["ROOT_ADMIN"];
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([listedSimulator]);
  });

  it.each([
    ["ACTIVE", "Deactivate HVAC", "Reactivate HVAC"],
    ["INACTIVE", "Reactivate HVAC", "Deactivate HVAC"],
  ] as const)("shows authorized ROOT_ADMIN actions for a verified %s response", async (status, available, unavailable) => {
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ ...lifecycle, lifecycleStatus: status });
    await showListing();
    expect(BmsApi.getHvacLifecycle).toHaveBeenCalledExactlyOnceWith(tenantId, siteId, "hvac");
    expect(screen.getByText(status === "ACTIVE" ? "Active" : "Deactivated")).toBeVisible();
    const menu = openManage();
    expect(menu.getByRole("menuitem", { name: available })).toBeVisible();
    expect(menu.getByRole("menuitem", { name: "Decommission HVAC" })).toBeVisible();
    expect(menu.queryByRole("menuitem", { name: unavailable })).toBeNull();
  });

  it("resolves an invalid listing status and keeps Simulator deletion restricted to ROOT_ADMIN", async () => {
    auth.roles = ["BMS_ADMIN"];
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([
      { ...listedSimulator, lifecycleStatus: "UNKNOWN" as typeof lifecycle.lifecycleStatus },
    ]);
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue(lifecycle);
    await showListing();
    expect(BmsApi.getHvacLifecycle).toHaveBeenCalledExactlyOnceWith(tenantId, siteId, "hvac");
    expect(screen.getByText("Active")).toBeVisible();
    const menu = openManage();
    expect(menu.getByRole("menuitem", { name: "Deactivate HVAC" })).toBeVisible();
    expect(menu.queryByRole("menuitem", { name: "Permanently Delete HVAC" })).toBeNull();
  });

  it("skips the fallback when the listing already has a recognized status", async () => {
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ ...listedSimulator, lifecycleStatus: "ACTIVE" }]);
    await showListing();
    expect(screen.getByText("Active")).toBeVisible();
    expect(BmsApi.getHvacLifecycle).not.toHaveBeenCalled();
  });

  it("reports the HTTP status and leaves lifecycle actions unavailable on a denied lookup", async () => {
    vi.mocked(BmsApi.getHvacLifecycle).mockRejectedValue({ status: 403, message: "Forbidden" });
    await showListing();
    expect(screen.getByText("Lifecycle unavailable")).toBeVisible();
    expect(screen.getByText("Lifecycle lookup failed. HTTP 403 · Forbidden")).toBeVisible();
    expect(openManage().queryByRole("menuitem", { name: "Deactivate HVAC" })).toBeNull();
  });

  it("rejects a response for another HVAC", async () => {
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ ...lifecycle, hvacId: "different-hvac" });
    await showListing();
    expect(screen.getByText(/response did not match the requested tenant, site, and HVAC/)).toBeVisible();
    expect(openManage().queryByRole("menuitem", { name: "Deactivate HVAC" })).toBeNull();
  });

  it("discards a delayed lookup after switching sites", async () => {
    let complete!: (result: typeof lifecycle) => void;
    vi.mocked(BmsApi.getHvacLifecycle).mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const initialListing = showListing();
    await waitFor(() => expect(BmsApi.getHvacLifecycle).toHaveBeenCalled());
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ ...listedSimulator, lifecycleStatus: "INACTIVE" }]);
    fireEvent.click(screen.getByRole("button", { name: "Switch site" }));
    await initialListing;
    await act(async () => complete(lifecycle));
    expect(screen.getByText("Deactivated")).toBeVisible();
    expect(openManage().queryByRole("menuitem", { name: "Deactivate HVAC" })).toBeNull();
  });
});

describe("HVAC listing navigation", () => {
  it.each(["ADMIN", "BMS_ADMIN"])("keeps site-level Edge management out of the HVAC listing for %s", async (role) => {
    auth.roles = [role];
    await showListing();
    expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
    expect(screen.getByText("SIMULATOR")).toBeVisible();
    expect(openManage().getByRole("menuitem", { name: "Edit HVAC" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Permanently Delete HVAC" })).toBeNull();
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
    expect(openManage().getByRole("menuitem", { name: "Edit HVAC" })).toBeVisible();
  });
  it("loads the scoped functional unit type and device identity for a visual edit", async () => {
    vi.mocked(BmsApi.getHvacSiteDetails).mockResolvedValue([
      { hvacId: "hvac", tenantId: "another-tenant", siteId, unitType: "AHU", externalDeviceId: "wrong" },
      { hvacId: "hvac", tenantId, siteId, unitType: "FAN_COIL", externalDeviceId: "fcu-1" },
    ]);
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Edit HVAC" }));
    expect(await screen.findByLabelText("Existing HVAC configuration")).toHaveTextContent("FAN_COIL | fcu-1");
    expect(BmsApi.getHvacSiteDetails).toHaveBeenCalledWith(tenantId, siteId, false);
  });

  it("asks for the existing functional type when the scoped API cannot supply it", async () => {
    vi.mocked(BmsApi.getHvacSiteDetails).mockResolvedValue([]);
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Edit HVAC" }));
    expect(await screen.findByLabelText("Existing HVAC configuration")).toHaveTextContent("Select unit type");
  });

  it("links Fault Mapping with all scope parameters and a scoped return", async () => {
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Fault Mapping" }));
    const destination = new URL(screen.getByTestId("location").textContent!, "https://test.invalid");
    expect(destination.pathname).toBe(`/tenants/${tenantId}/sites/${siteId}/hvacs/hvac/fault-mapping`);
    expect(destination.searchParams.get("returnTo")).toBe(`/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs?hvacId=hvac`);
  });
});

describe("HVAC asset lifecycle", () => {
  it.each([
    ["ADMIN", "MODBUS_RTU", false],
    ["BMS_ADMIN", "SIMULATOR", true],
    ["BMS_ADMIN", "MODBUS_RTU", true],
    ["ROOT_ADMIN", "SIMULATOR", true],
  ])("applies %s lifecycle permissions for %s", async (role, protocol, allowed) => {
    auth.roles = [role];
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "hvac", hvacName: "HVAC-MO", protocol, lifecycleStatus: "ACTIVE" }]);
    await showListing();
    expect(Boolean(openManage().queryByRole("menuitem", { name: "Deactivate HVAC" }))).toBe(allowed);
  });

  it.each([
    ["ACTIVE", "Deactivate HVAC", "deactivate", "INACTIVE"],
    ["INACTIVE", "Reactivate HVAC", "reactivate", "ACTIVE"],
    ["ACTIVE", "Decommission HVAC", "decommission", "DECOMMISSIONED"],
    ["DECOMMISSIONED", "Recommission HVAC", "recommission", "ACTIVE"],
  ] as const)("confirms and refreshes %s → %s", async (initial, label, action, result) => {
    auth.roles = ["BMS_ADMIN"];
    const equipment = { hvacId: "hvac", hvacName: "HVAC-MO", protocol: "MODBUS_RTU" };
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValueOnce([{ ...equipment, lifecycleStatus: initial }])
      .mockResolvedValue([{ ...equipment, lifecycleStatus: result }]);
    vi.mocked(BmsApi.changeHvacLifecycle).mockResolvedValue({ hvacId: "hvac", tenantId, siteId, lifecycleStatus: result });
    await showListing(initial === "DECOMMISSIONED" ? "?history=true" : "");
    fireEvent.click(openManage().getByRole("menuitem", { name: label }));
    const dialog = within(await screen.findByRole("dialog", { name: label }));
    expect(BmsApi.changeHvacLifecycle).not.toHaveBeenCalled();
    if (action === "decommission") await waitFor(() => expect(dialog.getByText(/preserves historical records and placements/)).toBeVisible());
    if (action === "deactivate" || action === "decommission") await waitFor(() => expect(dialog.getByText(/will not automatically switch off/)).toBeVisible());
    fireEvent.click(dialog.getByRole("button", { name: label }));
    expect(await screen.findByText(`HVAC-MO is now ${result === "ACTIVE" ? "Active" : result === "INACTIVE" ? "Deactivated" : "Decommissioned"}.`)).toBeVisible();
    expect(BmsApi.changeHvacLifecycle).toHaveBeenCalledWith(tenantId, siteId, "hvac", action);
    expect(BmsApi.getHvacsByTenantSite).toHaveBeenCalledTimes(2);
    if (action === "decommission") {
      expect(screen.queryByText("HVAC-MO")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Decommissioned Assets/ }));
      const details = await screen.findByRole("button", { name: "View History" });
      expect(BmsApi.getHvacsByTenantSite).toHaveBeenLastCalledWith(tenantId, siteId, true);
      expect(openManage().queryByRole("menuitem", { name: "Reactivate HVAC" })).toBeNull();
      fireEvent.click(details);
      expect(screen.getByTestId("location")).toHaveTextContent("?hvacId=hvac&history=true");
    }
  });

  it("gives ROOT_ADMIN-only users lifecycle actions and a restricted historical view", async () => {
    auth.roles = ["ROOT_ADMIN"];
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([
      { hvacId: "hvac", hvacName: "HVAC-MO", lifecycleStatus: "ACTIVE", protocol: "SIMULATOR" },
      { hvacId: "history", hvacName: "Historical HVAC", lifecycleStatus: "DECOMMISSIONED" },
    ]);
    await showListing();
    const menu = openManage();
    expect(menu.getByRole("menuitem", { name: "Deactivate HVAC" })).toBeVisible();
    expect(menu.getByRole("menuitem", { name: "Permanently Delete HVAC" })).toBeVisible();
    for (const name of ["Edit HVAC", "Fault Mapping", "Point & Device Mapping"]) {
      expect(menu.queryByRole("menuitem", { name })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "Monitoring & Details" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Decommissioned Assets/ }));
    fireEvent.click(await screen.findByRole("button", { name: "View History" }));
    expect(screen.getByText("Read-only command history")).toBeVisible();
  });

  it("describes authority conflicts without automatically retrying", async () => {
    auth.roles = ["ROOT_ADMIN"];
    vi.mocked(BmsApi.changeHvacLifecycle).mockRejectedValue({ status: 409, body: { message: "Outstanding authority", resolution: "Wait for the command deadline." } });
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Deactivate HVAC" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deactivate HVAC" }));
    await waitFor(() => expect(screen.getByText(/Outstanding authority Wait for the command deadline./)).toBeVisible());
    expect(BmsApi.changeHvacLifecycle).toHaveBeenCalledTimes(1);
  });

  it("preserves permanent deletion dependency conflicts for review", async () => {
    auth.roles = ["ROOT_ADMIN"];
    vi.mocked(BmsApi.deleteHvac).mockRejectedValue({ status: 409, body: { code: "COMMAND_AUTHORITY_ACTIVE", message: "Command authority remains", resolution: "Wait for authorization to expire." } });
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Permanently Delete HVAC" }));
    const dialog = within(screen.getByRole("dialog", { name: "Confirm Permanent HVAC Deletion" }));
    const confirm = dialog.getByRole("button", { name: "Permanently Delete HVAC" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(dialog.getByText(/COMMAND_AUTHORITY_ACTIVE Command authority remains Wait for authorization to expire./)).toBeVisible());
    expect(BmsApi.deleteHvac).toHaveBeenCalledTimes(1);
    expect(BmsApi.getHvacsByTenantSite).toHaveBeenCalledTimes(2);
  });

  it("keeps a delayed lifecycle result from updating the next site", async () => {
    auth.roles = ["ROOT_ADMIN"];
    let complete!: (result: Awaited<ReturnType<typeof BmsApi.changeHvacLifecycle>>) => void;
    vi.mocked(BmsApi.changeHvacLifecycle).mockReturnValue(new Promise(resolve => { complete = resolve; }));
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Deactivate HVAC" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deactivate HVAC" }));
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "other", hvacName: "Other site's HVAC" }]);
    fireEvent.click(screen.getByRole("button", { name: "Switch site" }));
    expect(await screen.findByText("Other site's HVAC")).toBeVisible();
    await act(async () => complete({ tenantId, siteId, hvacId: "hvac", lifecycleStatus: "INACTIVE" }));
    expect(screen.queryByText(/status is now INACTIVE/)).toBeNull();
    expect(BmsApi.getHvacsByTenantSite).toHaveBeenCalledTimes(2);
  });
});

it("keeps a failed recommission in the historical list with the backend resolution", async () => {
  auth.roles = ["BMS_ADMIN"];
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "hvac", hvacName: "HVAC-MO", lifecycleStatus: "DECOMMISSIONED" }]);
  vi.mocked(BmsApi.changeHvacLifecycle).mockRejectedValue({
    status: 409, body: { code: "POINT_MAPPING_REQUIRED", message: "Point mapping required.", resolution: "Restore the mapping." },
  });
  await showListing("?history=true");
  fireEvent.click(openManage().getByRole("menuitem", { name: "Recommission HVAC" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Recommission HVAC" }));
  await waitFor(() => expect(screen.getByText("POINT_MAPPING_REQUIRED Point mapping required. Restore the mapping.")).toBeVisible());
  expect(screen.queryByText("HVAC-MO is now Active.")).toBeNull();
  expect(screen.getByRole("button", { name: "Decommissioned Assets (1)" })).toHaveAttribute("aria-pressed", "true");
});

it("checks the entire bulk selection before allowing one bulk request", async () => {
  auth.roles = ["ROOT_ADMIN"];
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([
    { hvacId: "hvac", hvacName: "HVAC-MO", lifecycleStatus: "ACTIVE" },
    { hvacId: "other", hvacName: "Other HVAC", lifecycleStatus: "INACTIVE" },
  ]);
  vi.mocked(BmsApi.getHvacDeletionEligibility).mockImplementationOnce(async () => ({
    hvacId: "hvac", eligible: false, blockerCode: "PHYSICAL_INTENT_ACTIVE", message: "Physical intent is active.", resolution: "Disable physical intent.",
  }));
  await showListing();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select HVAC-MO for permanent deletion" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Other HVAC for permanent deletion" }));
  const bulk = screen.getByRole("button", { name: "Permanently Delete Selected (2)" });
  fireEvent.click(bulk);
  const dialog = within(screen.getByRole("dialog"));
  await waitFor(() => expect(dialog.getByText(/PHYSICAL_INTENT_ACTIVE Physical intent is active. Disable physical intent./)).toBeVisible());
  expect(dialog.getByRole("button", { name: "Permanently Delete HVACs" })).toBeDisabled();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(bulk);
  const confirm = within(screen.getByRole("dialog")).getByRole("button", { name: "Permanently Delete HVACs" });
  await waitFor(() => expect(confirm).toBeEnabled());
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([]);
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getByText("2 HVAC assets deleted successfully.")).toBeVisible());
  expect(BmsApi.deleteHvacs).toHaveBeenCalledExactlyOnceWith(tenantId, siteId, ["hvac", "other"]);
  expect(BmsApi.deleteHvac).not.toHaveBeenCalled();
  expect(await screen.findByText("No HVAC assets")).toBeVisible();
});
