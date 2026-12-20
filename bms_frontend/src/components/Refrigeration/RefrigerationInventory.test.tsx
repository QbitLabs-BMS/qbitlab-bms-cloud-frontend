import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRoutes } from "@/App.tsx";
import type { RefrigerationEquipment } from "@/api/refrigeration";
import { BmsDashboardWidgetCard } from "@/components/UI";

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
vi.mock("./RefrigerationMonitoring", () => ({ RefrigerationMonitoring: () => <div>Monitoring fixture</div> }));

const sitePath = (tenant: string, site: string) => `/refrigeration/tenants/${tenant}/sites/${site}`;
const equipmentPath = (tenant: string, site: string) =>
  `/api/tenants/${tenant}/sites/${site}/refrigeration/equipment?includeDecommissioned=false`;
const discoveryPath = (tenant: string) => `/api/refrigeration/tenants/${tenant}/sites`;
const currentPath = sitePath("tenant-a", "site-a");
const currentEquipmentPath = equipmentPath("tenant-a", "site-a");
const siteA = { siteId: "site-a", siteName: "Main Site" };
const siteB = { siteId: "site-b", siteName: "Other Site" };
const equipmentId = (suffix: string) => `00000000-0000-0000-0000-00000000000${suffix}`;
const freezer: RefrigerationEquipment = {
  equipmentId: equipmentId("a"),
  tenantId: "tenant-a",
  siteId: "site-a",
  displayName: "Walk-in freezer",
  category: "FREEZER",
  lifecycleStatus: "ACTIVE",
  operatingMode: "PRODUCTION",
};

const summaryRegion = { name: "Equipment summary" };

function expectSummaryCounts(counts: number[]) {
  const summary = within(screen.getByRole("region", summaryRegion));
  expect(summary.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
    "Total equipment", "Freezers", "Refrigerators", "Cold rooms", "Active lifecycle", "Inactive lifecycle",
  ]);
  expect(summary.getAllByRole("paragraph").map((value) => value.textContent)).toEqual(counts.map(String));
  expect(summary.queryByRole("button")).toBeNull();
  expect(summary.queryByText("Drag to reorder dashboard")).toBeNull();
}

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

