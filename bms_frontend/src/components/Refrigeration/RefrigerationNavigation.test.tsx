import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRoutes } from "@/App.tsx";
import Sidebar from "@/components/Layout/Sidebar";

const { request, session, sessionListeners } = vi.hoisted(() => {
  const session = {
    authenticated: true,
    subject: "user-1",
    roles: ["TECHNICIAN"],
    hasRealmRole: (role: string) => session.roles.includes(role),
  };
  return { request: vi.fn(), session, sessionListeners: new Set<() => void>() };
});

vi.mock("@/keycloak", () => ({
  keycloak: session,
  onSessionLoss: (listener: () => void) => {
    sessionListeners.add(listener);
    return () => sessionListeners.delete(listener);
  },
}));
vi.mock("@/api/http", () => ({ api: request }));
vi.mock("./RefrigerationMonitoring", () => ({ RefrigerationMonitoring: () => <div>Monitoring fixture</div> }));

const tenants = "/refrigeration/tenants";
const sites = `${tenants}/tenant-a/sites`;
const site = `${sites}/site-a`;
const apiTenants = "/api/refrigeration/tenants";
const apiSites = (tenantId: string) => `${apiTenants}/${tenantId}/sites`;
const mainSite = { siteId: "site-a", siteName: "Main Site" };

function SwitchTenant() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(`${tenants}/tenant-b/sites`)}>Switch tenant</button>;
}

function view(path: string) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Sidebar />
      <SwitchTenant />
      <AppRoutes />
    </MemoryRouter>
  );
}

beforeEach(() => {
  request.mockReset();
  session.authenticated = true;
  session.subject = "user-1";
  session.roles = ["TECHNICIAN"];
});

afterEach(cleanup);

it.each(["ROOT_ADMIN", "BMS_ADMIN", "ADMIN", "TECHNICIAN", "FACILITY_MANAGER", "SITE_MANAGER"])(
  "shows Refrigeration and admits %s",
  async (role: string) => {
    session.roles = [role];
    request.mockResolvedValue({ content: [], totalPages: 0 });
    render(view(tenants));
    expect(screen.getByRole("link", { name: "Refrigeration" })).toHaveAttribute("href", tenants);
    expect(await screen.findByText("No tenants found")).toBeInTheDocument();
  },
);

it.each([tenants, sites, site])("blocks unauthenticated and unapproved direct access to %s", async (path: string) => {
  for (const authenticated of [false, true]) {
    session.authenticated = authenticated;
    session.roles = authenticated ? ["VIEWER"] : ["ROOT_ADMIN"];
    const rendered = render(view(path));
    expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Refrigeration" })).toBeNull();
    expect(request).not.toHaveBeenCalled();
    rendered.unmount();
  }
});

