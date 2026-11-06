/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ clients: [] as any[], listeners: new Set<() => void>(), api: vi.fn(), auth: { authenticated: true, token: 'fresh', updateToken: vi.fn(), isTokenExpired: vi.fn(() => false) } }));
vi.mock('@/keycloak', () => ({ keycloak: mocks.auth, onSessionLoss: (fn: () => void) => { mocks.listeners.add(fn); return () => mocks.listeners.delete(fn); } }));
vi.mock('@/api/http', () => ({ api: mocks.api }));
vi.mock('sockjs-client', () => ({ default: class {} }));
vi.mock('@/components/Hvac/HvacCommandPanel', () => ({ default: () => null }));
vi.mock('@stomp/stompjs', () => ({ Client: class {
  connectHeaders = {}; callback: any; topic = ''; unsubscribe = vi.fn(); deactivate = vi.fn();
  constructor(options: any) { Object.assign(this, options); mocks.clients.push(this); }
  activate = vi.fn();
  subscribe(topic: string, callback: any) { this.topic = topic; this.callback = callback; return { unsubscribe: this.unsubscribe }; }
} }));
import HvacWsTable from './HvacWsTable';
beforeEach(() => { mocks.clients.length = 0; mocks.auth.authenticated = true; mocks.auth.token = 'fresh'; mocks.auth.updateToken.mockReset().mockResolvedValue(false); mocks.api.mockReset().mockResolvedValue([{ hvacId: 'h', hvacName: 'Simulator', externalDeviceId: 'hvac-1', temperature: 20 }]); });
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
