import { HVAC_PROTOCOL_LABELS, type CanonicalHvacProtocol } from "@/utils/hvacProtocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import Page from "./HvacDeviceMappingPage";
import LegacyPanel from "./HvacPointMappingPanel";
import { BmsApi } from "@/api/bms";
import { HvacManufacturerPointsApi } from "@/api/hvacManufacturerPoints";
const permissions = vi.hoisted(() => ({ roles: ["BMS_ADMIN"] }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: (role: string) => permissions.roles.includes(role), hasResourceRole: () => false } }));
vi.mock("@/api/bms", () => ({ BmsApi: {
  getDiscoveredDevices: vi.fn(), getHvacsByTenantSite: vi.fn(), getHvacMappings: vi.fn(), getSiteEdgeAssignment: vi.fn(),
  getHvacPointMapping: vi.fn(), upsertHvacPointMapping: vi.fn(), createSimulatorPointMappingDefaults: vi.fn(), deleteHvacPointMapping: vi.fn(), createHvacMapping: vi.fn(), unmapByMappingId: vi.fn(),
} }));
vi.mock("@/api/hvacManufacturerPoints", async (original) => ({ ...await original<typeof import("@/api/hvacManufacturerPoints")>(), HvacManufacturerPointsApi: { list: vi.fn(), create: vi.fn(), replace: vi.fn(), delete: vi.fn() } }));
vi.mock("./DiscoveredDevicesPanel", () => ({ default: () => <div>Discovered devices</div> }));
vi.mock("./LogicalHvacsPanel", () => ({ default: ({ onDropDevice }: { onDropDevice: (h: string, d: string) => void }) => <button onClick={() => onDropDevice("h", "d")}>Map device</button> }));
const mapping = { mappingId: "m", tenantId: "t", siteId: "s", hvacId: "h", hvacName: "HVAC", externalDeviceId: "d", unitName: "Unit", mappedAt: "" };
const legacy = { temperaturePoint: "inputRegister:30001", setpointPoint: "holdingRegister:40001", onoffPoint: "coil:1", fanSpeedPoint: "holdingRegister:40002", flowRatePoint: "inputRegister:30002", faultPoint: "discreteInput:1", ambientTempPoint: "inputRegister:30003" };
const parent = { id: "p", ...mapping, protocol: "MODBUS_RTU", ...legacy, configVersion: 1 };
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  permissions.roles = ["BMS_ADMIN"];
  vi.resetAllMocks(); vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", discoveredDeviceId: "d", tenantId: "t", siteId: "s", protocol: "MODBUS_RTU" }]);
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol: "MODBUS_RTU" }]);
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValueOnce([mapping]).mockResolvedValue([]);
  vi.mocked(BmsApi.getSiteEdgeAssignment).mockResolvedValue({ edgeControllerId: "edge" } as Awaited<ReturnType<typeof BmsApi.getSiteEdgeAssignment>>);
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(parent);
  vi.mocked(BmsApi.upsertHvacPointMapping).mockResolvedValue(parent);
  vi.mocked(BmsApi.createHvacMapping).mockResolvedValue(mapping);
  vi.mocked(HvacManufacturerPointsApi.list).mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function renderPage() { render(<MemoryRouter initialEntries={["/admin/tenants/t/sites/s/hvac-device-mapping"]}><Routes><Route path="/admin/tenants/:tenantId/sites/:siteId/hvac-device-mapping" element={<Page />} /></Routes></MemoryRouter>); }
