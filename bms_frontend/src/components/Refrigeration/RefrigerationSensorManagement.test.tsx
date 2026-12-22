import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRoutes } from "@/App.tsx";
import type { RefrigerationEquipment, RefrigerationShelf, SensorChannel, SensorDiscovery, SensorMapping, WirelessSensor } from "@/api/refrigeration";

const { request, session, sessionListeners } = vi.hoisted(() => {
  const session = {
    authenticated: true,
    subject: "operator",
    roles: ["TECHNICIAN"],
    hasRealmRole: (role: string) => session.roles.includes(role),
  };
  return { request: vi.fn(), session, sessionListeners: new Set<() => void>() };
});
vi.mock("@/api/http", () => ({ api: request }));
vi.mock("./RefrigerationMonitoring", () => ({ RefrigerationMonitoring: () => <div>Monitoring fixture</div> }));
vi.mock("@/keycloak", () => ({
  keycloak: session,
  onSessionLoss: (listener: () => void) => {
    sessionListeners.add(listener);
    return () => sessionListeners.delete(listener);
  },
}));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const otherSiteId = "33333333-3333-3333-3333-333333333333";
const sensorId = "44444444-4444-4444-4444-444444444444";
const temperatureId = "55555555-5555-5555-5555-555555555555";
const doorId = "66666666-6666-6666-6666-666666666666";
const batteryId = "77777777-7777-7777-7777-777777777777";
const equipmentId = "88888888-8888-8888-8888-888888888888";
const shelfId = "99999999-9999-9999-9999-999999999999";
const mappingId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const alternateId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const otherTenantId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const discoveryId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const edgeId = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
const end = "2026-11-18T11:15:00.000001Z";

const route = `/refrigeration/tenants/${tenantId}/sites/${siteId}`;
const base = `/api/tenants/${tenantId}/sites/${siteId}/refrigeration`;
const sensorsPath = `${base}/sensors`;
const detailPath = `${sensorsPath}/${sensorId}`;
const currentPath = `${detailPath}/mappings?includeHistory=false`;
const historyPath = `${detailPath}/mappings?includeHistory=true`;
const mappingPath = `${detailPath}/channels/${temperatureId}/mappings`;
const equipmentPath = `${base}/equipment`;
const shelfPath = `${equipmentPath}/${equipmentId}/shelves`;
const discoveriesPath = `${base}/sensor-discoveries`;
const firstDiscoveriesPath = `${discoveriesPath}?page=0&size=20`;

const sensor: WirelessSensor = {
  tenantId, siteId, sensorId, displayName: "Cold sensor", manufacturer: null, model: null,
  protocol: "LORAWAN", identityNamespace: "LORAWAN", physicalDeviceId: "ABCDEF0123456789", lifecycleStatus: "ACTIVE",
  operatingMode: "PRODUCTION",
};
const temperature: SensorChannel = {
  sensorId, channelId: temperatureId, channelKey: "temp", capabilityCode: "TEMPERATURE", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "°C",
};
const door: SensorChannel = {
  sensorId, channelId: doorId, channelKey: "door", capabilityCode: "DOOR_STATE", kind: "MEASUREMENT", valueType: "BOOLEAN", unit: null,
};
const battery: SensorChannel = {
  sensorId, channelId: batteryId, channelKey: "battery", capabilityCode: "BATTERY_LEVEL", kind: "DEVICE_DIAGNOSTIC", valueType: "NUMERIC", unit: "%",
};
const freezer: RefrigerationEquipment = { tenantId, siteId, equipmentId, displayName: "Freezer", lifecycleStatus: "ACTIVE", category: "FREEZER", operatingMode: "PRODUCTION" };
const shelf: RefrigerationShelf = { equipmentId, shelfId, displayName: "Top shelf", lifecycleStatus: "ACTIVE" };
const mapping: SensorMapping = {
  mappingId, tenantId, siteId, sensorId, channelId: temperatureId, equipmentId, shelfId,
  effectiveFrom: "2026-11-18T11:00:00Z", effectiveTo: null,
};
const discovered: SensorDiscovery = {
  discoveryId, edgeId, protocol: "LORAWAN", identityNamespace: "LORAWAN", physicalDeviceId: "1234567890ABCDEF",
  adapterIdentifier: "lorawan-gateway-1", firstSeenAt: "2026-12-20T01:00:00Z", lastSeenAt: "2026-12-20T02:00:00Z",
  observationCount: 4,
};

