/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import HvacWsTable from './HvacWsTable';
import { HvacManufacturerPointsApi } from '@/api/hvacManufacturerPoints';
vi.mock('@/api/hvacManufacturerPoints', () => ({ HvacManufacturerPointsApi: { list: vi.fn() } }));
beforeEach(() => { vi.mocked(HvacManufacturerPointsApi.list).mockReset().mockResolvedValue([]); mocks.clients.length = 0; mocks.auth.authenticated = true; mocks.auth.token = 'fresh'; mocks.auth.updateToken.mockReset().mockResolvedValue(false); mocks.api.mockReset().mockResolvedValue([{ hvacId: 'h', hvacName: 'Simulator', externalDeviceId: 'hvac-1', temperature: 20 }]); });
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
 await act(async () => { resolveNew([{ hvacId: 'h', hvacName: 'New Site HVAC', externalDeviceId: 'new-device' }]); });
 expect(onSelect).toHaveBeenCalledTimes(2);
 expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ externalDeviceId: 'new-device' }));
});

const pointFrame = { tenantId: "t", siteId: "s", hvacId: "h", externalDeviceId: "hvac-1", configVersion: 2, source: "EDGE:one", timestamp: "2026-11-11T00:00:00Z", readings: [{ pointId: "p", pointKey: "vendor-pressure", valueType: "float32", numericValue: 42 }] };
it("subscribes to scoped point events, rejects identity mismatches and clears on logout", async () => {
 render(<HvacWsTable tenantId="t" siteId="s" />);
 fireEvent.click(await screen.findByText("Simulator"));
 const client = mocks.clients[0]; await connect(client);
 const send = (event: unknown) => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(event) }));
 for (const mismatch of [{ tenantId: "other" }, { siteId: "other" }, { hvacId: "other" }, { externalDeviceId: "other" }]) send({ ...pointFrame, ...mismatch });
 expect(screen.queryByText("vendor-pressure")).toBeNull();
 send(pointFrame);
 expect(screen.getByText("vendor-pressure")).toBeInTheDocument();
 send({ ...pointFrame, configVersion: 1, readings: [] });
 expect(screen.getByText("vendor-pressure")).toBeInTheDocument();
 act(() => mocks.listeners.forEach(fn => fn()));
 expect(screen.queryByText("vendor-pressure")).toBeNull();
 send(pointFrame);
 expect(screen.queryByText("vendor-pressure")).toBeNull();
});
it("keeps each HVAC point reading attached to its own row when selection changes", async () => {
 mocks.api.mockResolvedValue([{ hvacId: "h", hvacName: "First", externalDeviceId: "hvac-1" }, { hvacId: "h2", hvacName: "Second", externalDeviceId: "hvac-2" }]);
 render(<HvacWsTable tenantId="t" siteId="s" />);
 fireEvent.click(await screen.findByText("First"));
 const client = mocks.clients[0]; await connect(client);
 const send = () => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(pointFrame) }));
 send(); expect(screen.getByText("vendor-pressure")).toBeInTheDocument();
 fireEvent.click(screen.getByText("Second"));
 expect(within(screen.getByText("Second").closest("tr")!).queryByText("vendor-pressure")).toBeNull();
 send(); expect(within(screen.getByText("First").closest("tr")!).getByText("vendor-pressure")).toBeInTheDocument();
});

it("clears point data across site changes, rejects malformed and late frames", async () => {
 const view = render(<HvacWsTable tenantId="t" siteId="s" />);
 fireEvent.click(await screen.findByText("Simulator"));
 const old = mocks.clients[0]; await connect(old);
 const point = old.callbacks["/topic/tenants/t/sites/s/hvac-points"];
 act(() => point({ body: JSON.stringify(pointFrame) }));
 expect(screen.getByText("vendor-pressure")).toBeInTheDocument();
 view.rerender(<HvacWsTable tenantId="t" siteId="new" />);
 fireEvent.click(await screen.findByText("Simulator"));
 await connect(mocks.clients[1]);
 act(() => { point({ body: JSON.stringify(pointFrame) }); mocks.clients[1].callbacks["/topic/tenants/t/sites/new/hvac-points"]({ body: "invalid JSON" }); });
 expect(screen.queryByText("vendor-pressure")).toBeNull();
});
it("clears point readings on transport disconnect", async () => {
 render(<HvacWsTable tenantId="t" siteId="s" />);
 fireEvent.click(await screen.findByText("Simulator"));
 const client = mocks.clients[0]; await connect(client);
 act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(pointFrame) }));
 expect(screen.getByText("vendor-pressure")).toBeInTheDocument();
 act(() => client.onWebSocketClose({}));
 act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(pointFrame) }));
 expect(screen.queryByText("vendor-pressure")).toBeNull();
});

