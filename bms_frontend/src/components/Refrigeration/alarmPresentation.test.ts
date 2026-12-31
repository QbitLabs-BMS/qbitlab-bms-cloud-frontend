import { expect, it } from "vitest";
import type { AlarmPolicy, RefrigerationAlarmStatus } from "@/api/refrigeration";
import { alarmPresentation } from "./alarmPresentation";

const equipmentId = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const shelfA = "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB";
const shelfB = "CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC";
const policy = (policyId: string, scopeType: "EQUIPMENT" | "SHELF", targetId: string): AlarmPolicy => ({
  policyId, tenantId: equipmentId, siteId: equipmentId, operatingMode: "DEMO", scopeType, targetId,
  capabilityCode: "TEMPERATURE", conditionType: "HIGH", unit: "°C", warningNumeric: 5,
  criticalNumeric: 10, warningBoolean: null, criticalBoolean: null, persistenceMs: 0, hysteresis: 0,
  recoveryMs: 0, maximumMeasurementAgeMs: 30000, enabled: true,
});
const status = (policyId: string, severity: RefrigerationAlarmStatus["severity"],
  availability: RefrigerationAlarmStatus["availability"] = "AVAILABLE"): RefrigerationAlarmStatus => ({
  policyId, severity, availability, pendingSeverity: null, pendingSince: null, lastObservedAt: null,
  evaluatedAt: "2026-12-31T00:00:00Z", openEpisodeId: null, openedAt: null,
});
const policies = [policy(equipmentId, "EQUIPMENT", equipmentId), policy(shelfA, "SHELF", shelfA),
  policy(shelfB, "SHELF", shelfB)];

it("maps evaluated states, keeps active severity when unavailable, and applies critical precedence", () => {
  const rows = [status(equipmentId, "NORMAL"), status(shelfA, "WARNING", "UNAVAILABLE"), status(shelfB, "CRITICAL")];
  expect(alarmPresentation(policies, rows, "EQUIPMENT", equipmentId.toLowerCase(), true).color).toBe("#22c55e");
  expect(alarmPresentation(policies, rows, "SHELF", shelfA.toLowerCase(), false)).toMatchObject({
    severity: "WARNING", availability: "UNAVAILABLE", color: "#f59e0b",
  });
  expect(alarmPresentation(policies, rows, "SHELF", shelfB, true).color).toBe("#ef4444");
  const shared = [policy(shelfA, "SHELF", shelfA), policy(shelfB, "SHELF", shelfA)];
  expect(alarmPresentation(shared, [status(shelfA, "WARNING"), status(shelfB, "CRITICAL")], "SHELF", shelfA, true).color)
    .toBe("#ef4444");
});

it("keeps independent shelf and equipment scope, and treats missing or unavailable status as unknown", () => {
  const rows = [status(equipmentId, "CRITICAL"), status(shelfA, "NORMAL", "UNAVAILABLE"), status(shelfB, "NORMAL")];
  expect(alarmPresentation(policies, rows, "SHELF", shelfA, true).color).toBe("#64748b");
  expect(alarmPresentation(policies, rows, "SHELF", shelfB, true).color).toBe("#22c55e");
  expect(alarmPresentation(policies, rows, "SHELF", shelfA, true).severity).toBeNull();
  expect(alarmPresentation(policies, [], "SHELF", shelfB, true).color).toBe("#64748b");
  expect(alarmPresentation(policies, undefined, "SHELF", shelfB, true).color).toBe("#64748b");
  expect(alarmPresentation([], rows, "SHELF", shelfA, true).color).toBe("#22d3ee");
  expect(alarmPresentation([], rows, "SHELF", shelfA, false).color).toBe("#64748b");
  expect(alarmPresentation(policies, rows, "EQUIPMENT", shelfA, true).color).toBe("#22d3ee");
});
