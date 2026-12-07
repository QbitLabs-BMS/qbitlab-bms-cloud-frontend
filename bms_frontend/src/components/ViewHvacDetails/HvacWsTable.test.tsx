/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ clients: [] as any[], listeners: new Set<() => void>(), api: vi.fn(), auth: { authenticated: true, token: 'fresh', updateToken: vi.fn(), isTokenExpired: vi.fn(() => false) } }));
vi.mock('@/keycloak', () => ({ keycloak: mocks.auth, onSessionLoss: (fn: () => void) => { mocks.listeners.add(fn); return () => mocks.listeners.delete(fn); } }));
vi.mock('@/api/http', () => ({ api: mocks.api }));
vi.mock('sockjs-client', () => ({ default: class {} }));
vi.mock('@/components/Hvac/HvacCommandPanel', () => ({ default: () => null }));
vi.mock('@stomp/stompjs', () => ({ Client: class {
  callbacks: Record<string, any> = {}; connectHeaders = {}; callback: any; topic = ''; unsubscribe = vi.fn(); deactivate = vi.fn();
  constructor(options: any) { Object.assign(this, options); mocks.clients.push(this); }
  activate = vi.fn();
  subscribe(topic: string, callback: any) { this.callbacks[topic] = callback; this.topic = topic; this.callback = callback; return { unsubscribe: this.unsubscribe }; }
} }));
import { publishHvacLifecycleChange } from '@/utils/hvacLifecycle';
import { equipmentTelemetry, useSiteHvacTelemetry } from "@/hooks/useSiteHvacTelemetry";
import HvacWsTable from './HvacWsTable';
import { siteAverageTemperature } from '@/utils/siteTemperature';
vi.mock('@/utils/siteTemperature', async importOriginal => {
 const actual = await importOriginal<typeof import('@/utils/siteTemperature')>();
 return { ...actual, siteAverageTemperature: vi.fn(actual.siteAverageTemperature) };
});
beforeEach(() => { vi.mocked(siteAverageTemperature).mockClear(); mocks.clients.length = 0; mocks.auth.authenticated = true; mocks.auth.token = 'fresh'; mocks.auth.updateToken.mockReset().mockResolvedValue(false); mocks.api.mockReset().mockResolvedValue([{ hvacId: 'h', lifecycleStatus: "ACTIVE", hvacName: 'Simulator', externalDeviceId: 'hvac-1', temperature: 20 }]); });
afterEach(cleanup);
async function connect(client: any) { await act(async () => { await client.beforeConnect(); client.onConnect(); }); }
it('refreshes before each CONNECT and subscribes only to the selected site; renders legacy telemetry', async () => {
 render(<HvacWsTable tenantId="t" siteId="s" />);
 const client = mocks.clients[0]; await connect(client);
 expect(mocks.auth.updateToken).toHaveBeenCalledWith(30);
 expect(client.connectHeaders).toEqual({ Authorization: 'Bearer fresh' });
 expect(client.topic).toBe('/topic/tenants/t/sites/s/hvac');
 mocks.auth.token = 'renewed'; await connect(client);
 expect(client.connectHeaders.Authorization).toBe('Bearer renewed');
 await waitFor(() => expect(screen.getByText('Simulator')).toBeTruthy());
 act(() => client.callback({ body: JSON.stringify({ deviceId: 'hvac-1', temperature: 27, onState: true }) }));
 expect(screen.getByText('27.00')).toBeTruthy();
});
it('disconnects on site switch and rejects late messages and mapped-row responses', async () => {
 let resolveOld: any; mocks.api.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
 const view = render(<HvacWsTable tenantId="t" siteId="old" />); const old = mocks.clients[0]; await connect(old);
 view.rerender(<HvacWsTable tenantId="t" siteId="new" />); await connect(mocks.clients[1]);
 await act(async () => { resolveOld([{ hvacName: 'Stale' }]); old.callback({ body: JSON.stringify({ deviceId: 'hvac-1', temperature: 99 }) }); });
 expect(old.deactivate).toHaveBeenCalled(); expect(old.unsubscribe).toHaveBeenCalled();
 expect(screen.queryByText('Stale')).toBeNull(); expect(screen.queryByText('99.00')).toBeNull();
 expect(mocks.clients[1].topic).toBe('/topic/tenants/t/sites/new/hvac');
});
it.each(['logout', 'broker', 'refresh', 'http'])('clears telemetry and stops on %s authorization loss', async mode => {
 if (mode === 'http') mocks.api.mockRejectedValue({ status: 403 });
 render(<HvacWsTable tenantId="t" siteId="s" />); const client = mocks.clients[0];
 if (mode !== 'http') await connect(client);
 await act(async () => {
 if (mode === 'logout') mocks.listeners.forEach(fn => fn());
 if (mode === 'broker') client.onStompError({ headers: {}, body: '' });
 if (mode === 'refresh') { mocks.auth.updateToken.mockRejectedValueOnce(new Error()); await client.beforeConnect(); }
 });
 await waitFor(() => expect(client.deactivate).toHaveBeenCalled());
 expect(screen.queryByText('Simulator')).toBeNull(); expect(screen.getByRole('alert')).toBeTruthy();
});

