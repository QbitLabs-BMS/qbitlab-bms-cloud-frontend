import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Panel, { validateManufacturerPoint } from "./ManufacturerPointConfigurationPanel";
import { BmsApi } from "@/api/bms";
import { HvacManufacturerPointsApi as api, type ManufacturerPoint, type ManufacturerPointRequest } from "@/api/hvacManufacturerPoints";
const auth = vi.hoisted(() => ({ role: "BMS_ADMIN", client: false }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: (role: string) => !auth.client && auth.role === role, hasResourceRole: (role: string, client: string) => auth.client && client === "bms-frontend" && auth.role === role } }));
vi.mock("@/api/bms", () => ({ BmsApi: { getHvacPointMapping: vi.fn(), upsertHvacPointMapping: vi.fn() } }));
vi.mock("@/api/hvacManufacturerPoints", async (original) => ({ ...await original<typeof import("@/api/hvacManufacturerPoints")>(), HvacManufacturerPointsApi: { list: vi.fn(), create: vi.fn(), replace: vi.fn(), delete: vi.fn() } }));
const scope = { tenantId: "t", siteId: "s", hvacId: "h" };
const point: ManufacturerPoint = { id: "p", pointKey: "pressure", displayName: "Pressure", manufacturerRef: null, manufacturerMetadata: { vendor: { bytes: [1, 2], enabled: false } }, description: null, protocolRef: "holdingRegister:20", dataType: "float32", scaleFactor: null, valueOffset: null, byteOrder: null, wordOrder: "little", readable: true, writable: false, minValue: null, maxValue: null, enabled: true };
function parent(protocol = "MODBUS_RTU", configVersion = 1) {
  return { id: "mapping", ...scope, externalDeviceId: "device", protocol, configVersion };
}
beforeEach(() => {
  vi.resetAllMocks(); auth.role = "BMS_ADMIN"; auth.client = false;
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(parent());
  vi.mocked(api.list).mockResolvedValue([point]);
});
afterEach(cleanup);
async function loaded() { render(<Panel {...scope} />); await screen.findByText("Pressure"); }
function set(label: string, value: string) { fireEvent.change(screen.getByLabelText(label), { target: { value } }); }

