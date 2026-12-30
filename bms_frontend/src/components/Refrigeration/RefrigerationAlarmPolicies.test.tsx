import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RefrigerationAlarmPolicies } from "./RefrigerationAlarmPolicies";

const { request, session } = vi.hoisted(() => {
  const session = { authenticated: true, subject: "user-1", roles: ["TECHNICIAN"],
    hasRealmRole: (role: string) => session.roles.includes(role) };
  return { request: vi.fn(), session };
});
vi.mock("@/api/http", () => ({ api: request }));
vi.mock("@/keycloak", () => ({ keycloak: session, onSessionLoss: () => () => undefined }));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const equipmentId = "33333333-3333-3333-3333-333333333333";
const policyId = "44444444-4444-4444-4444-444444444444";
const base = `/api/tenants/${tenantId}/sites/${siteId}/refrigeration`;
const equipment = { tenantId, siteId, equipmentId, displayName: "Cold room", category: "COLD_ROOM",
  lifecycleStatus: "ACTIVE", operatingMode: "DEMO" };
const policy = { policyId, tenantId, siteId, operatingMode: "DEMO", scopeType: "EQUIPMENT", targetId: equipmentId,
  capabilityCode: "TEMPERATURE", conditionType: "HIGH", unit: "°C", warningNumeric: 0, criticalNumeric: 6,
  warningBoolean: null, criticalBoolean: null, persistenceMs: 0, hysteresis: 0, recoveryMs: 0,
  maximumMeasurementAgeMs: 1000, enabled: false };

beforeEach(() => {
  request.mockReset();
  session.authenticated = true;
  session.subject = "user-1";
  session.roles = ["TECHNICIAN"];
  request.mockImplementation((path: string, options?: { method?: string }) => {
    if (options?.method === "POST") return Promise.resolve(policy);
    if (options?.method === "PATCH") return Promise.resolve({ ...policy, enabled: true });
    if (options?.method === "DELETE") return Promise.resolve(undefined);
    if (path.includes("alarm-policies")) return Promise.resolve([policy]);
    if (path.includes("/shelves")) return Promise.resolve([]);
    if (path.includes("/equipment")) return Promise.resolve([equipment]);
    if (path.includes("/sensors")) return Promise.resolve([]);
    throw new Error(`Unexpected request: ${path}`);
  });
});
afterEach(cleanup);

it("shows scoped policies read-only for an authorized reader", async () => {
  session.roles = ["SITE_MANAGER"];
  render(<RefrigerationAlarmPolicies tenantId={tenantId} siteId={siteId} operatingMode="DEMO" />);
  expect(await screen.findByText("Cold room")).toBeInTheDocument();
  expect(screen.getByText("Temperature")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create policy" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  expect(request.mock.calls[0][0]).toBe(`${base}/alarm-policies?operatingMode=DEMO`);
});

it("requires confirmation before delete and uses an explicit mode", async () => {
  render(<RefrigerationAlarmPolicies tenantId={tenantId} siteId={siteId} operatingMode="DEMO" />);
  await screen.findByText("Cold room");
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(request.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Permanently delete" }));
  await waitFor(() => expect(request.mock.calls.some(([path, options]) =>
    path === `${base}/alarm-policies/${policyId}?operatingMode=DEMO` && options?.method === "DELETE")).toBe(true));
});

it("shows seconds and preserves zero values and disabled state while editing", async () => {
  render(<RefrigerationAlarmPolicies tenantId={tenantId} siteId={siteId} operatingMode="DEMO" />);
  await screen.findByText("Cold room");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByRole("textbox", { name: "Persistence (seconds)" })).toHaveValue("0");
  expect(screen.getByRole("textbox", { name: "Maximum measurement age (seconds)" })).toHaveValue("1");
  expect(screen.getByRole("checkbox", { name: "Enabled" })).not.toBeChecked();
  expect(screen.getByRole("combobox", { name: "Target" })).toBeDisabled();
});