it('does not CONNECT with a missing token', async () => {
 mocks.auth.token = '';
 render(<HvacWsTable tenantId="t" siteId="s" />);
 const client = mocks.clients[0]; await act(async () => { await client.beforeConnect(); });
 expect(client.connectHeaders).toEqual({}); expect(client.deactivate).toHaveBeenCalled(); expect(client.topic).toBe('');
});
it('does not authorize an old connection when refresh completes after site switching', async () => {
 let finish: any; mocks.auth.updateToken.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
 const view = render(<HvacWsTable tenantId="t" siteId="old" />); const old = mocks.clients[0];
 const pending = old.beforeConnect();
 view.rerender(<HvacWsTable tenantId="t" siteId="new" />);
 await act(async () => { finish(false); await pending; old.onConnect(); });
 expect(old.connectHeaders).toEqual({}); expect(old.topic).toBe(''); expect(old.deactivate).toHaveBeenCalled();
});

it('restores Details selection only from an authorized loaded HVAC without changing subscriptions', async () => {
 const onSelect = vi.fn();
 const view = render(<HvacWsTable tenantId="t" siteId="s" selectedHvacId="h" onSelectHvac={onSelect} />);
 await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ hvacId: 'h', externalDeviceId: 'hvac-1' })));
 const client = mocks.clients[0]; await connect(client);
 expect(client.topic).toBe('/topic/tenants/t/sites/s/hvac');
 expect(mocks.clients).toHaveLength(1);
 view.rerender(<HvacWsTable tenantId="t" siteId="s" selectedHvacId="h" onSelectHvac={onSelect} />);
 expect(onSelect).toHaveBeenCalledTimes(1);
});

it('does not restore an unknown or out-of-scope HVAC from URL input', async () => {
 const onSelect = vi.fn();
 render(<HvacWsTable tenantId="t" siteId="s" selectedHvacId="other" onSelectHvac={onSelect} />);
 await screen.findByText('Simulator');
 expect(onSelect).not.toHaveBeenCalled();
});

it('does not restore old rows under a new site while its request is pending', async () => {
 const onSelect = vi.fn();
 const view = render(<HvacWsTable tenantId="t" siteId="old" selectedHvacId="h" onSelectHvac={onSelect} />);
 await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
 let resolveNew: any;
 mocks.api.mockImplementationOnce(() => new Promise(resolve => { resolveNew = resolve; }));
 view.rerender(<HvacWsTable tenantId="t" siteId="new" selectedHvacId="h" onSelectHvac={onSelect} />);
 expect(onSelect).toHaveBeenCalledTimes(1);
 await act(async () => { resolveNew([{ hvacId: 'h', lifecycleStatus: "ACTIVE", hvacName: 'New Site HVAC', externalDeviceId: 'new-device' }]); });
 expect(onSelect).toHaveBeenCalledTimes(2);
 expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ externalDeviceId: 'new-device' }));
});

