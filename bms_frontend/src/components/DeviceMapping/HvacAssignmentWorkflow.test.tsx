import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { BmsApi, type HvacPointMappingResponse } from "@/api/bms";
import Page from "./HvacDeviceMappingPage";
import Sources from "./DiscoveredDevicesPanel";

vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: () => true, hasResourceRole: () => false } }));
vi.mock("@/api/bms", () => ({ BmsApi: {
  getDiscoveredDevices: vi.fn(), getHvacsByTenantSite: vi.fn(), getHvacMappings: vi.fn(), getSiteEdgeAssignment: vi.fn(),
  getHvacPointMapping: vi.fn(), createHvacMapping: vi.fn(), createSimulatorPointMappingDefaults: vi.fn(),
} }));
// Real source and target panels are rendered; all network operations remain mocked.
const device = { discoveredDeviceId: "discovery-id", externalDeviceId: "modbus-rtu-pt100-1", tenantId: "t", siteId: "s", protocol: "MODBUS_RTU", deviceName: "PT100" };
const hvac = { hvacId: "h", tenantId: "t", siteId: "s", hvacName: "Target", protocol: "MODBUS_RTU" };
const mapping = { hvacName: "Target", mappingId: "m", tenantId: "t", siteId: "s", hvacId: "h", externalDeviceId: device.externalDeviceId, unitName: "PT100", mappedAt: "" };
const edgeAssignment = { assignmentId: "a", edgeControllerId: "edge", edgeKey: "edge-key", edgeName: "Demo edge", status: "ACTIVE", tenantId: "t", siteId: "s" };
const parent: HvacPointMappingResponse = { id: "p", tenantId: "t", siteId: "s", hvacId: "h", externalDeviceId: device.externalDeviceId, protocol: "MODBUS_RTU" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([device]);
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac]);
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([]);
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(null);
  vi.mocked(BmsApi.getSiteEdgeAssignment).mockResolvedValue(edgeAssignment);
  vi.mocked(BmsApi.createHvacMapping).mockResolvedValue(mapping);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
