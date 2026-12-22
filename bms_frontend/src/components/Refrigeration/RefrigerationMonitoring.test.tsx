import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RefrigerationMeasurement, SensorCapability } from "@/api/refrigeration";
import type { RefrigerationTelemetrySnapshot } from "@/hooks/useSiteRefrigerationTelemetry";
import { RefrigerationMonitoring } from "./RefrigerationMonitoring";

const { state } = vi.hoisted(() => ({ state: {
  snapshot: undefined as RefrigerationTelemetrySnapshot | undefined,
  hookCalls: 0,
} }));
vi.mock("@/hooks/useSiteRefrigerationTelemetry", () => ({
  useSiteRefrigerationTelemetry: () => {
    state.hookCalls += 1;
    return state.snapshot;
  },
}));
vi.mock("./RefrigerationThreeView", () => ({
  RefrigerationThreeView: ({ tenantId, siteId, operatingMode, telemetry, onGraphicsFailure }: {
    tenantId: string;
    siteId: string;
    operatingMode: string;
    telemetry: RefrigerationTelemetrySnapshot;
    onGraphicsFailure: () => void;
  }) => <div aria-label="Mock refrigeration 3D view">
    <span>{`${tenantId}/${siteId}/${operatingMode}`}</span>
    <span>{telemetry === state.snapshot ? "Shared snapshot" : "Different snapshot"}</span>
    <button type="button" onClick={onGraphicsFailure}>Fail graphics</button>
  </div>,
}));

const equipmentId = "11111111-1111-1111-1111-111111111111";
const firstShelf = "22222222-2222-2222-2222-222222222222";
const secondShelf = "33333333-3333-3333-3333-333333333333";