const pointFrame = { tenantId: "t", siteId: "s", hvacId: "h", externalDeviceId: "hvac-1", configVersion: 2, source: "EDGE:one", timestamp: new Date().toISOString(), readings: [{ pointId: "p", pointKey: "temperature", valueType: "float32", numericValue: 24.4, engineeringUnit: "°C" }] };
const cachedEvents = () => vi.mocked(siteAverageTemperature).mock.calls.at(-1)?.[1] ?? {};

const simulatorInventory = { hvacId: "h", tenantId: "t", siteId: "s", hvacName: "Simulator", protocol: "SIMULATOR", status: "ACTIVE" };
// The mapped details response has a site ID but omits lifecycle and can omit tenant ID.
const simulatorDetails = { hvacId: "h", siteId: "s", hvacName: "Simulator", unitName: "Simulator",
  protocol: "SIMULATOR", mapped: true, online: true, externalDeviceId: "hvac-1" };

function simulatorResponses(inventory: object[], details: object[]) {
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "/api/hvacs/query/t/sites/s/hvacs") return inventory;
    if (path === "/api/tenants/t/sites/s/hvacs/details") return details;
    throw new Error(`Unexpected API path ${path}`);
  });
}

async function openSimulatorTelemetry() {
  render(<HvacWsTable tenantId="t" siteId="s" />);
  const telemetry = renderHook(() => useSiteHvacTelemetry("t", "s"));
  await screen.findByText("Simulator");
  const client = mocks.clients[0];
  await connect(client);
  const frame = {
    tenantId: "t", siteId: "s", deviceId: "hvac-1", source: "EDGE:bms-dev-shared-edge-001",
    telemetryTime: new Date().toISOString(), temperature: 22.11, setpoint: 22, onState: true,
    fanSpeed: 20, flowRate: 100, fault: false,
  };
  const send = (patch: Record<string, unknown> = {}) => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac"](
    { body: JSON.stringify({ ...frame, ...patch }) },
  ));
  return { telemetry, send, client };
}

it("simulator inventory contract restores scoped EDGE telemetry through both subscriptions", async () => {
  simulatorResponses([simulatorInventory], [simulatorDetails]);
  const { telemetry, send, client } = await openSimulatorTelemetry();
  expect(telemetry.result.current.inventory[0].lifecycleStatus).toBe("ACTIVE");
  expect(telemetry.result.current.mappedIds.has("h")).toBe(true);
  for (const mismatched of [
    { source: "PRODUCTION:one" }, { source: "EDGE:" }, { tenantId: "another" }, { siteId: "another" },
    { tenantId: undefined }, { siteId: undefined }, { deviceId: "hvac-2" },
    { telemetryTime: new Date(Date.now() - 120_000).toISOString() },
  ]) send(mismatched);
  expect(telemetry.result.current.legacyEvents.has("h")).toBe(false);

  send();
  expect(screen.getByText("22.11")).toBeInTheDocument();
  expect(telemetry.result.current.legacyEvents.get("h")).toMatchObject({ onState: true, fault: false });
  act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({
    body: JSON.stringify({ ...pointFrame, timestamp: new Date().toISOString() }),
  }));
  expect(telemetry.result.current.pointEvents.h?.readings[0].numericValue).toBe(24.4);
});

