import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BmsApi } from "@/api/bms";
import { createR1DemoCommand, requestR1State } from "@/api/r1Demo";
import Panel from "./HvacCommandPanel";
const session = vi.hoisted(() => ({ root: true, authenticated: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({ keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: () => session.root }, onSessionLoss: (listener: () => void) => { session.listeners.add(listener); return () => session.listeners.delete(listener); } }));
vi.mock("@/api/r1Demo", async (original) => ({ ...await original<typeof import("@/api/r1Demo")>(), requestR1State: vi.fn(), createR1DemoCommand: vi.fn() }));
vi.mock("@/api/bms", () => ({ BmsApi: { getCurrentUser: vi.fn(), listHvacCommands: vi.fn(), createHvacCommand: vi.fn() } }));
const id = "5172fff5-4857-11f1-98be-9ae775ca2678";
const activationId = "6172fff5-4857-11f1-98be-9ae775ca2678";
const state = { edgeControllerId: id, edgeKey: "key", epoch: 2, mode: "DEMO", gateState: "OPEN", activationId };
const props = { tenantId: "t", siteId: "s", edgeControllerId: id, selectedHvac: { hvacId: id, externalDeviceId: "device", protocol: "SIMULATOR" } };
beforeEach(() => {
  vi.clearAllMocks(); session.root = true; session.authenticated = true;
  vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: ["ROOT_ADMIN"] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
  vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([]);
  vi.mocked(requestR1State).mockResolvedValue(state);
  vi.mocked(createR1DemoCommand).mockResolvedValue({ commandId: id, activationId, executionDeadlineUtc: "2026-11-07T00:00:00Z", status: "PENDING" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
async function open() { const view = render(<Panel {...props} />); await waitFor(() => expect(screen.getByRole("button", { name: "Turn On" })).toBeEnabled()); return view; }
describe("R1 Simulator routing", () => {
  it.each(["Turn On", "Turn Off", "Send"])("revalidates activation and routes %s only to R1", async (button) => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(createR1DemoCommand).toHaveBeenCalledTimes(1));
    expect(requestR1State).toHaveBeenCalledTimes(2);
    expect(createR1DemoCommand).toHaveBeenCalledWith("t", "s", { activationId, hvacId: id,
      commandType: button === "Send" ? "SET_SETPOINT" : "SET_ON_OFF", payload: { value: button === "Send" ? 22 : button === "Turn On" } });
    expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
    await screen.findByText("Status: PENDING");
    expect(screen.queryByText(/Expires:/)).toBeNull();
    expect(BmsApi.listHvacCommands).toHaveBeenCalled();
  });
  it.each(["closed", "unknown", "mismatched", "no-activation"])("fails closed for %s state", async (kind) => {
    if (kind === "unknown") vi.mocked(requestR1State).mockRejectedValue(new Error());
    else vi.mocked(requestR1State).mockResolvedValue({ ...state, gateState: kind === "closed" ? "CLOSED" : "OPEN", edgeControllerId: kind === "mismatched" ? activationId : id, activationId: kind === "no-activation" ? null : activationId });
    render(<Panel {...props} />);
    await waitFor(() => expect(requestR1State).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled();
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });
  it("blocks a changed activation during preflight without falling back", async () => {
    await open(); vi.mocked(requestR1State).mockResolvedValue({ ...state, epoch: 3 });
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await screen.findByText(/No legacy command was submitted/);
    expect(createR1DemoCommand).not.toHaveBeenCalled(); expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
  });
  it("does not retry or fall back on command failure", async () => {
    await open(); vi.mocked(createR1DemoCommand).mockRejectedValue(new Error("sensitive-test-error"));
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await screen.findByText(/No legacy command was submitted/);
    expect(screen.queryByText("sensitive-test-error")).toBeNull();
    expect(createR1DemoCommand).toHaveBeenCalledTimes(1); expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
  });
  it("never infers Simulator from missing protocol", async () => {
    await act(async () => { render(<Panel {...props} selectedHvac={{ ...props.selectedHvac, protocol: undefined }} />); });
    expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled();
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });
  it("denies non-root Simulator operations", async () => {
    session.root = false; await act(async () => { render(<Panel {...props} />); });
    expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled(); expect(requestR1State).not.toHaveBeenCalled();
  });
  it.each(["BACNET", "MODBUS_TCP", "MODBUS_RTU"])("preserves %s physical submission", async (protocol) => {
    session.root = false;
    vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: ["ADMIN"] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
    vi.mocked(BmsApi.createHvacCommand).mockResolvedValue({ commandId: id, status: "PENDING", ...props.selectedHvac, tenantId: "t", siteId: "s", commandType: "SET_ON_OFF" });
    render(<Panel {...props} selectedHvac={{ ...props.selectedHvac, protocol }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Turn On" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await waitFor(() => expect(BmsApi.createHvacCommand).toHaveBeenCalledWith("t", "s", expect.objectContaining({ protocol, payload: { value: true, on: true } })));
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });
  it.each(["scope", "controller", "session"])("ignores a pending state response after %s change", async (change) => {
    let resolve!: (value: typeof state) => void;
    vi.mocked(requestR1State).mockReturnValue(new Promise(() => {})).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const view = render(<Panel {...props} />);
    if (change === "scope") view.rerender(<Panel {...props} siteId="other" />);
    if (change === "controller") view.rerender(<Panel {...props} edgeControllerId={activationId} />);
    if (change === "session") act(() => session.listeners.forEach(listener => listener()));
    await act(async () => { resolve(state); });
    expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled();
  });
  it("updates an R1 banner from existing history by command ID and status", async () => {
    await open();
    vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([{ commandId: id, status: "COMPLETED", tenantId: "t", siteId: "s", hvacId: id, externalDeviceId: "device", protocol: "SIMULATOR", commandType: "SET_ON_OFF" }]);
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await screen.findByText("Status: COMPLETED");
    expect(screen.queryByText(/Expires:/)).toBeNull();
    expect(screen.queryByText(/Completed:/)).toBeNull();
  });
  it("preserves unsupported Simulator restart on its existing path", async () => {
    vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: ["ADMIN"] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
    vi.mocked(BmsApi.createHvacCommand).mockResolvedValue({ commandId: id, status: "PENDING", ...props.selectedHvac, tenantId: "t", siteId: "s", commandType: "RESTART_HVAC" });
    await open();
    await waitFor(() => expect(screen.getByRole("button", { name: "Restart HVAC" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Restart HVAC" }));
    await waitFor(() => expect(BmsApi.createHvacCommand).toHaveBeenCalledWith("t", "s", expect.objectContaining({ commandType: "RESTART_HVAC", payload: {} })));
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });
  it("prevents duplicate submissions while a command is pending", async () => {
    await open();
    let resolve!: (value: Awaited<ReturnType<typeof createR1DemoCommand>>) => void;
    vi.mocked(createR1DemoCommand).mockReturnValue(new Promise(done => { resolve = done; }));
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await waitFor(() => expect(createR1DemoCommand).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    expect(createR1DemoCommand).toHaveBeenCalledTimes(1);
    await act(async () => resolve({ commandId: id, activationId, executionDeadlineUtc: "2026-11-07T00:00:00Z", status: "PENDING" }));
  });

});