async function page() {
  const rendered = render(<MemoryRouter initialEntries={["/admin/tenants/t/sites/s/hvac-device-mapping"]}><Routes><Route path="/admin/tenants/:tenantId/sites/:siteId/hvac-device-mapping" element={<Page />} /></Routes></MemoryRouter>);
  await screen.findByText("Logical BMS HVACs");
  const source = rendered.container.querySelector<HTMLElement>('[draggable="true"]')!;
  const target = rendered.container.querySelector<HTMLElement>('[data-hvac-id="h"]')!;
  const values: Record<string, string> = {};
  const transfer = { effectAllowed: "", dropEffect: "", setData: (type: string, value: string) => { values[type] = value; }, getData: (type: string) => values[type] ?? "" };
  function start() { fireEvent.dragStart(source, { dataTransfer: transfer }); fireEvent.dragEnter(target); }
  function drop() {
    // preventDefault is required for a browser to dispatch the subsequent drop.
    expect(fireEvent.dragOver(target, { dataTransfer: transfer })).toBe(false);
    fireEvent.drop(target, { dataTransfer: transfer });
    fireEvent.dragEnd(source);
  }
  return { source, target, transfer, start, drop };
}
async function rejected(target: HTMLElement, text: RegExp) {
  await waitFor(() => expect(within(target).getByRole("alert")).toHaveTextContent(text));
  expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
  expect(within(target).queryByText("Ready")).not.toBeInTheDocument();
}
it("assigns an external-ID-only RTU source with no parent after fresh validation", async () => {
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ ...device, discoveredDeviceId: undefined }]);
  const view = await page(); view.start();
  expect(view.transfer.getData("text/plain")).toBe(device.externalDeviceId);
  view.drop();
  await waitFor(() => expect(BmsApi.createHvacMapping).toHaveBeenCalledWith("t", "s", { hvacId: "h", externalDeviceId: device.externalDeviceId }));
  expect(BmsApi.createSimulatorPointMappingDefaults).not.toHaveBeenCalled();
});
it("does not allow dragging a device missing both identifiers", () => {
  const { container } = render(<Sources devices={[{ ...device, discoveredDeviceId: "", externalDeviceId: "" }]} draggingDeviceId={null} onStartDrag={vi.fn()} onEndDrag={vi.fn()} />);
  expect(container.querySelector('[draggable="true"]')).toBeNull();
  expect(screen.getByText("ID: Unavailable")).toBeInTheDocument();
});
it("accepts a valid existing parent without rewriting it", async () => {
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(parent);
  const view = await page(); view.start(); view.drop();
  await waitFor(() => expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1));
  expect(parent.protocol).toBe("MODBUS_RTU");
});
it("treats a parent 404 as absence", async () => {
  vi.mocked(BmsApi.getHvacPointMapping).mockRejectedValue({ status: 404 });
  const view = await page(); view.start(); view.drop();
  await waitFor(() => expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1));
});
it("revalidates a stale cached mismatch before POST", async () => {
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValueOnce([{ ...hvac, protocol: "SIMULATOR" }]).mockResolvedValue([hvac]);
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValueOnce({ ...parent, protocol: "SIMULATOR" }).mockResolvedValue(null);
  const view = await page(); view.start();
  expect(within(view.target).getByRole("alert")).toHaveTextContent("incompatible");
  expect(within(view.target).getByText("Review required")).toBeInTheDocument();
  view.drop();
  await waitFor(() => expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1));
  expect(BmsApi.getHvacMappings).toHaveBeenCalledTimes(3); // load, validation, success refresh
});
it.each(["SIMULATOR", "MODBUS_TCP", "BACNET", "MODBUS", "BACNET_IP", "UNKNOWN", undefined])("rejects fresh discovered protocol %s without POST", async protocol => {
  const view = await page();
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ ...device, protocol }]);
  view.start(); view.drop();
  await rejected(view.target, /Configuration Review Required/);
});
it.each(["SIMULATOR", "MODBUS_TCP", "BACNET", "MODBUS", "BACNET_IP", undefined])("rejects fresh logical protocol %s without POST", async protocol => {
  const view = await page();
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ ...hvac, protocol }]);
  view.start(); view.drop(); await rejected(view.target, /Configuration Review Required/);
});
it.each(["SIMULATOR", "MODBUS_TCP", "MODBUS", "BACNET_IP"])("rejects incompatible saved parent %s", async protocol => {
  const view = await page();
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, protocol });
  view.start(); view.drop(); await rejected(view.target, /Configuration Review Required/);
});
it.each([{}, [], { data: null }, { ...parent, protocol: undefined }, { protocol: "MODBUS_RTU" }])("fails closed for malformed parent %j", async value => {
  const view = await page();
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(value as HvacPointMappingResponse);
  view.start(); view.drop(); await rejected(view.target, /Configuration Review Required/);
});
it.each(["tenantId", "siteId", "hvacId", "externalDeviceId"])("rejects a parent with incorrect %s", async field => {
  const view = await page();
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...parent, [field]: "other" });
  view.start(); view.drop(); await rejected(view.target, /different device or scope/);
});
it.each(["tenantId", "siteId", "discoveredDeviceId"])("rejects a fresh device with changed %s", async field => {
  const view = await page();
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ ...device, [field]: "other" }]);
  view.start(); view.drop(); await rejected(view.target, /identity\/scope changed/);
});
it("rejects an assignment created since the page loaded", async () => {
  const view = await page();
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([mapping]);
  view.start(); view.drop(); await rejected(view.target, /already mapped/);
});
it("rejects a device assigned to another HVAC since the page loaded", async () => {
  const view = await page();
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([{ ...mapping, hvacId: "other" }]);
  view.start(); view.drop(); await rejected(view.target, /already mapped/);
});
it("clears cached warnings after a cancelled drag", async () => {
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ ...hvac, protocol: "SIMULATOR" }]);
  const view = await page(); view.start();
  expect(within(view.target).getByRole("alert")).toHaveTextContent("incompatible");
  fireEvent.dragEnd(view.source);
  expect(within(view.target).queryByRole("alert")).not.toBeInTheDocument();
  expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
});
it("shows pending validation and retains asynchronous errors on the card", async () => {
  const view = await page();
  let fail!: (reason: Error) => void;
  vi.mocked(BmsApi.getDiscoveredDevices).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  view.start(); view.drop();
  expect(within(view.target).getByText("Validating")).toBeInTheDocument();
  expect(view.target).toHaveAttribute("aria-busy", "true");
  await act(async () => fail(new Error("Validation unavailable")));
  await rejected(view.target, /Validation unavailable/);
  expect(within(view.target).getByText("Review required")).toBeInTheDocument();
});
it("retains simulator defaults only for a compatible simulator assignment", async () => {
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([{ ...device, protocol: "SIMULATOR" }]);
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ ...hvac, protocol: "SIMULATOR" }]);
  const view = await page(); view.start(); view.drop();
  await waitFor(() => expect(BmsApi.createSimulatorPointMappingDefaults).toHaveBeenCalledWith("t", "s", "h", expect.objectContaining({ externalDeviceId: device.externalDeviceId })));
});
it.each(["tenantId", "siteId"])("rejects a freshly retrieved HVAC in the wrong %s", async field => {
  const view = await page();
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ ...hvac, [field]: "other" }]);
  view.start(); view.drop(); await rejected(view.target, /identity\/scope changed/);
});
it("rejects a device absent from the fresh discovery list", async () => {
  const view = await page();
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([]);
  view.start(); view.drop(); await rejected(view.target, /missing or ambiguous/);
});
it("rejects malformed fresh assignment state", async () => {
  const view = await page();
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([{ ...mapping, siteId: "other" }]);
  view.start(); view.drop(); await rejected(view.target, /malformed or out-of-scope assignment/);
});
it("keeps already-mapped targets unavailable for drop", async () => {
  // Keep the dragged device visible; the target is assigned to another device.
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([{ ...mapping, externalDeviceId: "other-device" }]);
  const view = await page(); view.start();
  expect(fireEvent.dragOver(view.target, { dataTransfer: view.transfer })).toBe(true);
  fireEvent.drop(view.target, { dataTransfer: view.transfer });
  expect(BmsApi.getDiscoveredDevices).toHaveBeenCalledTimes(1);
  expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
  expect(within(view.target).getByText("Mapped")).toBeInTheDocument();
});
it("does not post a second assignment while fresh validation is pending", async () => {
  const view = await page();
  let complete!: (value: typeof device[]) => void;
  vi.mocked(BmsApi.getDiscoveredDevices).mockReturnValue(new Promise(resolve => { complete = resolve; }));
  view.start(); view.drop();
  fireEvent.drop(view.target, { dataTransfer: view.transfer });
  expect(BmsApi.getDiscoveredDevices).toHaveBeenCalledTimes(2);
  await act(async () => complete([device]));
  await waitFor(() => expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1));
});
it("keeps a backend assignment rejection beside its target", async () => {
  const view = await page();
  vi.mocked(BmsApi.createHvacMapping).mockRejectedValue({ status: 400, body: { code: "PROTOCOL_INCOMPATIBLE", discoveredProtocol: "MODBUS_RTU", selectedProtocol: "MODBUS_TCP" } });
  view.start(); view.drop();
  await waitFor(() => expect(within(view.target).getByRole("alert")).toHaveTextContent("device protocol MODBUS_RTU is incompatible with selected protocol MODBUS_TCP"));
  expect(within(view.target).getByText("Review required")).toBeInTheDocument();
});