describe("mapping integration and legacy regression", () => {
  it("opens manufacturer configuration within Configure Points", async () => {
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: /Configure Points/ }));
    await screen.findByText("Manufacturer Point Configuration"); await waitFor(() => expect(HvacManufacturerPointsApi.list).toHaveBeenCalledWith({ tenantId: "t", siteId: "s", hvacId: "h" }));
    expect(screen.getByDisplayValue("Modbus RTU")).toBeInTheDocument();
  });
  it.each(["MODBUS_RTU", "MODBUS_TCP", "BACNET"])("shows the generic editor below the legacy form for ROOT_ADMIN with a persisted %s mapping", async protocol => {
    permissions.roles = ["ROOT_ADMIN"];
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol });
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol }]);
    vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", discoveredDeviceId: "d", tenantId: "t", siteId: "s", protocol }]);
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: /Configure Points/ }));
    await screen.findByRole("heading", { name: "Manufacturer Point Configuration" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Add point" })).toBeEnabled());
    expect(HvacManufacturerPointsApi.list).toHaveBeenCalledWith({ tenantId: "t", siteId: "s", hvacId: "h" });
    expect(BmsApi.createSimulatorPointMappingDefaults).not.toHaveBeenCalled();
  });
  it.each(["MODBUS_RTU", "MODBUS_TCP", "BACNET"])("preserves %s and all seven legacy values", async (protocol) => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol });
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol }]);
    vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", protocol }] as Awaited<ReturnType<typeof BmsApi.getDiscoveredDevices>>);
    render(<LegacyPanel tenantId="t" siteId="s" mapping={mapping} protocol={protocol} onClose={() => {}} />);
    await screen.findByDisplayValue(HVAC_PROTOCOL_LABELS[protocol as CanonicalHvacProtocol] ?? protocol);
    fireEvent.click(screen.getByRole("button", { name: /Save/i }));
    await waitFor(() => expect(BmsApi.upsertHvacPointMapping).toHaveBeenCalledWith("t", "s", "h", expect.objectContaining({ protocol, ...legacy })));
    expect(BmsApi.createSimulatorPointMappingDefaults).not.toHaveBeenCalled();
  });
  it("refuses to save unknown protocols as simulator", async () => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol: "UNKNOWN" });
    render(<LegacyPanel tenantId="t" siteId="s" mapping={mapping} protocol="UNKNOWN" onClose={() => {}} />);
    await screen.findByDisplayValue("UNKNOWN"); fireEvent.click(screen.getByRole("button", { name: /Save/i }));
    expect(BmsApi.upsertHvacPointMapping).not.toHaveBeenCalled();
  });
  it("retains simulator defaults on device mapping", async () => {
    vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", discoveredDeviceId: "d", tenantId: "t", siteId: "s", protocol: "SIMULATOR" }]);
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol: "SIMULATOR" }]);
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol: "SIMULATOR" });
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: "Map device" }));
    await waitFor(() => expect(BmsApi.createSimulatorPointMappingDefaults).toHaveBeenCalledWith("t", "s", "h", { edgeControllerId: "edge", externalDeviceId: "d", unitName: "Unit" }));
    expect(BmsApi.createHvacMapping).toHaveBeenCalledWith("t", "s", { hvacId: "h", externalDeviceId: "d" });
  });
  it.each(["SIMULATOR", "BACNET", "MODBUS_TCP", "MODBUS_RTU"])("assigns compatible %s devices", async protocol => {
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol }]);
    vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", discoveredDeviceId: "d", tenantId: "t", siteId: "s", protocol }] as Awaited<ReturnType<typeof BmsApi.getDiscoveredDevices>>);
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol });
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: "Map device" }));
    await waitFor(() => expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1));
  });
  it.each(["SIMULATOR", "MODBUS_TCP", "UNKNOWN", undefined])("blocks incompatible discovered %s", async protocol => {
    vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", discoveredDeviceId: "d", tenantId: "t", siteId: "s", protocol }] as Awaited<ReturnType<typeof BmsApi.getDiscoveredDevices>>);
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: "Map device" }));
    await screen.findByText(/Configuration Review Required/);
    expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
  });
  it("rechecks stale logical HVAC state before assignment", async () => {
    renderPage(); const map = await screen.findByRole("button", { name: "Map device" });
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol: "SIMULATOR" }]);
    fireEvent.click(map); await screen.findByText(/Configuration Review Required/);
    expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
  });
  it("explains backend protocol rejection", async () => {
    vi.mocked(BmsApi.createHvacMapping).mockRejectedValue({ status: 400, body: { code: "PROTOCOL_INCOMPATIBLE", discoveredProtocol: "MODBUS_RTU", selectedProtocol: "SIMULATOR" } });
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: "Map device" }));
    expect(await screen.findByText(/device protocol MODBUS_RTU is incompatible with selected protocol SIMULATOR/)).toBeInTheDocument();
  });
  it("keeps unsaved physical selection from enabling manufacturer mutations", async () => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol: "SIMULATOR" });
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: /Configure Points/ }));
    await screen.findByText(/Simulator uses the existing seven/);
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "MODBUS_RTU" } });
    expect(screen.getByText(/Unsaved protocol: MODBUS_RTU/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add point" })).not.toBeInTheDocument();
    expect(HvacManufacturerPointsApi.list).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save Mapping" })).toBeDisabled();
  });
  it("ignores a delayed legacy response after selecting another HVAC", async () => {
    let resolveOld!: (value: typeof parent) => void;
    vi.mocked(BmsApi.getHvacPointMapping).mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
    const { rerender } = render(<LegacyPanel tenantId="t" siteId="s" mapping={mapping} protocol="MODBUS_RTU" onClose={() => {}} />);
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, hvacId: "new", protocol: "BACNET" });
    rerender(<LegacyPanel tenantId="t" siteId="s" mapping={{ ...mapping, hvacId: "new" }} protocol="BACNET" onClose={() => {}} />);
    await screen.findByText(/Saved protocol: BACNET/);
    await act(async () => { resolveOld(parent); });
    expect(screen.getByText(/Saved protocol: BACNET/)).toBeInTheDocument();
    expect(screen.queryByText(/Saved protocol: MODBUS_RTU/)).not.toBeInTheDocument();
  });
  it.each(["MODBUS", "BACNET_IP"])("keeps legacy %s readable while blocking Map and Save", async protocol => {
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol }]);
    vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", discoveredDeviceId: "d", tenantId: "t", siteId: "s", protocol }] as Awaited<ReturnType<typeof BmsApi.getDiscoveredDevices>>);
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Map device" }));
    await screen.findByText(/Configuration Review Required/);
    expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Configure Points/ }));
    await screen.findByText(new RegExp(`Saved protocol: ${protocol}`));
    expect(screen.getByDisplayValue(protocol)).toBeInTheDocument();
    for (const reference of Object.values(legacy)) expect(screen.getByDisplayValue(reference)).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save Mapping" });
    expect(save).toBeDisabled(); fireEvent.click(save);
    expect(BmsApi.upsertHvacPointMapping).not.toHaveBeenCalled();
    expect(HvacManufacturerPointsApi.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add point" })).not.toBeInTheDocument();
  });
  it("preserves unmapping and closes configuration when no point mapping remains", async () => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(null);
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: /Configure Points/ }));
    await screen.findByText("Manufacturer Point Configuration");
    fireEvent.click(screen.getByRole("button", { name: /Unmap/ }));
    await waitFor(() => expect(BmsApi.unmapByMappingId).toHaveBeenCalledWith("t", "s", "m"));
    await waitFor(() => expect(screen.queryByText("Manufacturer Point Configuration")).not.toBeInTheDocument());
  });
});

