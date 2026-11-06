import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ReactNode } from "react";
import { BmsApi } from "@/api/bms";
import SiteHvacDetailsPage from "./SiteHvacDetailsPage";

const auth = vi.hoisted(() => ({ authenticated: true, root: false }));
vi.mock("@/keycloak", () => ({ keycloak: {
  get authenticated() { return auth.authenticated; },
  hasRealmRole: (role: string) => role === "ROOT_ADMIN" && auth.root,
} }));
vi.mock("@/api/bms", () => ({ BmsApi: { getCurrentUser: vi.fn(), getReadableSiteEdgeAssignment: vi.fn() } }));
vi.mock("react-intersection-observer", () => ({ useInView: () => ({ ref: () => {}, inView: true }) }));
vi.mock("framer-motion", () => ({ motion: {
  div: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div>,
} }));
vi.mock("./HvacWsTable", () => ({ default: () => null }));
vi.mock("@/components/Maintenance/HvacMaintenanceNotesPanel", () => ({ default: () => null }));
vi.mock("@/components/Hvac/HvacAiInsightPanel", () => ({ default: () => null }));

beforeEach(() => {
  vi.clearAllMocks(); auth.authenticated = true; auth.root = false;
  vi.mocked(BmsApi.getReadableSiteEdgeAssignment).mockResolvedValue({
    edgeControllerId: "edge", edgeKey: "key", edgeName: "Edge", siteId: "site",
  } as Awaited<ReturnType<typeof BmsApi.getReadableSiteEdgeAssignment>>);
});
afterEach(cleanup);

async function showSite(roles: string[]) {
  vi.mocked(BmsApi.getCurrentUser).mockResolvedValue({ keycloakUserId: "user", roles });
  render(<MemoryRouter initialEntries={["/tenants/tenant/sites/site"]}><Routes>
    <Route path="/tenants/:tenantId/sites/:siteId" element={<SiteHvacDetailsPage />} />
    <Route path="/admin/tenants/tenant/sites/site/edge-controller" element={<p>Scoped edge destination</p>} />
  </Routes></MemoryRouter>);
  // Wait for both asynchronous page loads to settle before checking absence.
  await screen.findByText("Select an HVAC from the table to view AI insight and maintenance notes.");
  await vi.waitFor(() => expect(screen.queryByText("Loading edge controller assignment...")).toBeNull());
}

describe("Edge Controller navigation visibility", () => {
  it.each([["ROOT_ADMIN"], ["BMS_ADMIN", "ROOT_ADMIN"], []].map((roles) => ({ roles })))(
    "allows authenticated realm ROOT_ADMIN with backend roles $roles", async ({ roles }) => {
      auth.root = true;
      await showSite(roles);
      fireEvent.click(screen.getByRole("button", { name: "Edge Controller" }));
      expect(await screen.findByText("Scoped edge destination")).toBeVisible();
      expect(BmsApi.getReadableSiteEdgeAssignment).toHaveBeenCalledWith("tenant", "site");
    },
  );

  it.each(["ADMIN", "BMS_ADMIN", "ROLE_BMS_ADMIN"])("preserves %s visibility", async (role) => {
    await showSite([role]);
    expect(screen.getByRole("button", { name: "Edge Controller" })).toBeVisible();
  });

  it.each(["SITE_MANAGER", "TECHNICIAN", "FACILITY_MANAGER", "ROOT_ADMIN", "UNKNOWN"])(
    "does not grant navigation from backend %s without a matching admin permission", async (role) => {
      await showSite([role]);
      expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
    },
  );

  it("requires authentication for the new ROOT_ADMIN visibility path", async () => {
    auth.root = true; auth.authenticated = false;
    await showSite(["ROOT_ADMIN"]);
    expect(screen.queryByRole("button", { name: "Edge Controller" })).toBeNull();
  });

  it("does not broaden other site permissions for ROOT_ADMIN alone", async () => {
    auth.root = true;
    await showSite(["ROOT_ADMIN"]);
    expect(screen.getByRole("button", { name: "Edge Controller" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continuous Commissioning" })).toBeNull();
  });
});
