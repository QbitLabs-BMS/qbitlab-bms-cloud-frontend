import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import Page from "./HvacDeviceMappingPage";
import LegacyPanel from "./HvacPointMappingPanel";
import { BmsApi } from "@/api/bms";
import { HvacManufacturerPointsApi } from "@/api/hvacManufacturerPoints";
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: (role: string) => role === "BMS_ADMIN", hasResourceRole: () => false } }));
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
  vi.resetAllMocks(); vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ externalDeviceId: "d", discoveredDeviceId: "d", tenantId: "t", siteId: "s", protocol: "MODBUS_RTU" }]);
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([]);
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([mapping]);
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
    expect(screen.getByDisplayValue("MODBUS_RTU")).toBeInTheDocument();
  });
  it.each(["MODBUS_RTU", "MODBUS_TCP", "BACNET_IP"])("preserves %s and all seven legacy values", async (protocol) => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol });
    render(<LegacyPanel tenantId="t" siteId="s" mapping={mapping} protocol={protocol} onClose={() => {}} />);
    await screen.findByDisplayValue(protocol);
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
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: "Map device" }));
    await waitFor(() => expect(BmsApi.createSimulatorPointMappingDefaults).toHaveBeenCalledWith("t", "s", "h", { edgeControllerId: "edge", externalDeviceId: "d", unitName: "Unit" }));
    expect(BmsApi.createHvacMapping).toHaveBeenCalledWith("t", "s", { hvacId: "h", externalDeviceId: "d" });
  });
  it("preserves unmapping and closes configuration", async () => {
    renderPage(); fireEvent.click(await screen.findByRole("button", { name: /Configure Points/ }));
    await screen.findByText("Manufacturer Point Configuration");
    fireEvent.click(screen.getByRole("button", { name: /Unmap/ }));
    await waitFor(() => expect(BmsApi.unmapByMappingId).toHaveBeenCalledWith("t", "s", "m"));
    await waitFor(() => expect(screen.queryByText("Manufacturer Point Configuration")).not.toBeInTheDocument());
  });
});