it.each([
  ["missing lifecycle", { status: undefined }, {}, false],
  ["unknown lifecycle", { status: "ONLINE" }, {}, false],
  ["contradictory inventory lifecycle", { status: "INACTIVE", lifecycleStatus: "ACTIVE" }, {}, false],
  ["inactive lifecycle", { status: "INACTIVE" }, {}, false],
  ["inactive details", {}, { lifecycleStatus: "INACTIVE" }, false],
  ["contradictory protocol", {}, { protocol: "MODBUS_RTU" }, false],
  ["missing details protocol", {}, { protocol: undefined }, true],
  ["missing inventory scope", { tenantId: undefined }, {}, true],
  ["missing mapping confirmation", {}, { mapped: false }, true],
  ["contradictory device identity", { externalDeviceId: "other" }, {}, false],
  ["ambiguous mapping", {}, {}, false],
] as const)("simulator inventory contract rejects EDGE telemetry with %s", async (reason, inventoryPatch, detailPatch, active) => {
  const inventory = [{ ...simulatorInventory, ...inventoryPatch }];
  const details = [{ ...simulatorDetails, ...detailPatch }];
  if (reason === "ambiguous mapping") {
    inventory.push({ ...simulatorInventory, hvacId: "other", hvacName: "Duplicate" });
    details.push({ ...simulatorDetails, hvacId: "other", hvacName: "Duplicate", unitName: "Duplicate" });
  }
  simulatorResponses(inventory, details);
  const { telemetry, send } = await openSimulatorTelemetry();
  expect(telemetry.result.current.mappedIds.has("h")).toBe(active);
  send();
  expect(telemetry.result.current.legacyEvents.has("h")).toBe(false);
  expect(screen.queryByText("22.11")).toBeNull();
});

it("retains standard columns and removes redundant point presentation", async () => {
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Simulator");
 expect(screen.getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Unit", "Temperature", "Setpoint", "On/Off", "Fan", "Flow", "Fault", "Last Update"]);
 expect(screen.queryByRole("region", { name: "Point monitoring" })).toBeNull();
});
it("rejects identity mismatches, accepts scoped telemetry and clears on logout", async () => {
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Simulator");
 const client = mocks.clients[0]; await connect(client);
 const send = (event: unknown) => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(event) }));
 for (const mismatch of [{ tenantId: "other" }, { siteId: "other" }, { hvacId: "other" }, { externalDeviceId: "other" }]) send({ ...pointFrame, ...mismatch });
 expect(screen.queryByText("24.4°C")).toBeNull();
 send(pointFrame); expect(screen.getByText("24.4°C")).toBeInTheDocument();
 send({ ...pointFrame, configVersion: 1, readings: [] }); expect(screen.getByText("24.4°C")).toBeInTheDocument();
 act(() => mocks.listeners.forEach(fn => fn())); send(pointFrame);
 expect(screen.queryByText("24.4°C")).toBeNull(); expect(screen.getByRole("alert")).toBeInTheDocument();
});
it("keeps telemetry attached to its equipment across selection changes", async () => {
 mocks.api.mockResolvedValue([{ hvacId: "h", lifecycleStatus: "ACTIVE", hvacName: "First", externalDeviceId: "hvac-1" }, { hvacId: "h2", lifecycleStatus: "ACTIVE", hvacName: "Second", externalDeviceId: "hvac-2" }]);
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("First");
 const client = mocks.clients[0]; await connect(client);
 act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(pointFrame) }));
 fireEvent.click(screen.getByText("Second"));
 expect(within(screen.getByText("First").closest("tr")!).getByText("24.4 °C")).toBeInTheDocument();
 expect(within(screen.getByText("Second").closest("tr")!).queryByText("24.4 °C")).toBeNull();
});
it("clears data on site switch and rejects malformed and late frames", async () => {
 const view = render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Simulator");
 const old = mocks.clients[0]; await connect(old);
 const point = old.callbacks["/topic/tenants/t/sites/s/hvac-points"];
 act(() => point({ body: JSON.stringify(pointFrame) })); expect(screen.getByText("24.4°C")).toBeInTheDocument();
 view.rerender(<HvacWsTable tenantId="t" siteId="new" />); await screen.findByText("Simulator"); await connect(mocks.clients[1]);
 act(() => { point({ body: JSON.stringify(pointFrame) }); mocks.clients[1].callbacks["/topic/tenants/t/sites/new/hvac-points"]({ body: "invalid JSON" }); });
 expect(screen.queryByText("24.4°C")).toBeNull(); expect(cachedEvents()).toEqual({});
});
it("preserves custom numeric, boolean and text points across partial batches and resets on configuration changes", async () => {
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Simulator");
 const client = mocks.clients[0]; await connect(client);
 const send = (event: any) => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(event) }));
 const custom = { pointId: "pressure", pointKey: "custom-pressure", valueType: "float32", numericValue: 42, engineeringUnit: "Pa" };
 send({ ...pointFrame, readings: [custom] });
 send({ ...pointFrame, readings: [{ pointId: "b", pointKey: "contact", valueType: "bool", booleanValue: false }, { pointId: "c", pointKey: "mode", valueType: "string", textValue: "Standby" }] });
 expect(cachedEvents().h.readings).toEqual(expect.arrayContaining([expect.objectContaining(custom), expect.objectContaining({ booleanValue: false }), expect.objectContaining({ textValue: "Standby" })]));
 expect(cachedEvents().h.readings).toHaveLength(3);
 expect(screen.queryByText("custom-pressure")).toBeNull(); expect(screen.queryByText("Standby")).toBeNull();
 send({ ...pointFrame, configVersion: 3, readings: [] }); expect(cachedEvents().h.readings).toEqual([]);
});
it("excludes stale temperatures while preserving Last Update and clears on disconnect", async () => {
 mocks.api.mockResolvedValue([{ hvacId: "h", lifecycleStatus: "ACTIVE", hvacName: "Sensor", protocol: "MODBUS_RTU", externalDeviceId: "hvac-1", temperature: null, onState: false, fault: false }]);
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Sensor");
 const client = mocks.clients[0]; await connect(client);
 const timestamp = new Date(Date.now() - 120000).toISOString();
 act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify({ ...pointFrame, timestamp }) }));
 expect(screen.queryByText("24.4°C")).toBeNull(); expect(screen.queryByText("24.4 °C")).toBeNull();
 expect(screen.getByText(new Date(timestamp).toLocaleTimeString())).toBeInTheDocument();
 expect(screen.queryByText("OFF")).toBeNull(); expect(screen.queryByText("OK")).toBeNull();
 act(() => client.onWebSocketClose({})); expect(screen.getByRole("status")).toHaveTextContent("disconnected");
 await connect(client); expect(cachedEvents()).toEqual({});
});

