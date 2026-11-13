import type { HvacPointReading } from "@/types/hvac";

export const POINT_STALE_MS = 60_000;
export function readingValue(reading: HvacPointReading): string {
  if (["int16", "uint16", "int32", "uint32", "float32", "float64"].includes(reading.valueType) && typeof reading.numericValue === "number" && Number.isFinite(reading.numericValue)) return String(Number(reading.numericValue.toPrecision(12)));
  if (reading.valueType === "bool" && typeof reading.booleanValue === "boolean") return String(reading.booleanValue);
  if (reading.valueType === "string" && typeof reading.textValue === "string") return reading.textValue;
  return "Unavailable";
}

