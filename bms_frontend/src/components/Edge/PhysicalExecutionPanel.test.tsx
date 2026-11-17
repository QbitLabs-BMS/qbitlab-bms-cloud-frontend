import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/api/physicalExecution";
import Panel from "./PhysicalExecutionPanel";
const auth = vi.hoisted(() => ({ role: "ROOT_ADMIN", authenticated: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({ keycloak: { get authenticated() { return auth.authenticated; }, hasRealmRole: (role: string) => auth.role === role }, onSessionLoss: (fn: () => void) => { auth.listeners.add(fn); return () => { auth.listeners.delete(fn); }; } }));
vi.mock("@/api/physicalExecution", async original => ({ ...await original<typeof api>(), getPhysicalExecutionStatus: vi.fn(), setPhysicalExecution: vi.fn(), createPhysicalExecutionSession: vi.fn() }));
const scope = { tenantId: "t", siteId: "s", edgeControllerId: "e" };
const status: api.PhysicalExecutionStatus = { ...scope, requestedEnabled: true, backendEligible: false, eligibilityScope: "BACKEND_PREFLIGHT_ONLY", blockingGates: ["NOT_QUALIFIED"] };
beforeEach(() => { vi.resetAllMocks(); auth.role = "ROOT_ADMIN"; auth.authenticated = true; vi.mocked(api.getPhysicalExecutionStatus).mockResolvedValue(status); vi.mocked(api.setPhysicalExecution).mockResolvedValue(status); vi.spyOn(window, "confirm").mockReturnValue(true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
async function open() { const view = render(<Panel {...scope} />); await screen.findByText("Requested physical execution: ON"); return view; }
function click(name: string) { fireEvent.click(screen.getByRole("button", { name })); }
describe("physical execution panel", () => {
  it("separates requested state, eligibility and equipment readiness without creating sessions", async () => {
    await open(); expect(screen.getByText("Backend eligibility: Blocked")).toBeVisible();
    expect(screen.getByText("NOT_QUALIFIED")).toBeVisible();
    expect(screen.getByText("BACKEND PREFLIGHT ONLY — not operational equipment readiness")).toBeVisible();
    expect(api.createPhysicalExecutionSession).not.toHaveBeenCalled();
  });
  it.each(["ADMIN", "BMS_ADMIN"])("permits %s readback without mutations", async role => {
    auth.role = role; await open(); expect(screen.queryByRole("button", { name: "Enable physical execution" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create/replace execution session" })).toBeNull();
  });
  it("makes no GET when unauthenticated", () => { auth.authenticated = false; render(<Panel {...scope} />); expect(api.getPhysicalExecutionStatus).not.toHaveBeenCalled(); });
  it.each(["Enable", "Disable"])("refreshes authoritative status after %s and never creates sessions", async action => {
    await open(); vi.mocked(api.getPhysicalExecutionStatus).mockResolvedValue({ ...status, requestedEnabled: false, backendEligible: true });
    click(`${action} physical execution`);
    await screen.findByText("Requested physical execution: OFF");
    expect(screen.getByText("Backend eligibility: Eligible")).toBeVisible();
    expect(api.setPhysicalExecution).toHaveBeenCalledExactlyOnceWith(scope, action === "Enable");
    expect(api.createPhysicalExecutionSession).not.toHaveBeenCalled();
  });
  it("requires separate session confirmation, warns about in-flight work and refreshes", async () => {
    await open(); vi.mocked(window.confirm).mockReturnValue(false); click("Create/replace execution session");
    expect(api.createPhysicalExecutionSession).not.toHaveBeenCalled();
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("does not guarantee cancellation of already executing physical work"));
    vi.mocked(window.confirm).mockReturnValue(true); click("Create/replace execution session");
    await waitFor(() => expect(api.getPhysicalExecutionStatus).toHaveBeenCalledTimes(2));
    expect(api.createPhysicalExecutionSession).toHaveBeenCalledExactlyOnceWith(scope);
  });
  it("invalidates current status if the post-mutation GET fails", async () => {
    await open(); vi.mocked(api.getPhysicalExecutionStatus).mockRejectedValue(new Error("private-server-error"));
    click("Disable physical execution"); await screen.findByText(/Status refresh failed/);
    expect(screen.queryByText("Requested physical execution: ON")).toBeNull();
    expect(screen.queryByText(/private-server-error/)).toBeNull();
  });
  it.each([401, 403, 409, 500])("handles HTTP %s safely without mutation retry", async statusCode => {
    await open(); vi.mocked(api.setPhysicalExecution).mockRejectedValue({ status: statusCode, body: "secret-error" });
    click("Enable physical execution"); await screen.findByRole("status");
    await waitFor(() => expect(screen.getByRole("button", { name: "Enable physical execution" })).toBeEnabled());
    expect(api.setPhysicalExecution).toHaveBeenCalledTimes(1);
    expect(api.getPhysicalExecutionStatus).toHaveBeenCalledTimes(statusCode === 409 ? 2 : 1);
    expect(screen.queryByText(/secret-error/)).toBeNull();
    expect(api.createPhysicalExecutionSession).not.toHaveBeenCalled();
  });
  it.each(["tenant", "site", "edge", "unmount", "session", "role"])("blocks duplicates and late mutation results after %s changes", async change => {
    let resolve!: (value: api.PhysicalExecutionStatus) => void;
    vi.mocked(api.setPhysicalExecution).mockReturnValue(new Promise(done => { resolve = done; }));
    const view = await open(); click("Enable physical execution"); click("Enable physical execution");
    expect(api.setPhysicalExecution).toHaveBeenCalledTimes(1);
    if (change === "unmount") view.unmount();
    else if (change === "session") act(() => auth.listeners.forEach(fn => fn()));
    else if (change === "role") auth.role = "ADMIN";
    else { vi.mocked(api.getPhysicalExecutionStatus).mockReturnValue(new Promise(() => {})); view.rerender(<Panel {...scope} {...(change === "tenant" ? { tenantId: "other" } : change === "site" ? { siteId: "other" } : { edgeControllerId: "other" })} />); }
    await act(async () => resolve(status));
    expect(screen.queryByText(/Enable accepted/)).toBeNull();
    expect(screen.queryByText("Requested physical execution: ON")).toBeNull();
  });
  it("discards an initial GET after scope changes", async () => {
    let resolve!: (value: api.PhysicalExecutionStatus) => void;
    vi.mocked(api.getPhysicalExecutionStatus).mockReturnValueOnce(new Promise(done => { resolve = done; })).mockReturnValue(new Promise(() => {}));
    const view = render(<Panel {...scope} />); view.rerender(<Panel {...scope} siteId="other" />);
    await act(async () => resolve(status)); expect(screen.queryByText("Requested physical execution: ON")).toBeNull();
  });
});
