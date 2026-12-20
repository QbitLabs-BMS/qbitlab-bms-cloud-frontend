import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RefrigerationTelemetrySnapshot } from "@/hooks/useSiteRefrigerationTelemetry";
import { RefrigerationMonitoring } from "./RefrigerationMonitoring";

const { state } = vi.hoisted(() => ({ state: { snapshot: undefined as RefrigerationTelemetrySnapshot | undefined } }));
vi.mock("@/hooks/useSiteRefrigerationTelemetry", () => ({
  useSiteRefrigerationTelemetry: () => state.snapshot,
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