describe("manufacturer point configuration", () => {
  it("preserves all unchanged fields on replacement and refreshes parent version and children", async () => {
    await loaded(); fireEvent.click(screen.getByRole("button", { name: "Edit pressure" }));
    set("Display name", "Updated pressure");
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(parent("MODBUS_RTU", 2));
    fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    const { id: _id, ...request } = point;
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(scope, "p", { ...request, displayName: "Updated pressure" }));
    await screen.findByText(/Configuration version: 2/);
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(BmsApi.getHvacPointMapping).toHaveBeenCalledTimes(3);
  });
  it("creates a full point request", async () => {
    await loaded(); fireEvent.click(screen.getByRole("button", { name: "Add point" }));
    set("Point key", "supply"); set("Display name", "Supply"); set("Protocol reference", "holdingRegister:40");
    fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(scope, expect.objectContaining({ pointKey: "supply", protocolRef: "holdingRegister:40", manufacturerMetadata: null })));
    expect(Object.keys(vi.mocked(api.create).mock.calls[0][1])).toHaveLength(17);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
  });
  it("deletes only the selected point and refreshes", async () => {
    await loaded(); fireEvent.click(screen.getByRole("button", { name: "Delete pressure" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(scope, "p"));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });
  it("bounds 1,025 rows, searches, filters and resets pagination", async () => {
    vi.mocked(api.list).mockResolvedValue(Array.from({ length: 1025 }, (_, i) => ({ ...point, id: `${i}`, pointKey: `point${i}`, displayName: `Point ${i}`, enabled: i % 2 === 0, writable: i % 2 === 1 })));
    render(<Panel {...scope} />); await screen.findByText("Point 0");
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(26);
    fireEvent.click(screen.getByRole("button", { name: "Next" })); expect(screen.getByText("Point 25")).toBeInTheDocument();
    set("Search points", "point1024"); expect(screen.getByText("Point 1024")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    set("Search points", ""); set("Enabled filter", "DISABLED"); expect(screen.getByText("Point 1")).toBeInTheDocument(); expect(screen.queryByText("Point 0")).not.toBeInTheDocument();
    set("Permission filter", "READABLE"); set("Points per page", "100"); expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(101);
  });
  it.each(["ADMIN", "SITE_MANAGER"])("does not grant %s mutation access", async (role) => {
    auth.role = role; render(<Panel {...scope} />);
    if (role === "SITE_MANAGER") await screen.findByText("Pressure");
    expect(screen.queryByRole("button", { name: "Add point" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit pressure" })).not.toBeInTheDocument();
    if (role === "ADMIN") expect(api.list).not.toHaveBeenCalled();
  });
  it.each([false, true])("allows ROOT_ADMIN physical point editing with client-role=%s", async client => {
    auth.role = "ROOT_ADMIN"; auth.client = client;
    await loaded();
    expect(BmsApi.getHvacPointMapping).toHaveBeenCalledWith("t", "s", "h");
    expect(screen.getByRole("button", { name: "Add point" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Edit pressure" }));
    set("Display name", "Root reviewed pressure");
    fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(scope, "p", expect.objectContaining({ displayName: "Root reviewed pressure" })));
  });
  it("accepts the bms-frontend BMS_ADMIN client role", async () => { auth.client = true; await loaded(); expect(screen.getByRole("button", { name: "Add point" })).toBeEnabled(); });
  it.each(["SIMULATOR", "UNKNOWN", "MODBUS", "BACNET_IP"])("does not request children for %s", async (protocol) => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(parent(protocol)); render(<Panel {...scope} />);
    await waitFor(() => expect(screen.queryByText("Loading manufacturer points...")).not.toBeInTheDocument());
    expect(api.list).not.toHaveBeenCalled(); expect(screen.queryByRole("button", { name: "Add point" })).not.toBeInTheDocument();
  });
  it("blocks manufacturer mutation controls for an existing protocol mismatch", async () => {
    render(<Panel {...scope} compatibilityIssue="Configuration Review Required" />);
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Add point" })).not.toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });
  it("requires an existing parent mapping", async () => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(null); render(<Panel {...scope} />);
    await screen.findByText(/Save a parent point mapping/); expect(api.list).not.toHaveBeenCalled();
  });
  it("rejects malformed metadata without a mutation", async () => {
    await loaded(); fireEvent.click(screen.getByRole("button", { name: "Edit pressure" }));
    set("Manufacturer metadata (JSON object or null)", "[]"); fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    await screen.findByRole("alert"); expect(api.replace).not.toHaveBeenCalled();
  });
  it("does not repeat a successful mutation when refresh fails", async () => {
    await loaded(); fireEvent.click(screen.getByRole("button", { name: "Edit pressure" }));
    vi.mocked(api.list).mockResolvedValueOnce([point]).mockRejectedValue({ status: 500 }); fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Point change saved, but refresh failed");
    expect(api.replace).toHaveBeenCalledTimes(1); expect(screen.getByRole("button", { name: "Add point" })).toBeDisabled();
    vi.mocked(api.list).mockResolvedValue([point]); fireEvent.click(screen.getByRole("button", { name: "Refresh points" }));
    await screen.findByText("Pressure"); expect(api.replace).toHaveBeenCalledTimes(1);
  });
  it.each([400, 401, 403, 404, 409, 500])("displays HTTP %s without relying on an error body", async (status) => {
    vi.mocked(api.list).mockRejectedValue({ status }); render(<Panel {...scope} />); expect(await screen.findByRole("alert")).not.toBeEmptyDOMElement();
  });
});

describe("explicit legacy conversion", () => {
  const original = { ...parent("MODBUS_RTU", 3), edgeControllerId: "edge", unitName: "HVAC-T",
    temperaturePoint: "inputRegister:1:int16:scale=0.1", setpointPoint: "holdingRegister:10",
    onoffPoint: "coil:2", fanSpeedPoint: "holdingRegister:20", flowRatePoint: null,
    faultPoint: "discreteInput:3", ambientTempPoint: "inputRegister:30",
    modbusRtuBusId: "bus1", modbusUnitId: 7, modbusTcpHost: null, modbusTcpPort: null,
    writableSetpoint: true, writableOnoff: false, writableFanSpeed: false, writableFlowRate: false,
    writableRestart: false, minSetpoint: 16, maxSetpoint: 30, enabled: true,
  };
  async function editor() {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue(original);
    vi.mocked(api.list).mockResolvedValue([]);
    render(<Panel {...scope} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add point" }));
    set("Point key", "temperature"); set("Display name", "Temperature");
    set("Legacy reference to convert (optional)", "temperaturePoint");
    set("Datatype", "int16"); set("Scale factor", "0.1"); set("Engineering unit", "°C");
  }
  it("preserves every parent request field and clears only the chosen legacy reference before child POST", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await editor();
    vi.mocked(BmsApi.upsertHvacPointMapping).mockImplementation(async (_t, _s, _h, request) => {
      expect(request).toEqual((({ id: _id, tenantId: _t, siteId: _s, hvacId: _h, configVersion: _v, ...body }) => ({ ...body, temperaturePoint: null }))(original));
      vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...original, temperaturePoint: null, configVersion: 4 });
      return { ...original, ...request, configVersion: 4 };
    });
    vi.mocked(api.create).mockImplementation(async (_scope, request) => {
      expect(BmsApi.upsertHvacPointMapping).toHaveBeenCalledTimes(1);
      vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...original, temperaturePoint: null, configVersion: 5 });
      vi.mocked(api.list).mockResolvedValue([{ ...request, id: "temperature-child" }]);
      return { ...request, id: "temperature-child" };
    });
    fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    await screen.findByText(/Configuration version: 5/);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("separate requests"));
    expect(api.create).toHaveBeenCalledExactlyOnceWith(scope, expect.objectContaining({ pointKey: "temperature", protocolRef: "inputRegister:1", dataType: "int16", scaleFactor: 0.1, valueOffset: 0, readable: true, writable: false, enabled: true, engineeringUnit: "°C" }));
    expect(screen.getByText("Temperature")).toBeInTheDocument(); confirm.mockRestore();
  });
  it("does nothing when conversion confirmation is cancelled", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await editor(); fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    expect(BmsApi.upsertHvacPointMapping).not.toHaveBeenCalled(); expect(api.create).not.toHaveBeenCalled(); confirm.mockRestore();
  });
  it("provides recovery instructions when the parent is cleared but POST fails", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await editor(); vi.mocked(BmsApi.upsertHvacPointMapping).mockResolvedValue({ ...original, temperaturePoint: null, configVersion: 4 });
    vi.mocked(api.create).mockRejectedValue({ status: 400, body: { message: "Overlapping physical point address" } });
    fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("was cleared, but child creation failed"));
    expect(screen.getByRole("alert")).toHaveTextContent("Conversion is not atomic");
    expect(screen.getByRole("alert")).toHaveTextContent("explicitly restore the original legacy reference");
    expect(screen.getByRole("button", { name: "Save point" })).toBeDisabled();
    expect(api.create).toHaveBeenCalledTimes(1); confirm.mockRestore();
  });
  it("does not POST if the parent PUT fails", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await editor(); vi.mocked(BmsApi.upsertHvacPointMapping).mockRejectedValue({ status: 403 });
    fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("parent update could not be confirmed"));
    expect(api.create).not.toHaveBeenCalled(); confirm.mockRestore();
  });
  it("blocks stale parent snapshots before PUT", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await editor(); vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ ...original, configVersion: 4 });
    fireEvent.click(screen.getByRole("button", { name: "Save point" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Parent configuration changed"));
    expect(BmsApi.upsertHvacPointMapping).not.toHaveBeenCalled(); expect(api.create).not.toHaveBeenCalled(); confirm.mockRestore();
  });
});

