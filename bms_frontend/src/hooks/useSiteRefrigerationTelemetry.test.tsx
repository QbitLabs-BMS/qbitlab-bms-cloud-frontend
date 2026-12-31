import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RefrigerationEquipment, RefrigerationShelf } from "@/api/refrigeration";
import { REFRIGERATION_REFRESH_EVENT, useSiteRefrigerationTelemetry } from "./useSiteRefrigerationTelemetry";

const { request, clients, session, sessionListeners } = vi.hoisted(() => ({
  request: vi.fn(),
  clients: [] as Array<{ config: Record<string, (...args: unknown[]) => unknown>; connectHeaders: Record<string, string>;
    subscriptions: Array<{ topic: string; receive: (message: { body: string }) => void }> }>,
  session: {
    authenticated: true, subject: "operator", token: "fictional-token", updateToken: vi.fn().mockResolvedValue(false),
    isTokenExpired: vi.fn().mockReturnValue(false),
  },
  sessionListeners: new Set<() => void>(),
}));

vi.mock("@/api/http", () => ({ api: request }));
vi.mock("@/keycloak", () => ({
  keycloak: session,
  onSessionLoss: (listener: () => void) => { sessionListeners.add(listener); return () => sessionListeners.delete(listener); },
}));
vi.mock("sockjs-client", () => ({ default: vi.fn() }));
vi.mock("@stomp/stompjs", () => ({
  Client: class {
    config: Record<string, (...args: unknown[]) => unknown>;
    connectHeaders: Record<string, string> = {};
    subscriptions: Array<{ topic: string; receive: (message: { body: string }) => void }> = [];
    constructor(config: Record<string, (...args: unknown[]) => unknown>) { this.config = config; clients.push(this); }
    activate() { void Promise.resolve(this.config.beforeConnect()).then(() => this.config.onConnect()); }
    deactivate() { return Promise.resolve(); }
    subscribe(topic: string, receive: (message: { body: string }) => void) {
      this.subscriptions.push({ topic, receive });
      return { unsubscribe: vi.fn() };
    }
  },
}));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const equipmentId = "33333333-3333-3333-3333-333333333333";
const firstShelf = "44444444-4444-4444-4444-444444444444";
const secondShelf = "55555555-5555-5555-5555-555555555555";
const sensorId = "66666666-6666-6666-6666-666666666666";
const channelId = "77777777-7777-7777-7777-777777777777";
const mappingId = "88888888-8888-8888-8888-888888888888";
const edgeId = "99999999-9999-9999-9999-999999999999";
let equipmentRow: RefrigerationEquipment;
let shelfRows: RefrigerationShelf[];

function measurement(measurementId: string, observedAt: string, value: number) {
  return { measurementId, edgeId, tenantId, siteId, sensorId, channelId, eventId: measurementId, observedAt,
    receivedAt: observedAt, numericValue: value, booleanValue: null, unit: "°C", quality: "VALID",
    mappingId, equipmentId, shelfId: firstShelf, operatingMode: "PRODUCTION" };
}

function Probe() {
  const snapshot = useSiteRefrigerationTelemetry(tenantId, siteId, "PRODUCTION");
  return <div>
    <span>{Object.values(snapshot.shelves).flat().map((shelf) => shelf.displayName).join("|")}</span>
    <span>{snapshot.equipment[0]?.physicalConfiguration?.physicalModel ?? "No physical model"}</span>
    <span>{Object.values(snapshot.shelves).flat().map((shelf) => shelf.storageConfiguration?.storageKind ?? "No storage kind").join("|")}</span>
    <span>{snapshot.channels[0]?.measurement?.numericValue ?? "Unavailable"}</span>
    <span>{snapshot.connection}</span>
  </div>;
}

beforeEach(() => {
  clients.length = 0;
  session.authenticated = true;
  session.subject = "operator";
  equipmentRow = {
    equipmentId, tenantId, siteId, displayName: "Fridge", category: "REFRIGERATOR", lifecycleStatus: "ACTIVE",
    operatingMode: "PRODUCTION", physicalConfiguration: { physicalModel: "UPRIGHT_CABINET" },
  };
  shelfRows = [{ shelfId: firstShelf, equipmentId, displayName: "Top shelf", lifecycleStatus: "ACTIVE",
    storageConfiguration: { storageKind: "SHELF" } }];
  request.mockReset().mockImplementation(async (path: string) => {
    if (path.includes("/alarm-policies?operatingMode=")) return [];
    if (path.includes("/alarm-status?operatingMode=")) return [];
    if (path.endsWith("/equipment?includeDecommissioned=false")) return [equipmentRow];
    if (path.endsWith(`/equipment/${equipmentId}/shelves`)) return shelfRows;
    if (path.endsWith(`/equipment/${equipmentId}/sensor-mappings`)) return [{
      mappingId, tenantId, siteId, sensorId, channelId, equipmentId, shelfId: firstShelf,
      effectiveFrom: "2026-12-19T00:00:00Z", effectiveTo: null,
    }];
    if (path.includes("/monitoring/sensors?")) return { items: [{
      sensorId, lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION", channels: [{
        channelId, capabilityCode: "TEMPERATURE", unit: "°C", lastReceivedAt: null, latestValidMeasurement: null,
      }],
    }], page: 0, size: 100, hasNext: false };
    throw new Error(`Unexpected request ${path}`);
  });
});

afterEach(() => { cleanup(); sessionListeners.clear(); });

it("authenticates the production topic, orders live readings, and refreshes a newly added shelf without remounting", async () => {
  render(<Probe />);
  expect(await screen.findByText("Top shelf")).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/alarm-policies?operatingMode=PRODUCTION"), expect.anything());
  expect(request).toHaveBeenCalledWith(expect.stringContaining("/alarm-status?operatingMode=PRODUCTION"), expect.anything());
  expect(screen.getByText("UPRIGHT_CABINET")).toBeInTheDocument();
  expect(screen.getByText("SHELF")).toBeInTheDocument();
  await waitFor(() => expect(clients[0].subscriptions).toHaveLength(1));
  expect(clients[0].connectHeaders).toEqual({ Authorization: "Bearer fictional-token" });
  expect(clients[0].subscriptions[0].topic).toBe(`/topic/tenants/${tenantId}/sites/${siteId}/refrigeration/measurements`);

  const receive = clients[0].subscriptions[0].receive;
  act(() => receive({ body: JSON.stringify({ tenantId, siteId,
    measurement: measurement("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "2026-12-19T00:02:00Z", 0) }) }));
  expect(screen.getByText("0")).toBeInTheDocument();
  act(() => receive({ body: JSON.stringify({ tenantId, siteId,
    measurement: measurement("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "2026-12-19T00:01:00Z", 9) }) }));
  expect(screen.queryByText("9")).toBeNull();

  equipmentRow = { ...equipmentRow, physicalConfiguration: { physicalModel: "CHEST", doorType: "TOP_LID" } };
  shelfRows = [...shelfRows, { shelfId: secondShelf, equipmentId, displayName: "New lower shelf", lifecycleStatus: "ACTIVE",
    storageConfiguration: { storageKind: "RACK", rackGroup: "B", storagePosition: "2" } }];
  act(() => window.dispatchEvent(new Event(REFRIGERATION_REFRESH_EVENT)));
  expect(await screen.findByText("Top shelf|New lower shelf")).toBeInTheDocument();
  expect(screen.getByText("CHEST")).toBeInTheDocument();
  expect(screen.getByText("SHELF|RACK")).toBeInTheDocument();
  expect(clients).toHaveLength(1);
});