it("keeps an existing SIMULATOR assignment valid while an unrelated RTU candidate is dragged", async () => {
  const simulator = { ...device, discoveredDeviceId: "sim-discovery", externalDeviceId: "sim-device", protocol: "SIMULATOR", deviceName: "Demo simulator" };
  const simHvac = { ...hvac, hvacId: "sim-hvac", hvacName: "HVAC-1", protocol: "SIMULATOR" };
  const simMapping = { ...mapping, hvacId: simHvac.hvacId, externalDeviceId: simulator.externalDeviceId, unitName: "Simulator assignment" };
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([device, simulator]);
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, simHvac]);
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([simMapping]);
  vi.mocked(BmsApi.getHvacPointMapping).mockImplementation(async (_tenant, _site, hvacId) => hvacId === simHvac.hvacId ? { ...parent, hvacId, externalDeviceId: simulator.externalDeviceId, protocol: "SIMULATOR" } : null);
  const view = await page();
  const simCard = document.querySelector<HTMLElement>('[data-hvac-id="sim-hvac"]')!;
  expect(within(simCard).queryByRole("alert")).not.toBeInTheDocument();
  view.start();
  expect(within(simCard).queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.dragEnd(view.source);
  expect(within(simCard).queryByRole("alert")).not.toBeInTheDocument();
  expect(within(simCard).getByText("Mapped")).toBeInTheDocument();
  expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
});