it("updates row temperature and Avg Temp from custom probes across versions and disconnects without inferring ON", async () => {
 mocks.api.mockResolvedValue([{ hvacId: "h", lifecycleStatus: "ACTIVE", hvacName: "Sensor", protocol: "MODBUS_RTU", externalDeviceId: "hvac-1", onState: false }]);
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Sensor");
 const client = mocks.clients[0]; await connect(client);
 const row = () => within(screen.getByText("Sensor").closest("tr")!);
 const send = (numericValue: number, patch = {}, engineeringUnit = "°C") => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify({ ...pointFrame, timestamp: new Date().toISOString(), readings: [{ pointId: "p", pointKey: "probe", engineeringUnit, valueType: "float32", numericValue }], ...patch }) }));
 const expectTemperature = (display: string, average: string) => {
  expect(row().getByText(display)).toBeInTheDocument();
  expect(screen.getByText(average)).toBeInTheDocument();
 };
 send(24.4); expectTemperature("24.4 °C", "24.4°C");
 expect(screen.getByText("Active Units").parentElement?.parentElement).toHaveTextContent("0");
 send(25.2); expectTemperature("25.2 °C", "25.2°C");
 send(99, { configVersion: 1 }); expectTemperature("25.2 °C", "25.2°C");
 // A new configuration discards the previous probe, including when its replacement is stale.
 send(99, { configVersion: 3, timestamp: new Date(Date.now() - 120000).toISOString() });
 expect(row().getAllByRole("cell")[1]).toHaveTextContent("-");
 expect(screen.queryByText("25.2°C")).toBeNull();
 expect(screen.queryByText("99 °C")).toBeNull();
 // Keep the engineering value/unit in the row; only the average converts to Celsius.
 send(77, { configVersion: 3 }, "°F"); expectTemperature("77 °F", "25.0°C");
 act(() => client.onWebSocketClose({}));
 expect(row().getAllByRole("cell")[1]).toHaveTextContent("-");
 expect(screen.queryByText("25.0°C")).toBeNull();
 await connect(client);
 expect(row().getAllByRole("cell")[1]).toHaveTextContent("-");
 expect(screen.queryByText("25.0°C")).toBeNull();
 expect(mocks.clients).toHaveLength(1);
});

