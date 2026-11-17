import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BmsApi } from "@/api/bms";
import { createR1DemoCommand, requestR1State } from "@/api/r1Demo";
import Panel from "./HvacCommandPanel";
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
const session = vi.hoisted(() => ({ root: true, authenticated: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({ keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: () => session.root }, onSessionLoss: (listener: () => void) => { session.listeners.add(listener); return () => session.listeners.delete(listener); } }));
vi.mock("@/api/r1Demo", async (original) => ({ ...await original<typeof import("@/api/r1Demo")>(), requestR1State: vi.fn(), createR1DemoCommand: vi.fn() }));
vi.mock("@/api/bms", () => ({ BmsApi: { getCurrentUser: vi.fn(), listHvacCommands: vi.fn(), createHvacCommand: vi.fn(), createReadableHvacCommand: vi.fn() } }));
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
  it.each(["BACNET", "MODBUS_TCP", "MODBUS_RTU", "UNKNOWN"])("keeps %s physical submission unavailable even for admins", async (protocol) => {
    session.root = false;
    vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ roles: ["ADMIN"] } as Awaited<ReturnType<typeof BmsApi.getCurrentUser>>);
    await act(async () => { render(<Panel {...props} selectedHvac={{ ...props.selectedHvac, protocol }} />); });
    for (const name of ["Turn On", "Turn Off", "Send", "Restart HVAC", "Clear Fault"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name }));
    }
    expect(screen.getByText(/Physical commands are unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/qualified command capabilities and point identities/)).toBeVisible();
    expect(screen.getByRole("spinbutton", { name: "Command setpoint" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "Command setpoint" })).not.toHaveAttribute("min");
    expect(screen.getByRole("spinbutton", { name: "Command setpoint" })).not.toHaveAttribute("max");
    expect(BmsApi.createReadableHvacCommand).not.toHaveBeenCalled();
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
  expect(requestR1State).toHaveBeenCalledTimes(2);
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
  await waitFor(() => expect(requestR1State).toHaveBeenCalledTimes(3));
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
