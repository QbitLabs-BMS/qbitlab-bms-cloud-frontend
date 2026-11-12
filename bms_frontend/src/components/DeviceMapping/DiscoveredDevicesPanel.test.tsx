import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Panel from "./DiscoveredDevicesPanel";
import { deleteDiscoveredDevice, updateDiscoveredDevice } from "@/api/discoveredDevices";
const session = vi.hoisted(() => ({ role: "ADMIN", authenticated: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({ keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: (role: string) => role === session.role }, onSessionLoss: (fn: () => void) => { session.listeners.add(fn); return () => session.listeners.delete(fn); } }));
vi.mock("@/api/discoveredDevices", async original => ({ ...await original<typeof import("@/api/discoveredDevices")>(), updateDiscoveredDevice: vi.fn(), deleteDiscoveredDevice: vi.fn() }));
const device = { discoveredDeviceId: "record", externalDeviceId: "physical", tenantId: "t", siteId: "s", protocol: "MODBUS_RTU", deviceIdentifier: "serial-1", controllerDeviceId: 7, deviceName: "Discovered", manufacturer: "Vendor", model: "Model", adminDisplayName: "Override", adminDescription: "Existing note", metadataVersion: 3 };
const changed = vi.fn(); const drag = vi.fn();
function open(overrides = {}) { return render(<Panel tenantId="t" siteId="s" devices={[{ ...device, ...overrides }]} draggingDeviceId={null} onStartDrag={drag} onEndDrag={() => {}} onChanged={changed} />); }
beforeEach(() => { vi.clearAllMocks(); session.role = "ADMIN"; session.authenticated = true; changed.mockResolvedValue(undefined); vi.mocked(updateDiscoveredDevice).mockResolvedValue(undefined); vi.mocked(deleteDiscoveredDevice).mockResolvedValue(undefined); });
afterEach(() => { cleanup(); });
describe("discovered physical-device controls", () => {
  it("prefills only administrator metadata as editable and saves with its original version", async () => {
    open(); fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Administrator display name")).toHaveValue("Override");
    expect(screen.getByLabelText("Administrator description")).toHaveValue("Existing note");
    expect(screen.getAllByRole("textbox")).toHaveLength(2);
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByText("serial-1")).toBeVisible());
    expect(screen.getByText("7")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Administrator display name"), { target: { value: "New name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save metadata" }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith("Discovered-device administrator metadata saved."));
    expect(updateDiscoveredDevice).toHaveBeenCalledExactlyOnceWith("t", "s", "record", { adminDisplayName: "New name", adminDescription: "Existing note", expectedMetadataVersion: 3 });
  });
  it("requires explicit delete confirmation and supports cancellation", async () => {
    open(); fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(deleteDiscoveredDevice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith("Discovered-device record deleted."));
    expect(deleteDiscoveredDevice).toHaveBeenCalledExactlyOnceWith("t", "s", "record", 3);
  });
  it("keeps records on dependency/version conflicts without retry", async () => {
    vi.mocked(deleteDiscoveredDevice).mockRejectedValue({ status: 409 });
    open(); fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("protected dependencies");
    expect(screen.getByRole("button", { name: "Confirm delete" })).toBeDisabled();
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByText("Override")).toBeVisible();
  });
  it("preserves the drag identity with display-name overrides", () => {
    const { container } = open(); const setData = vi.fn();
    fireEvent.dragStart(container.querySelector('[draggable="true"]')!, { dataTransfer: { setData } });
    expect(setData).toHaveBeenCalledWith("text/plain", "record"); expect(drag).toHaveBeenCalledWith("record");
  });
  it.each(["BMS_ADMIN", "TECHNICIAN"])("hides changes for %s", role => {
    session.role = role; open(); expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
  it("preserves Simulator cards without physical management controls", () => {
    open({ protocol: "SIMULATOR" }); expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByText("Drag to map")).toBeVisible();
  });
  it.each([{ metadataVersion: undefined }, { siteId: "other" }])("disables missing-version or out-of-scope mutation", overrides => {
    open(overrides); expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  });
  it("blocks duplicate submissions and discards completion after session loss", async () => {
    let done!: () => void;
    vi.mocked(updateDiscoveredDevice).mockReturnValue(new Promise<void>(resolve => { done = resolve; }));
    open(); fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save metadata" }));
    fireEvent.click(screen.getByRole("button", { name: "Saving…" }));
    expect(updateDiscoveredDevice).toHaveBeenCalledTimes(1);
    await act(async () => { session.authenticated = false; session.listeners.forEach(fn => fn()); done(); });
    expect(changed).not.toHaveBeenCalled();
  });
  it("reports successful mutation separately from failed refresh", async () => {
    changed.mockRejectedValue({ status: 500 }); open();
    fireEvent.click(screen.getByRole("button", { name: "Edit" })); fireEvent.click(screen.getByRole("button", { name: "Save metadata" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Change succeeded");
    expect(screen.getByRole("button", { name: "Save metadata" })).toBeDisabled();
  });
});
