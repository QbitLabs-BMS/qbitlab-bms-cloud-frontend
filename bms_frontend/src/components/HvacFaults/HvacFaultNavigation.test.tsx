import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { HvacFaultMappingRoute } from "./HvacFaultMappingRoute";
import { HvacFaultAlarmsRoute } from "./HvacFaultAlarmsRoute";

const auth = vi.hoisted(() => ({ roles: ["BMS_ADMIN"] }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: (role: string) => auth.roles.includes(role) } }));
vi.mock("./HvacFaultMappingPage", () => ({ HvacFaultMappingPage: ({ tenantId, siteId, hvacId, externalDeviceId }: Record<string, string>) => <p>{[tenantId, siteId, hvacId, externalDeviceId].join(":")}</p> }));
vi.mock("./HvacFaultAlarmsPage", () => ({ HvacFaultAlarmsPage: ({ initialHvacId }: { initialHvacId: string }) => <p>Alarms for {initialHvacId}</p> }));
function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}{location.search}</output>; }
function open(url: string) {
  render(<MemoryRouter initialEntries={[url]}><Location /><Routes>
    <Route path="/tenants/:tenantId/sites/:siteId/hvacs/:hvacId/fault-mapping" element={<HvacFaultMappingRoute />} />
    <Route path="/tenants/:tenantId/sites/:siteId/hvacs/:hvacId/fault-alarms" element={<HvacFaultAlarmsRoute />} />
    <Route path="*" element={null} />
  </Routes></MemoryRouter>);
}
beforeEach(() => { auth.roles = ["BMS_ADMIN"]; });
afterEach(cleanup);

it.each(["fault-mapping", "fault-alarms"])("returns from %s to its scoped listing parent", (page) => {
  const parent = "/admin/tenants/query/t/sites/s/hvacs?hvacId=h";
  open(`/tenants/t/sites/s/hvacs/h/${page}?returnTo=${encodeURIComponent(parent)}`);
  fireEvent.click(screen.getByRole("button", { name: "Back to HVAC Units" }));
  expect(screen.getByTestId("location")).toHaveTextContent(parent);
});
it.each(["fault-mapping", "fault-alarms"])("supports direct entry or remount of %s without history state", (page) => {
  open(`/tenants/t/sites/s/hvacs/h/${page}`);
  fireEvent.click(screen.getByRole("button", { name: "Back to HVAC Details" }));
  expect(screen.getByTestId("location")).toHaveTextContent("/user/tenants/t/sites/s/hvacs?hvacId=h");
});
it.each(["fault-mapping", "fault-alarms"])("keeps SITE_MANAGER out of forbidden parents from %s", (page) => {
  auth.roles = ["SITE_MANAGER"];
  open(`/tenants/t/sites/s/hvacs/h/${page}?returnTo=${encodeURIComponent("/admin/tenants/t/sites/s/hvac-device-mapping")}`);
  fireEvent.click(screen.getByRole("button", { name: "Back to Dashboard" }));
  expect(screen.getByTestId("location")).toHaveTextContent("/dashboard");
});
it("preserves HVAC identity and the validated origin through View alarms", () => {
  const parent = "/admin/tenants/t/sites/s/hvac-device-mapping";
  open(`/tenants/t/sites/s/hvacs/h/fault-mapping?externalDeviceId=device&returnTo=${encodeURIComponent(parent)}`);
  expect(screen.getByText("t:s:h:device")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "View alarms" }));
  expect(screen.getByText("Alarms for h")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back to Device Mapping" }));
  expect(screen.getByTestId("location")).toHaveTextContent(parent);
});