it("shows flexible temperature and last update without selecting a command target, with custom metadata and no invented states", async () => {
 mocks.api.mockResolvedValue([{ hvacId: "h", hvacName: "Physical sensor", protocol: "MODBUS_RTU", externalDeviceId: "hvac-1", temperature: null, onState: false, fault: false, setpoint: 0 }]);
 vi.mocked(HvacManufacturerPointsApi.list).mockResolvedValue([{ id: "p", pointKey: "temperature", displayName: "Supply sensor", engineeringUnit: "°C", dataType: "int16", enabled: true, readable: true }] as any);
 render(<HvacWsTable tenantId="t" siteId="s" />);
 await screen.findByText("Physical sensor");
 expect(screen.queryByText("OFF")).toBeNull(); expect(screen.queryByText("OK")).toBeNull();
 const client = mocks.clients[0]; await connect(client);
 const timestamp = new Date().toISOString();
 act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify({ ...pointFrame, timestamp, readings: [{ pointId: "p", pointKey: "temperature", valueType: "int16", numericValue: 24.400000000000002, engineeringUnit: "°C" }] }) }));
 expect(await screen.findByText("Supply sensor")).toBeInTheDocument();
 expect(screen.getByText("24.4°C")).toBeInTheDocument();
 expect(screen.getByText("24.4 °C")).toBeInTheDocument(); expect(screen.getByText("24.4")).toBeInTheDocument();
 expect(screen.getByText(/Timestamp:/)).toHaveTextContent(timestamp);
 expect(screen.queryByText("OFF")).toBeNull(); expect(screen.queryByText("OK")).toBeNull();
 expect(screen.queryByText("24.400000000000002")).toBeNull();
 expect(HvacManufacturerPointsApi.list).toHaveBeenCalledWith({ tenantId: "t", siteId: "s", hvacId: "h" });
});
it("merges partial point batches for the same version and resets values for a newer configuration", async () => {
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Simulator");
 const client = mocks.clients[0]; await connect(client);
 const send = (event: any) => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify(event) }));
 send(pointFrame);
 send({ ...pointFrame, readings: [{ pointId: "b", pointKey: "contact", valueType: "bool", booleanValue: false }, { pointId: "c", pointKey: "mode", valueType: "string", textValue: "Standby" }] });
 expect(screen.getByText("vendor-pressure")).toBeInTheDocument(); expect(screen.getByText("false")).toBeInTheDocument(); expect(screen.getByText("Standby")).toBeInTheDocument();
 send({ ...pointFrame, configVersion: 3, readings: [] });
 expect(screen.queryByText("vendor-pressure")).toBeNull(); expect(screen.queryByText("Standby")).toBeNull();
});
it("marks stale readings as last known rather than current temperature", async () => {
 mocks.api.mockResolvedValue([{ hvacId: "h", hvacName: "Physical sensor", externalDeviceId: "hvac-1" }]);
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Physical sensor");
 const client = mocks.clients[0]; await connect(client);
 act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify({ ...pointFrame, timestamp: new Date(Date.now() - 120000).toISOString() }) }));
 expect(screen.getByText("Stale — last known value")).toBeInTheDocument();
 act(() => client.onWebSocketClose({}));
 expect(screen.queryByText("42")).toBeNull(); expect(screen.getByRole("status")).toHaveTextContent("disconnected");
});

it("updates Avg Temp on flexible frames and clears it on disconnect without inferring ON", async () => {
 mocks.api.mockResolvedValue([{ hvacId: "h", hvacName: "Sensor", externalDeviceId: "hvac-1", onState: false }]);
 render(<HvacWsTable tenantId="t" siteId="s" />); await screen.findByText("Sensor");
 const client = mocks.clients[0]; await connect(client);
 const send = (numericValue: number) => act(() => client.callbacks["/topic/tenants/t/sites/s/hvac-points"]({ body: JSON.stringify({ ...pointFrame, timestamp: new Date().toISOString(), readings: [{ pointId: "p", pointKey: "probe", engineeringUnit: "°C", valueType: "float32", numericValue }] }) }));
 send(24.4); expect(screen.getByText("24.4°C")).toBeInTheDocument();
 expect(screen.getByText("Active Units").parentElement?.parentElement).toHaveTextContent("0");
 send(25.2); expect(screen.getByText("25.2°C")).toBeInTheDocument();
 act(() => client.onWebSocketClose({})); expect(screen.queryByText("25.2°C")).toBeNull();
 await connect(client); expect(screen.queryByText("25.2°C")).toBeNull();
 expect(mocks.clients).toHaveLength(1);
});