it.each(["MODBUS_TCP", "MODBUS_RTU"])("round-trips %s target fields", async protocol => {
 const target = protocol === "MODBUS_TCP" ? { modbusTcpHost: "192.168.1.10", modbusTcpPort: 502, modbusUnitId: 1, modbusRtuBusId: null } : { modbusRtuBusId: "bus_A", modbusUnitId: 7, modbusTcpHost: null, modbusTcpPort: null };
 vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol, ...target });
 vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: "h", protocol }]);
 vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", protocol }] as Awaited<ReturnType<typeof BmsApi.getDiscoveredDevices>>);
 render(<LegacyPanel tenantId="t" siteId="s" mapping={mapping} protocol={protocol} onClose={() => {}} />);
 await screen.findByDisplayValue(protocol === "MODBUS_TCP" ? "192.168.1.10" : "bus_A");
 fireEvent.click(screen.getByRole("button", { name: "Save Mapping" }));
 await waitFor(() => expect(BmsApi.upsertHvacPointMapping).toHaveBeenCalledWith("t", "s", "h", expect.objectContaining(target)));
});
it("allows site managers to read but prevents mapping mutations and simulator defaults", async () => {
 permissions.roles = ["SITE_MANAGER"];
 vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol: "SIMULATOR" });
 render(<LegacyPanel tenantId="t" siteId="s" mapping={mapping} protocol="SIMULATOR" onClose={() => {}} />);
 await screen.findByDisplayValue("Simulator");
 for (const name of ["Save Mapping", "Delete Points", "Simulator Defaults"]) {
  expect(screen.getByRole("button", { name })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name }));
 }
 expect(BmsApi.upsertHvacPointMapping).not.toHaveBeenCalled();
 expect(BmsApi.deleteHvacPointMapping).not.toHaveBeenCalled();
 expect(BmsApi.createSimulatorPointMappingDefaults).not.toHaveBeenCalled();
});

