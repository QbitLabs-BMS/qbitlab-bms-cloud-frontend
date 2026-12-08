import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BmsApi } from "@/api/bms";
import { createR1DemoCommand, requestR1State } from "@/api/r1Demo";
import Panel from "./HvacCommandPanel";
import { HvacManufacturerPointsApi } from "@/api/hvacManufacturerPoints";
vi.mock("@/api/hvacManufacturerPoints", () => ({ HvacManufacturerPointsApi: { list: vi.fn() } }));
import { preflightPhysicalHvacCommand, type PhysicalPreflightResponse } from "@/api/physicalHvacPreflight";
vi.mock("@/api/physicalHvacPreflight", () => ({ preflightPhysicalHvacCommand: vi.fn() }));
import HvacWsTable from "@/components/ViewHvacDetails/HvacWsTable";
const telemetry = vi.hoisted(() => ({ clients: [] as any[], api: vi.fn() }));
vi.mock("@/api/http", () => ({ api: telemetry.api }));
vi.mock("sockjs-client", () => ({ default: class {} }));
vi.mock("@stomp/stompjs", () => ({ Client: class {
  callback: any;
  constructor(options: any) { Object.assign(this, options); telemetry.clients.push(this); }
  activate = vi.fn();
  deactivate = vi.fn();
  subscribe(_topic: string, callback: any) { this.callback = callback; return { unsubscribe: vi.fn() }; }
} }));
const session = vi.hoisted(() => ({ root: true, physicalRole: "" as string, authenticated: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({ keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: (role: string) => session.physicalRole ? role === session.physicalRole : session.root }, onSessionLoss: (listener: () => void) => { session.listeners.add(listener); return () => session.listeners.delete(listener); } }));
vi.mock("@/api/r1Demo", async (original) => ({ ...await original<typeof import("@/api/r1Demo")>(), requestR1State: vi.fn(), createR1DemoCommand: vi.fn() }));
vi.mock("@/api/bms", () => ({ BmsApi: { getCurrentUser: vi.fn(), getHvacLifecycle: vi.fn(), getHvacsByTenantSite: vi.fn(), listHvacCommands: vi.fn(), createHvacCommand: vi.fn(), createReadableHvacCommand: vi.fn(), approvePhysicalHvacCommand: vi.fn(), getHvacPointMapping: vi.fn() } }));
const id = "5172fff5-4857-11f1-98be-9ae775ca2678";
const activationId = "6172fff5-4857-11f1-98be-9ae775ca2678";
const state = { edgeControllerId: id, edgeKey: "key", epoch: 2, mode: "DEMO", gateState: "OPEN", activationId };
const props = { tenantId: "t", siteId: "s", edgeControllerId: id, selectedHvac: { hvacId: id, externalDeviceId: "device", protocol: "SIMULATOR" } };
beforeEach(() => {
  vi.clearAllMocks(); session.root = true; session.physicalRole = ""; session.authenticated = true;
  vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: ["ROOT_ADMIN"] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
  vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ hvacId: id, tenantId: "t", siteId: "s", lifecycleStatus: "ACTIVE" });
  vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValue([{ hvacId: id, tenantId: "t", siteId: "s", lifecycleStatus: "ACTIVE" }]);
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({
    id, tenantId: "t", siteId: "s", hvacId: id, edgeControllerId: id,
    externalDeviceId: "device", protocol: "SIMULATOR", enabled: true,
    writableSetpoint: true, writableOnoff: true, writableRestart: true,
    setpointPoint: "simulator.setpoint", onoffPoint: "simulator.on_state",
  });
  vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([]);
  vi.mocked(requestR1State).mockResolvedValue(state);
  vi.mocked(createR1DemoCommand).mockResolvedValue({ commandId: id, activationId, executionDeadlineUtc: "2026-11-07T00:00:00Z", status: "PENDING" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
async function open() { const view = render(<Panel {...props} />); await waitFor(() => expect(screen.getByRole("button", { name: "Turn On" })).toBeEnabled()); return view; }
describe("R1 Simulator routing", () => {
  it("routes Restart through R1 with an empty payload and never submits a legacy command", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Restart HVAC" }));
    await waitFor(() => expect(createR1DemoCommand).toHaveBeenCalledExactlyOnceWith("t", "s", {
      activationId, hvacId: id, commandType: "RESTART_HVAC", payload: {},
    }));
    expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
  });
  it("disables commands for a disabled simulator mapping", async () => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValueOnce({
      id, tenantId: "t", siteId: "s", hvacId: id, edgeControllerId: id,
      externalDeviceId: "device", protocol: "SIMULATOR", enabled: false,
    });
    render(<Panel {...props} />);
    await waitFor(() => expect(BmsApi.getHvacPointMapping).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Restart HVAC" })).toBeDisabled();
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });
  it("disables Restart when the mapping does not permit it", async () => {
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValueOnce({
      id, tenantId: "t", siteId: "s", hvacId: id, edgeControllerId: id,
      externalDeviceId: "device", protocol: "SIMULATOR", enabled: true,
      writableSetpoint: true, writableOnoff: true, writableRestart: false,
      setpointPoint: "simulator.setpoint", onoffPoint: "simulator.on_state",
    });
    await open();
    expect(screen.getByRole("button", { name: "Restart HVAC" })).toBeDisabled();
  });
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
  it.each(["BACNET", "MODBUS_TCP", "MODBUS_RTU", "UNKNOWN"])("keeps %s physical submission unavailable without matching Keycloak authorization", async (protocol) => {
    session.root = false;
    vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: ["ADMIN"] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
    await act(async () => { render(<Panel {...props} selectedHvac={{ ...props.selectedHvac, protocol }} />); });
    for (const name of ["Turn On", "Turn Off", "Send", "Restart HVAC", "Clear Fault"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name }));
    }
    expect(screen.getByText(/Physical ON\/OFF and setpoint actions first request backend preflight/)).toBeVisible();
    expect(screen.getByText(/Preflight is advisory only and does not establish equipment readiness/)).toBeVisible();
    expect(screen.getByRole("spinbutton", { name: "Command setpoint" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "Command setpoint" })).not.toHaveAttribute("min");
    expect(screen.getByRole("spinbutton", { name: "Command setpoint" })).not.toHaveAttribute("max");
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
    expect(preflightPhysicalHvacCommand).not.toHaveBeenCalled();
    expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });
  it.each(["UNCERTAIN", "UNKNOWN", "FUTURE_STATUS"])("does not describe %s as queued or successful", async status => {
    await open();
    vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([{ commandId: id, status, tenantId: "t", siteId: "s", hvacId: id, externalDeviceId: "device", protocol: "SIMULATOR", commandType: "SET_ON_OFF" }]);
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await screen.findByText(`Status: ${status}`);
    expect(screen.getAllByText(/Command outcome is uncertain or unknown/).length).toBeGreaterThan(0);
    expect(createR1DemoCommand).toHaveBeenCalledTimes(1);
  });
  it("distinguishes failed history loading and recovers on refresh", async () => {
    vi.mocked(BmsApi.listHvacCommands).mockRejectedValue(new Error("offline"));
    await open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Command history could not be loaded");
    expect(screen.queryByText("No commands for this filter.")).toBeNull();
    vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText("No commands for this filter.");
    expect(screen.queryByRole("alert")).toBeNull();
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

it("keeps DEMO controls mounted and drafts intact while WebSocket readings change", async () => {
  telemetry.clients.length = 0;
  telemetry.api.mockResolvedValue([{ ...props.selectedHvac, unitName: "Demo HVAC", temperature: 20, setpoint: 22, onState: true }]);
  render(<HvacWsTable tenantId="t" siteId="s" edgeControllerId={id} />);
  fireEvent.click(await screen.findByText("Demo HVAC"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Turn On" })).toBeEnabled());
  const input = screen.getByRole("spinbutton");
  const refresh = screen.getByRole("button", { name: "Refresh DEMO state" });
  fireEvent.change(input, { target: { value: "25" } });
  input.focus();
  const stateCalls = vi.mocked(requestR1State).mock.calls.length;
  const historyCalls = vi.mocked(BmsApi.listHvacCommands).mock.calls.length;
  const client = telemetry.clients[0];
  act(() => client.onConnect());
  for (const temperature of [26, 27]) {
    act(() => client.callback({ body: JSON.stringify({ deviceId: "device", temperature, setpoint: 19, onState: false }) }));
    expect(screen.getByText(`${temperature}.00`)).toBeInTheDocument();
    expect(screen.getByRole("spinbutton")).toBe(input);
    expect(input).toHaveValue(25);
    expect(input).toHaveFocus();
    expect(screen.getByRole("button", { name: "Refresh DEMO state" })).toBe(refresh);
    expect(screen.getByText("Selected value: true")).toBeInTheDocument();
  }
  expect(requestR1State).toHaveBeenCalledTimes(stateCalls);
  expect(BmsApi.listHvacCommands).toHaveBeenCalledTimes(historyCalls);
  expect(telemetry.api).toHaveBeenCalledTimes(1);
  expect(telemetry.clients).toHaveLength(1);
});
it.each(["background", "manual"])("keeps controls stable during successful %s verification", async (kind) => {
  const intervals = vi.spyOn(window, "setInterval");
  await open();
  vi.useFakeTimers();
  try {
    const refresh = screen.getByRole("button", { name: "Refresh DEMO state" });
    const input = screen.getByRole("spinbutton");
    const power = screen.getByRole("button", { name: "Turn On" });
    const status = screen.getByRole("status");
    expect(status).toHaveAccessibleName("Last verified DEMO/OPEN. Commands require current verification.");
    const statusMarkup = status.innerHTML;
    const statusClasses = status.className;
    const classes = power.className;
    expect(power).toHaveClass("opacity-75", "disabled:opacity-75");
    fireEvent.change(input, { target: { value: "25" } });
    input.focus();
    let finish!: (value: typeof state) => void;
    vi.mocked(requestR1State).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    // Exercise the actual registered DEMO polling callback without advancing history timers.
    if (kind === "background") act(() => {
      const poll = intervals.mock.calls.find(([, delay]) => delay === 15_000)?.[0];
      expect(poll).toBeTypeOf("function");
      (poll as () => void)();
    });
    else fireEvent.click(refresh);
    expect(power).toBeDisabled();
    expect(status).toHaveAccessibleName(kind === "background"
      ? "Last verified DEMO/OPEN. Commands require current verification."
      : "Verification in progress. Commands are disabled.");
    if (kind === "background") {
      expect(status.innerHTML).toBe(statusMarkup);
      expect(status.className).toBe(statusClasses);
      expect(input).toHaveFocus();
      expect(screen.getByText("Last verified DEMO/OPEN. Commands require current verification.")).toBeVisible();
      expect(screen.getByText("Verification in progress. Commands are disabled.")).toHaveClass("invisible");
      expect(screen.getByText("Verification in progress. Commands are disabled.")).toHaveAttribute("aria-hidden", "true");
    }
    if (kind === "background") expect(power.className).toBe(classes);
    else expect(power).not.toHaveClass("disabled:opacity-75");
    fireEvent.click(power);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(createR1DemoCommand).not.toHaveBeenCalled();
    expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
    expect(power).toHaveClass("disabled:opacity-50", "transition-none");
    expect(power).not.toHaveClass("disabled:opacity-100");
    expect(status).toHaveClass("grid");
    await act(async () => finish(state));
    expect(power).toBeEnabled();
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveAccessibleName("Last verified DEMO/OPEN. Commands require current verification.");
    expect(screen.getByRole("spinbutton")).toBe(input);
    expect(input).toHaveValue(25);
    expect(screen.getByRole("button", { name: "Refresh DEMO state" })).toBe(refresh);
  } finally { vi.useRealTimers(); }
});
it.each(["closed", "failed"])("shows genuine %s verification warnings", async (kind) => {
  await open();
  if (kind === "closed") vi.mocked(requestR1State).mockResolvedValue({ ...state, gateState: "CLOSED" });
  else vi.mocked(requestR1State).mockRejectedValue(new Error());
  fireEvent.click(screen.getByRole("button", { name: "Refresh DEMO state" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveAccessibleName(kind === "closed" ? "DEMO gate is closed. Commands are disabled." : /Verification failed/));
  expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Turn On" })).not.toHaveClass("disabled:opacity-75");
  if (kind === "failed") expect(screen.getByRole("status")).toHaveAccessibleName(/state is unknown/);
});
it("initializes drafts when the selected target changes", async () => {
  const view = await open();
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "25" } });
  view.rerender(<Panel {...props} selectedHvac={{ ...props.selectedHvac, hvacId: activationId, setpoint: 18, onState: false }} />);
  expect(screen.getByRole("spinbutton")).toHaveValue(18);
  expect(screen.getByText("Selected value: false")).toBeInTheDocument();
});

it("shows expired verification after a stalled poll without enabling commands", async () => {
  vi.useFakeTimers();
  try {
    render(<Panel {...props} />);
    await act(async () => {});
    vi.mocked(requestR1State).mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Refresh DEMO state" }));
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turn On" })).toHaveClass("disabled:opacity-50");
    expect(screen.getByRole("status")).toHaveAccessibleName(/Verification expired/);
  } finally { vi.useRealTimers(); }
});

it("keeps refresh spacing and a shrinkable setpoint wrapper with matching action heights", async () => {
  await open();
  const refresh = screen.getByRole("button", { name: "Refresh DEMO state" });
  expect(refresh.parentElement).toHaveClass("mb-4");
  const input = screen.getByRole("spinbutton", { name: "Command setpoint" });
  expect(input.parentElement).toHaveClass("min-w-0", "flex-1");
  expect(input).toHaveClass("h-12");
  for (const label of ["Turn On", "Turn Off", "Send", "Restart HVAC", "Simulate Fault", "Clear Fault"]) {
    expect(screen.getByRole("button", { name: label })).toHaveStyle({ minHeight: "3rem" });
  }
});

it("keeps filter geometry and drafts stable across selected history filters", async () => {
  await open();
  const input = screen.getByRole("spinbutton", { name: "Command setpoint" });
  fireEvent.change(input, { target: { value: "25" } });
  const all = screen.getByRole("button", { name: /^ALL\s*\d/ });
  const completed = screen.getByRole("button", { name: /^COMPLETED\s*\d/ });
  expect(all).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(completed);
  expect(completed).toHaveAttribute("aria-pressed", "true");
  expect(all).toHaveAttribute("aria-pressed", "false");
  for (const button of [all, completed]) {
    expect(button).toHaveClass("hover:translate-y-0", "rounded-xl", "px-3", "py-1", "text-xs");
    expect(button.querySelector("span")).toHaveClass("tabular-nums", "min-w-[3ch]");
  }
  expect(screen.getByRole("table").parentElement).toHaveClass("h-80", "overflow-y-auto");
  expect(input).toHaveValue(25);
  expect(screen.getByRole("spinbutton")).toBe(input);
});

it.each(["Turn On", "Turn Off"])("protects %s preflight from poll/focus and submits once with visible history", async (button) => {
  const intervals = vi.spyOn(window, "setInterval");
  await open();
  const historyCalls = vi.mocked(BmsApi.listHvacCommands).mock.calls.length;
  let finish!: (value: typeof state) => void;
  vi.mocked(requestR1State).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: button }));
  const poll = intervals.mock.calls.find(([, delay]) => delay === 15_000)![0] as () => void;
  act(() => { poll(); window.dispatchEvent(new Event("focus")); });
  expect(vi.mocked(requestR1State).mock.calls.length).toBeGreaterThanOrEqual(2);
  const stateCallsBeforeCompletion = vi.mocked(requestR1State).mock.calls.length;
  expect(createR1DemoCommand).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: button })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: button }));
  vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([{
    commandId: id, status: "PENDING", tenantId: "t", siteId: "s", hvacId: id,
    externalDeviceId: "device", protocol: "SIMULATOR", commandType: "SET_ON_OFF",
    payload: { value: button === "Turn On" },
  }]);
  await act(async () => { finish(state); });
  await screen.findByText("Status: PENDING");
  expect(createR1DemoCommand).toHaveBeenCalledExactlyOnceWith("t", "s", {
    activationId, hvacId: id, commandType: "SET_ON_OFF", payload: { value: button === "Turn On" },
  });
  expect(vi.mocked(BmsApi.listHvacCommands).mock.calls.length).toBeGreaterThan(historyCalls);
  expect(screen.getByRole("table")).toHaveTextContent("SET_ON_OFF");
  expect(screen.getByRole("table")).toHaveTextContent("PENDING");
  expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
  act(() => poll());
  await waitFor(() => expect(vi.mocked(requestR1State).mock.calls.length).toBeGreaterThan(stateCallsBeforeCompletion));
  expect(createR1DemoCommand).toHaveBeenCalledTimes(1);
});

