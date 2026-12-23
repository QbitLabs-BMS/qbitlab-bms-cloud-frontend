import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RefrigerationEdge } from "@/api/refrigeration";
import { RefrigerationEdgeControllers } from "./RefrigerationEdgeControllers";
import RefrigerationSitePage from "./RefrigerationSitePage";

const { request, session, listeners } = vi.hoisted(() => {
  const session = {
    authenticated: true,
    subject: "",
    role: "ROOT_ADMIN",
    hasRealmRole: (role: string) => session.role === role,
    onAuthRefreshSuccess: undefined as (() => void) | undefined,
  };
  return { request: vi.fn(), session, listeners: new Set<() => void>() };
});
vi.mock("@/api/http", () => ({ api: request }));
vi.mock("./RefrigerationMonitoring", () => ({ RefrigerationMonitoring: () => <div>Monitoring fixture</div> }));
vi.mock("@/keycloak", () => ({
  keycloak: session,
  onSessionLoss: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const otherSite = "33333333-3333-3333-3333-333333333333";
const otherTenant = "44444444-4444-4444-4444-444444444444";
const edgeId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const base = `/api/tenants/${tenantId}/sites/${siteId}/refrigeration/edge-controllers`;
const stamp = "2026-12-14T01:02:03.123456Z";
const edge: RefrigerationEdge = {
  edgeId, tenantId, siteId, edgeKey: "fixture-key", displayName: "Cold room",
  lifecycleStatus: "ACTIVE", credentialState: "UNISSUED",
  operatingMode: "PRODUCTION",
  permittedActions: ["UPDATE_DISPLAY_NAME", "INACTIVATE", "DECOMMISSION", "ISSUE_CREDENTIAL", "DELETE"],
  createdAt: stamp, lastSeenAt: null, softwareVersion: null,
};
const secret = "fictional-test-credential";
const provision = { edgeId, edgeKey: edge.edgeKey, secret, credentialEpoch: 1, issuedAt: stamp };

let subjectNumber = 0;
let rows: RefrigerationEdge[];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function failure(status: number, code: string) {
  return { status, body: { code, secret }, message: secret };
}

function renderView(selectedSite = siteId, operatingMode: "PRODUCTION" | "DEMO" = "PRODUCTION") {
  return render(<RefrigerationEdgeControllers tenantId={tenantId} siteId={selectedSite} operatingMode={operatingMode} />);
}

function button(name: string | RegExp) { return screen.getByRole("button", { name }); }

function openManage(displayName = edge.displayName) {
  const trigger = button(`Manage ${displayName}`);
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 12, 96, 44));
  fireEvent.click(trigger);
  return within(screen.getByRole("menu", { name: `Manage ${displayName}` }));
}

function chooseAction(name: string, displayName = edge.displayName) {
  fireEvent.click(openManage(displayName).getByRole("menuitem", { name }));
}

function confirm(kind: "issue" | "rotate" | "revoke" | "reissue") {
  const label = `${kind[0].toUpperCase()}${kind.slice(1)} credential`;
  chooseAction(label);
  const dialog = within(screen.getByRole("dialog", { name: label }));
  expect(dialog.getByText(/Cold room/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: `Confirm ${kind}` }));
}

function mountedSitePage() {
  return render(
    <MemoryRouter initialEntries={[`/refrigeration/tenants/${tenantId}/sites/${siteId}`]}>
      <Routes><Route path="/refrigeration/tenants/:tenantId/sites/:siteId" element={<RefrigerationSitePage />} /></Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  session.authenticated = true;
  session.subject = `fixture-operator-${++subjectNumber}`;
  session.role = "ROOT_ADMIN";
  rows = [edge];
  request.mockReset();
  request.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path === `/api/refrigeration/tenants/${tenantId}/sites`) return [{ siteId, siteName: "Fixture site" }];
    if (path.includes("/equipment?")) return [];
    if (path.endsWith("/demo-sensors")) return [];
    if (path.includes("/sensors?includeDecommissioned=false")) return [];
    if (options?.method !== "POST") {
      if (path === base) return rows;
      if (path.includes(otherSite)) return [];
      throw new Error("Unexpected fixture request.");
    }
    if (path === base) return edge;
    if (path.endsWith("/issue")) return provision;
    if (path.endsWith("/rotate")) return { ...provision, credentialEpoch: 2 };
    if (path.endsWith("/revoke")) return { ...edge, credentialState: "REVOKED" };
    throw new Error("Unexpected fixture write.");
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps Monitoring as the default and loads controllers only when the Edge Controllers view opens", async () => {
  mountedSitePage();
  expect(await screen.findByRole("button", { name: "Monitoring" })).toHaveAttribute("aria-pressed", "true");
  expect(request.mock.calls.some(([path]) => path === base)).toBe(false);
  fireEvent.click(button("Edge Controllers"));
  expect(await screen.findByText(edge.displayName)).toBeVisible();
  expect(button("Edge Controllers")).toHaveAttribute("aria-pressed", "true");
});