let sensors: WirelessSensor[];
let channels: SensorChannel[];
let mappings: SensorMapping[];
let discoveries: SensorDiscovery[];
let overrides: Map<string, () => unknown>;
let testUser = 0;

function error(status: number, code: string) {
  return { status, body: { code }, message: "Private backend details" };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  sessionStorage.clear();
  session.subject = `sensor-operator-${++testUser}`;
  session.authenticated = true;
  session.roles = ["TECHNICIAN"];
  sensors = [sensor];
  channels = [temperature, door, battery];
  mappings = [];
  discoveries = [];
  overrides = new Map();
  request.mockReset().mockImplementation(async (path: string, options: { method?: string }) => {
    const method = options.method ?? "GET";
    const override = overrides.get(`${method} ${path}`);
    if (override) return override();
    if (method !== "GET") throw new Error(`Unexpected mutation ${method} ${path}`);
    if (path.startsWith("/api/refrigeration/tenants/")) {
      return [{ siteId, siteName: "Cold storage" }, { siteId: otherSiteId, siteName: "Other site" }];
    }
    if (path === `${sensorsPath}?includeDecommissioned=false`) return sensors.filter((row) => row.lifecycleStatus !== "DECOMMISSIONED");
    if (path === `${sensorsPath}?includeDecommissioned=true`) return sensors;
    if (path === `${equipmentPath}?includeDecommissioned=false` || path === `${equipmentPath}?includeDecommissioned=true`) {
      return [freezer, { ...freezer, equipmentId: alternateId, displayName: "Inactive freezer", lifecycleStatus: "INACTIVE" }];
    }
    if (path === `${equipmentPath}/${equipmentId}`) return freezer;
    if (path === shelfPath) return [shelf, { ...shelf, shelfId: alternateId, displayName: "Inactive shelf", lifecycleStatus: "INACTIVE" }];
    if (path === detailPath) return sensors.find((row) => row.sensorId === sensorId) ?? Promise.reject(error(404, "SENSOR_NOT_FOUND"));
    if (path === `${detailPath}/channels`) return channels;
    if (path === currentPath) return mappings.filter((row) => row.effectiveTo === null);
    if (path === historyPath) return mappings;
    if (path.includes("/refrigeration/sensor-discoveries?page=")) {
      const page = Number(new URL(path, "https://frontend.test").searchParams.get("page"));
      return { content: page === 0 ? discoveries : [], number: page, size: 20,
        totalElements: discoveries.length, totalPages: discoveries.length ? 1 : 0 };
    }
    if (path.endsWith("?includeDecommissioned=false")) return [];
    throw error(404, "SENSOR_NOT_FOUND");
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

function SwitchScope() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate(route.replace(siteId, otherSiteId))}>Switch site</button>
      <button type="button" onClick={() => navigate(route.replace(tenantId, otherTenantId))}>Switch tenant</button>
      <button type="button" onClick={() => navigate(route)}>Return to site</button>
    </>
  );
}
function view() {
  return <MemoryRouter initialEntries={[route]}><SwitchScope /><AppRoutes /></MemoryRouter>;
}
function click(name: string, scope: ParentNode = document.body) {
  fireEvent.click(within(scope as HTMLElement).getByRole("button", { name }));
}
function form(name: string) {
  return within(screen.getByRole("dialog", { name }));
}
function change(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}
async function openSensors() {
  fireEvent.click(await screen.findByRole("button", { name: "Wireless sensors" }));
  await screen.findByRole("heading", { name: "Wireless sensor inventory" });
}
async function openEquipment() {
  fireEvent.click(await screen.findByRole("button", { name: "Equipment" }));
  await screen.findByRole("region", { name: "Equipment summary" });
}
async function openSensor() {
  await openSensors();
  fireEvent.click(await screen.findByRole("button", { name: "View Cold sensor" }));
  await screen.findByRole("region", { name: "Sensor channels" });
}
function writes() {
  return request.mock.calls.filter(([, options]) => options.method);
}
function expectWrite(path: string, method: string, expectedStatus: number, body?: object) {
  expect(writes()).toContainEqual([path, {
    method, expectedStatus, handle403Redirect: false, signal: expect.any(AbortSignal),
    ...(body ? { body: JSON.stringify(body) } : {}),
  }]);
}