it("excludes decommissioned equipment from live rows and URL-based operational selection", async () => {
  mocks.api.mockResolvedValue([
    { hvacId: "h", lifecycleStatus: "ACTIVE", hvacName: "Current Unit", externalDeviceId: "device" },
    { hvacId: "retired", hvacName: "Retired Unit", externalDeviceId: "old-device", lifecycleStatus: "DECOMMISSIONED" },
  ]);
  const onSelectHvac = vi.fn();
  render(<HvacWsTable tenantId="t" siteId="s" selectedHvacId="retired" onSelectHvac={onSelectHvac} />);
  expect(await screen.findByText("Current Unit")).toBeVisible();
  expect(screen.queryByText("Retired Unit")).toBeNull();
  expect(onSelectHvac).not.toHaveBeenCalled();
});

it("clears deactivated and deleted readings and rejects late frames", async () => {
  render(<HvacWsTable tenantId="t" siteId="s" />);
  await screen.findByText("Simulator");
  const client = mocks.clients[0];
  await connect(client);
  const point = client.callbacks["/topic/tenants/t/sites/s/hvac-points"];
  const send = () => {
    point({ body: JSON.stringify(pointFrame) });
    client.callback({ body: JSON.stringify({ deviceId: "hvac-1", temperature: 99 }) });
  };
  act(send);
  expect(screen.getByText("24.4°C")).toBeVisible();
  mocks.api.mockResolvedValue([{ hvacId: "h", lifecycleStatus: "INACTIVE", unitName: "Simulator", externalDeviceId: "hvac-1", temperature: 33 }]);
  act(() => publishHvacLifecycleChange({ tenantId: "t", siteId: "s", hvacIds: ["h"], status: "INACTIVE" }));
  await screen.findByText("Deactivated");
  act(send);
  expect(screen.queryByText(/24.4|33.00|99.00/)).toBeNull();
  expect(cachedEvents()).toEqual({});
  mocks.api.mockImplementation((path: string) => Promise.resolve(path.includes("/query/") ? [] : [
    { hvacId: "h", lifecycleStatus: "ACTIVE", unitName: "Simulator", externalDeviceId: "hvac-1", temperature: 33 },
  ]));
  act(() => publishHvacLifecycleChange({ tenantId: "t", siteId: "s", hvacIds: ["h"], status: "DELETED" }));
  await screen.findByText("No mapped HVAC devices found for this site.");
  act(send);
  expect(screen.queryByText("Simulator")).toBeNull();
  expect(cachedEvents()).toEqual({});
});