function snapshot(shelves: Array<{ shelfId: string; displayName: string }>): RefrigerationTelemetrySnapshot {
  return {
    equipment: [{ equipmentId, tenantId: "tenant", siteId: "site", displayName: "Display fridge", category: "REFRIGERATOR",
      lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION" }],
    shelves: { [equipmentId]: shelves.map((shelf) => ({ ...shelf, equipmentId, lifecycleStatus: "ACTIVE" })) },
    channels: [], connection: "connected", loading: false, blocked: false, now: Date.now(),
  };
}

function equipmentChannel(capabilityCode: SensorCapability, index: number, numericValue: number | null, booleanValue: boolean | null, unit: string | null) {
  const id = `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const measurement: RefrigerationMeasurement = {
    measurementId: id, edgeId: id, tenantId: "tenant", siteId: "site", sensorId: id, channelId: id,
    eventId: `event-${index}`, observedAt: "2026-12-23T01:00:00Z", receivedAt: "2026-12-23T01:00:01Z",
    numericValue, booleanValue, unit, quality: "VALID", mappingId: id, equipmentId, shelfId: null,
    operatingMode: "PRODUCTION",
  };
  return { sensorId: id, channelId: id, capabilityCode, unit, lastReceivedAt: measurement.receivedAt, measurement };
}

beforeEach(() => { state.hookCalls = 0; });
afterEach(cleanup);

it("renders a newly configured shelf as unavailable without restarting the monitoring view", () => {
  state.snapshot = snapshot([{ shelfId: firstShelf, displayName: "Top shelf" }]);
  const view = render(<RefrigerationMonitoring tenantId="tenant" siteId="site" operatingMode="PRODUCTION" />);
  expect(screen.getByRole("heading", { name: "Top shelf" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "New lower shelf" })).toBeNull();

  state.snapshot = snapshot([
    { shelfId: firstShelf, displayName: "Top shelf" },
    { shelfId: secondShelf, displayName: "New lower shelf" },
  ]);
  view.rerender(<RefrigerationMonitoring tenantId="tenant" siteId="site" operatingMode="PRODUCTION" />);

  const added = screen.getByRole("heading", { name: "New lower shelf" }).closest("div")!;
  expect(within(added).getAllByText("Unavailable")).toHaveLength(2);
  expect(screen.getByRole("heading", { name: "Top shelf" })).toBeInTheDocument();
});

it("switches the shared snapshot between table and 3D and falls back with an explicit retry", () => {
  state.snapshot = snapshot([{ shelfId: firstShelf, displayName: "Top shelf" }]);
  render(<RefrigerationMonitoring tenantId="tenant" siteId="site" operatingMode="PRODUCTION" />);

  expect(screen.getByRole("button", { name: "Table View" })).toHaveAttribute("aria-pressed", "true");
  expect(state.hookCalls).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "3D View" }));
  expect(screen.getByLabelText("Mock refrigeration 3D view")).toBeInTheDocument();
  expect(screen.getByText("Shared snapshot")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Fail graphics" }));
  expect(screen.getByRole("alert")).toHaveTextContent("3D graphics are unavailable");
  expect(screen.getByRole("heading", { name: "Top shelf" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Retry 3D" }));
  expect(screen.getByLabelText("Mock refrigeration 3D view")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("passes the current site and operating mode only to the active 3D view", () => {
  state.snapshot = snapshot([]);
  const view = render(<RefrigerationMonitoring tenantId="tenant" siteId="site" operatingMode="PRODUCTION" />);
  fireEvent.click(screen.getByRole("button", { name: "3D View" }));
  expect(screen.getByText("tenant/site/PRODUCTION")).toBeInTheDocument();

  state.snapshot = { ...snapshot([]), equipment: snapshot([]).equipment.map((row) => ({ ...row, siteId: "other", operatingMode: "DEMO" })) };
  view.rerender(<RefrigerationMonitoring tenantId="tenant" siteId="other" operatingMode="DEMO" />);
  expect(screen.getByText("tenant/other/DEMO")).toBeInTheDocument();
  expect(screen.queryByText("tenant/site/PRODUCTION")).toBeNull();
});

it("renders all extended capabilities at equipment level and preserves numeric zero and boolean false", () => {
  state.snapshot = {
    ...snapshot([]),
    now: Date.parse("2026-12-23T01:00:02Z"),
    channels: [
      equipmentChannel("REFRIGERANT_LEVEL", 1, 0, null, "%"),
      equipmentChannel("COMPRESSOR_TEMPERATURE", 2, 0, null, "°C"),
      equipmentChannel("COMPRESSOR_RUNNING_STATE", 3, null, false, null),
      equipmentChannel("COMPRESSOR_CURRENT", 4, 0, null, "A"),
      equipmentChannel("POWER_SUPPLY_STATE", 5, null, false, null),
      equipmentChannel("DEFROST_STATE", 6, null, false, null),
    ],
  };
  render(<RefrigerationMonitoring tenantId="tenant" siteId="site" operatingMode="PRODUCTION" />);

  expect(within(screen.getByText("Refrigerant level").closest("div")!).getByText("0 %")).toBeInTheDocument();
  expect(within(screen.getByText("Compressor temperature").closest("div")!).getByText("0 °C")).toBeInTheDocument();
  expect(within(screen.getByText("Compressor running state").closest("div")!).getByText("Stopped")).toBeInTheDocument();
  expect(within(screen.getByText("Compressor current").closest("div")!).getByText("0 A")).toBeInTheDocument();
  expect(within(screen.getByText("Power supply state").closest("div")!).getByText("Power unavailable")).toBeInTheDocument();
  expect(within(screen.getByText("Defrost state").closest("div")!).getByText("Defrost inactive")).toBeInTheDocument();
});

it("uses explicit active labels for extended boolean capabilities", () => {
  state.snapshot = {
    ...snapshot([]),
    now: Date.parse("2026-12-23T01:00:02Z"),
    channels: [
      equipmentChannel("COMPRESSOR_RUNNING_STATE", 3, null, true, null),
      equipmentChannel("POWER_SUPPLY_STATE", 5, null, true, null),
      equipmentChannel("DEFROST_STATE", 6, null, true, null),
    ],
  };
  render(<RefrigerationMonitoring tenantId="tenant" siteId="site" operatingMode="PRODUCTION" />);
  expect(screen.getByText("Running")).toBeInTheDocument();
  expect(screen.getByText("Power available")).toBeInTheDocument();
  expect(screen.getByText("Defrost active")).toBeInTheDocument();
});