function fillRegistration(protocol: "LORAWAN" | "MQTT" = "LORAWAN") {
  click("Register sensor");
  const modal = form("Register sensor");
  change(modal.getByRole("textbox", { name: "Display name" }), "New sensor");
  if (protocol === "MQTT") {
    change(modal.getByRole("combobox", { name: "Protocol" }), "MQTT");
    change(modal.getByRole("textbox", { name: "Identity namespace" }), "Site.Gateway");
    change(modal.getByRole("textbox", { name: "Physical device ID" }), "Probe-AbC");
  } else {
    const devEui = modal.getByRole("textbox", { name: "DevEUI" });
    change(devEui, "abcdef01");
    expect(modal.getByRole("button", { name: "Register" })).toBeDisabled();
    change(devEui, "ab:cd:ef:01:23:45:67:89");
  }
  change(modal.getByRole("textbox", { name: "Channel key 1" }), "temp");
  change(modal.getByRole("combobox", { name: "Capability 1" }), "TEMPERATURE");
  return modal;
}

it.each(["LORAWAN", "MQTT"] as const)("registers a %s sensor with derived channel fields and defers reads", async (protocol) => {
  const created: WirelessSensor = {
    ...sensor, displayName: "New sensor", protocol, lifecycleStatus: "INACTIVE",
    identityNamespace: protocol === "MQTT" ? "site.gateway" : "LORAWAN",
    physicalDeviceId: protocol === "MQTT" ? "probe-abc" : sensor.physicalDeviceId,
  };
  overrides.set(`POST ${sensorsPath}`, () => { sensors = [created]; return created; });
  render(view());
  await openEquipment();
  expect(request.mock.calls.some(([path]) => path.includes("/sensors"))).toBe(false);
  await openSensors();
  await screen.findByRole("button", { name: "View Cold sensor" });
  expect(request.mock.calls.some(([path]) => path === detailPath || path.includes("/mappings"))).toBe(false);

  const modal = fillRegistration(protocol);
  fireEvent.click(modal.getByRole("button", { name: "Add channel" }));
  change(modal.getByRole("textbox", { name: "Channel key 2" }), " temp ");
  change(modal.getByRole("combobox", { name: "Capability 2" }), "COMMUNICATION_HEALTH");
  expect(modal.getByRole("alert")).toHaveTextContent("Channel keys must be unique");
  expect(modal.getByRole("button", { name: "Register" })).toBeDisabled();
  change(modal.getByRole("textbox", { name: "Channel key 2" }), "comm");
  fireEvent.click(modal.getByRole("button", { name: "Register" }));
  fireEvent.click(await screen.findByRole("button", { name: "View New sensor" }));
  expect(await screen.findByText(created.physicalDeviceId)).toBeInTheDocument();
  expect(screen.getAllByText("Inactive")).toHaveLength(2);
  expectWrite(sensorsPath, "POST", 201, {
    displayName: "New sensor", manufacturer: null, model: null, protocol,
    identityNamespace: protocol === "MQTT" ? "Site.Gateway" : "LORAWAN",
    physicalDeviceId: protocol === "MQTT" ? "Probe-AbC" : "ab:cd:ef:01:23:45:67:89",
    channels: [
      { channelKey: "temp", capabilityCode: "TEMPERATURE", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "°C" },
      { channelKey: "comm", capabilityCode: "COMMUNICATION_HEALTH", kind: "DEVICE_DIAGNOSTIC", valueType: "BOOLEAN", unit: null },
    ],
  });
});

it("paginates validated discovery responses and renders canonical discovery metadata", async () => {
  const second = { ...discovered, discoveryId: alternateId, protocol: "MQTT" as const,
    identityNamespace: "site.gateway", physicalDeviceId: "probe-2", observationCount: 1 };
  overrides.set(`GET ${firstDiscoveriesPath}`, () => ({ content: [discovered], number: 0, size: 20, totalElements: 2, totalPages: 2 }));
  overrides.set(`GET ${discoveriesPath}?page=1&size=20`, () => ({ content: [second], number: 1, size: 20, totalElements: 2, totalPages: 2 }));
  render(view());
  await openSensors();
  const table = await screen.findByRole("region", { name: "Discovered sensors table" });
  expect(within(table).getByText(discovered.physicalDeviceId)).toBeInTheDocument();
  expect(within(table).getByText(discovered.edgeId)).toBeInTheDocument();
  expect(within(table).getByText("lorawan-gateway-1")).toBeInTheDocument();
  expect(screen.getByText("Page 1 / 2 · 2 discoveries")).toBeInTheDocument();
  click("Next");
  expect(await screen.findByText("probe-2")).toBeInTheDocument();
  expect(screen.getByText("Page 2 / 2 · 2 discoveries")).toBeInTheDocument();
});