describe("contract validation", () => {
  const request: ManufacturerPointRequest = { ...point };
  it.each(["MODBUS_TCP", "MODBUS_RTU", "BACNET"])("supports %s identity", (protocol) => {
    expect(validateManufacturerPoint({ ...request, protocolRef: protocol.startsWith("BACNET") ? "analogValue:4194303" : "holdingRegister:65534", wordOrder: null }, protocol)).toBeNull();
  });
  it.each(["MODBUS", "BACNET_IP"])("rejects legacy %s for manufacturer validation", protocol => {
    expect(validateManufacturerPoint(request, protocol)).toContain("supported physical parent protocol");
  });
  it.each([
    { pointKey: "1bad" }, { displayName: " " }, { scaleFactor: 0 }, { scaleFactor: Infinity }, { valueOffset: NaN },
    { minValue: 5, maxValue: 4 }, { readable: false, writable: false }, { protocolRef: "holdingRegister:65535" },
    { protocolRef: "holdingRegister:0" }, { protocolRef: "holdingRegister:20:float32" }, { dataType: "string" },
    { protocolRef: "inputRegister:20", writable: true }, { protocolRef: "coil:1" }, { dataType: "bool" },
    { protocolRef: "coil:1", dataType: "bool", wordOrder: null, minValue: 0 },
  ])("rejects invalid Modbus configuration %j", (change) => expect(validateManufacturerPoint({ ...request, ...change }, "MODBUS_RTU")).not.toBeNull());
  it("validates BACnet bounds, orders and input permissions", () => {
    const base = { ...request, protocolRef: "analogInput:1", wordOrder: null };
    expect(validateManufacturerPoint(base, "BACNET")).toBeNull();
    for (const change of [{ writable: true }, { byteOrder: "big" as const }, { protocolRef: "analogValue:4194304" }]) expect(validateManufacturerPoint({ ...base, ...change }, "BACNET")).not.toBeNull();
  });
  it("allows bit bool defaults and classic register notation", () => {
    expect(validateManufacturerPoint({ ...request, protocolRef: "coil:1", dataType: "bool", wordOrder: null }, "MODBUS_RTU")).toBeNull();
    expect(validateManufacturerPoint({ ...request, protocolRef: "holdingRegister:49999" }, "MODBUS_TCP")).toBeNull();
  });
});
