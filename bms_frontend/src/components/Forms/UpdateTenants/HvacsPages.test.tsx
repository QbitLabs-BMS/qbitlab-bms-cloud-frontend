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
  BmsApi: { getHvacsByTenantSite: vi.fn(), getHvacSiteDetails: vi.fn(), getHvacLifecycle: vi.fn(), changeHvacLifecycle: vi.fn(), deleteHvac: vi.fn() },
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
  vi.clearAllMocks();
  auth.authenticated = true;
  auth.roles = ["ADMIN"];
  vi.mocked(BmsApi.getHvacLifecycle).mockReset();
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
    expect(screen.getByText(status)).toBeVisible();
    const menu = openManage();
    expect(menu.getByRole("menuitem", { name: available })).toBeVisible();
    expect(menu.getByRole("menuitem", { name: "Decommission HVAC" })).toBeVisible();
    expect(menu.queryByRole("menuitem", { name: unavailable })).toBeNull();
  });

  it("resolves an invalid listing status without granting BMS_ADMIN Simulator actions", async () => {
    auth.roles = ["BMS_ADMIN"];
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([
      { ...listedSimulator, lifecycleStatus: "UNKNOWN" as typeof lifecycle.lifecycleStatus },
    ]);
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue(lifecycle);
    await showListing();
    expect(BmsApi.getHvacLifecycle).toHaveBeenCalledExactlyOnceWith(tenantId, siteId, "hvac");
    expect(screen.getByText("ACTIVE")).toBeVisible();
    expect(openManage().queryByRole("menuitem", { name: /Deactivate|Reactivate|Decommission/ })).toBeNull();
  });

  it("skips the fallback when the listing already has a recognized status", async () => {
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ ...listedSimulator, lifecycleStatus: "ACTIVE" }]);
    await showListing();
    expect(screen.getByText("ACTIVE")).toBeVisible();
    expect(BmsApi.getHvacLifecycle).not.toHaveBeenCalled();
  });

  it("reports the HTTP status and leaves lifecycle actions unavailable on a denied lookup", async () => {
    vi.mocked(BmsApi.getHvacLifecycle).mockRejectedValue({ status: 403, message: "Forbidden" });
    await showListing();
    expect(screen.getByText("Lifecycle unavailable")).toBeVisible();
    expect(screen.getByText("Lifecycle lookup failed. HTTP 403 · Forbidden")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage HVAC-MO" })).toBeNull();
  });

  it("rejects a response for another HVAC", async () => {
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ ...lifecycle, hvacId: "different-hvac" });
    await showListing();
    expect(screen.getByText(/response did not match the requested tenant, site, and HVAC/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage HVAC-MO" })).toBeNull();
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
    expect(screen.getByText("INACTIVE")).toBeVisible();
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
    expect(screen.getByRole("menuitem", { name: "Permanently Delete HVAC" })).toBeVisible();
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
    ["BMS_ADMIN", "SIMULATOR", false],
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
  ] as const)("confirms and refreshes %s → %s", async (initial, label, action, result) => {
    auth.roles = ["BMS_ADMIN"];
    const equipment = { hvacId: "hvac", hvacName: "HVAC-MO", protocol: "MODBUS_RTU" };
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValueOnce([{ ...equipment, lifecycleStatus: initial }])
      .mockResolvedValue([{ ...equipment, lifecycleStatus: result }]);
    vi.mocked(BmsApi.changeHvacLifecycle).mockResolvedValue({ hvacId: "hvac", tenantId, siteId, lifecycleStatus: result });
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: label }));
    const dialog = within(await screen.findByRole("dialog", { name: label }));
    expect(BmsApi.changeHvacLifecycle).not.toHaveBeenCalled();
    if (action === "decommission") await waitFor(() => expect(dialog.getByText(/irreversible.*Historical records are preserved/)).toBeVisible());
    if (action !== "reactivate") await waitFor(() => expect(dialog.getByText(/will not automatically switch off/)).toBeVisible());
    fireEvent.click(dialog.getByRole("button", { name: label }));
    expect(await screen.findByText(`HVAC-MO lifecycle status is now ${result}.`)).toBeVisible();
    expect(BmsApi.changeHvacLifecycle).toHaveBeenCalledWith(tenantId, siteId, "hvac", action);
    expect(BmsApi.getHvacsByTenantSite).toHaveBeenCalledTimes(2);
    if (action === "decommission") {
      expect(screen.queryByText("HVAC-MO")).toBeNull();
      fireEvent.change(screen.getByRole("combobox", { name: "Lifecycle filter" }), { target: { value: "DECOMMISSIONED" } });
      const details = await screen.findByRole("button", { name: "Historical Details" });
      expect(BmsApi.getHvacsByTenantSite).toHaveBeenLastCalledWith(tenantId, siteId, true);
      expect(openManage().queryByRole("menuitem", { name: "Reactivate HVAC" })).toBeNull();
      fireEvent.click(details);
      expect(screen.getByTestId("location")).toHaveTextContent("?hvacId=hvac&history=true");
    }
  });

  it("gives ROOT_ADMIN-only users lifecycle actions and a restricted historical view", async () => {
    auth.roles = ["ROOT_ADMIN"];
    await showListing();
    const menu = openManage();
    expect(menu.getByRole("menuitem", { name: "Deactivate HVAC" })).toBeVisible();
    for (const name of ["Edit HVAC", "Fault Mapping", "Point & Device Mapping", "Permanently Delete HVAC"]) {
      expect(menu.queryByRole("menuitem", { name })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "Monitoring & Details" })).toBeNull();
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "hvac", hvacName: "HVAC-MO", lifecycleStatus: "DECOMMISSIONED" }]);
    fireEvent.change(screen.getByRole("combobox", { name: "Lifecycle filter" }), { target: { value: "DECOMMISSIONED" } });
    fireEvent.click(await screen.findByRole("button", { name: "Historical Details" }));
    expect(screen.getByText("Read-only command history")).toBeVisible();
  });

  it("describes authority conflicts without automatically retrying", async () => {
    auth.roles = ["ROOT_ADMIN"];
    vi.mocked(BmsApi.changeHvacLifecycle).mockRejectedValue({ status: 409, body: { message: "Outstanding authority" } });
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Deactivate HVAC" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deactivate HVAC" }));
    await waitFor(() => expect(screen.getByText(/Outstanding authority.*execution deadline/)).toBeVisible());
    expect(BmsApi.changeHvacLifecycle).toHaveBeenCalledTimes(1);
  });

  it("preserves permanent deletion dependency conflicts for review", async () => {
    vi.mocked(BmsApi.deleteHvac).mockRejectedValue({ status: 409, body: { code: "DEPENDENCY_EXISTS", message: "Device mapping remains" } });
    await showListing();
    fireEvent.click(openManage().getByRole("menuitem", { name: "Permanently Delete HVAC" }));
    const dialog = within(screen.getByRole("dialog", { name: "Confirm HVAC Deletion" }));
    fireEvent.click(dialog.getByRole("button", { name: "Delete HVAC" }));
    await waitFor(() => expect(dialog.getByText(/DEPENDENCY_EXISTS: Device mapping remains/)).toBeVisible());
    expect(BmsApi.deleteHvac).toHaveBeenCalledTimes(1);
    expect(BmsApi.getHvacsByTenantSite).toHaveBeenCalledTimes(1);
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