it("shows discovery loading, rejects an invalid response, and recovers to the empty state", async () => {
  const pending = deferred<unknown>();
  overrides.set(`GET ${firstDiscoveriesPath}`, () => pending.promise);
  render(view());
  await openSensors();
  expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Loading discovered sensors");
  await act(async () => pending.resolve({ content: [discovered], number: 7, size: 20, totalElements: 1, totalPages: 1 }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load discovered sensors");
  overrides.set(`GET ${firstDiscoveriesPath}`, () => ({ content: [], number: 0, size: 20, totalElements: 0, totalPages: 0 }));
  click("Reload discoveries");
  expect(await screen.findByText("No unregistered sensors discovered.")).toBeInTheDocument();
});

it("never requests discoveries in DEMO mode", async () => {
  render(view());
  fireEvent.click(await screen.findByRole("button", { name: "DEMO" }));
  await openSensors();
  expect(request.mock.calls.some(([path]) => String(path).includes("sensor-discoveries"))).toBe(false);
  expect(screen.queryByRole("heading", { name: "Discovered sensors" })).toBeNull();
});

it("does not overlap discovery polling and stops the interval when Wireless sensors becomes inactive", async () => {
  const pending = deferred<unknown>();
  let poll: (() => void) | undefined;
  const intervalId = 991 as unknown as ReturnType<typeof window.setInterval>;
  const setInterval = vi.spyOn(window, "setInterval").mockImplementation((handler, delay) => {
    if (delay === 60_000 && typeof handler === "function") poll = handler as () => void;
    return intervalId;
  });
  const clearInterval = vi.spyOn(window, "clearInterval");
  overrides.set(`GET ${firstDiscoveriesPath}`, () => pending.promise);
  render(view());
  await openSensors();
  expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 60_000);
  expect(request.mock.calls.filter(([path]) => path === firstDiscoveriesPath)).toHaveLength(1);
  await act(async () => poll?.());
  expect(request.mock.calls.filter(([path]) => path === firstDiscoveriesPath)).toHaveLength(1);
  await act(async () => pending.resolve({ content: [], number: 0, size: 20, totalElements: 0, totalPages: 0 }));
  await act(async () => poll?.());
  await waitFor(() => expect(request.mock.calls.filter(([path]) => path === firstDiscoveriesPath)).toHaveLength(2));
  await openEquipment();
  expect(clearInterval).toHaveBeenCalledWith(intervalId);
});

it("prefills canonical discovery identity and refreshes discoveries and registered sensors after registration", async () => {
  discoveries = [discovered];
  const created: WirelessSensor = { ...sensor, displayName: "Discovered probe", lifecycleStatus: "INACTIVE",
    protocol: discovered.protocol, identityNamespace: discovered.identityNamespace, physicalDeviceId: discovered.physicalDeviceId };
  overrides.set(`POST ${sensorsPath}`, () => {
    sensors = [created];
    discoveries = [];
    return created;
  });
  render(view());
  await openSensors();
  fireEvent.click(await screen.findByRole("button", { name: `Register ${discovered.physicalDeviceId}` }));
  const modal = form("Register sensor");
  expect(modal.getByRole("combobox", { name: "Protocol" })).toHaveValue("LORAWAN");
  expect(modal.getByRole("textbox", { name: "DevEUI" })).toHaveValue(discovered.physicalDeviceId);
  change(modal.getByRole("textbox", { name: "Display name" }), created.displayName);
  change(modal.getByRole("textbox", { name: "Channel key 1" }), "level");
  change(modal.getByRole("combobox", { name: "Capability 1" }), "REFRIGERANT_LEVEL");
  fireEvent.click(modal.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("button", { name: `View ${created.displayName}` })).toBeInTheDocument();
  expect(await screen.findByText("No unregistered sensors discovered.")).toBeInTheDocument();
  expect(request.mock.calls.filter(([path]) => path === firstDiscoveriesPath).length).toBeGreaterThanOrEqual(2);
  expectWrite(sensorsPath, "POST", 201, {
    displayName: created.displayName, manufacturer: null, model: null, protocol: "LORAWAN",
    identityNamespace: "LORAWAN", physicalDeviceId: discovered.physicalDeviceId,
    channels: [{ channelKey: "level", capabilityCode: "REFRIGERANT_LEVEL", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "%" }],
  });
});

it("discards a late discovery response after the site scope changes", async () => {
  const pending = deferred<unknown>();
  overrides.set(`GET ${firstDiscoveriesPath}`, () => pending.promise);
  render(view());
  await openSensors();
  click("Switch site");
  await openSensors();
  expect(await screen.findByText("No unregistered sensors discovered.")).toBeInTheDocument();
  await act(async () => pending.resolve({ content: [discovered], number: 0, size: 20, totalElements: 1, totalPages: 1 }));
  expect(screen.queryByText(discovered.physicalDeviceId)).toBeNull();
});

it("keeps identities and existing channels immutable while appending a new channel", async () => {
  const updated = { ...sensor, displayName: "Updated sensor", manufacturer: "Qbit" };
  overrides.set(`PUT ${detailPath}`, () => { sensors = [updated]; return updated; });
  render(view());
  await openSensor();
  click("Edit sensor");
  const modal = form("Edit sensor");
  expect(modal.getByText(/ABCDEF0123456789/)).toBeInTheDocument();
  expect(modal.queryByLabelText("Protocol")).toBeNull();
  expect(modal.queryByRole("button", { name: /remove channel/i })).toBeNull();
  change(modal.getByRole("textbox", { name: "Display name" }), updated.displayName);
  change(modal.getByRole("textbox", { name: "Manufacturer" }), " Qbit ");
  fireEvent.click(modal.getByRole("button", { name: "Add channel" }));
  change(modal.getByRole("textbox", { name: "Channel key 1" }), "battery");
  change(modal.getByRole("combobox", { name: "Capability 1" }), "HUMIDITY");
  expect(modal.getByRole("button", { name: "Save changes" })).toBeDisabled();
  change(modal.getByRole("textbox", { name: "Channel key 1" }), "rh");
  fireEvent.click(modal.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("heading", { name: updated.displayName })).toBeInTheDocument();
  expectWrite(detailPath, "PUT", 200, {
    displayName: updated.displayName, manufacturer: "Qbit", model: null,
    newChannels: [{ channelKey: "rh", capabilityCode: "HUMIDITY", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "%" }],
  });
});

it("reports duplicate identities safely and refreshes the inventory", async () => {
  overrides.set(`POST ${sensorsPath}`, () => { throw error(409, "DUPLICATE_SENSOR_IDENTITY"); });
  render(view());
  await openSensors();
  await screen.findByRole("button", { name: "Register sensor" });
  fireEvent.click(fillRegistration().getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("That sensor identity is unavailable");
  expect(screen.queryByText("Private backend details")).toBeNull();
  expect(request.mock.calls.filter(([path]) => path === `${sensorsPath}?includeDecommissioned=false`)).toHaveLength(2);
});

it("uses only active targets and offers shelves only for eligible measurement channels", async () => {
  overrides.set(`POST ${mappingPath}`, () => { mappings = [mapping]; return mapping; });
  render(view());
  await openSensor();
  expect(within(screen.getByRole("row", { name: /battery/i })).queryByRole("button")).toBeNull();
  click("Map channel", screen.getByRole("row", { name: /door state/i }));
  const doorForm = form("Map channel");
  change(await doorForm.findByRole("combobox", { name: "Equipment" }), equipmentId);
  expect(doorForm.queryByRole("combobox", { name: "Shelf (optional)" })).toBeNull();
  expect(request.mock.calls.some(([path]) => path === shelfPath)).toBe(false);
  fireEvent.click(doorForm.getByRole("button", { name: "Cancel" }));

  click("Map channel", screen.getByRole("row", { name: /temp Temperature/i }));
  const modal = form("Map channel");
  const equipment = await modal.findByRole("combobox", { name: "Equipment" });
  expect(within(equipment).queryByRole("option", { name: "Inactive freezer" })).toBeNull();
  change(equipment, equipmentId);
  const shelves = await modal.findByRole("combobox", { name: "Shelf (optional)" });
  expect(within(shelves).queryByRole("option", { name: "Inactive shelf" })).toBeNull();
  change(shelves, shelfId);
  fireEvent.click(modal.getByRole("button", { name: "Map channel" }));
  expect(await screen.findByText("Freezer / Top shelf")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Deactivate sensor" })).toBeDisabled();
  expectWrite(mappingPath, "POST", 201, { equipmentId, shelfId });
});

it("reassigns atomically, unmaps with no body, and shows retained mapping history", async () => {
  const replacement = { ...mapping, mappingId: alternateId, shelfId: null, effectiveFrom: end };
  const closed = { ...mapping, effectiveTo: end };
  const later = "2026-11-18T11:30:00Z";
  mappings = [mapping];
  overrides.set(`POST ${mappingPath}/reassign`, () => { mappings = [closed, replacement]; return replacement; });
  overrides.set(`DELETE ${mappingPath}/current`, () => { mappings = [closed, { ...replacement, effectiveTo: later }]; });
  render(view());
  await openSensor();
  expect(request.mock.calls.some(([path]) => path === historyPath)).toBe(false);
  click("Reassign");
  const modal = form("Reassign mapping");
  change(await modal.findByRole("combobox", { name: "Equipment" }), equipmentId);
  fireEvent.click(modal.getByRole("button", { name: "Reassign mapping" }));
  await screen.findByText("Change saved.");
  expect(writes()).toHaveLength(1);
  expectWrite(`${mappingPath}/reassign`, "POST", 200, { equipmentId, shelfId: null });

  click("Unmap");
  fireEvent.click(form("Unmap channel").getByRole("button", { name: "Confirm unmap" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Deactivate sensor" })).toBeEnabled());
  expectWrite(`${mappingPath}/current`, "DELETE", 204);
  click("Show mapping history");
  const history = within(await screen.findByRole("region", { name: "Mapping history" }));
  expect(history.getByText(later)).toBeInTheDocument();
  expect(history.queryByRole("button")).toBeNull();
});

it("requires confirmed lifecycle operations and keeps a decommissioned sensor readable", async () => {
  const inactive = { ...sensor, lifecycleStatus: "INACTIVE" as const };
  const decommissioned = { ...sensor, lifecycleStatus: "DECOMMISSIONED" as const };
  sensors = [inactive];
  overrides.set(`POST ${detailPath}/activate`, () => { sensors = [sensor]; return sensor; });
  overrides.set(`POST ${detailPath}/deactivate`, () => { sensors = [inactive]; return inactive; });
  overrides.set(`POST ${detailPath}/decommission`, () => { sensors = [decommissioned]; return decommissioned; });
  render(view());
  await openSensor();
  expect(screen.queryByRole("button", { name: "Map channel" })).toBeNull();

  click("Activate sensor");
  expect(writes()).toHaveLength(0);
  expect(form("Activate sensor").getByText(/monitoring eligibility/)).toBeInTheDocument();
  click("Confirm activate");
  await screen.findByRole("button", { name: "Deactivate sensor" });
  click("Deactivate sensor");
  click("Confirm deactivate");
  await screen.findByRole("button", { name: "Decommission sensor" });
  click("Decommission sensor");
  expect(form("Decommission sensor").getByText(/permanent/)).toBeInTheDocument();
  click("Confirm decommission");
  await waitFor(() => expect(screen.getAllByText("Decommissioned")).toHaveLength(2));
  expect(screen.queryByRole("group", { name: "Sensor actions" })).toBeNull();
  click("Show mapping history");
  expect(await screen.findByText("No mapping history found.")).toBeInTheDocument();
  for (const action of ["activate", "deactivate", "decommission"]) expectWrite(`${detailPath}/${action}`, "POST", 200);
});

it("requires verified current mappings for lifecycle and mapping actions", async () => {
  overrides.set(`GET ${currentPath}`, () => { throw error(503, "REFRIGERATION_DISABLED"); });
  render(view());
  await openSensor();
  expect(screen.getByRole("button", { name: "Deactivate sensor" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Map channel" })).toBeNull();
  expect(screen.queryByText("Unmapped")).toBeNull();
  overrides.delete(`GET ${currentPath}`);
  click("Reload current mappings");
  await waitFor(() => expect(screen.getByRole("button", { name: "Deactivate sensor" })).toBeEnabled());
});

it.each(["FACILITY_MANAGER", "SITE_MANAGER"])("provides inventory and history without writes to a %s", async (role) => {
  session.roles = [role];
  discoveries = [discovered];
  sensors = [{ ...sensor, lifecycleStatus: "DECOMMISSIONED" }];
  mappings = [{ ...mapping, effectiveTo: end }];
  render(view());
  await openSensors();
  expect(await screen.findByText("No wireless sensors found.")).toBeInTheDocument();
  click("Show decommissioned sensors");
  fireEvent.click(await screen.findByRole("button", { name: "View Cold sensor" }));
  fireEvent.click(await screen.findByRole("button", { name: "Show mapping history" }));
  expect(await screen.findByText(end)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Register sensor" })).toBeNull();
  expect(await screen.findByText(discovered.physicalDeviceId)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: `Register ${discovered.physicalDeviceId}` })).toBeNull();
  expect(screen.queryByRole("group", { name: "Sensor actions" })).toBeNull();
  expect(writes()).toHaveLength(0);
});

it.each(["MAPPING_CONFLICT", "PARENT_LIFECYCLE_CONFLICT"])("reconciles a mapping rejection of %s from authoritative reads", async (code) => {
  overrides.set(`POST ${mappingPath}`, () => { mappings = [mapping]; throw error(409, code); });
  render(view());
  await openSensor();
  click("Map channel", screen.getByRole("row", { name: /temp Temperature/i }));
  const modal = form("Map channel");
  change(await modal.findByRole("combobox", { name: "Equipment" }), equipmentId);
  fireEvent.click(modal.getByRole("button", { name: "Map channel" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(code === "MAPPING_CONFLICT" ? /current sensor mappings/ : /equipment or shelf status/);
  expect(await screen.findByText("Freezer / Top shelf")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Deactivate sensor" })).toBeDisabled();
  expect(writes()).toHaveLength(1);
});

it("preserves a shared guard through view switches and requires review of uncertain registration", async () => {
  const pending = deferred<WirelessSensor>();
  overrides.set(`POST ${sensorsPath}`, () => pending.promise);
  render(view());
  await openSensors();
  await screen.findByRole("button", { name: "Register sensor" });
  const submit = fillRegistration().getByRole("button", { name: "Register" });
  act(() => { fireEvent.click(submit); fireEvent.click(submit); });
  expect(writes()).toHaveLength(1);

  click("Equipment");
  expect(await screen.findByRole("button", { name: "Register equipment" })).toBeDisabled();
  await act(async () => pending.reject(new Error("connection interrupted")));
  expect(screen.getByText(/Open Wireless sensors to review/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Refresh affected records" })).toBeNull();

  await openSensors();
  expect(await screen.findByRole("button", { name: "Refresh affected records" })).toBeEnabled();
  const created = { ...sensor, displayName: "New sensor", lifecycleStatus: "INACTIVE" as const };
  sensors = [created];
  click("Refresh affected records");
  expect(await screen.findByRole("button", { name: "I reviewed the records" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "View New sensor" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Register sensor" })).toBeDisabled();
  click("Equipment");
  expect(await screen.findByRole("button", { name: "Register equipment" })).toBeDisabled();
  await openSensors();
  click("Refresh affected records");
  fireEvent.click(await screen.findByRole("button", { name: "I reviewed the records" }));
  expect(screen.getByRole("button", { name: "Register sensor" })).toBeEnabled();
  expect(writes()).toHaveLength(1);
});

it("preserves a previously saved equipment guard across a sensor inventory load", async () => {
  const key = `refrigeration:mutation:${JSON.stringify([session.subject, tenantId, siteId])}`;
  sessionStorage.setItem(key, JSON.stringify({ registration: true, uncertain: true }));
  render(view());
  await openEquipment();
  expect(await screen.findByRole("button", { name: "Refresh affected records" })).toBeEnabled();
  await openSensors();
  expect(await screen.findByRole("button", { name: "Register sensor" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Refresh affected records" })).toBeNull();
  click("Equipment");
  click("Refresh affected records");
  expect(await screen.findByRole("button", { name: "I reviewed the records" })).toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it.each(["Switch site", "Switch tenant"])("rejects stale details after %s", async (next) => {
  const pending = deferred<WirelessSensor>();
  overrides.set(`GET ${detailPath}`, () => pending.promise);
  render(view());
  await openSensors();
  fireEvent.click(await screen.findByRole("button", { name: "View Cold sensor" }));
  click(next);
  await openSensors();
  await screen.findByText("No wireless sensors found.");
  await act(async () => pending.resolve(sensor));
  expect(screen.queryByText(sensor.displayName)).toBeNull();
  expect(screen.queryByRole("region", { name: "Sensor channels" })).toBeNull();
});

it("rejects wrong-sensor and wrong-scope responses and clears records on session loss", async () => {
  const pending = deferred<SensorMapping[]>();
  overrides.set(`GET ${currentPath}`, () => [{ ...mapping, sensorId: alternateId }]);
  render(view());
  await openSensor();
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load sensor mappings");
  expect(screen.getByRole("button", { name: "Deactivate sensor" })).toBeDisabled();
  overrides.set(`GET ${currentPath}`, () => [{ ...mapping, siteId: otherSiteId }]);
  click("Reload current mappings");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load sensor mappings");
  overrides.set(`GET ${currentPath}`, () => pending.promise);
  click("Reload current mappings");
  await waitFor(() => expect(request.mock.calls.filter(([path]) => path === currentPath)).toHaveLength(3));
  await act(async () => {
    session.authenticated = false;
    sessionListeners.forEach((listener) => listener());
    pending.resolve([mapping]);
  });
  expect(screen.queryByText(sensor.displayName)).toBeNull();
  expect(screen.queryByText("Freezer / Top shelf")).toBeNull();
});

it("reconciles a persisted channel mutation only in the original user and site", async () => {
  const owner = session.subject;
  const guardKey = `refrigeration:mutation:${JSON.stringify([owner, tenantId, siteId])}`;
  sessionStorage.setItem(guardKey, JSON.stringify({
    area: "sensor", sensorId, channelId: temperatureId, registration: false, uncertain: true,
  }));
  mappings = [mapping];
  const page = render(view());
  await openSensors();
  expect(await screen.findByRole("button", { name: "Refresh affected records" })).toBeInTheDocument();
  click("Switch site");
  await openSensors();
  expect(await screen.findByRole("button", { name: "Register sensor" })).toBeEnabled();

  click("Return to site");
  await openSensors();
  expect(await screen.findByRole("button", { name: "Register sensor" })).toBeDisabled();
  page.unmount();
  session.subject = `${owner}-different`;
  const other = render(view());
  await openSensors();
  expect(await screen.findByRole("button", { name: "Register sensor" })).toBeEnabled();
  other.unmount();
  session.subject = owner;

  render(view());
  await openSensors();
  click("Refresh affected records");
  expect(await screen.findByText("Freezer / Top shelf")).toBeInTheDocument();
  expect(screen.getByText(/Review channel/)).toHaveTextContent("temp");
  expect(screen.queryByRole("button", { name: "Edit sensor" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "I reviewed the records" }));
  expect(sessionStorage.getItem(guardKey)).toBeNull();
  expect(writes()).toHaveLength(0);
});

it("treats a mutation response for another channel as uncertain and reconciles without replay", async () => {
  overrides.set(`POST ${mappingPath}`, () => {
    mappings = [mapping];
    return { ...mapping, channelId: doorId };
  });
  render(view());
  await openSensor();
  click("Map channel", screen.getByRole("row", { name: /temp Temperature/i }));
  const modal = form("Map channel");
  change(await modal.findByRole("combobox", { name: "Equipment" }), equipmentId);
  change(await modal.findByRole("combobox", { name: "Shelf (optional)" }), shelfId);
  fireEvent.click(modal.getByRole("button", { name: "Map channel" }));
  expect(await screen.findByText(/outcome could not be confirmed/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reassign" })).toBeNull();
  click("Refresh affected records");
  expect(await screen.findByText("Freezer / Top shelf")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "I reviewed the records" })).toBeInTheDocument();
  expect(writes()).toHaveLength(1);
});
