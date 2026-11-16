import type { HvacPointTelemetry, HvacSiteDetailsDto } from "@/types/hvac";

const NUMERIC_TYPES = ["int16", "uint16", "int32", "uint32", "float32", "float64"];
export const TEMPERATURE_STALE_MS = 60_000;

function fresh(timestamp: string | null | undefined, now: number): boolean {
  const age = now - Date.parse(timestamp ?? "");
  return age >= 0 && age <= TEMPERATURE_STALE_MS;
}

/** Telemetry engineering units are semantic metadata, independent of device names. */
function temperatureUnit(unit: string | null | undefined): "C" | "F" | "K" | null {
  switch (unit?.trim().toLowerCase()) {
    case "°c": case "c": case "degc": case "celsius": return "C";
    case "°f": case "f": case "degf": case "fahrenheit": return "F";
    case "k": case "kelvin": return "K";
    default: return null;
  }
}

export function selectTemperatureReading(event: HvacPointTelemetry | null | undefined, now: number) {
  const candidates = (event?.readings ?? []).flatMap(reading => {
    const unit = temperatureUnit(reading.engineeringUnit);
    const canonical = reading.pointKey === "temperature";
    // The established legacy semantic key implies Celsius only when no unit is supplied.
    if (!unit && (!canonical || reading.engineeringUnit?.trim())) return [];
    if (!NUMERIC_TYPES.includes(reading.valueType) || typeof reading.numericValue !== "number" ||
      !Number.isFinite(reading.numericValue) || !fresh(reading.observedAt ?? event?.timestamp, now)) return [];
    const value = unit === "F" ? (reading.numericValue - 32) * 5 / 9 : unit === "K" ? reading.numericValue - 273.15 : reading.numericValue;
    return [{ reading, value, canonical, time: Date.parse(reading.observedAt ?? event!.timestamp), id: reading.pointId }];
  });
  // One representative temperature per equipment: canonical mapping first, otherwise latest point.
  candidates.sort((a, b) => Number(b.canonical) - Number(a.canonical) || b.time - a.time || a.id.localeCompare(b.id));
  return candidates[0] ?? null;
}

export function equipmentTemperature(row: HvacSiteDetailsDto, event: HvacPointTelemetry | undefined, now: number): number | null {
  const selected = selectTemperatureReading(event, now);
  if (selected) return selected.value;
  return typeof row.temperature === "number" && Number.isFinite(row.temperature) && fresh(row.telemetryTime, now)
    ? row.temperature : null;
}

export function siteAverageTemperature(rows: HvacSiteDetailsDto[], events: Record<string, HvacPointTelemetry>, tenantId: string, siteId: string, now: number): string {
  const values = new Map<string, number>();
  for (const row of rows) {
    if (row.tenantId && row.tenantId !== tenantId || row.siteId && row.siteId !== siteId) continue;
    const cached = events[row.hvacId];
    const event = cached?.tenantId === tenantId && cached.siteId === siteId && cached.hvacId === row.hvacId &&
      cached.externalDeviceId === row.externalDeviceId ? cached : undefined;
    const value = equipmentTemperature(row, event, now);
    if (value !== null) values.set(row.hvacId, value);
  }
  return values.size ? ([...values.values()].reduce((sum, value) => sum + value, 0) / values.size).toFixed(1) : "-";
}
