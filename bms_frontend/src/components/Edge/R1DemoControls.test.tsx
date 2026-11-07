import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestR1State } from "@/api/r1Demo";
import Controls from "./R1DemoControls";
const session = vi.hoisted(() => ({ root: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: () => session.root }, onSessionLoss: (listener: () => void) => { session.listeners.add(listener); return () => session.listeners.delete(listener); } }));
vi.mock("@/api/r1Demo", () => ({ requestR1State: vi.fn() }));
const id = "5172fff5-4857-11f1-98be-9ae775ca2678";
const state = { edgeControllerId: id, edgeKey: "key", epoch: 2, mode: "DEMO", gateState: "CLOSED", activationId: null };
beforeEach(() => { vi.clearAllMocks(); session.root = true; vi.mocked(requestR1State).mockResolvedValue(state); vi.spyOn(window, "confirm").mockReturnValue(true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
describe("explicit DEMO administration", () => {
  it("reads state without activating automatically", async () => {
    render(<Controls tenantId="t" siteId="s" controllerId={id} />);
    await screen.findByText(/Gate: CLOSED/);
    expect(requestR1State).toHaveBeenCalledExactlyOnceWith("t", "s", "state");
  });
  it.each(["Activate R1 DEMO", "Close R1 DEMO"])("requires confirmation for %s", async (button) => {
    vi.mocked(window.confirm).mockReturnValue(false);
    render(<Controls tenantId="t" siteId="s" controllerId={id} />);
    await screen.findByText(/Gate: CLOSED/);
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(id));
    expect(requestR1State).toHaveBeenCalledTimes(1);
  });
  it.each([["Activate R1 DEMO", "demo/activate"], ["Close R1 DEMO", "demo/close"]])("submits %s once, without duplicate mutations", async (button, action) => {
    render(<Controls tenantId="t" siteId="s" controllerId={id} />);
    await screen.findByText(/Gate: CLOSED/);
    let resolve!: (value: typeof state) => void;
    vi.mocked(requestR1State).mockReturnValue(new Promise(done => { resolve = done; }));
    fireEvent.click(screen.getByRole("button", { name: button }));
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(requestR1State).toHaveBeenLastCalledWith("t", "s", action);
    expect(requestR1State).toHaveBeenCalledTimes(2);
    await act(async () => resolve(state));
  });
  it("hides all controls for non-root and on session loss", async () => {
    session.root = false;
    const view = render(<Controls tenantId="t" siteId="s" controllerId={id} />);
    expect(screen.queryByRole("button", { name: "Activate R1 DEMO" })).toBeNull();
    expect(requestR1State).not.toHaveBeenCalled();
    session.root = true; view.rerender(<Controls tenantId="t" siteId="s" controllerId={id} />);
    await screen.findByText(/Gate: CLOSED/);
    act(() => session.listeners.forEach(listener => listener()));
    expect(screen.queryByRole("button", { name: "Activate R1 DEMO" })).toBeNull();
  });
  it("fails closed and sanitizes an administrative failure", async () => {
    render(<Controls tenantId="t" siteId="s" controllerId={id} />);
    await screen.findByText(/Gate: CLOSED/);
    vi.mocked(requestR1State).mockRejectedValue(new Error("sensitive-test"));
    fireEvent.click(screen.getByRole("button", { name: "Activate R1 DEMO" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("state is unknown"));
    expect(screen.queryByText("sensitive-test")).toBeNull();
    expect(requestR1State).toHaveBeenCalledTimes(2);
  });
});