it("keeps a genuine persisted mismatch visible independently of the dragged candidate", async () => {
  const assignedDevice = { ...device, discoveredDeviceId: "assigned-discovery", externalDeviceId: "assigned-device", protocol: "MODBUS_RTU" };
  const assignedHvac = { ...hvac, hvacId: "conflict-hvac", protocol: "SIMULATOR" };
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([device, assignedDevice]);
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, assignedHvac]);
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([{ ...mapping, hvacId: assignedHvac.hvacId, externalDeviceId: assignedDevice.externalDeviceId }]);
  const view = await page();
  const conflictCard = document.querySelector<HTMLElement>('[data-hvac-id="conflict-hvac"]')!;
  const before = within(conflictCard).getByRole("alert").textContent;
  expect(before).toContain("incompatible");
  view.start(); fireEvent.dragEnd(view.source);
  expect(within(conflictCard).getByRole("alert").textContent).toBe(before);
  fireEvent.drop(conflictCard, { dataTransfer: view.transfer });
  expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
});

it("keeps candidate rejection feedback on its own HVAC card", async () => {
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, { ...hvac, hvacId: "other-hvac", protocol: "SIMULATOR" }]);
  const view = await page(); view.start();
  const otherCard = document.querySelector<HTMLElement>('[data-hvac-id="other-hvac"]')!;
  expect(within(otherCard).queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.dragLeave(view.target); fireEvent.dragEnter(otherCard);
  expect(within(view.target).queryByRole("alert")).not.toBeInTheDocument();
  expect(within(otherCard).getByRole("alert")).toHaveTextContent("incompatible");
  fireEvent.dragEnd(view.source);
  expect(within(otherCard).queryByRole("alert")).not.toBeInTheDocument();
  expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
});

it("preserves a persisted parent ownership conflict on its own mapped HVAC", async () => {
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, { ...hvac, hvacId: "main-hvac", hvacName: "HVAC-Main" }]);
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([{ ...mapping, hvacId: "main-hvac", externalDeviceId: "historical-device" }]);
  vi.mocked(BmsApi.getHvacPointMapping).mockImplementation(async (_tenant, _site, hvacId) => hvacId === "main-hvac" ? { ...parent, hvacId, externalDeviceId: "different-owner" } : null);
  const view = await page(); view.start(); fireEvent.dragEnd(view.source);
  const mainCard = document.querySelector<HTMLElement>('[data-hvac-id="main-hvac"]')!;
  expect(within(mainCard).getByRole("alert")).toHaveTextContent("saved point mapping device or scope differs");
  expect(within(view.target).queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps backend DEVICE_ALREADY_ASSIGNED conflicts visible on the affected target", async () => {
  const view = await page();
  vi.mocked(BmsApi.createHvacMapping).mockRejectedValue({ status: 409, body: { code: "DEVICE_ALREADY_ASSIGNED" } });
  view.start(); view.drop();
  await waitFor(() => expect(within(view.target).getByRole("alert")).toHaveTextContent("DEVICE_ALREADY_ASSIGNED"));
  expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1);
});

it("clears a rejected candidate when another source is selected without affecting unrelated cards", async () => {
  const second = { ...device, discoveredDeviceId: "second-id", externalDeviceId: "second-device", deviceName: "Second source" };
  vi.mocked(BmsApi.getDiscoveredDevices).mockResolvedValue([device, second]);
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, { ...hvac, hvacId: "sensor", hvacName: "HVAC-Sensor" }]);
  const view = await page();
  vi.mocked(BmsApi.createHvacMapping).mockRejectedValue({ status: 409, body: { code: "DEVICE_ALREADY_ASSIGNED" } });
  view.start(); view.drop();
  await waitFor(() => expect(within(view.target).getByRole("alert")).toHaveTextContent(`Last rejected assignment for ${device.externalDeviceId}: DEVICE_ALREADY_ASSIGNED`));
  const sensor = document.querySelector<HTMLElement>('[data-hvac-id="sensor"]')!;
  expect(within(sensor).queryByRole("alert")).not.toBeInTheDocument();
  const secondSource = screen.getByText("Second source").closest('[draggable="true"]')!;
  fireEvent.dragStart(secondSource, { dataTransfer: view.transfer }); fireEvent.dragEnter(sensor);
  expect(within(view.target).queryByRole("alert")).not.toBeInTheDocument();
  expect(within(sensor).queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText(/Last rejected assignment/)).not.toBeInTheDocument();
  fireEvent.dragEnd(secondSource);
  expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1);
});