function AutoOpenEquipment() {
  useEffect(() => {
    const open = () => {
      const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "Equipment");
      if (!button) return false;
      if (button.getAttribute("aria-pressed") !== "true") button.click();
      return true;
    };
    open();
    const observer = new MutationObserver(open);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return null;
}

function view(target?: string) {
  return (
    <MemoryRouter initialEntries={[currentPath]}>
      {target && <SwitchScope target={target} />}
      <AutoOpenEquipment />
      <AppRoutes />
    </MemoryRouter>
  );
}

beforeEach(() => {
  request.mockReset();
  session.subject = "user-1";
});
afterEach(cleanup);

it("uses one scoped inventory response for the table and equipment summary", async () => {
  const discovery = deferred<(typeof siteA)[]>();
  const inventory = deferred<RefrigerationEquipment[]>();
  request.mockReturnValueOnce(discovery.promise).mockReturnValueOnce(inventory.promise);
  render(view());

  expect(screen.getByText("Loading site...")).toBeInTheDocument();
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe(discoveryPath("tenant-a"));
  await act(async () => discovery.resolve([siteA]));
  expect(screen.getByRole("status")).toHaveTextContent("Loading equipment...");
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
  expect(request.mock.calls[1]).toEqual([
    currentEquipmentPath,
    { signal: expect.any(AbortSignal), handle403Redirect: false, expectedStatus: 200 },
  ]);

  await act(async () => inventory.resolve([
    freezer,
    { ...freezer, equipmentId: equipmentId("b"), displayName: "Storage room", category: "COLD_ROOM", lifecycleStatus: "INACTIVE" },
    { ...freezer, equipmentId: equipmentId("c"), displayName: "Retired fridge", category: "REFRIGERATOR", lifecycleStatus: "DECOMMISSIONED" },
    { ...freezer, equipmentId: equipmentId("d"), displayName: "Drinks fridge", category: "REFRIGERATOR" },
    { ...freezer, equipmentId: equipmentId("e"), displayName: "Prep fridge", category: "REFRIGERATOR" },
    { ...freezer, equipmentId: equipmentId("f"), displayName: "Produce room", category: "COLD_ROOM" },
    { ...freezer, equipmentId: equipmentId("7"), displayName: "Dairy room", category: "COLD_ROOM" },
  ]));
  expect(screen.getByText("Main Site")).toBeInTheDocument();
  expectSummaryCounts([6, 1, 2, 3, 5, 1]);
  expect(request).toHaveBeenCalledTimes(2);
  const table = within(screen.getByRole("table"));
  expect(table.getByRole("columnheader", { name: "Lifecycle status" })).toBeInTheDocument();
  expect(table.getByRole("row", { name: /Walk-in freezer Freezer PRODUCTION Active/ })).toBeInTheDocument();
  expect(table.getByRole("row", { name: /Storage room Cold room PRODUCTION Inactive/ })).toBeInTheDocument();
  expect(table.queryByText("Retired fridge")).toBeNull();
});


it("keeps all six counts operational when decommissioned equipment is displayed", async () => {
  const retired: RefrigerationEquipment[] = (["FREEZER", "REFRIGERATOR", "COLD_ROOM"] as const).map((category, index) => ({
    ...freezer, equipmentId: equipmentId(String(index + 1)), displayName: `Retired ${category}`, category, lifecycleStatus: "DECOMMISSIONED",
  }));
  request.mockResolvedValueOnce([siteA]).mockResolvedValueOnce([freezer]).mockResolvedValueOnce([freezer, ...retired]);
  render(view());
  expect(await screen.findByText(freezer.displayName)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show decommissioned equipment" }));
  expect(await screen.findByText("Retired FREEZER")).toBeInTheDocument();
  expect(request.mock.calls[2][0]).toBe(currentEquipmentPath.replace("false", "true"));
  expectSummaryCounts([1, 1, 0, 0, 1, 0]);
});

it("shows an empty inventory when the API returns an empty array", async () => {
  request.mockResolvedValueOnce([siteA]).mockResolvedValueOnce([]);
  render(view());
  expect(await screen.findByText("No refrigeration equipment found.")).toBeInTheDocument();
  expectSummaryCounts([0, 0, 0, 0, 0, 0]);
});

it("does not request inventory when the site is missing from scoped discovery", async () => {
  request.mockResolvedValueOnce([siteB]);
  render(view());
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([401, 403])("routes inventory access denial (%i) to the existing page", async (status: number) => {
  request.mockResolvedValueOnce([siteA]).mockRejectedValueOnce({ status, message: "Protected details" });
  render(view());
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(screen.queryByText("Protected details")).toBeNull();
  expect(screen.queryByText("Main Site")).toBeNull();
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
});

it("distinguishes a disabled module from an empty inventory", async () => {
  request.mockResolvedValueOnce([siteA]).mockRejectedValueOnce({ status: 503, body: { code: "REFRIGERATION_DISABLED" } });
  render(view());
  expect(await screen.findByText("Refrigeration inventory is disabled.")).toBeInTheDocument();
  expect(screen.queryByText("No refrigeration equipment found.")).toBeNull();
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
});

it.each([400, 404, 500, 503])("displays a generic inventory failure for HTTP %i", async (status: number) => {
  request.mockResolvedValueOnce([siteA]).mockRejectedValueOnce({ status, message: "Protected details" });
  render(view());
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load equipment inventory.");
  expect(screen.queryByText("Protected details")).toBeNull();
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
});

it.each([{ tenantId: "tenant-b" }, { siteId: "site-b" }])(
  "rejects all inventory if a row belongs to another scope (%o)",
  async (scope: Partial<RefrigerationEquipment>) => {
    request.mockResolvedValueOnce([siteA]).mockResolvedValueOnce([
      freezer, { ...freezer, equipmentId: equipmentId("f"), displayName: "Other scope", ...scope },
    ]);
    render(view());
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load equipment inventory.");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Other scope")).toBeNull();
    expect(screen.queryByRole("region", summaryRegion)).toBeNull();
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
  expectSummaryCounts([0, 0, 0, 0, 0, 0]);
});

it.each([
  { tenant: "tenant-a", nextSite: siteB },
  { tenant: "tenant-b", nextSite: siteA },
])("clears loaded summary counts when the route changes to $tenant/$nextSite.siteId", async ({ tenant, nextSite }) => {
  const nextInventory = deferred<RefrigerationEquipment[]>();
  request.mockResolvedValueOnce([siteA])
    .mockResolvedValueOnce([freezer])
    .mockResolvedValueOnce([nextSite])
    .mockReturnValueOnce(nextInventory.promise);
  render(view(sitePath(tenant, nextSite.siteId)));
  await screen.findByRole("region", summaryRegion);
  expectSummaryCounts([1, 1, 0, 0, 1, 0]);

  fireEvent.click(screen.getByRole("button", { name: "Switch scope" }));
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
  expect(await screen.findByRole("status")).toHaveTextContent("Loading equipment...");
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
  expect(request.mock.calls[3][0]).toBe(equipmentPath(tenant, nextSite.siteId));

  await act(async () => nextInventory.resolve([]));
  expectSummaryCounts([0, 0, 0, 0, 0, 0]);
});

it("clears loaded inventory immediately on an account change and cancels pending inventory on session loss", async () => {
  const pending = deferred<RefrigerationEquipment[]>();
  request.mockResolvedValueOnce([siteA])
    .mockResolvedValueOnce([freezer])
    .mockResolvedValueOnce([siteA])
    .mockReturnValueOnce(pending.promise);
  const rendered = render(view());
  expect(await screen.findByText(freezer.displayName)).toBeInTheDocument();
  expectSummaryCounts([1, 1, 0, 0, 1, 0]);

  session.subject = "user-2";
  rendered.rerender(view());
  expect(screen.queryByText(freezer.displayName)).toBeNull();
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
  expect(screen.getByText("Loading site...")).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  act(() => sessionListeners.forEach((listener) => listener()));
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(request.mock.calls[3][1].signal.aborted).toBe(true);
  await act(async () => pending.resolve([freezer]));
  expect(screen.queryByText(freezer.displayName)).toBeNull();
  expect(screen.queryByRole("region", summaryRegion)).toBeNull();
});

it("preserves the shared dashboard widget reorder controls by default", () => {
  const onDrag = vi.fn();
  const onHide = vi.fn();
  render(
    <BmsDashboardWidgetCard title="Dashboard widget" dragListeners={{ onPointerDown: onDrag }} onHide={onHide}>
      Widget content
    </BmsDashboardWidgetCard>,
  );

  expect(screen.getByText("Drag to reorder dashboard")).toBeInTheDocument();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Drag widget" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide widget" }));
  expect(onDrag).toHaveBeenCalledOnce();
  expect(onHide).toHaveBeenCalledOnce();
});
