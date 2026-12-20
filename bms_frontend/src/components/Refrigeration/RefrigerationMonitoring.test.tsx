import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