it("clears rejected-attempt feedback on refresh without clearing a persisted parent conflict", async () => {
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, { ...hvac, hvacId: "main", hvacName: "HVAC-Main" }]);
  vi.mocked(BmsApi.getHvacPointMapping).mockImplementation(async (_t, _s, id) => id === "main" ? { ...parent, hvacId: id, tenantId: "wrong-tenant" } : null);
  const view = await page();
  vi.mocked(BmsApi.createHvacMapping).mockRejectedValue({ status: 409, body: { code: "DEVICE_ALREADY_ASSIGNED" } });
  view.start(); view.drop();
  await waitFor(() => expect(within(view.target).getByRole("alert")).toHaveTextContent("DEVICE_ALREADY_ASSIGNED"));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Logical BMS HVACs");
  const refreshed = document.querySelector<HTMLElement>('[data-hvac-id="h"]')!;
  const main = document.querySelector<HTMLElement>('[data-hvac-id="main"]')!;
  expect(within(refreshed).queryByRole("alert")).not.toBeInTheDocument();
  expect(within(main).getByRole("alert")).toHaveTextContent("saved point mapping identity or scope is invalid");
  expect(screen.queryByText(/Last rejected assignment/)).not.toBeInTheDocument();
  expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(1);
});

it("retains independently loaded ownership problems after cancellation and refresh", async () => {
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, { ...hvac, hvacId: "owner", hvacName: "Owner" }]);
  vi.mocked(BmsApi.getHvacMappings).mockResolvedValue([{ ...mapping, hvacId: "owner", externalDeviceId: "historical-device" }]);
  vi.mocked(BmsApi.getHvacPointMapping).mockImplementation(async (_t, _s, id) => id === "h" ? { ...parent, externalDeviceId: "historical-device" } : null);
  const view = await page(); view.start(); fireEvent.dragEnd(view.source);
  expect(within(view.target).getByRole("alert")).toHaveTextContent("saved point mapping device is assigned to another logical HVAC");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Logical BMS HVACs");
  expect(within(document.querySelector<HTMLElement>('[data-hvac-id="h"]')!).getByRole("alert")).toHaveTextContent("assigned to another logical HVAC");
  expect(BmsApi.createHvacMapping).not.toHaveBeenCalled();
});

it("replaces the source/target rejection on a new attempted pair rather than retaining both", async () => {
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([hvac, { ...hvac, hvacId: "sensor", hvacName: "HVAC-Sensor" }]);
  const view = await page();
  vi.mocked(BmsApi.createHvacMapping).mockRejectedValue({ status: 409, body: { code: "DEVICE_ALREADY_ASSIGNED" } });
  view.start(); view.drop();
  await waitFor(() => expect(within(view.target).getByRole("alert")).toHaveTextContent("DEVICE_ALREADY_ASSIGNED"));
  view.start();
  const sensor = document.querySelector<HTMLElement>('[data-hvac-id="sensor"]')!;
  fireEvent.dragLeave(view.target); fireEvent.dragEnter(sensor);
  fireEvent.dragOver(sensor, { dataTransfer: view.transfer }); fireEvent.drop(sensor, { dataTransfer: view.transfer }); fireEvent.dragEnd(view.source);
  await waitFor(() => expect(within(sensor).getByRole("alert")).toHaveTextContent("DEVICE_ALREADY_ASSIGNED"));
  expect(within(view.target).queryByRole("alert")).not.toBeInTheDocument();
  expect(BmsApi.createHvacMapping).toHaveBeenCalledTimes(2);
});