it.each(["failed", "closed", "controller", "activation", "epoch"])("never submits after %s command preflight", async (kind) => {
  await open();
  if (kind === "failed") vi.mocked(requestR1State).mockRejectedValueOnce(new Error("verification failed"));
  else vi.mocked(requestR1State).mockResolvedValueOnce({ ...state,
    ...(kind === "closed" ? { gateState: "CLOSED" } : {}),
    ...(kind === "controller" ? { edgeControllerId: activationId } : {}),
    ...(kind === "activation" ? { activationId: id } : {}),
    ...(kind === "epoch" ? { epoch: state.epoch + 1 } : {}),
  });
  fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
  await screen.findByText(/No legacy command was submitted/);
  expect(createR1DemoCommand).not.toHaveBeenCalled();
  expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
});

it.each(["scope", "controller", "session", "unmount"])("does not submit when %s changes during command preflight", async (change) => {
  const view = await open();
  let finish!: (value: typeof state) => void;
  vi.mocked(requestR1State).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
  if (change === "scope") view.rerender(<Panel {...props} siteId="other" />);
  if (change === "controller") view.rerender(<Panel {...props} edgeControllerId={activationId} />);
  if (change === "session") act(() => session.listeners.forEach(listener => listener()));
  if (change === "unmount") view.unmount();
  await act(async () => { finish(state); });
  expect(createR1DemoCommand).not.toHaveBeenCalled();
  expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
});

