import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RefrigerationMeasurement, SensorCapability } from "@/api/refrigeration";
import type { RefrigerationTelemetrySnapshot } from "@/hooks/useSiteRefrigerationTelemetry";
import { RefrigerationMonitoring } from "./RefrigerationMonitoring";

const { state } = vi.hoisted(() => ({ state: { snapshot: undefined as RefrigerationTelemetrySnapshot | undefined } }));
vi.mock("@/hooks/useSiteRefrigerationTelemetry", () => ({ useSiteRefrigerationTelemetry: () => state.snapshot }));
vi.mock("@react-three/fiber", () => ({
  Canvas: () => <div data-testid="three-canvas" />,
  useThree: (selector: (value: unknown) => unknown) => selector({ camera: {}, invalidate: vi.fn(), gl: { domElement: document.createElement("canvas") } }),
}));
vi.mock("@react-three/drei", () => ({ Html: () => null, OrbitControls: () => null }));

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const siteId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const equipmentId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const shelfId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const upper = (id: string) => id.toUpperCase();

function channel(capabilityCode: SensorCapability, index: number, numericValue: number | null, booleanValue: boolean | null,
  unit: string | null, shelf: string | null = null, mode: "DEMO" | "PRODUCTION" = "DEMO") {
  const id = `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const measurement: RefrigerationMeasurement = {
    measurementId: id, edgeId: id, tenantId: upper(tenantId), siteId: upper(siteId), sensorId: id,
    channelId: id, eventId: `event-${index}`, observedAt: "2026-12-23T01:00:00Z", receivedAt: "2026-12-23T01:00:01Z",
    numericValue, booleanValue, unit, quality: "VALID", mappingId: id, equipmentId: upper(equipmentId),
    shelfId: shelf ? upper(shelf) : null, operatingMode: mode,
  };
  return { sensorId: id, channelId: id, capabilityCode, unit, lastReceivedAt: measurement.receivedAt, measurement };
}

function snapshot(): RefrigerationTelemetrySnapshot {
  return {
    equipment: [{ equipmentId, tenantId, siteId, displayName: "Demo refrigerator", category: "REFRIGERATOR",
      lifecycleStatus: "ACTIVE", operatingMode: "DEMO" }],
    shelves: { [equipmentId]: [{ shelfId, equipmentId, displayName: "Top shelf", lifecycleStatus: "ACTIVE" }] },
    channels: [
      channel("TEMPERATURE", 1, 3, null, "°C"), channel("HUMIDITY", 2, 51, null, "%"),
      channel("DOOR_STATE", 3, null, false, null), channel("REFRIGERANT_PRESSURE", 4, 210, null, "kPa"),
      channel("COMPRESSOR_RUNNING_STATE", 5, null, true, null), channel("POWER_SUPPLY_STATE", 6, null, true, null),
      channel("DEFROST_STATE", 7, null, false, null), channel("TEMPERATURE", 8, -5, null, "°C", shelfId),
      channel("HUMIDITY", 9, 0, null, "%", shelfId),
    ],
    connection: "connected", loading: false, blocked: false, now: Date.parse("2026-12-23T01:00:02Z"),
  };
}

beforeEach(() => vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ getExtension: () => null } as never)));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("renders the Table View snapshot in the real 3D view across UUID casing and live updates", () => {
  state.snapshot = snapshot();
  const view = render(<RefrigerationMonitoring tenantId={tenantId} siteId={siteId} operatingMode="DEMO" />);
  expect(screen.getByRole("heading", { name: "Demo refrigerator" })).toBeInTheDocument();
  expect(screen.getByText("3 °C")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Top shelf" }).closest("div")).toHaveTextContent("-5 °C");

  fireEvent.click(screen.getByRole("button", { name: "3D View" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: equipmentId } });
  const details = screen.getByRole("complementary", { name: "3D selection details" });
  const live = within(details).getByRole("region", { name: "Demo refrigerator live measurements" });
  expect(live).toHaveTextContent("3 °C");
  expect(live).toHaveTextContent("51 %");
  expect(live).toHaveTextContent("Closed");
  expect(live).toHaveTextContent("210 kPa");
  expect(live).toHaveTextContent("Running");
  expect(live).toHaveTextContent("Power available");
  expect(live).toHaveTextContent("Defrost inactive");
  const shelf = within(details).getByRole("button", { name: /Top shelf/ });
  expect(shelf).toHaveTextContent("-5 °C");
  expect(shelf).toHaveTextContent("0 %");
  fireEvent.click(shelf);
  expect(details).toHaveTextContent("age 2s");

  state.snapshot = { ...state.snapshot, channels: state.snapshot.channels.map((item) => item.measurement?.shelfId
    && item.capabilityCode === "TEMPERATURE" ? channel("TEMPERATURE", 8, -7, null, "°C", shelfId) : item) };
  view.rerender(<RefrigerationMonitoring tenantId={tenantId} siteId={siteId} operatingMode="DEMO" />);
  expect(within(details).getByRole("button", { name: /Top shelf/ })).toHaveTextContent("-7 °C");
});