it.each([
  { role: "ROOT_ADMIN", register: true, actions: ["Edit display name", "Inactivate", "Decommission", "Issue credential", "Permanently delete"] },
  { role: "ADMIN", register: true, actions: ["Edit display name"] },
  { role: "BMS_ADMIN", register: true, actions: ["Edit display name"] },
  { role: "TECHNICIAN", register: false, actions: [] },
  { role: "FACILITY_MANAGER", register: false, actions: [] },
  { role: "SITE_MANAGER", register: false, actions: [] },
])("renders the backend permissions for $role", async ({ role, register, actions }) => {
  session.role = role;
  rows = [{ ...edge, permittedActions: role === "ROOT_ADMIN" ? edge.permittedActions : register ? ["UPDATE_DISPLAY_NAME"] : [] }];
  renderView();
  expect(await screen.findByText(edge.displayName)).toBeVisible();
  expect(Boolean(screen.queryByRole("button", { name: "Register controller" }))).toBe(register);
  if (actions.length) {
    expect(openManage().getAllByRole("menuitem").map((item) => item.textContent)).toEqual(actions);
  } else {
    expect(screen.queryByRole("button", { name: "Manage Cold room" })).toBeNull();
  }
});

it("shows DEMO registration and assignment controls only to ROOT_ADMIN", async () => {
  rows = [{ ...edge, operatingMode: "DEMO" }];
  const rootView = renderView(siteId, "DEMO");
  expect(await screen.findByRole("button", { name: "Register controller" })).toBeInTheDocument();
  expect(await screen.findByRole("combobox", { name: "Assign DEMO sensor" })).toBeInTheDocument();
  rootView.unmount();
  session.role = "ADMIN";
  renderView(siteId, "DEMO");
  await screen.findByText(edge.displayName);
  expect(screen.queryByRole("button", { name: "Register controller" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Assign DEMO sensor" })).toBeNull();
});

it("renders all lifecycle and credential states separately from heartbeat and version", async () => {
  rows = [
    edge,
    { ...edge, edgeId: siteId, edgeKey: "fixture-inactive", displayName: "Paused edge",
      lifecycleStatus: "INACTIVE", permittedActions: ["ACTIVATE", "REVOKE_CREDENTIAL"],
      credentialState: "ACTIVE", lastSeenAt: stamp, softwareVersion: "2.0-fixture" },
    { ...edge, edgeId: otherSite, edgeKey: "fixture-revoked", displayName: "Retired edge",
      lifecycleStatus: "DECOMMISSIONED", permittedActions: [],
      credentialState: "REVOKED", lastSeenAt: stamp, softwareVersion: "1.0-fixture" },
  ];
  renderView();
  const unissued = within(await screen.findByRole("row", { name: /Cold room/i }));
  const inactive = within(screen.getByRole("row", { name: /Paused edge/i }));
  const revoked = within(screen.getByRole("row", { name: /Retired edge/i }));
  expect(screen.getByRole("columnheader", { name: "Lifecycle status" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Credential state" })).toBeVisible();
  expect(unissued.getByRole("cell", { name: "Active" })).toBeVisible();
  expect(unissued.getByRole("cell", { name: "Unissued" })).toBeVisible();
  expect(unissued.getByText("Never received")).toBeVisible();
  expect(unissued.getByText("Not reported")).toBeVisible();
  expect(inactive.getByRole("cell", { name: "Inactive" })).toBeVisible();
  expect(inactive.getByRole("cell", { name: "Active" })).toBeVisible();
  expect(revoked.getByRole("cell", { name: "Decommissioned" })).toBeVisible();
  expect(revoked.getByText("Revoked")).toBeVisible();
  expect(revoked.getByText("1.0-fixture")).toBeVisible();
  expect(revoked.getByRole("time")).toHaveAttribute("datetime", stamp);
  expect(revoked.queryByRole("button")).toBeNull();
  expect(screen.queryByText(/^(online|offline)$/i)).toBeNull();
  expect(openManage("Paused edge").getAllByRole("menuitem").map((item) => item.textContent))
    .toEqual(["Activate", "Revoke credential"]);
});

it("withholds actions for a root administrator when permission data is absent", async () => {
  request.mockResolvedValueOnce([{ ...edge, permittedActions: undefined }]);
  renderView();
  expect(await screen.findByText(edge.displayName)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Manage Cold room" })).toBeNull();
});

it("shows loading and an empty state, then refreshes into a populated inventory", async () => {
  const initial = deferred<RefrigerationEdge[]>();
  request.mockImplementationOnce(() => initial.promise);
  renderView();
  expect(screen.getByText("Loading Edge Controllers…")).toBeVisible();
  expect(button("Register controller")).toBeDisabled();
  await act(async () => initial.resolve([]));
  expect(screen.getByText("No Edge Controllers registered at this site.")).toBeVisible();
  fireEvent.click(button("Refresh inventory"));
  expect(await screen.findByText(edge.displayName)).toBeVisible();
});

it.each([
  { status: 503, code: "REFRIGERATION_DISABLED", message: "Refrigeration is disabled." },
  { status: 403, code: "ACCESS_DENIED", message: /Access to Edge Controllers was denied/ },
  { status: 502, code: "UNKNOWN", message: /Failed to refresh Edge Controller inventory/ },
])("handles inventory status $status without displaying response details", async ({ status, code, message }) => {
  request.mockRejectedValueOnce(failure(status, code));
  renderView();
  expect(await screen.findByText(message)).toBeVisible();
  expect(button("Register controller")).toBeDisabled();
  expect(screen.queryByText(secret)).toBeNull();
});

it("registers a controller once even when the form is submitted twice before it renders closed", async () => {
  const saving = deferred<RefrigerationEdge>();
  request.mockResolvedValueOnce(rows).mockImplementationOnce(() => saving.promise);
  renderView();
  await screen.findByText(edge.displayName);
  fireEvent.click(button("Register controller"));
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: " Cold room " } });
  const form = button("Register").closest("form")!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  expect(request).toHaveBeenLastCalledWith(base, expect.objectContaining({ body: JSON.stringify({ displayName: "Cold room" }) }));
  await act(async () => saving.resolve(edge));
  expect(await screen.findByText("Controller registered.")).toBeVisible();
});

it("lets an authorized site admin edit the display name and validates the input", async () => {
  session.role = "BMS_ADMIN";
  const original: RefrigerationEdge = { ...edge, permittedActions: ["UPDATE_DISPLAY_NAME"] };
  const renamed = { ...original, displayName: "Freezer controller" };
  request.mockResolvedValueOnce([original]).mockResolvedValueOnce(renamed).mockResolvedValueOnce([renamed]);
  renderView();
  await screen.findByText(edge.displayName);
  chooseAction("Edit display name");
  const dialog = within(screen.getByRole("dialog", { name: "Edit Edge Controller" }));
  const name = dialog.getByRole("textbox", { name: "Display name" });
  const save = dialog.getByRole("button", { name: "Save" });
  expect(name).toHaveValue(edge.displayName);
  expect(name).toHaveAttribute("maxlength", "255");
  for (const invalid of [" ", "x".repeat(256)]) {
    fireEvent.change(name, { target: { value: invalid } });
    expect(save).toBeDisabled();
    fireEvent.submit(save.closest("form")!);
  }
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.change(name, { target: { value: " Freezer controller " } });
  fireEvent.click(save);
  expect(await screen.findByText(renamed.displayName)).toBeVisible();
  expect(request).toHaveBeenNthCalledWith(2, `${base}/${edgeId}`, expect.objectContaining({
    method: "PUT", body: JSON.stringify({ displayName: renamed.displayName }),
  }));
  expect(request).toHaveBeenNthCalledWith(3, base, expect.objectContaining({ expectedStatus: 200 }));
});

it("confirms inactivation and activation and refreshes the permitted actions after each", async () => {
  const inactive: RefrigerationEdge = { ...edge, lifecycleStatus: "INACTIVE", permittedActions: ["ACTIVATE", "DECOMMISSION"] };
  request.mockResolvedValueOnce([edge]).mockResolvedValueOnce(inactive).mockResolvedValueOnce([inactive])
    .mockResolvedValueOnce(edge).mockResolvedValueOnce([edge]);
  renderView();
  await screen.findByText(edge.displayName);
  chooseAction("Inactivate");
  const dialog = within(screen.getByRole("dialog", { name: "Inactivate" }));
  expect(dialog.getByText(/Cold room/)).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(dialog.getByRole("button", { name: "Confirm inactivate" }));
  expect(await screen.findByRole("cell", { name: "Inactive" })).toBeVisible();
  expect(request).toHaveBeenNthCalledWith(2, `${base}/${edgeId}/inactivate`, expect.objectContaining({ method: "POST" }));
  chooseAction("Activate");
  fireEvent.click(button("Confirm activate"));
  expect(await screen.findByRole("cell", { name: "Active" })).toBeVisible();
  expect(request).toHaveBeenNthCalledWith(4, `${base}/${edgeId}/activate`, expect.objectContaining({ method: "POST" }));
  expect(openManage().queryByRole("menuitem", { name: "Activate" })).toBeNull();
});

it("describes decommissioning as irreversible and requires a named confirmation", async () => {
  const retired: RefrigerationEdge = { ...edge, lifecycleStatus: "DECOMMISSIONED", permittedActions: ["DELETE"] };
  request.mockResolvedValueOnce([edge]).mockResolvedValueOnce(retired).mockResolvedValueOnce([retired]);
  renderView();
  await screen.findByText(edge.displayName);
  chooseAction("Decommission");
  const dialog = within(screen.getByRole("dialog", { name: "Decommission" }));
  expect(dialog.getByText(/Cold room/)).toBeInTheDocument();
  expect(dialog.getByText(/decommissioning is irreversible/i)).toBeInTheDocument();
  fireEvent.click(button("Close modal"));
  expect(request).toHaveBeenCalledTimes(1);
  chooseAction("Decommission");
  fireEvent.click(button("Confirm decommission"));
  expect(await screen.findByRole("cell", { name: "Decommissioned" })).toBeVisible();
  expect(request).toHaveBeenNthCalledWith(2, `${base}/${edgeId}/decommission`, expect.objectContaining({ method: "POST" }));
  expect(openManage().getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Permanently delete"]);
});

it.each(["ACTIVE", "INACTIVE", "DECOMMISSIONED"] as const)(
  "confirms permanent deletion from %s once, then reloads the selected site after HTTP 204",
  async (lifecycleStatus) => {
    const target: RefrigerationEdge = { ...edge, lifecycleStatus, permittedActions: ["DELETE"] };
    const deleting = deferred<void>();
    request.mockResolvedValueOnce([target]).mockImplementationOnce(() => deleting.promise).mockResolvedValueOnce([]);
    renderView();
    await screen.findByText(edge.displayName);
    chooseAction("Permanently delete");
    const dialog = within(screen.getByRole("dialog", { name: "Permanently delete" }));
    expect(dialog.getByText(/Cold room/)).toBeInTheDocument();
    expect(dialog.getByText(/cannot be undone/i)).toBeInTheDocument();
    fireEvent.click(button("Close modal"));
    expect(request).toHaveBeenCalledTimes(1);
    chooseAction("Permanently delete");
    const submit = button("Confirm delete");
    act(() => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(`${base}/${edgeId}`,
      expect.objectContaining({ method: "DELETE", expectedStatus: 204 }));
    expect(button("Refresh inventory")).toBeDisabled();
    await act(async () => deleting.resolve());
    expect(await screen.findByText("Controller permanently deleted.")).toBeVisible();
    expect(screen.getByText("No Edge Controllers registered at this site.")).toBeVisible();
    expect(request).toHaveBeenNthCalledWith(3, base, expect.objectContaining({ expectedStatus: 200 }));
  },
);

it.each([
  { action: "Permanently delete", confirm: "Confirm delete", code: "EDGE_DELETE_CONFLICT", message: /can no longer be deleted/ },
  { action: "Inactivate", confirm: "Confirm inactivate", code: "EDGE_LIFECYCLE_CONFLICT", message: /lifecycle status prevents/ },
])("shows $code and refreshes permissions without replaying the write", async ({ action, confirm: submit, code, message }) => {
  request.mockResolvedValueOnce([edge]).mockRejectedValueOnce(failure(409, code))
    .mockResolvedValueOnce([{ ...edge, permittedActions: ["UPDATE_DISPLAY_NAME"] }]);
  renderView();
  await screen.findByText(edge.displayName);
  chooseAction(action);
  fireEvent.click(button(submit));
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(await screen.findByText(edge.displayName)).toBeVisible();
  expect(openManage().getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit display name"]);
  expect(request).toHaveBeenCalledTimes(3);
  expect(screen.queryByText(secret)).toBeNull();
});

it("presents a valid one-time secret when refresh fails and copies it only on request", async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(window, "navigator", "get").mockReturnValue(
    Object.create(navigator, { clipboard: { value: { writeText: copy } } }) as Navigator,
  );
  const store = vi.spyOn(Storage.prototype, "setItem");
  request.mockResolvedValueOnce(rows).mockResolvedValueOnce(provision).mockRejectedValueOnce(failure(502, "UNKNOWN"));
  renderView();
  await screen.findByText(edge.displayName);
  confirm("issue");

  const dialog = await screen.findByRole("dialog", { name: "One-time controller credential" });
  expect(within(dialog).getByText(secret)).toBeInTheDocument();
  expect(screen.getByText(/Failed to refresh Edge Controller inventory/)).toBeVisible();
  expect(within(dialog).getByText(/clipboard until replaced or cleared/)).toBeInTheDocument();
  expect(copy).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy secret" }));
  await within(dialog).findByText("Credential copied.");
  expect(copy).toHaveBeenCalledExactlyOnceWith(secret);
  expect(JSON.stringify(store.mock.calls)).not.toContain(secret);
  expect(window.location.href).not.toContain(secret);
  fireEvent.click(button("Close modal"));
  expect(screen.queryByText(secret)).toBeNull();
});

it("shows a replacement on rotation and returns to refreshed historical heartbeat evidence after revocation", async () => {
  const active: RefrigerationEdge = {
    ...edge, credentialState: "ACTIVE", lastSeenAt: stamp, softwareVersion: "fixture-version",
    permittedActions: ["ROTATE_CREDENTIAL", "REVOKE_CREDENTIAL"],
  };
  const revoked: RefrigerationEdge = { ...active, credentialState: "REVOKED", permittedActions: ["REISSUE_CREDENTIAL"] };
  request.mockResolvedValueOnce([active]).mockResolvedValueOnce({ ...provision, credentialEpoch: 2 })
    .mockResolvedValueOnce([active]).mockResolvedValueOnce(revoked).mockResolvedValueOnce([revoked]);
  renderView();
  await screen.findByText(edge.displayName);
  confirm("rotate");
  expect(await screen.findByText(secret)).toBeInTheDocument();
  fireEvent.click(button("Close modal"));
  confirm("revoke");
  expect(await screen.findByText("Revoked")).toBeVisible();
  expect(screen.queryByText(secret)).toBeNull();
  expect(screen.getByRole("time")).toHaveAttribute("datetime", stamp);
  expect(openManage().getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Reissue credential"]);
});

it("reissues a revoked credential through the one-time dialog and clears it when tenant scope changes", async () => {
  const revoked: RefrigerationEdge = { ...edge, credentialState: "REVOKED", permittedActions: ["REISSUE_CREDENTIAL"] };
  const reissued = { ...provision, credentialEpoch: 3 };
  const updated: RefrigerationEdge = { ...edge, credentialState: "ACTIVE", permittedActions: ["ROTATE_CREDENTIAL", "REVOKE_CREDENTIAL"] };
  const store = vi.spyOn(Storage.prototype, "setItem");
  request.mockResolvedValueOnce([revoked]).mockResolvedValueOnce(reissued).mockResolvedValueOnce([updated]);
  const view = renderView();
  await screen.findByText(edge.displayName);
  confirm("reissue");
  const dialog = within(await screen.findByRole("dialog", { name: "One-time controller credential" }));
  expect(dialog.getByText(secret)).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith(`${base}/${edgeId}/credential/reissue`, expect.objectContaining({
    method: "POST", requireHttps: true,
  }));
  const scoped: RefrigerationEdge = { ...edge, tenantId: otherTenant, displayName: "Other tenant controller" };
  request.mockResolvedValueOnce([scoped]);
  view.rerender(<RefrigerationEdgeControllers tenantId={otherTenant} siteId={siteId} operatingMode="PRODUCTION" />);
  expect(screen.queryByText(secret)).toBeNull();
  expect(await screen.findByText(scoped.displayName)).toBeVisible();
  expect(JSON.stringify(store.mock.calls)).not.toContain(secret);
  expect(window.location.href).not.toContain(secret);
});

it("requires a successful refresh and explicit review after an ambiguous write, including after remount", async () => {
  request.mockResolvedValueOnce(rows).mockRejectedValueOnce(new TypeError(secret));
  const view = renderView();
  await screen.findByText(edge.displayName);
  confirm("issue");
  expect(await screen.findByText(/outcome of a previous write could not be confirmed/)).toBeVisible();
  expect(openManage().getByRole("menuitem", { name: "Issue credential" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Acknowledge inventory review" })).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  view.unmount();
  renderView();
  expect(await screen.findByText(edge.displayName)).toBeVisible();
  expect(openManage().getByRole("menuitem", { name: "Issue credential" })).toBeDisabled();
  expect(button("Acknowledge inventory review")).toBeEnabled();
  request.mockRejectedValueOnce(failure(502, "UNKNOWN"));
  fireEvent.click(button("Refresh inventory"));
  expect(await screen.findByText(/Failed to refresh Edge Controller inventory/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Acknowledge inventory review" })).toBeNull();
  fireEvent.click(button("Refresh inventory"));
  expect(await screen.findByRole("button", { name: "Acknowledge inventory review" })).toBeEnabled();
  fireEvent.click(button("Acknowledge inventory review"));
  expect(openManage().getByRole("menuitem", { name: "Issue credential" })).toBeEnabled();
  expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  expect(screen.queryByText(secret)).toBeNull();
});

it("honors a backend denial even when the token still advertises the Root Admin role", async () => {
  request.mockResolvedValueOnce(rows).mockRejectedValueOnce(failure(403, "ACCESS_DENIED"));
  renderView();
  await screen.findByText(edge.displayName);
  confirm("issue");
  expect(await screen.findByText(/server denied access/)).toBeVisible();
  expect(openManage().getByRole("menuitem", { name: "Issue credential" })).toBeDisabled();
  expect(screen.queryByText(secret)).toBeNull();
});

it("refreshes on credential conflict without replaying the write", async () => {
  request.mockResolvedValueOnce(rows).mockRejectedValueOnce(failure(409, "EDGE_CREDENTIAL_STATE_CONFLICT"))
    .mockResolvedValueOnce([{ ...edge, credentialState: "REVOKED", permittedActions: ["REISSUE_CREDENTIAL"] }]);
  renderView();
  await screen.findByText(edge.displayName);
  confirm("issue");
  expect(await screen.findByText("Revoked")).toBeVisible();
  expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
});

it("rejects a mismatched scope and discards inventory from an abandoned site", async () => {
  const late = deferred<RefrigerationEdge[]>();
  request.mockImplementationOnce(() => late.promise);
  const view = renderView();
  const oldRead = request.mock.calls[0][1].signal as AbortSignal;
  request.mockResolvedValueOnce(rows);
  view.rerender(<RefrigerationEdgeControllers tenantId={tenantId} siteId={otherSite} operatingMode="PRODUCTION" />);
  expect(oldRead.aborted).toBe(true);
  expect(await screen.findByText(/Failed to refresh Edge Controller inventory/)).toBeVisible();
  await act(async () => late.resolve(rows));
  expect(screen.queryByText(edge.displayName)).toBeNull();
});

it("ignores a late deletion response and keeps the new tenant inventory intact", async () => {
  const late = deferred<void>();
  const newScope = { ...edge, tenantId: otherTenant, displayName: "Other tenant controller" };
  request.mockResolvedValueOnce([edge]).mockImplementationOnce(() => late.promise).mockResolvedValueOnce([newScope]);
  const view = renderView();
  await screen.findByText(edge.displayName);
  chooseAction("Permanently delete");
  fireEvent.click(button("Confirm delete"));
  const writeSignal = request.mock.lastCall?.[1].signal as AbortSignal;
  view.rerender(<RefrigerationEdgeControllers tenantId={otherTenant} siteId={siteId} operatingMode="PRODUCTION" />);
  expect(writeSignal.aborted).toBe(true);
  expect(await screen.findByText(newScope.displayName)).toBeVisible();
  await act(async () => late.resolve());
  expect(screen.getByText(newScope.displayName)).toBeVisible();
  expect(screen.queryByText("Controller permanently deleted.")).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

it("discards permissions from a read started before a role change", async () => {
  const late = deferred<RefrigerationEdge[]>();
  request.mockImplementationOnce(() => late.promise)
    .mockResolvedValueOnce([{ ...edge, permittedActions: ["UPDATE_DISPLAY_NAME"] }]);
  renderView();
  act(() => {
    session.role = "ADMIN";
    session.onAuthRefreshSuccess?.();
  });
  expect(screen.queryByRole("button", { name: "Manage Cold room" })).toBeNull();
  await act(async () => late.resolve([edge]));
  expect(await screen.findByText(edge.displayName)).toBeVisible();
  expect(openManage().getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit display name"]);
});

it("discards a late credential after changing view and retains only the interrupted-write flag", async () => {
  const late = deferred<typeof provision>();
  mountedSitePage();
  fireEvent.click(await screen.findByRole("button", { name: "Edge Controllers" }));
  await screen.findByText(edge.displayName);
  request.mockImplementationOnce(() => late.promise);
  confirm("issue");
  const writeSignal = request.mock.lastCall?.[1].signal as AbortSignal;
  fireEvent.click(button("Equipment"));
  expect(writeSignal.aborted).toBe(true);
  await act(async () => late.resolve(provision));
  expect(screen.queryByText(secret)).toBeNull();
  fireEvent.click(button("Edge Controllers"));
  expect(await screen.findByRole("button", { name: "Acknowledge inventory review" })).toBeEnabled();
  expect(openManage().getByRole("menuitem", { name: "Issue credential" })).toBeDisabled();
  expect(screen.queryByText(secret)).toBeNull();
});

it.each(["session loss", "authorization loss"] as const)("clears an open credential dialog on %s", async (event) => {
  renderView();
  await screen.findByText(edge.displayName);
  confirm("issue");
  expect(await screen.findByText(secret)).toBeInTheDocument();
  await act(async () => {
    if (event === "session loss") listeners.forEach((notify) => notify());
    else {
      session.role = "TECHNICIAN";
      rows = [{ ...edge, permittedActions: [] }];
      session.onAuthRefreshSuccess?.();
    }
  });
  expect(screen.queryByText(secret)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("discards a provisioning response after session loss even if the mocked transport ignores abort", async () => {
  const late = deferred<typeof provision>();
  request.mockResolvedValueOnce(rows).mockImplementationOnce(() => late.promise);
  renderView();
  await screen.findByText(edge.displayName);
  confirm("issue");
  act(() => listeners.forEach((notify) => notify()));
  await act(async () => late.resolve(provision));
  expect(screen.queryByText(secret)).toBeNull();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});

it("accepts unsorted DEMO sensor assignments from the backend", async () => {
  const demoEdge: RefrigerationEdge = {
    ...edge,
    operatingMode: "DEMO",
  };

  const firstSensor = "aaaaaaaa-1111-4111-8111-111111111111";
  const secondSensor = "bbbbbbbb-2222-4222-8222-222222222222";

  request.mockImplementation(async (path: string) => {
    if (path === base) return [demoEdge];

    if (path.endsWith("/demo-sensors")) {
      return [secondSensor, firstSensor];
    }

    if (path.includes("/sensors?")) return [];

    throw new Error("Unexpected fixture request.");
  });

  renderView(siteId, "DEMO");

  expect(await screen.findByText(firstSensor)).toBeVisible();
  expect(screen.getByText(secondSensor)).toBeVisible();

  expect(
    screen.getByRole("combobox", { name: "Assign DEMO sensor" })
  ).toBeInTheDocument();

  expect(
    screen.queryByText("Could not confirm DEMO sensor assignments.")
  ).toBeNull();
});