it("reserves simulator defaults for ROOT_ADMIN without granting mapping mutation", async () => {
 permissions.roles = ["ROOT_ADMIN"];
 render(<LegacyPanel tenantId="t" siteId="s" mapping={mapping} protocol="SIMULATOR" edgeControllerId="edge" onClose={() => {}} />);
 const defaults = await screen.findByRole("button", { name: "Simulator Defaults" });
 expect(screen.getByRole("button", { name: "Save Mapping" })).toBeDisabled();
 expect(BmsApi.getHvacPointMapping).not.toHaveBeenCalled();
 fireEvent.click(defaults);
 await waitFor(() => expect(BmsApi.createSimulatorPointMappingDefaults).toHaveBeenCalledWith("t", "s", "h", { edgeControllerId: "edge", externalDeviceId: "d", unitName: "Unit" }));
});

it("offers confirmed removal after a POINT_MAPPING_EXISTS unmapping conflict", async () => {
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(null);
  vi.mocked(BmsApi.getHvacMappings).mockReset().mockResolvedValue([mapping]);
  vi.mocked(BmsApi.unmapByMappingId).mockRejectedValueOnce({ status: 409, body: { code: "POINT_MAPPING_EXISTS" } });
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: /Unmap/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "Remove HVAC Point Configuration" }));
  expect(BmsApi.deleteHvacPointMapping).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Remove Point Configuration" }));
  expect(await screen.findByText(/Point configuration removed/)).toBeVisible();
  expect(BmsApi.deleteHvacPointMapping).toHaveBeenCalledWith("t", "s", "h");
  expect(BmsApi.unmapByMappingId).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /Unmap/ }));
  expect(BmsApi.unmapByMappingId).toHaveBeenCalledTimes(2);
});

it("explains a point removal authority conflict without deselecting or retrying", async () => {
  vi.mocked(BmsApi.deleteHvacPointMapping).mockRejectedValue({ status: 409, body: { message: "Command authority outstanding" } });
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: /Unmap/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "Remove HVAC Point Configuration" }));
  fireEvent.click(dialog.getByRole("button", { name: "Remove Point Configuration" }));
  await waitFor(() => expect(dialog.getByText(/Command authority outstanding.*execution deadline/)).toBeVisible());
  expect(BmsApi.deleteHvacPointMapping).toHaveBeenCalledTimes(1);
  expect(BmsApi.unmapByMappingId).not.toHaveBeenCalled();
});
