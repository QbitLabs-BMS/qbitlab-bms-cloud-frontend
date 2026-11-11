import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import Panel from "./HvacPointMonitoringPanel";
import type { HvacPointTelemetry } from "@/types/hvac";
afterEach(cleanup);
it("renders backend typed values including zero and false with provenance", () => {
  const event: HvacPointTelemetry = { tenantId: "t", siteId: "s", hvacId: "h", externalDeviceId: "d", configVersion: 7, timestamp: "2026-11-11T00:00:00Z", source: "EDGE:controller", readings: [
    { pointId: "1", pointKey: "pressure", valueType: "float32", numericValue: 0, engineeringUnit: "Pa" },
    { pointId: "2", pointKey: "enabled", valueType: "bool", booleanValue: false },
    { pointId: "3", pointKey: "mode", valueType: "string", textValue: "Standby" },
    { pointId: "4", pointKey: "bad", valueType: "bool", numericValue: 99 },
  ] };
  const view = render(<Panel event={event} />);
  for (const value of ["0", "false", "Standby", "Pa", "Unavailable"]) expect(screen.getByText(value)).toBeInTheDocument();
  expect(screen.getByText(/Configuration version: 7/)).toHaveTextContent("EDGE:controller");
  expect(screen.getByText(/Timestamp:/)).toHaveTextContent(event.timestamp);
  view.rerender(<Panel event={null} />);
  expect(screen.queryByText("Standby")).toBeNull();
  expect(screen.getByText(/Waiting for point telemetry/)).toBeInTheDocument();
});
