import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { BmsApi } from "@/api/bms";
import { issueEdgeR1Credential, rotateEdgeR1Credential } from "@/api/edgeCredentials";
import { setProductionSite } from "@/api/productionSite";
import Page from "./EdgeControllerSetupPage";

vi.mock("@/api/productionSite", async importOriginal => ({ ...await importOriginal<typeof import("@/api/productionSite")>(), setProductionSite: vi.fn() }));
vi.mock("./PhysicalExecutionPanel", () => ({ default: (props: { tenantId: string; siteId: string; edgeControllerId: string }) => <div data-testid="physical-scope">{props.tenantId}/{props.siteId}/{props.edgeControllerId}</div> }));
vi.mock("./R1DemoControls", () => ({ default: () => null }));

const session = vi.hoisted(() => ({ root: true, authenticated: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({
  keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: (role: string) => session.root && role === "ROOT_ADMIN" },
  onSessionLoss: (listener: () => void) => { session.listeners.add(listener); return () => { session.listeners.delete(listener); }; },
}));
vi.mock("@/api/edgeCredentials", () => ({ issueEdgeR1Credential: vi.fn(), rotateEdgeR1Credential: vi.fn() }));
vi.mock("@/api/bms", () => ({ BmsApi: {
  getSiteEdgeController: vi.fn(), registerSiteEdgeController: vi.fn(),
  rotateSiteEdgeSecret: vi.fn(), revokeSiteEdgeController: vi.fn(),
} }));
const credential = { edgeControllerId: "edge", edgeKey: "key", r1Secret: "one-time-r1-test-secret", epoch: 1, mode: "DEMO", gateState: "OFF", activationId: null };
const copy = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  session.root = true;
  session.authenticated = true;
  vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValue({ edgeControllerId: "edge", edgeKey: "key", name: "Existing edge", status: "OFFLINE", tenantId: "t", siteId: "s", active: true } as Awaited<ReturnType<typeof BmsApi.getSiteEdgeController>>);
  vi.mocked(issueEdgeR1Credential).mockResolvedValue(credential);
  vi.mocked(rotateEdgeR1Credential).mockResolvedValue({ ...credential, epoch: 2 });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  copy.mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function ScopeSwitch() {
  const navigate = useNavigate();
  return <button onClick={() => navigate("/tenants/t/sites/other")}>Change site</button>;
}

async function openPage() {
  const view = render(<MemoryRouter initialEntries={["/tenants/t/sites/s"]}><Routes>
    <Route path="/tenants/:tenantId/sites/:siteId" element={<><ScopeSwitch /><Page /></>} />
  </Routes></MemoryRouter>);
  await screen.findByText("Existing edge");
  return view;
}

describe("ROOT_ADMIN R1 provisioning", () => {
  it("hides issuance for non-root users while preserving existing edge actions", async () => {
    session.root = false;
    await openPage();
    expect(screen.queryByRole("button", { name: "Issue R1 credential" })).toBeNull();
    expect(screen.getByRole("button", { name: "Rotate Edge Secret" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Revoke" })).toBeVisible();
    expect(issueEdgeR1Credential).not.toHaveBeenCalled();
  });

  it("shows and copies a secret only after success, without logging or browser storage", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const storage = vi.spyOn(Storage.prototype, "setItem");
    await openPage();
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Issue R1 credential" }));
    await screen.findByText(credential.r1Secret);
    expect(screen.getByText(/Store it securely in your approved secret store/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(credential.r1Secret));
    expect(issueEdgeR1Credential).toHaveBeenCalledExactlyOnceWith("t", "s");
    expect(BmsApi.rotateSiteEdgeSecret).not.toHaveBeenCalled();
    expect(BmsApi.revokeSiteEdgeController).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss R1 credential" }));
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
  });

  it("blocks duplicate requests and ignores completion after session loss", async () => {
    let resolve!: (value: typeof credential) => void;
    vi.mocked(issueEdgeR1Credential).mockReturnValue(new Promise((done) => { resolve = done; }));
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Issue R1 credential" }));
    fireEvent.click(screen.getByRole("button", { name: "Issuing R1 credential…" }));
    expect(issueEdgeR1Credential).toHaveBeenCalledTimes(1);
    await act(async () => { session.listeners.forEach((listener) => listener()); resolve(credential); });
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
    expect(screen.queryByRole("region", { name: "R1 credential provisioning" })).toBeNull();
  });

  it("clears the secret on session loss and on leaving the page", async () => {
    const view = await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Issue R1 credential" }));
    await screen.findByText(credential.r1Secret);
    act(() => session.listeners.forEach((listener) => listener()));
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
    view.unmount();
    await openPage();
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
  });

  it("sanitizes errors and displays no secret on failure", async () => {
    vi.mocked(issueEdgeR1Credential).mockRejectedValue(new Error(credential.r1Secret));
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Issue R1 credential" }));
    expect(await screen.findByRole("status")).toHaveTextContent("issuance failed");
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
  });

  it("does not reveal a pending result after the ROOT_ADMIN role is lost", async () => {
    let resolve!: (value: typeof credential) => void;
    vi.mocked(issueEdgeR1Credential).mockReturnValue(new Promise((done) => { resolve = done; }));
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Issue R1 credential" }));
    session.root = false;
    await act(async () => { resolve(credential); });
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
  });

  it("does not carry an unmounted page's pending secret into a new page", async () => {
    let resolve!: (value: typeof credential) => void;
    vi.mocked(issueEdgeR1Credential).mockReturnValue(new Promise((done) => { resolve = done; }));
    const view = await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Issue R1 credential" }));
    view.unmount();
    await openPage();
    await act(async () => { resolve(credential); });
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
    expect(screen.getByRole("button", { name: "Issue R1 credential" })).toBeEnabled();
  });

  it("handles a successful response without a plaintext secret", async () => {
    vi.mocked(issueEdgeR1Credential).mockResolvedValue({ ...credential, r1Secret: null });
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Issue R1 credential" }));
    await screen.findByText(/No one-time R1 secret was returned/);
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });
});


describe("R1 rotation management", () => {
  it("requires confirmation identifying the assigned shared controller", async () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Rotate R1 Credential" }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Existing edge (edge)"));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("all sites sharing this controller"));
    expect(rotateEdgeR1Credential).not.toHaveBeenCalled();
    expect(BmsApi.rotateSiteEdgeSecret).not.toHaveBeenCalled();
  });
  it("shows, copies and dismisses a confirmed replacement without storage or legacy rotation", async () => {
    const storage = vi.spyOn(Storage.prototype, "setItem");
    await openPage();
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
    expect(screen.getByText(/backend validates credential lifecycle eligibility/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Rotate R1 Credential" }));
    await screen.findByText(credential.r1Secret);
    expect(rotateEdgeR1Credential).toHaveBeenCalledExactlyOnceWith("t", "s");
    expect(issueEdgeR1Credential).not.toHaveBeenCalled();
    expect(BmsApi.rotateSiteEdgeSecret).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(credential.r1Secret));
    expect(storage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss R1 credential" }));
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
  });
  it.each(["non-root", "unauthenticated"])("hides both R1 actions for %s", async (state) => {
    session.root = state !== "non-root";
    session.authenticated = state !== "unauthenticated";
    await openPage();
    expect(screen.queryByRole("button", { name: "Rotate R1 Credential" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Issue R1 credential" })).toBeNull();
    expect(rotateEdgeR1Credential).not.toHaveBeenCalled();
  });
  it("sanitizes ambiguous failures without retry or fallback", async () => {
    vi.mocked(rotateEdgeR1Credential).mockRejectedValue(new Error(credential.r1Secret));
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Rotate R1 Credential" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Credential state may have changed");
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
    expect(rotateEdgeR1Credential).toHaveBeenCalledTimes(1);
    expect(issueEdgeR1Credential).not.toHaveBeenCalled();
  });
  it.each(["scope", "session", "unmount", "role"])("blocks duplicates and stale rotation completion after %s change", async (change) => {
    let resolve!: (value: typeof credential) => void;
    vi.mocked(rotateEdgeR1Credential).mockReturnValue(new Promise((done) => { resolve = done; }));
    const view = await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Rotate R1 Credential" }));
    fireEvent.click(screen.getByRole("button", { name: "Rotating R1 credential…" }));
    expect(rotateEdgeR1Credential).toHaveBeenCalledTimes(1);
    if (change === "scope") fireEvent.click(screen.getByRole("button", { name: "Change site" }));
    if (change === "session") act(() => session.listeners.forEach((listener) => listener()));
    if (change === "unmount") view.unmount();
    if (change === "role") session.root = false;
    await act(async () => resolve(credential));
    expect(screen.queryByText(credential.r1Secret)).toBeNull();
  });
  it.each(["scope", "session"])("clears a displayed replacement on %s change", async (change) => {
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Rotate R1 Credential" }));
    await screen.findByText(credential.r1Secret);
    if (change === "scope") fireEvent.click(screen.getByRole("button", { name: "Change site" }));
    else act(() => session.listeners.forEach((listener) => listener()));
    await waitFor(() => expect(screen.queryByText(credential.r1Secret)).toBeNull());
  });
  it("keeps legacy rotation on its existing API and response flow", async () => {
    vi.mocked(BmsApi.rotateSiteEdgeSecret).mockResolvedValue({ edgeControllerId: "edge", edgeKey: "key", edgeSecret: "legacy-test-secret", configYaml: "test-config" });
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Rotate Edge Secret" }));
    await screen.findByText("legacy-test-secret");
    expect(BmsApi.rotateSiteEdgeSecret).toHaveBeenCalledExactlyOnceWith("t", "s");
    expect(rotateEdgeR1Credential).not.toHaveBeenCalled();
    expect(issueEdgeR1Credential).not.toHaveBeenCalled();
  });
});


describe("PRODUCTION site selection", () => {
  it.each([
    [true, "t", "s", "Current PRODUCTION Site"],
    [false, null, null, "No PRODUCTION Site Selected"],
    [undefined, null, null, "Selection status unavailable"],
    [true, "private-tenant", "private-site", "Selection status unavailable"],
  ])("renders selection %s without disclosing other identities", async (selected, selectedTenant, selectedSite, label) => {
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockClear().mockResolvedValue({ ...edge,
      productionTenantId: selectedTenant, productionSiteId: selectedSite,
      productionSiteSelected: selected, productionSiteSelectionState: selected === true ? "SELECTED_HERE" : selected === false ? "UNASSIGNED" : undefined,
    });
    await openPage();
    expect(screen.getByText(new RegExp(label))).toBeVisible();
    expect(screen.queryByText(/private-tenant|private-site/)).toBeNull();
  });

  it.each([
    ["SELECTED_OTHER_SITE", "Another PRODUCTION Site Selected", true],
    ["REDACTED", "PRODUCTION Site Selected — Details Restricted", false],
    ["INVALID", "PRODUCTION Site Configuration Invalid", false],
    ["UNKNOWN_FUTURE_STATE", "Selection status unavailable", false],
  ])("renders %s with authorized identity handling", async (state, label, reveal) => {
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValue({ ...edge,
      productionSiteSelectionState: state, productionSiteSelected: false,
      productionTenantId: "returned-tenant", productionSiteId: "returned-site",
    });
    await openPage();
    expect(screen.getByText(new RegExp(label))).toBeVisible();
    expect(Boolean(screen.queryByText(/returned-tenant/))).toBe(reveal);
    expect(Boolean(screen.queryByText(/returned-site/))).toBe(reveal);
  });

  it("does not infer another site's identity when absent", async () => {
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValue({ ...edge,
      productionSiteSelectionState: "SELECTED_OTHER_SITE", productionSiteSelected: false,
      productionTenantId: null, productionSiteId: null,
    });
    await openPage();
    expect(screen.getByText("Another PRODUCTION Site Selected")).toBeVisible();
  });

  it("uses the authoritative refreshed GET after PUT", async () => {
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockClear()
      .mockResolvedValueOnce({ ...edge, productionSiteSelected: false, productionSiteSelectionState: "UNASSIGNED" })
      .mockResolvedValue({ ...edge, productionSiteSelected: true, productionSiteSelectionState: "SELECTED_HERE", productionTenantId: "t", productionSiteId: "s" });
    vi.mocked(setProductionSite).mockResolvedValue(undefined);
    await openPage();
    expect(screen.getByText(/No PRODUCTION Site Selected/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Set as PRODUCTION Site" }));
    expect(await screen.findByText(/Current PRODUCTION Site/)).toBeVisible();
    expect(BmsApi.getSiteEdgeController).toHaveBeenCalledTimes(2);
  });

  it("does not infer selection when the refreshed GET still reports false", async () => {
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValue({ ...edge, productionSiteSelected: false, productionSiteSelectionState: "UNASSIGNED" });
    vi.mocked(setProductionSite).mockResolvedValue(undefined);
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Set as PRODUCTION Site" }));
    await screen.findByText(/Assigned controller refreshed/);
    expect(screen.getByText(/No PRODUCTION Site Selected/)).toBeVisible();
  });

  it("invalidates old selection when refresh fails", async () => {
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValueOnce({ ...edge, productionSiteSelected: true, productionSiteSelectionState: "SELECTED_HERE" })
      .mockRejectedValue({ status: 403 });
    vi.mocked(setProductionSite).mockResolvedValue(undefined);
    await openPage();
    expect(screen.getByText(/Current PRODUCTION Site/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Set as PRODUCTION Site" }));
    await screen.findByText(/refreshing the assignment failed/);
    expect(screen.queryByText(/Current PRODUCTION Site/)).toBeNull();
    expect(screen.getByText(/Selection status unavailable/)).toBeVisible();
  });

  it("requires confirmation and refreshes without claiming ownership", async () => {
    vi.mocked(setProductionSite).mockResolvedValue(undefined);
    await openPage();
    vi.mocked(window.confirm).mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Set as PRODUCTION Site" }));
    expect(setProductionSite).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Set as PRODUCTION Site" }));
    await screen.findByText(/Assigned controller refreshed/);
    expect(setProductionSite).toHaveBeenCalledExactlyOnceWith("t", "s", "edge");
    expect(BmsApi.getSiteEdgeController).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Selection status unavailable/)).toBeVisible();
  });
  it.each([401, 403, 404, 409])("displays HTTP %s failures", async status => {
    vi.mocked(setProductionSite).mockRejectedValue({ status });
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Set as PRODUCTION Site" }));
    const message = await screen.findByRole("status");
    expect(message.textContent).toMatch(/unauthorized|not authorized|not found|conflicts/);
    expect(BmsApi.getSiteEdgeController).toHaveBeenCalledTimes(1);
  });
  it("hides selection for unauthorized users", async () => {
    session.root = false;
    await openPage();
    expect(screen.queryByRole("button", { name: "Set as PRODUCTION Site" })).toBeNull();
  });
  it("blocks duplicates and discards a result after site navigation", async () => {
    let resolve!: () => void;
    vi.mocked(setProductionSite).mockReturnValue(new Promise<void>(done => { resolve = done; }));
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Set as PRODUCTION Site" }));
    fireEvent.click(screen.getByRole("button", { name: "Setting PRODUCTION site…" }));
    expect(setProductionSite).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Change site" }));
    await act(async () => resolve());
    expect(screen.queryByText(/selection accepted/)).toBeNull();
    expect(BmsApi.getSiteEdgeController).toHaveBeenCalledTimes(2);
  });
});

describe("physical execution assignment integration", () => {
  it("passes the current assignment and resets it on site navigation", async () => {
    await openPage();
    expect(screen.getByTestId("physical-scope")).toHaveTextContent("t/s/edge");
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValue({ ...edge, siteId: "other", edgeControllerId: "other-edge" });
    fireEvent.click(screen.getByRole("button", { name: "Change site" }));
    await waitFor(() => expect(screen.getByTestId("physical-scope")).toHaveTextContent("t/other/other-edge"));
  });
  it("does not mount controls for a mismatched assignment", async () => {
    const edge = await BmsApi.getSiteEdgeController("t", "s");
    vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValue({ ...edge, siteId: "wrong" });
    await openPage(); expect(screen.queryByTestId("physical-scope")).toBeNull();
  });
});
