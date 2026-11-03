import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Panel from "./LogicalHvacsPanel";
afterEach(cleanup);
describe("protocol-aware assignment targets", () => {
  it("allows cached mismatches to reach fresh validation and explains why", () => {
    const assign = vi.fn();
    const { container } = render(<Panel hvacs={[{ hvacId: "h", hvacName: "Main" }]} assignmentIssue={() => "Configuration Review Required: MODBUS_RTU and SIMULATOR are incompatible"} onDropDevice={assign} />);
    fireEvent.dragEnter(container.querySelector("[class*=rounded-3xl]")!);
    expect(screen.getByRole("alert")).toHaveTextContent("MODBUS_RTU and SIMULATOR");
    fireEvent.drop(container.querySelector("[class*=rounded-3xl]")!, { dataTransfer: { getData: () => "device" } });
    expect(assign).toHaveBeenCalledWith("h", "device");
  });
  it("allows a compatible drop", () => {
    const assign = vi.fn();
    const { container } = render(<Panel hvacs={[{ hvacId: "h" }]} assignmentIssue={() => null} onDropDevice={assign} />);
    fireEvent.drop(container.querySelector("[class*=rounded-3xl]")!, { dataTransfer: { getData: () => "device" } });
    expect(assign).toHaveBeenCalledWith("h", "device");
  });
});

it("ignores stale candidate errors for persisted assignments and reviews their own mapping", () => {
  const reviewMapping = vi.fn(() => null);
  const assign = vi.fn();
  const assignmentIssue = vi.fn(() => "RTU candidate mismatch");
  const mapping = { mappingId: "m", tenantId: "t", siteId: "s", hvacId: "sim", externalDeviceId: "sim-device", hvacName: "HVAC-1", unitName: "Simulator", mappedAt: "" };
  const { container } = render(<Panel hvacs={[{ hvacId: "sim", protocol: "SIMULATOR" }]} mappings={[mapping]} assignmentErrors={{ sim: "RTU candidate mismatch" }} assignmentIssue={assignmentIssue} reviewMapping={reviewMapping} onDropDevice={assign} />);
  expect(reviewMapping).toHaveBeenCalledWith(mapping);
  expect(assignmentIssue).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText("Mapped")).toBeInTheDocument();
  fireEvent.drop(container.querySelector('[data-hvac-id="sim"]')!, { dataTransfer: { getData: () => "rtu" } });
  expect(assign).not.toHaveBeenCalled();
});