const physicalProps = { ...props, selectedHvac: { ...props.selectedHvac, protocol: "MODBUS_TCP" } };
const physicalPoint = "44444444-4444-4444-8444-444444444444";
const eligiblePhysical: PhysicalPreflightResponse = { eligible: true, physicalPointId: null, minValue: null, maxValue: null, engineeringUnit: null, blockingReasons: [] as string[], advisory: true as const, equipmentReadinessEstablished: false as const };
async function openPhysical(protocol = "MODBUS_TCP", role = "ADMIN") {
  session.root = false; session.physicalRole = role;
  vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: [role] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
  vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue(eligiblePhysical);
  vi.mocked(BmsApi.createReadableHvacCommand).mockImplementation(async (tenantId, siteId, hvacId, req) => ({
    commandId: activationId, tenantId, siteId, hvacId, externalDeviceId: "device", protocol,
    commandType: req.commandType, payload: req.payload, status: "PENDING",
  }));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const view = render(<Panel {...physicalProps} selectedHvac={{ ...physicalProps.selectedHvac, protocol }} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Turn On" })).toBeEnabled());
  return view;
}
function physicalClick(name = "Turn On") { fireEvent.click(screen.getByRole("button", { name })); }
describe("physical preflight and submission", () => {
  it.each(["MODBUS_TCP", "MODBUS_RTU"])("preflights %s ON/OFF only on action, then confirms and submits one exact body", async protocol => {
    await openPhysical(protocol);
    expect(preflightPhysicalHvacCommand).not.toHaveBeenCalled();
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
    physicalClick();
    await screen.findByText(/PENDING — awaiting separate approval/);
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledExactlyOnceWith({ tenantId: "t", siteId: "s", hvacId: id }, { commandType: "SET_ON_OFF", value: true });
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(`SET_ON_OFF value true`));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(`site s, HVAC ${id}`));
    expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledExactlyOnceWith("t", "s", id, {
      commandType: "SET_ON_OFF", payload: { value: true }, physicalIdempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(createR1DemoCommand).not.toHaveBeenCalled(); expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
  });
  it.each(["BACNET", "BACNET_IP"])("requires backend point for %s ON/OFF", async protocol => {
    await openPhysical(protocol); physicalClick();
    await screen.findByText(/required qualified point identity/);
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
    vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId: physicalPoint });
    physicalClick("Turn Off"); await screen.findByText(/PENDING — awaiting separate approval/);
    expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledWith("t", "s", id, expect.objectContaining({ physicalPointId: physicalPoint, payload: { value: false } }));
  });
  it("uses backend setpoint point/units/limits without Simulator limits", async () => {
    await openPhysical("MODBUS_RTU", "BMS_ADMIN");
    fireEvent.change(screen.getByRole("spinbutton", { name: "Command setpoint" }), { target: { value: "45" } });
    vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId: physicalPoint, minValue: 35, maxValue: 60, engineeringUnit: "°C" });
    physicalClick("Send"); await screen.findByText(/PENDING — awaiting separate approval/);
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledWith(expect.anything(), { commandType: "SET_SETPOINT", value: 45 });
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("45 °C"));
    expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledWith("t", "s", id, expect.objectContaining({ commandType: "SET_SETPOINT", physicalPointId: physicalPoint, payload: { value: 45 } }));
  });
  it.each(["missing-point", "out-of-bounds"])("blocks setpoint with %s", async kind => {
    await openPhysical();
    vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId: kind === "missing-point" ? null : physicalPoint, minValue: kind === "out-of-bounds" ? 40 : null });
    physicalClick("Send"); await screen.findByText(kind === "missing-point" ? /required qualified point identity/ : /outside the backend point limits/);
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
  });
  it("renders unknown blocking reasons as plain text and never confirms", async () => {
    await openPhysical();
    vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, eligible: false, blockingReasons: ["MAPPING_UNAVAILABLE", "<img src=x onerror=alert(1)>"] });
    physicalClick(); await screen.findByText("MAPPING_UNAVAILABLE");
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeVisible(); expect(screen.queryByRole("img")).toBeNull();
    expect(window.confirm).not.toHaveBeenCalled(); expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
  });
  it("discards cancelled decisions and creates a fresh key only per confirmed submission", async () => {
    await openPhysical(); vi.mocked(window.confirm).mockReturnValue(false); physicalClick();
    await waitFor(() => expect(window.confirm).toHaveBeenCalledTimes(1));
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValue(true); physicalClick(); await screen.findByText(/PENDING — awaiting separate approval/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Turn On" })).toBeEnabled());
    physicalClick(); await waitFor(() => expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledTimes(2));
    const calls = vi.mocked(BmsApi.createReadableHvacCommand).mock.calls;
    expect(calls[0][3].physicalIdempotencyKey).not.toBe(calls[1][3].physicalIdempotencyKey);
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledTimes(3);
  });
  it.each(["preflight", "submit"])("blocks duplicate actions during %s", async phase => {
    await openPhysical();
    if (phase === "preflight") vi.mocked(preflightPhysicalHvacCommand).mockReturnValue(new Promise(() => {}));
    else vi.mocked(BmsApi.createReadableHvacCommand).mockReturnValue(new Promise(() => {}));
    physicalClick(); physicalClick();
    await waitFor(() => expect(preflightPhysicalHvacCommand).toHaveBeenCalledTimes(1));
    expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledTimes(phase === "submit" ? 1 : 0);
  });
  it.each(["value", "tenant", "site", "hvac", "controller", "session", "unmount", "role"])("discards preflight after %s changes", async change => {
    const view = await openPhysical(); let resolve!: (value: typeof eligiblePhysical) => void;
    vi.mocked(preflightPhysicalHvacCommand).mockReturnValue(new Promise(done => { resolve = done; }));
    physicalClick("Send");
    if (change === "value") { const input = screen.getByRole("spinbutton", { name: "Command setpoint" }); fireEvent.change(input, { target: { value: "23" } }); fireEvent.change(input, { target: { value: "22" } }); }
    else if (change === "session") act(() => session.listeners.forEach(fn => fn()));
    else if (change === "unmount") view.unmount();
    else if (change === "role") session.physicalRole = "TECHNICIAN";
    else view.rerender(<Panel {...physicalProps} {...(change === "tenant" ? { tenantId: "other" } : change === "site" ? { siteId: "other" } : change === "controller" ? { edgeControllerId: activationId } : { selectedHvac: { ...physicalProps.selectedHvac, hvacId: activationId } })} />);
    await act(async () => resolve({ ...eligiblePhysical, physicalPointId: physicalPoint }));
    expect(window.confirm).not.toHaveBeenCalled(); expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
  });
  it.each([401, 403, 409, 500])("does not retry ambiguous HTTP %s submission failures", async status => {
    await openPhysical(); vi.mocked(BmsApi.createReadableHvacCommand).mockRejectedValue({ status, message: "private-error" });
    physicalClick(); await screen.findByText(/do not retry blindly/);
    expect(screen.queryByText(/private-error/)).toBeNull(); expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledTimes(1);
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledTimes(1);
  });
  it("does not submit after failed preflight", async () => {
    await openPhysical(); vi.mocked(preflightPhysicalHvacCommand).mockRejectedValue(new Error("private-error"));
    physicalClick(); await screen.findByText(/No command was submitted. Run a new preflight/);
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled(); expect(window.confirm).not.toHaveBeenCalled();
  });
  it.each(["navigation", "session", "unmount"])("ignores a late submission response after %s", async change => {
    const view = await openPhysical(); let resolve!: (value: any) => void;
    vi.mocked(BmsApi.createReadableHvacCommand).mockReturnValue(new Promise(done => { resolve = done; }));
    physicalClick(); await waitFor(() => expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledTimes(1));
    if (change === "session") act(() => session.listeners.forEach(fn => fn()));
    else if (change === "unmount") view.unmount();
    else view.rerender(<Panel {...physicalProps} siteId="other" />);
    await act(async () => resolve({ commandId: activationId, tenantId: "t", siteId: "s", hvacId: id, commandType: "SET_ON_OFF", status: "PENDING" }));
    expect(screen.queryByText(/PENDING — awaiting separate approval/)).toBeNull();
  });
});

