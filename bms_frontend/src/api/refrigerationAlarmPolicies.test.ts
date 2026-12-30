import { beforeEach, expect, it, vi } from "vitest";
import { deleteAlarmPolicy, loadAlarmPolicies, setAlarmPolicyEnabled, submitAlarmPolicy,
  validAlarmPolicyInput, type AlarmPolicy, type AlarmPolicyInput } from "./refrigeration";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./http", () => ({ api: request }));
const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const targetId = "33333333-3333-3333-3333-333333333333";
const policyId = "44444444-4444-4444-4444-444444444444";
const base = `/api/tenants/${tenantId}/sites/${siteId}/refrigeration/alarm-policies`;
const signal = new AbortController().signal;
const input: AlarmPolicyInput = { operatingMode: "DEMO", scopeType: "EQUIPMENT", targetId,
  capabilityCode: "TEMPERATURE", conditionType: "HIGH", unit: "°C", warningNumeric: 0,
  criticalNumeric: 6, warningBoolean: null, criticalBoolean: null, persistenceMs: 0,
  hysteresis: 0, recoveryMs: 0, maximumMeasurementAgeMs: 1000, enabled: false };
const policy: AlarmPolicy = { ...input, policyId, tenantId, siteId };

beforeEach(() => request.mockReset());

it("sends explicit mode and rejects rows from another site or mode", async () => {
  request.mockResolvedValueOnce([policy]).mockResolvedValueOnce([{ ...policy, operatingMode: "PRODUCTION" }]);
  await expect(loadAlarmPolicies(tenantId, siteId, "DEMO", signal)).resolves.toEqual([policy]);
  await expect(loadAlarmPolicies(tenantId, siteId, "DEMO", signal)).rejects.toThrow("Invalid alarm policy response.");
  expect(request.mock.calls[0][0]).toBe(`${base}?operatingMode=DEMO`);
});

it("creates, updates, toggles, and deletes with the required methods and mode", async () => {
  request.mockResolvedValueOnce(policy).mockResolvedValueOnce({ ...policy, warningNumeric: 1 })
    .mockResolvedValueOnce({ ...policy, enabled: true }).mockResolvedValueOnce(undefined);
  await submitAlarmPolicy(tenantId, siteId, input, signal);
  await submitAlarmPolicy(tenantId, siteId, { ...input, warningNumeric: 1 }, signal, policy);
  await setAlarmPolicyEnabled(tenantId, siteId, policy, true, signal);
  await deleteAlarmPolicy(tenantId, siteId, policy, signal);
  expect(request.mock.calls.map(([path, options]) => [path, options.method, options.expectedStatus])).toEqual([
    [base, "POST", 201], [`${base}/${policyId}?operatingMode=DEMO`, "PUT", 200],
    [`${base}/${policyId}/enabled?operatingMode=DEMO`, "PATCH", 200],
    [`${base}/${policyId}?operatingMode=DEMO`, "DELETE", 204],
  ]);
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual(input);
  expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ enabled: true });
});

it("preserves false and null and enforces capability, scope, numeric and identity rules", async () => {
  const boolean = { ...input, scopeType: "SENSOR" as const, capabilityCode: "COMMUNICATION_HEALTH" as const,
    conditionType: "BOOLEAN" as const, unit: null, warningNumeric: null, criticalNumeric: null,
    warningBoolean: false, criticalBoolean: null, hysteresis: null };
  expect(validAlarmPolicyInput(boolean)).toBe(true);
  expect(validAlarmPolicyInput({ ...input, scopeType: "SHELF", capabilityCode: "DOOR_STATE" })).toBe(false);
  expect(validAlarmPolicyInput({ ...input, warningNumeric: 6 })).toBe(false);
  expect(validAlarmPolicyInput({ ...input, warningNumeric: 1.1234567 })).toBe(false);
  expect(validAlarmPolicyInput({ ...input, maximumMeasurementAgeMs: 0 })).toBe(false);
  expect(validAlarmPolicyInput({ ...boolean, warningBoolean: null })).toBe(false);
  await expect(submitAlarmPolicy(tenantId, siteId, { ...input, targetId: siteId }, signal, policy))
    .rejects.toThrow("Alarm policy identity cannot change.");
  expect(request).not.toHaveBeenCalled();
});