it("searches across tenant pages and follows the scoped site route and return links", async () => {
  request
    .mockResolvedValueOnce({ content: [{ tenantId: "tenant-b", name: "Other Tenant" }], totalPages: 2 })
    .mockResolvedValueOnce({ content: [{ tenantId: "tenant-a", name: "Main Tenant" }], totalPages: 2 })
    .mockResolvedValueOnce([mainSite])
    .mockResolvedValueOnce([mainSite])
    .mockResolvedValueOnce([])
    .mockResolvedValue([mainSite]);

  render(view(tenants));
  expect(screen.getByText("Loading tenants...")).toBeInTheDocument();
  await screen.findByText("Main Tenant");
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    `${apiTenants}?page=0&size=50`, `${apiTenants}?page=1&size=50`,
  ]);
  fireEvent.change(screen.getByRole("textbox", { name: "Search tenants" }), { target: { value: "Main" } });
  expect(screen.queryByText("Other Tenant")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open Sites" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open Refrigeration" }));
  expect(await screen.findByRole("heading", { name: "Refrigeration" })).toBeInTheDocument();
  expect(screen.getByText("Main Site")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Alarm Policies" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Equipment" }));
  expect(await screen.findByText("No refrigeration equipment found.")).toBeInTheDocument();
  expect(request.mock.calls.slice(2).map(([path]) => path)).toEqual([
    apiSites("tenant-a"),
    apiSites("tenant-a"),
    "/api/tenants/tenant-a/sites/site-a/refrigeration/equipment?includeDecommissioned=false",
  ]);
  expect(screen.getByRole("link", { name: "Refrigeration" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(screen.getByRole("button", { name: "Back to Sites" }));
  expect(await screen.findByRole("button", { name: "Open Refrigeration" })).toBeInTheDocument();
  request.mockResolvedValueOnce({ content: [], totalPages: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Back to Tenants" }));
  expect(await screen.findByText("No tenants found")).toBeInTheDocument();
});

it("denies a direct link to a site outside the backend selector results", async () => {
  request.mockResolvedValue([mainSite]);
  render(view(`${sites}/other-site`));
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(request.mock.calls[0][0]).toBe(apiSites("tenant-a"));
});

it.each([401, 403])("shows access denied when discovery returns %s", async (status: number) => {
  request.mockRejectedValue({ status });
  render(view(sites));
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
});

it("shows a selector error when discovery fails", async () => {
  request.mockRejectedValue({ status: 500 });
  render(view(tenants));
  expect(await screen.findByText("Failed to load tenants.")).toBeInTheDocument();
});

it("clears a pending site selector when switching tenants", async () => {
  let resolveOldRequest: (rows: typeof mainSite[]) => void = () => {};
  request.mockReturnValueOnce(new Promise((resolve) => { resolveOldRequest = resolve; }));
  request.mockResolvedValueOnce([]);

  render(view(sites));
  expect(screen.getByText("Loading sites...")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Switch tenant" }));
  expect(await screen.findByText("No sites found")).toBeInTheDocument();
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  expect(request.mock.calls[1][0]).toBe(apiSites("tenant-b"));
  await act(async () => resolveOldRequest([mainSite]));
  expect(screen.queryByText("Main Site")).toBeNull();
});

it("clears tenant results when the authenticated user changes or loses the session", async () => {
  request.mockResolvedValueOnce({ content: [{ tenantId: "tenant-a", name: "Main Tenant" }], totalPages: 1 });
  request.mockResolvedValueOnce({ content: [{ tenantId: "tenant-b", name: "Other Tenant" }], totalPages: 1 });
  const rendered = render(view(tenants));
  expect(await screen.findByText("Main Tenant")).toBeInTheDocument();
  session.subject = "user-2";
  rendered.rerender(view(tenants));
  expect(screen.queryByText("Main Tenant")).toBeNull();
  expect(await screen.findByText("Other Tenant")).toBeInTheDocument();
  act(() => sessionListeners.forEach((listener) => listener()));
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeInTheDocument();
  expect(screen.queryByText("Other Tenant")).toBeNull();
  expect(request.mock.calls[1][1].signal.aborted).toBe(true);
});

it("keeps the Buildings tenant and site destinations and actions", async () => {
  request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/me/tenants?")) {
      return { content: [{ tenantId: "tenant-a", name: "Main Tenant" }] };
    }
    if (path === "/api/tenants/tenant-a/profile") return {
      moduleProfile: { effectiveModuleStates: { HVAC: "ENABLED", REFRIGERATION: "TENANT_MODULE_NOT_ASSIGNED" } },
    };
    if (path === "/api/tenants/tenant-a") return { name: "Main Tenant" };
    if (path.startsWith("/api/tenants/query/tenant-a/sites?")) return [mainSite];
    if (path === "/api/tenants/tenant-a/sites/site-a/profile") return {
      moduleProfile: { effectiveModuleStates: { HVAC: "ENABLED", REFRIGERATION: "SITE_MODULE_NOT_ASSIGNED" } },
    };
    throw new Error(`Unexpected selector request ${path}`);
  });
  render(view("/buildings/user/tenants"));
  fireEvent.click(await screen.findByRole("button", { name: "Open Sites" }));
  expect(await screen.findByRole("button", { name: "View HVACs" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Live Building View" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Open Refrigeration" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to Tenants" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Tenants" })).toBeInTheDocument());
});
