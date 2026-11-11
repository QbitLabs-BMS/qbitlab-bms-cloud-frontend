import type { HvacPointTelemetry, HvacPointReading } from "@/types/hvac";

function readingValue(reading: HvacPointReading): string {
  if (["int16", "uint16", "int32", "uint32", "float32", "float64"].includes(reading.valueType) && typeof reading.numericValue === "number" && Number.isFinite(reading.numericValue)) return String(reading.numericValue);
  if (reading.valueType === "bool" && typeof reading.booleanValue === "boolean") return String(reading.booleanValue);
  if (reading.valueType === "string" && typeof reading.textValue === "string") return reading.textValue;
  return "Unavailable";
}

export default function HvacPointMonitoringPanel({ event }: { event: HvacPointTelemetry | null }) {
  return <section aria-label="Point monitoring" className="rounded-2xl border border-white/10 p-4 text-slate-200">
    <h2 className="text-lg font-semibold">Point monitoring</h2>
    {!event ? <p>Waiting for point telemetry for the selected HVAC.</p> : <>
      <p>Timestamp: {event.timestamp} · Source: {event.source} · Configuration version: {event.configVersion}</p>
      <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr><th>Point</th><th>Type</th><th>Value</th><th>Unit</th></tr></thead>
        <tbody>{event.readings.map(reading => <tr key={reading.pointId}><td>{reading.pointKey}</td><td>{reading.valueType}</td><td>{readingValue(reading)}</td><td>{reading.engineeringUnit ?? "—"}</td></tr>)}</tbody>
      </table></div>
      {!event.readings.length && <p>No readings in the latest event.</p>}
    </>}
  </section>;
}
