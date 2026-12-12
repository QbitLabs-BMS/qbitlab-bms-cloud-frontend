import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRoutes } from "@/App.tsx";
import type { RefrigerationEquipment } from "@/api/refrigeration";

const { request, session, sessionListeners } = vi.hoisted(() => ({
  request: vi.fn(),
  session: { authenticated: true, subject: "user-1", hasRealmRole: (role: string) => role === "TECHNICIAN" },
  sessionListeners: new Set<() => void>(),
}));

vi.mock("@/keycloak", () => ({
  keycloak: session,
  onSessionLoss: (listener: () => void) => {
    sessionListeners.add(listener);
    return () => sessionListeners.delete(listener);
  },
}));
vi.mock("@/api/http", () => ({ api: request }));

const sitePath = (tenant: string, site: string) => `/refrigeration/tenants/${tenant}/sites/${site}`;
const equipmentPath = (tenant: string, site: string) =>
  `/api/tenants/${tenant}/sites/${site}/refrigeration/equipment?includeDecommissioned=false`;
const discoveryPath = (tenant: string) => `/api/refrigeration/tenants/${tenant}/sites`;
const currentPath = sitePath("tenant-a", "site-a");
const currentEquipmentPath = equipmentPath("tenant-a", "site-a");
const siteA = { siteId: "site-a", siteName: "Main Site" };
const siteB = { siteId: "site-b", siteName: "Other Site" };
const freezer: RefrigerationEquipment = {
  equipmentId: "equipment-a",
  tenantId: "tenant-a",
  siteId: "site-a",
  displayName: "Walk-in freezer",
  category: "FREEZER",
  lifecycleStatus: "ACTIVE",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function SwitchScope({ target }: { target: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(target)}>Switch scope</button>;
}

function view(target?: string) {
  return (
    <MemoryRouter initialEntries={[currentPath]}>
      {target && <SwitchScope target={target} />}
      <AppRoutes />
    </MemoryRouter>
  );
}

beforeEach(() => {
  request.mockReset();
  session.subject = "user-1";
});
afterEach(cleanup);

it("waits for scoped discovery and renders only operational inventory fields", async () => {
  const discovery = deferred<(typeof siteA)[]>();
  const inventory = deferred<RefrigerationEquipment[]>();
  request.mockReturnValueOnce(discovery.promise).mockReturnValueOnce(inventory.promise);
  render(view());

  expect(screen.getByText("Loading site...")).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe(discoveryPath("tenant-a"));
  await act(async () => discovery.resolve([siteA]));
  expect(screen.getByRole("status")).toHaveTextContent("Loading equipment...");
  expect(request.mock.calls[1]).toEqual([
    currentEquipmentPath,
    { signal: expect.any(AbortSignal), handle403Redirect: false },
  ]);

  await act(async () => inventory.resolve([
    freezer,
    { ...freezer, equipmentId: "equipment-b", displayName: "Storage room", category: "COLD_ROOM", lifecycleStatus: "INACTIVE" },
    { ...freezer, equipmentId: "equipment-c", displayName: "Retired fridge", category: "REFRIGERATOR", lifecycleStatus: "DECOMMISSIONED" },
  ]));
  const table = within(screen.getByRole("table"));
  expect(table.getByRole("columnheader", { name: "Lifecycle status" })).toBeInTheDocument();
  expect(table.getByRole("row", { name: /Walk-in freezer Freezer Active/ })).toBeInTheDocument();
  expect(table.getByRole("row", { name: /Storage room Cold room Inactive/ })).toBeInTheDocument();
  expect(table.queryByText("Retired fridge")).toBeNull();
});

it("shows an empty inventory when the API returns an empty array", async () => {
  request.mockResolvedValueOnce([siteA]).mockResolvedValueOnce([]);
  render(view());
  expect(await screen.findByText("No refrigeration equipment found.")).toBeInTheDocument();
});

it("does not request inventory when the site is missing from scoped discovery", async () => {
  request.mockResolvedValueOnce([siteB]);
  render(view());
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([401, 403])("routes inventory access denial (%i) to the existing page", async (status: number) => {
  request.mockResolvedValueOnce([siteA]).mockRejectedValueOnce({ status, message: "Protected details" });
  render(view());
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(screen.queryByText("Protected details")).toBeNull();
  expect(screen.queryByText("Main Site")).toBeNull();
});

it("distinguishes a disabled module from an empty inventory", async () => {
  request.mockResolvedValueOnce([siteA]).mockRejectedValueOnce({ status: 503, body: { code: "REFRIGERATION_DISABLED" } });
  render(view());
  expect(await screen.findByText("Refrigeration inventory is disabled.")).toBeInTheDocument();
  expect(screen.queryByText("No refrigeration equipment found.")).toBeNull();
});

it.each([400, 404, 500, 503])("displays a generic inventory failure for HTTP %i", async (status: number) => {
  request.mockResolvedValueOnce([siteA]).mockRejectedValueOnce({ status, message: "Protected details" });
  render(view());
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load equipment inventory.");
  expect(screen.queryByText("Protected details")).toBeNull();
});

it.each([{ tenantId: "tenant-b" }, { siteId: "site-b" }])(
  "rejects all inventory if a row belongs to another scope (%o)",
  async (scope: Partial<RefrigerationEquipment>) => {
    request.mockResolvedValueOnce([siteA]).mockResolvedValueOnce([
      freezer, { ...freezer, equipmentId: "wrong", displayName: "Other scope", ...scope },
    ]);
    render(view());
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load equipment inventory.");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Other scope")).toBeNull();
  },
);

it.each(["tenant-b", "tenant-a"])("cancels outdated inventory when navigating to %s/site-b", async (tenant: string) => {
  const obsolete = deferred<RefrigerationEquipment[]>();
  request.mockResolvedValueOnce([siteA])
    .mockReturnValueOnce(obsolete.promise)
    .mockResolvedValueOnce([siteB])
    .mockResolvedValueOnce([]);
  render(view(sitePath(tenant, "site-b")));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "Switch scope" }));

  expect(await screen.findByText("No refrigeration equipment found.")).toBeInTheDocument();
  expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  expect(request.mock.calls[2][0]).toBe(discoveryPath(tenant));
  expect(request.mock.calls[3][0]).toBe(equipmentPath(tenant, "site-b"));
  await act(async () => {
    if (tenant === "tenant-a") obsolete.reject({ status: 403 });
    else obsolete.resolve([freezer]);
  });
  expect(screen.getByText("Other Site")).toBeInTheDocument();
  expect(screen.queryByText(freezer.displayName)).toBeNull();
  expect(screen.queryByRole("heading", { name: "Access Denied" })).toBeNull();
});

it("clears loaded inventory immediately on an account change and cancels pending inventory on session loss", async () => {
  const pending = deferred<RefrigerationEquipment[]>();
  request.mockResolvedValueOnce([siteA])
    .mockResolvedValueOnce([freezer])
    .mockResolvedValueOnce([siteA])
    .mockReturnValueOnce(pending.promise);
  const rendered = render(view());
  expect(await screen.findByText(freezer.displayName)).toBeInTheDocument();

  session.subject = "user-2";
  rendered.rerender(view());
  expect(screen.queryByText(freezer.displayName)).toBeNull();
  expect(screen.getByText("Loading site...")).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  act(() => sessionListeners.forEach((listener) => listener()));
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(request.mock.calls[3][1].signal.aborted).toBe(true);
  await act(async () => pending.resolve([freezer]));
  expect(screen.queryByText(freezer.displayName)).toBeNull();
});
