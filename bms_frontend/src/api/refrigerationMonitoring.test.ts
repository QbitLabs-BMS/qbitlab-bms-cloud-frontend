import { beforeEach, expect, it, vi } from "vitest";
import { loadEquipmentMeasurementHistory, loadRefrigerationMonitoring } from "./refrigeration";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./http", () => ({ api: request }));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const sensorId = "33333333-3333-3333-3333-333333333333";
const channelId = "44444444-4444-4444-4444-444444444444";
const measurementId = "55555555-5555-5555-5555-555555555555";
const edgeId = "66666666-6666-6666-6666-666666666666";
const mappingId = "77777777-7777-7777-7777-777777777777";
const equipmentId = "88888888-8888-8888-8888-888888888888";
const observedAt = "2026-12-19T00:00:00Z";

function measurement(value: number | boolean) {
  return {
    measurementId, edgeId, tenantId, siteId, sensorId, channelId, eventId: "event-1", observedAt,
    receivedAt: "2026-12-19T00:00:01Z", numericValue: typeof value === "number" ? value : null,
    booleanValue: typeof value === "boolean" ? value : null, unit: typeof value === "number" ? "°C" : null,
    quality: "VALID", mappingId, equipmentId, shelfId: null, operatingMode: "PRODUCTION",
  };
}

function sensorPage(value: number | boolean, page: number, hasNext: boolean) {
  return { items: [{ sensorId, lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION", channels: [{
    channelId, capabilityCode: typeof value === "number" ? "TEMPERATURE" : "DOOR_STATE",
    unit: typeof value === "number" ? "°C" : null, lastReceivedAt: "2026-12-19T00:00:01Z",
    latestValidMeasurement: measurement(value),
  }] }], page, size: 100, hasNext };
}

beforeEach(() => request.mockReset());

it("retrieves every monitoring page and preserves numeric zero", async () => {
  request.mockResolvedValueOnce(sensorPage(0, 0, true)).mockResolvedValueOnce(sensorPage(2.5, 1, false));
  const signal = new AbortController().signal;
  const rows = await loadRefrigerationMonitoring(tenantId, siteId, "PRODUCTION", signal);
  expect(rows).toHaveLength(2);
  expect(rows[0].channels[0].latestValidMeasurement?.numericValue).toBe(0);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    `/api/tenants/${tenantId}/sites/${siteId}/refrigeration/monitoring/sensors?includeDecommissioned=false&operatingMode=PRODUCTION&page=0&size=100`,
    `/api/tenants/${tenantId}/sites/${siteId}/refrigeration/monitoring/sensors?includeDecommissioned=false&operatingMode=PRODUCTION&page=1&size=100`,
  ]);
});

it("preserves boolean false and rejects a response from the other operating mode", async () => {
  request.mockResolvedValueOnce(sensorPage(false, 0, false));
  await expect(loadRefrigerationMonitoring(tenantId, siteId, "PRODUCTION", new AbortController().signal))
    .resolves.toMatchObject([{ channels: [{ latestValidMeasurement: { booleanValue: false } }] }]);
  request.mockResolvedValueOnce({ ...sensorPage(false, 0, false), items: [{
    ...sensorPage(false, 0, false).items[0], operatingMode: "DEMO",
  }] });
  await expect(loadRefrigerationMonitoring(tenantId, siteId, "PRODUCTION", new AbortController().signal)).rejects.toThrow();
});

it("uses the exact equipment history contract and page metadata", async () => {
  request.mockResolvedValueOnce({ items: [measurement(0)], page: 2, size: 100, hasNext: false });
  const from = "2026-12-18T00:00:00Z";
  const to = "2026-12-19T00:00:00Z";
  await expect(loadEquipmentMeasurementHistory(tenantId, siteId, equipmentId,
    { from, to, operatingMode: "PRODUCTION", page: 2, size: 100 }, new AbortController().signal))
    .resolves.toMatchObject({ page: 2, size: 100, hasNext: false, items: [{ numericValue: 0 }] });
  expect(request.mock.calls[0][0]).toBe(`/api/tenants/${tenantId}/sites/${siteId}/refrigeration/equipment/${equipmentId}/measurements?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&operatingMode=PRODUCTION&page=2&size=100`);
});