it("shares a site connection with an operational viewer and clears expired and disconnected operation", async () => {
  mocks.api.mockResolvedValue([{ hvacId: "h", hvacName: "RTU Supply", externalDeviceId: "hvac-1", lifecycleStatus: "ACTIVE", protocol: "MODBUS_RTU" }]);
  const table = render(<HvacWsTable tenantId="t" siteId="s" />);
  const viewer = renderHook(() => useSiteHvacTelemetry("t", "s"));
  await screen.findByText("RTU Supply");
  expect(mocks.clients).toHaveLength(1);
  const client = mocks.clients[0];
  await connect(client);
  const read = () => equipmentTelemetry(viewer.result.current, "h");
  expect(read().state).toBe("Unknown");

  const send = (patch: Record<string, unknown> = {}) => act(() => client.callback({ body: JSON.stringify({
    deviceId: "hvac-1", source: "EDGE:one", telemetryTime: new Date().toISOString(), ...patch,
  }) }));
  send({ source: "SIMULATOR", onState: true, fault: true });
  expect(read().state).toBe("Unknown");
  send({ telemetryTime: new Date(Date.now() - 61000).toISOString(), onState: true, fanSpeed: 40, fault: true });
  expect(read().state).toBe("Stale");
  expect(read().fanSpeed).toBeUndefined();
  send({ onState: true, fanSpeed: 40, setpoint: 20, flowRate: 13, fault: false });
  expect(read()).toMatchObject({ state: "Running", fanSpeed: 40, setpoint: 20, flowRate: 13, fault: false });
  expect(screen.getByText("Running")).toBeInTheDocument();
  send({ onState: false, fanSpeed: 0, fault: false });
  expect(read()).toMatchObject({ state: "Stopped", fanSpeed: 0 });
  send({ onState: true, fault: true });
  expect(read().state).toBe("Faulted");

  table.unmount();
  expect(client.deactivate).not.toHaveBeenCalled();
  const late = client.callback;
  act(() => client.onWebSocketClose({}));
  expect(read().state).toBe("Offline");
  expect(read().fanSpeed).toBeUndefined();
  await connect(client);
  act(() => late({ body: JSON.stringify({ deviceId: "hvac-1", telemetryTime: new Date().toISOString(), onState: true }) }));
  expect(read().state).toBe("Unknown");
  viewer.unmount();
  expect(client.deactivate).toHaveBeenCalledTimes(1);
});

it("expires operation without another WebSocket message and preserves engineering values", async () => {
  const viewer = renderHook(() => useSiteHvacTelemetry("t", "s"));
  await waitFor(() => expect(viewer.result.current.rows).toHaveLength(1));
  const client = mocks.clients[0];
  await connect(client);
  const timestamp = new Date(Date.now() - 59800).toISOString();
  act(() => {
    client.callback({ body: JSON.stringify({ deviceId: "hvac-1", telemetryTime: timestamp, onState: true, fanSpeed: 55 }) });
    client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify({
      ...pointFrame, timestamp, readings: [{ ...pointFrame.readings[0], numericValue: 77, engineeringUnit: "°F" }],
    }) });
  });
  expect(equipmentTelemetry(viewer.result.current, "h")).toMatchObject({ state: "Running", temperature: "77 °F" });
  await waitFor(() => expect(equipmentTelemetry(viewer.result.current, "h").state).toBe("Stale"));
  const expired = equipmentTelemetry(viewer.result.current, "h");
  expect(expired.temperature).toBeUndefined();
  expect(expired.fanSpeed).toBeUndefined();
});

it("rejects ambiguous device mappings across logical equipment identities", async () => {
  mocks.api.mockResolvedValue([
    { hvacId: "h", externalDeviceId: "shared", lifecycleStatus: "ACTIVE" },
    { hvacId: "h2", externalDeviceId: "SHARED", lifecycleStatus: "ACTIVE" },
  ]);
  const viewer = renderHook(() => useSiteHvacTelemetry("t", "s"));
  await waitFor(() => expect(viewer.result.current.rows).toHaveLength(2));
  const client = mocks.clients[0];
  await connect(client);
  act(() => client.callback({ body: JSON.stringify({
    deviceId: "shared", telemetryTime: new Date().toISOString(), onState: true,
  }) }));
  expect(viewer.result.current.mappedIds.size).toBe(0);
  expect(equipmentTelemetry(viewer.result.current, "h").state).toBe("Unknown");
  expect(equipmentTelemetry(viewer.result.current, "h2").state).toBe("Unknown");
});