const pendingApproval = { commandId: activationId, tenantId: "t", siteId: "s", hvacId: id, externalDeviceId: "device", protocol: "MODBUS_TCP", commandType: "SET_ON_OFF", payload: { value: true }, status: "PENDING", requestedByEmail: "operator@example.test", requestedByRole: "ADMIN" };
async function openApproval(patch = {}, role = "ADMIN") {
  vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([{ ...pendingApproval, ...patch }]);
  vi.mocked(BmsApi.approvePhysicalHvacCommand).mockReset().mockResolvedValue(pendingApproval);
  return openPhysical("MODBUS_TCP", role);
}
function approveClick() { fireEvent.click(screen.getByRole("button", { name: /^Approve physical command / })); }
describe("physical command history approval", () => {
  it.each(["ADMIN", "BMS_ADMIN"])("confirms and refreshes explicit approval for %s without claiming execution", async role => {
    await openApproval({}, role);
    expect(BmsApi.approvePhysicalHvacCommand).not.toHaveBeenCalled();
    const calls = vi.mocked(BmsApi.listHvacCommands).mock.calls.length;
    approveClick(); await screen.findByText(/Approval accepted as authorization only. Check refreshed history/);
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(`command ${activationId}: SET_ON_OFF`));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(`HVAC ${id}, site s, tenant t`));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("different authenticated subject"));
    expect(BmsApi.approvePhysicalHvacCommand).toHaveBeenCalledExactlyOnceWith({ tenantId: "t", siteId: "s", hvacId: id, commandId: activationId });
    expect(BmsApi.listHvacCommands).toHaveBeenCalledTimes(calls + 1);
    expect(preflightPhysicalHvacCommand).not.toHaveBeenCalled(); expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });
  it("cancels without approving", async () => {
    await openApproval(); vi.mocked(window.confirm).mockReturnValue(false); approveClick();
    expect(BmsApi.approvePhysicalHvacCommand).not.toHaveBeenCalled();
  });
  it.each([
    { protocol: "SIMULATOR" }, { protocol: "UNKNOWN" }, { status: "COMPLETED" },
    { status: "UNCERTAIN" }, { status: "UNKNOWN" }, { status: "FAILED" }, { status: "REJECTED" },
    { siteId: "other" }, { tenantId: "other" }, { hvacId: "other" },
  ])("does not offer approval for ineligible row %j", async patch => {
    await openApproval(patch); expect(screen.queryByRole("button", { name: /^Approve physical command / })).toBeNull();
    expect(BmsApi.approvePhysicalHvacCommand).not.toHaveBeenCalled();
  });
  it.each(["ROOT_ADMIN", "SITE_MANAGER", "TECHNICIAN"])("does not offer approval for %s", async role => {
    session.physicalRole = role;
    vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: [role] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
    vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([pendingApproval]);
    await act(async () => { render(<Panel {...physicalProps} />); });
    expect(screen.queryByRole("button", { name: /^Approve physical command / })).toBeNull();
  });
  it("blocks duplicate approval clicks while pending", async () => {
    await openApproval(); vi.mocked(BmsApi.approvePhysicalHvacCommand).mockReturnValue(new Promise(() => {}));
    approveClick(); approveClick();
    await waitFor(() => expect(BmsApi.approvePhysicalHvacCommand).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: /^Approve physical command / })).toBeDisabled();
  });
  it.each([401, 403, 409, 500])("handles HTTP %s safely; refreshes conflicts without retry", async status => {
    await openApproval(); vi.mocked(BmsApi.approvePhysicalHvacCommand).mockRejectedValue({ status, message: "private-error" });
    const calls = vi.mocked(BmsApi.listHvacCommands).mock.calls.length;
    approveClick(); await screen.findByRole("status");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Approve physical command / })).toBeEnabled());
    expect(BmsApi.approvePhysicalHvacCommand).toHaveBeenCalledTimes(1);
    expect(BmsApi.listHvacCommands).toHaveBeenCalledTimes(calls + (status === 409 ? 1 : 0));
    expect(screen.queryByText(/private-error/)).toBeNull();
  });
  it("does not guess submitting subject from requester email or role", async () => {
    await openApproval();
    expect(screen.getByText(/History does not provide a verified submitting subject/)).toBeVisible();
    vi.mocked(BmsApi.approvePhysicalHvacCommand).mockRejectedValue({ status: 403 });
    approveClick(); await screen.findByText(/Approval is not authorized. A different authenticated subject/);
    expect(BmsApi.approvePhysicalHvacCommand).toHaveBeenCalledTimes(1);
  });
  it("reports history refresh failure separately from accepted authorization", async () => {
    await openApproval(); vi.mocked(BmsApi.listHvacCommands).mockRejectedValue(new Error("offline"));
    approveClick(); await screen.findByText(/Approval accepted as authorization only. Check refreshed history/);
    expect(screen.getByRole("alert")).toHaveTextContent("Command history could not be loaded");
    expect(screen.queryByRole("button", { name: /^Approve physical command / })).toBeNull();
  });
  it.each(["tenant", "site", "hvac", "controller", "session", "role", "unmount"])("discards late approval after %s change", async change => {
    const view = await openApproval(); let resolve!: (row: typeof pendingApproval) => void;
    vi.mocked(BmsApi.approvePhysicalHvacCommand).mockReturnValue(new Promise(done => { resolve = done; }));
    approveClick(); const calls = vi.mocked(BmsApi.listHvacCommands).mock.calls.length;
    if (change === "session") act(() => session.listeners.forEach(fn => fn()));
    else if (change === "role") session.physicalRole = "TECHNICIAN";
    else if (change === "unmount") view.unmount();
    else view.rerender(<Panel {...physicalProps} {...(change === "tenant" ? { tenantId: "other" } : change === "site" ? { siteId: "other" } : change === "controller" ? { edgeControllerId: activationId } : { selectedHvac: { ...physicalProps.selectedHvac, hvacId: activationId } })} />);
    const beforeResolve = vi.mocked(BmsApi.listHvacCommands).mock.calls.length;
    await act(async () => resolve(pendingApproval));
    expect(screen.queryByText(/Approval accepted/)).toBeNull();
    expect(BmsApi.listHvacCommands).toHaveBeenCalledTimes(beforeResolve);
    expect(beforeResolve).toBeGreaterThanOrEqual(calls);
  });
});

