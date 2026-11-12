import { useEffect, useState } from "react";
import { HvacManufacturerPointsApi, type ManufacturerPoint, type PointScope } from "@/api/hvacManufacturerPoints";
import type { HvacPointTelemetry, HvacPointReading } from "@/types/hvac";

export const POINT_STALE_MS = 60_000;
export function readingValue(reading: HvacPointReading): string {
  if (["int16", "uint16", "int32", "uint32", "float32", "float64"].includes(reading.valueType) && typeof reading.numericValue === "number" && Number.isFinite(reading.numericValue)) return String(Number(reading.numericValue.toPrecision(12)));
  if (reading.valueType === "bool" && typeof reading.booleanValue === "boolean") return String(reading.booleanValue);
  if (reading.valueType === "string" && typeof reading.textValue === "string") return reading.textValue;
  return "Unavailable";
}

export default function HvacPointMonitoringPanel({ event, scope, now = Date.now() }: { event: HvacPointTelemetry | null; scope?: PointScope; now?: number }) {
  const tenantId = scope?.tenantId, siteId = scope?.siteId, hvacId = scope?.hvacId;
  const key = `${tenantId}/${siteId}/${hvacId}/${event?.configVersion ?? "waiting"}`;
  const [metadata, setMetadata] = useState<{ key: string; points: ManufacturerPoint[]; failed?: boolean } | null>(null);
  useEffect(() => {
    if (!tenantId || !siteId || !hvacId) return;
    let cancelled = false;
    void HvacManufacturerPointsApi.list({ tenantId, siteId, hvacId }).then(points => {
      if (!cancelled) setMetadata({ key, points: Array.isArray(points) ? points.filter(point => typeof point.id === "string" && typeof point.pointKey === "string") : [] });
    }).catch(() => { if (!cancelled) setMetadata({ key, points: [], failed: true }); });
    return () => { cancelled = true; };
  }, [tenantId, siteId, hvacId, key]);
  const configured = metadata?.key === key ? metadata.points.filter(point => (point.enabled ?? true) && (point.readable ?? true)) : [];
  const readings = event?.readings ?? [];
  const displayed = [
    ...configured.map(point => ({ id: point.id, name: point.displayName || point.pointKey, pointKey: point.pointKey,
      unit: point.engineeringUnit, type: point.dataType, reading: readings.find(reading => reading.pointId === point.id && reading.pointKey === point.pointKey) })),
    ...readings.filter(reading => !configured.some(point => point.id === reading.pointId && point.pointKey === reading.pointKey))
      .map(reading => ({ id: reading.pointId, name: reading.pointKey, pointKey: reading.pointKey, unit: reading.engineeringUnit, type: reading.valueType, reading })),
  ];
  return <section aria-label="Point monitoring" className="min-w-64 rounded-2xl border border-white/10 p-4 text-slate-200">
    <h2 className="text-lg font-semibold">Point monitoring</h2>
    {!event ? <p>Waiting for point telemetry for this HVAC.</p> : <p>Timestamp: {event.timestamp} · Source: {event.source} · Configuration version: {event.configVersion}</p>}
    {metadata?.key === key && metadata.failed && <p className="text-xs text-slate-400">Point names unavailable; received point keys are shown.</p>}
    {!!displayed.length && <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr><th>Point</th><th>Type</th><th>Value</th><th>Unit</th><th>Status</th></tr></thead>
      <tbody>{displayed.map(({ id, name, pointKey, type, unit, reading }) => <tr key={`${id}/${pointKey}`}><td>{name}</td><td>{type}</td><td>{reading ? readingValue(reading) : "Unavailable"}</td><td>{reading?.engineeringUnit ?? unit ?? "—"}</td>
        <td>{!reading || !event ? "Waiting" : now - Date.parse(reading.observedAt ?? event.timestamp) > POINT_STALE_MS ? "Stale — last known value" : "Live"}</td></tr>)}</tbody>
    </table></div>}
    {event && !displayed.length && <p>No readings in the latest event.</p>}
  </section>;
}
