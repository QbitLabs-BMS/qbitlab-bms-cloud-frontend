import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { BmsApi } from "@/api/bms";
import { issueEdgeR1Credential } from "@/api/edgeCredentials";
import Page from "./EdgeControllerSetupPage";

const session = vi.hoisted(() => ({ root: true, authenticated: true, listeners: new Set<() => void>() }));
vi.mock("@/keycloak", () => ({
  keycloak: { get authenticated() { return session.authenticated; }, hasRealmRole: (role: string) => session.root && role === "ROOT_ADMIN" },
  onSessionLoss: (listener: () => void) => { session.listeners.add(listener); return () => { session.listeners.delete(listener); }; },
}));
vi.mock("@/api/edgeCredentials", () => ({ issueEdgeR1Credential: vi.fn() }));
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
  vi.mocked(BmsApi.getSiteEdgeController).mockResolvedValue({ edgeControllerId: "edge", edgeKey: "key", name: "Existing edge", status: "OFFLINE" } as Awaited<ReturnType<typeof BmsApi.getSiteEdgeController>>);
  vi.mocked(issueEdgeR1Credential).mockResolvedValue(credential);
  copy.mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function openPage() {
  const view = render(<MemoryRouter initialEntries={["/tenants/t/sites/s"]}><Routes>
    <Route path="/tenants/:tenantId/sites/:siteId" element={<Page />} />
  </Routes></MemoryRouter>);
  await screen.findByText("Existing edge");
  return view;
}

describe("ROOT_ADMIN R1 provisioning", () => {
  it("hides issuance for non-root users while preserving existing edge actions", async () => {
    session.root = false;
    await openPage();
    expect(screen.queryByRole("button", { name: "Issue R1 credential" })).toBeNull();
    expect(screen.getByRole("button", { name: "Rotate Secret" })).toBeVisible();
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