describe("physical fan-speed controls", () => {
  it.each(["MODBUS_TCP", "MODBUS_RTU"])("keeps %s fan speed disabled until an explicit numeric value without assumed units or limits", async protocol => {
    await openPhysical(protocol);
    const button = screen.getByRole("button", { name: "Set fan speed" });
    expect(button).toBeDisabled();
    const input = screen.getByRole("spinbutton", { name: "Physical fan-speed value" });
    expect(input).toHaveValue(null); expect(input).not.toHaveAttribute("min"); expect(input).not.toHaveAttribute("max");
    fireEvent.click(button);
    expect(preflightPhysicalHvacCommand).not.toHaveBeenCalled();
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
    expect(BmsApi.approvePhysicalHvacCommand).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Turn On" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });
  it.each(["BACNET", "BACNET_IP"])("does not offer fan-speed control for %s", async protocol => {
    await openPhysical(protocol); expect(screen.queryByRole("button", { name: "Set fan speed" })).toBeNull();
  });
  it.each(["ROOT_ADMIN", "SITE_MANAGER", "TECHNICIAN"])("does not offer fan-speed actions for %s", async role => {
    session.root = false; session.physicalRole = role;
    vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: [role] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
    await act(async () => { render(<Panel {...physicalProps} />); });
    expect(screen.queryByRole("button", { name: "Set fan speed" })).toBeNull();
  });
  it("does not add fan-speed controls or alter Simulator submission", async () => {
    await open(); expect(screen.queryByRole("button", { name: "Set fan speed" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await waitFor(() => expect(createR1DemoCommand).toHaveBeenCalledTimes(1));
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
  });
  it("remains disabled across tenant/site/HVAC changes", async () => {
    const view = await openPhysical();
    await act(async () => { view.rerender(<Panel {...physicalProps} tenantId="other" siteId="other" selectedHvac={{ ...physicalProps.selectedHvac, hvacId: activationId }} />); });
    const button = screen.getByRole("button", { name: "Set fan speed" });
    expect(button).toBeDisabled(); fireEvent.click(button);
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled(); expect(preflightPhysicalHvacCommand).not.toHaveBeenCalled();
  });
});

const mappedVendorPoint = { id: physicalPoint, pointKey: "vendor.output", displayName: "Vendor output", manufacturerRef: null, manufacturerMetadata: null, description: null, protocolRef: "holdingRegister:25", dataType: "float32", scaleFactor: 1, valueOffset: 0, byteOrder: null, wordOrder: null, readable: true, writable: true, minValue: null, maxValue: null, enabled: true };
const secondVendorPoint = "55555555-5555-4555-8555-555555555555";
async function openExtended() {
  vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ tenantId: "t", siteId: "s", hvacId: id, protocol: "MODBUS_TCP", enabled: true } as Awaited<ReturnType<typeof BmsApi.getHvacPointMapping>>);
  vi.mocked(HvacManufacturerPointsApi.list).mockResolvedValue([mappedVendorPoint, { ...mappedVendorPoint, id: secondVendorPoint, displayName: "Second output" }]);
  return openPhysical();
}
function fillExtended(label: string, value: string) { fireEvent.change(screen.getByRole("spinbutton", { name: label }), { target: { value } }); }
async function selectVendor() {
  physicalClick("Load writable points"); await screen.findByRole("option", { name: /^Vendor output/ });
  fireEvent.change(screen.getByRole("combobox", { name: "Vendor point" }), { target: { value: physicalPoint } });
  fillExtended("Vendor-point value", "45");
}
describe("physical extended numeric controls", () => {
  it("preflights fan speed explicitly and confirms returned point, units and limits", async () => {
    await openExtended(); fillExtended("Physical fan-speed value", "123.5");
    vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId: physicalPoint, minValue: 100, maxValue: 200, engineeringUnit: "rpm" });
    physicalClick("Set fan speed"); await screen.findByText(/PENDING — awaiting separate approval/);
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledExactlyOnceWith({ tenantId: "t", siteId: "s", hvacId: id }, { commandType: "SET_FAN_SPEED", value: 123.5 });
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("123.5 rpm"));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("100 to 200"));
    expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledWith("t", "s", id, { commandType: "SET_FAN_SPEED", payload: { value: 123.5 }, physicalPointId: physicalPoint, physicalIdempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });
  it("requires explicit vendor candidate selection and exact qualified point match", async () => {
    await openExtended(); expect(BmsApi.getHvacPointMapping).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Set vendor point" })).toBeDisabled();
    await selectVendor();
    expect(HvacManufacturerPointsApi.list).toHaveBeenCalledWith({ tenantId: "t", siteId: "s", hvacId: id });
    vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId: physicalPoint, engineeringUnit: "custom-unit", minValue: 40, maxValue: 50 });
    physicalClick("Set vendor point"); await screen.findByText(/PENDING — awaiting separate approval/);
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledWith({ tenantId: "t", siteId: "s", hvacId: id }, { commandType: "SET_VENDOR_POINT", value: 45, physicalPointId: physicalPoint });
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(`point ${physicalPoint} value 45 custom-unit`));
    expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledWith("t", "s", id, expect.objectContaining({ commandType: "SET_VENDOR_POINT", physicalPointId: physicalPoint, payload: { value: 45 } }));
  });
  it.each([null, secondVendorPoint])("rejects missing or substituted vendor point %s", async physicalPointId => {
    await openExtended(); await selectVendor(); vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId });
    physicalClick("Set vendor point"); await screen.findByText(physicalPointId ? /does not match the selected point/ : /required qualified point identity/);
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled(); expect(window.confirm).not.toHaveBeenCalled();
  });
  it("does not infer eligibility from writable mapping candidates", async () => {
    await openExtended(); await selectVendor();
    vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, eligible: false, blockingReasons: ["POINT_NOT_QUALIFIED"] });
    physicalClick("Set vendor point"); await screen.findByText("POINT_NOT_QUALIFIED"); expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
  });
  it.each(["scope", "disabled", "protocol"])("blocks candidates when parent mapping has %s issue", async issue => {
    await openExtended();
    vi.mocked(BmsApi.getHvacPointMapping).mockResolvedValue({ tenantId: "t", siteId: issue === "scope" ? "other" : "s", hvacId: id, enabled: issue !== "disabled", protocol: issue === "protocol" ? "BACNET" : "MODBUS_TCP" } as Awaited<ReturnType<typeof BmsApi.getHvacPointMapping>>);
    physicalClick("Load writable points"); await screen.findByText(/Mapped points could not be verified/);
    expect(screen.getByRole("button", { name: "Set vendor point" })).toBeDisabled(); expect(HvacManufacturerPointsApi.list).not.toHaveBeenCalled();
  });
  it.each(["id", "writable", "enabled", "datatype"])("excludes invalid candidate %s", async issue => {
    await openExtended(); vi.mocked(HvacManufacturerPointsApi.list).mockResolvedValue([{ ...mappedVendorPoint, ...(issue === "id" ? { id: "bad" } : issue === "writable" ? { writable: false } : issue === "enabled" ? { enabled: false } : { dataType: "bool" }) }]);
    physicalClick("Load writable points"); await waitFor(() => expect(screen.getByRole("button", { name: "Load writable points" })).toBeEnabled());
    expect(screen.queryByRole("option", { name: /^Vendor output/ })).toBeNull(); expect(screen.getByRole("button", { name: "Set vendor point" })).toBeDisabled();
  });
  it.each(["fan-value", "vendor-value", "vendor-point", "tenant", "site", "hvac", "session", "unmount"])("discards preflight after %s change", async change => {
    const view = await openExtended(); await selectVendor(); let resolve!: (row: PhysicalPreflightResponse) => void;
    vi.mocked(preflightPhysicalHvacCommand).mockReturnValue(new Promise(done => { resolve = done; }));
    if (change === "fan-value") { fillExtended("Physical fan-speed value", "45"); physicalClick("Set fan speed"); fillExtended("Physical fan-speed value", "46"); }
    else {
      physicalClick("Set vendor point");
      if (change === "vendor-value") fillExtended("Vendor-point value", "46");
      else if (change === "vendor-point") fireEvent.change(screen.getByRole("combobox", { name: "Vendor point" }), { target: { value: secondVendorPoint } });
      else if (change === "session") act(() => session.listeners.forEach(fn => fn()));
      else if (change === "unmount") view.unmount();
      else view.rerender(<Panel {...physicalProps} {...(change === "tenant" ? { tenantId: "other" } : change === "site" ? { siteId: "other" } : { selectedHvac: { ...physicalProps.selectedHvac, hvacId: activationId } })} />);
    }
    await act(async () => resolve({ ...eligiblePhysical, physicalPointId: physicalPoint }));
    expect(window.confirm).not.toHaveBeenCalled(); expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
  });
  it("ignores manufacturer-point results after navigation", async () => {
    const view = await openExtended(); let resolve!: (rows: typeof mappedVendorPoint[]) => void;
    vi.mocked(HvacManufacturerPointsApi.list).mockReturnValue(new Promise(done => { resolve = done; }));
    physicalClick("Load writable points"); await waitFor(() => expect(HvacManufacturerPointsApi.list).toHaveBeenCalledTimes(1));
    view.rerender(<Panel {...physicalProps} siteId="other" />);
    await act(async () => resolve([mappedVendorPoint])); expect(screen.queryByRole("option", { name: /^Vendor output/ })).toBeNull();
  });
  it("requires a new preflight and fresh key after cancellation or a deliberate new vendor submission", async () => {
    await openExtended(); await selectVendor(); vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId: physicalPoint });
    vi.mocked(window.confirm).mockReturnValue(false); physicalClick("Set vendor point"); await waitFor(() => expect(window.confirm).toHaveBeenCalledTimes(1));
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValue(true); physicalClick("Set vendor point"); await screen.findByText(/PENDING — awaiting separate approval/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Set vendor point" })).toBeEnabled());
    physicalClick("Set vendor point"); await waitFor(() => expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledTimes(2));
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledTimes(3);
    const calls = vi.mocked(BmsApi.createReadableHvacCommand).mock.calls; expect(calls[0][3].physicalIdempotencyKey).not.toBe(calls[1][3].physicalIdempotencyKey);
  });
  it("prevents duplicate vendor submissions and never retries ambiguous failures", async () => {
    await openExtended(); await selectVendor(); vi.mocked(preflightPhysicalHvacCommand).mockResolvedValue({ ...eligiblePhysical, physicalPointId: physicalPoint });
    vi.mocked(BmsApi.createReadableHvacCommand).mockRejectedValue({ status: 500, message: "private-error" });
    physicalClick("Set vendor point"); physicalClick("Set vendor point"); await screen.findByText(/do not retry blindly/);
    expect(BmsApi.createReadableHvacCommand).toHaveBeenCalledTimes(1); expect(preflightPhysicalHvacCommand).toHaveBeenCalledTimes(1); expect(screen.queryByText(/private-error/)).toBeNull();
  });
  it.each(["BACNET", "BACNET_IP"])("offers neither extended numeric command for %s", async protocol => {
    await openPhysical(protocol); expect(screen.queryByRole("button", { name: "Set fan speed" })).toBeNull(); expect(screen.queryByRole("button", { name: "Set vendor point" })).toBeNull();
  });
});

