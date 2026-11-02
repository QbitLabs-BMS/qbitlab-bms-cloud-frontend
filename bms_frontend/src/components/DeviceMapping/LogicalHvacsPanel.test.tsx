import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Panel from "./LogicalHvacsPanel";
afterEach(cleanup);
describe("protocol-aware assignment targets", () => {
  it("disables incompatible drops and explains why", () => {
    const assign = vi.fn();
    const { container } = render(<Panel hvacs={[{ hvacId: "h", hvacName: "Main" }]} assignmentIssue={() => "Configuration Review Required: MODBUS_RTU and SIMULATOR are incompatible"} onDropDevice={assign} />);
    expect(screen.getByRole("alert")).toHaveTextContent("MODBUS_RTU and SIMULATOR");
    fireEvent.drop(container.querySelector("[class*=rounded-3xl]")!, { dataTransfer: { getData: () => "device" } });
    expect(assign).not.toHaveBeenCalled();
  });
  it("allows a compatible drop", () => {
    const assign = vi.fn();
    const { container } = render(<Panel hvacs={[{ hvacId: "h" }]} assignmentIssue={() => null} onDropDevice={assign} />);
    fireEvent.drop(container.querySelector("[class*=rounded-3xl]")!, { dataTransfer: { getData: () => "device" } });
    expect(assign).toHaveBeenCalledWith("h", "device");
  });
});
