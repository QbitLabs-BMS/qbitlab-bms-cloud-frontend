import { expect, it } from "vitest";
import { siteAverageTemperature } from "./siteTemperature";
import type { HvacPointTelemetry, HvacSiteDetailsDto } from "@/types/hvac";
const now = Date.now();
const timestamp = new Date(now).toISOString();
const row = { hvacId: "h", siteId: "s", externalDeviceId: "d", temperature: 20, telemetryTime: timestamp } as HvacSiteDetailsDto;
const event: HvacPointTelemetry = { tenantId: "t", siteId: "s", hvacId: "h", externalDeviceId: "d", configVersion: 1, source: "edge", timestamp, readings: [{ pointId: "p", pointKey: "temperature", valueType: "float32", numericValue: 24.4 }] };
const avg = (rows = [row], events: Record<string, HvacPointTelemetry> = { h: event }, time = now) => siteAverageTemperature(rows, events, "t", "s", time);
it("counts equipment once, prefers flexible over legacy, and includes legacy-only equipment", () => {
 expect(avg([row, row, { ...row, hvacId: "h2", temperature: 25.6 }])).toBe("25.0");
 expect(avg([row], {})).toBe("20.0");
});
it("recognizes semantic unit metadata and converts Fahrenheit and Kelvin", () => {
 for (const [engineeringUnit, numericValue] of [["°C", 24.4], ["°F", 75.92], ["K", 297.55]] as const)
 expect(avg([row], { h: { ...event, readings: [{ ...event.readings[0], pointKey: "generic", engineeringUnit, numericValue }] } })).toBe("24.4");
});
it("excludes invalid, missing, non-temperature, stale and future readings", () => {
 for (const patch of [{ numericValue: NaN }, { numericValue: Infinity }, { numericValue: null }, { valueType: "bool" }, { pointKey: "pressure", engineeringUnit: "Pa" }, { observedAt: "invalid" }, { observedAt: new Date(now - 60001).toISOString() }, { observedAt: new Date(now + 1).toISOString() }])
 expect(avg([{ ...row, temperature: null }], { h: { ...event, readings: [{ ...event.readings[0], ...patch }] } })).toBe("-");
 expect(avg([row], {}, now + 60001)).toBe("-");
 expect(avg([row], {}, now - 1)).toBe("-");
});
it("rejects mismatched scopes and device identity", () => {
 for (const patch of [{ tenantId: "other" }, { siteId: "other" }, { hvacId: "other" }, { externalDeviceId: "other" }])
 expect(avg([{ ...row, temperature: null }], { h: { ...event, ...patch } })).toBe("-");
 expect(avg([{ ...row, tenantId: "other" }])).toBe("-");
});
it("ages individual readings independently of newer partial batches", () => {
 const updated = { ...event, timestamp: new Date(now + 60001).toISOString(), readings: [{ ...event.readings[0], observedAt: timestamp }] };
 expect(avg([{ ...row, temperature: null }], { h: updated }, now + 60001)).toBe("-");
});