describe("asset lifecycle command guard", () => {
  it.each(["INACTIVE", "DECOMMISSIONED"] as const)("blocks simulator commands for %s equipment", async lifecycleStatus => {
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ hvacId: id, tenantId: "t", siteId: "s", lifecycleStatus });
    render(<Panel {...props} />);
    await screen.findByText(new RegExp(`HVAC lifecycle is ${lifecycleStatus}`));
    for (const name of ["Turn On", "Turn Off", "Send", "Restart HVAC", "Clear Fault"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(createR1DemoCommand).not.toHaveBeenCalled();
    expect(BmsApi.createHvacCommand).not.toHaveBeenCalled();
  });

  it("blocks Simulator submission when a fresh lifecycle check detects deactivation", async () => {
    await open();
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ hvacId: id, tenantId: "t", siteId: "s", lifecycleStatus: "INACTIVE" });
    fireEvent.click(screen.getByRole("button", { name: "Turn On" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Turn On" })).toBeDisabled());
    await waitFor(() => expect(screen.getAllByText(/HVAC lifecycle is INACTIVE/).length).toBeGreaterThan(0));
    expect(createR1DemoCommand).not.toHaveBeenCalled();
  });

  it("blocks physical submission when lifecycle changes after preflight", async () => {
    await openPhysical("MODBUS_RTU", "BMS_ADMIN");
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ hvacId: id, tenantId: "t", siteId: "s", lifecycleStatus: "INACTIVE" });
    physicalClick();
    await waitFor(() => expect(screen.getAllByText(/HVAC lifecycle is INACTIVE/).length).toBeGreaterThan(0));
    expect(preflightPhysicalHvacCommand).toHaveBeenCalledTimes(1);
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
  });

  it("blocks approval when lifecycle changes before the approval call", async () => {
    await openApproval({}, "BMS_ADMIN");
    vi.mocked(BmsApi.getHvacLifecycle).mockResolvedValue({ hvacId: id, tenantId: "t", siteId: "s", lifecycleStatus: "DECOMMISSIONED" });
    approveClick();
    await waitFor(() => expect(screen.getAllByText(/HVAC lifecycle is DECOMMISSIONED/).length).toBeGreaterThan(0));
    expect(BmsApi.approvePhysicalHvacCommand).not.toHaveBeenCalled();
  });

  it("shows history without controls for a decommissioned HVAC", async () => {
    const command = { commandId: id, status: "COMPLETED", tenantId: "t", siteId: "s", hvacId: id,
      externalDeviceId: "device", protocol: "SIMULATOR", commandType: "SET_ON_OFF" } as const;
    vi.mocked(BmsApi.listHvacCommands).mockResolvedValue([command, { ...command, hvacId: "another", commandType: "RESTART_HVAC" }]);
    render(<Panel {...props} historyOnly />);
    expect(await screen.findByRole("heading", { name: "HVAC Command History" })).toBeVisible();
    expect(await screen.findByText("SET_ON_OFF")).toBeVisible();
    expect(screen.queryByText("RESTART_HVAC")).toBeNull();
    expect(screen.queryByRole("button", { name: "Turn On" })).toBeNull();
    expect(BmsApi.getHvacLifecycle).not.toHaveBeenCalled();
  });
});
