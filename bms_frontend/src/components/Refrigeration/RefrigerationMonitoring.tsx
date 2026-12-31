import { useCallback, useEffect, useState } from "react";
import { Box, Table2 } from "lucide-react";
import {
  loadEquipmentMeasurementHistory,
  sensorCapabilities,
  type RefrigerationEquipment,
  type RefrigerationMeasurement,
  type RefrigerationOperatingMode,
  type SensorCapability,
} from "@/api/refrigeration";
import { BmsBadge, BmsButton, BmsCard } from "@/components/UI";
import {
  useSiteRefrigerationTelemetry,
  type RefrigerationLiveChannel,
  type RefrigerationTelemetrySnapshot,
} from "@/hooks/useSiteRefrigerationTelemetry";
import { RefrigerationThreeView } from "./RefrigerationThreeView";
import { alarmPresentation, type AlarmPresentation } from "./alarmPresentation";

type Props = { tenantId: string; siteId: string; operatingMode: RefrigerationOperatingMode };
const equipmentCapabilities: SensorCapability[] = [
  "TEMPERATURE", "HUMIDITY", "DOOR_STATE", "REFRIGERANT_PRESSURE", "REFRIGERANT_LEAK_STATE",
  "REFRIGERANT_LEVEL", "COMPRESSOR_TEMPERATURE", "COMPRESSOR_RUNNING_STATE", "COMPRESSOR_CURRENT",
  "POWER_SUPPLY_STATE", "DEFROST_STATE",
];
const shelfCapabilities: SensorCapability[] = ["TEMPERATURE", "HUMIDITY"];
const diagnostics: SensorCapability[] = ["BATTERY_LEVEL", "COMMUNICATION_HEALTH"];
const lower = (value: string | null | undefined) => value?.toLowerCase() ?? "";

function valueLabel(channel?: RefrigerationLiveChannel) {
  const measurement = channel?.measurement;
  if (!measurement) return "Unavailable";
  if (measurement.numericValue !== null) return `${measurement.numericValue}${measurement.unit ? ` ${measurement.unit}` : ""}`;
  if (channel.capabilityCode === "DOOR_STATE") return measurement.booleanValue ? "Open" : "Closed";
  if (channel.capabilityCode === "REFRIGERANT_LEAK_STATE") return measurement.booleanValue ? "Leak detected" : "No leak detected";
  if (channel.capabilityCode === "COMPRESSOR_RUNNING_STATE") return measurement.booleanValue ? "Running" : "Stopped";
  if (channel.capabilityCode === "POWER_SUPPLY_STATE") return measurement.booleanValue ? "Power available" : "Power unavailable";
  if (channel.capabilityCode === "DEFROST_STATE") return measurement.booleanValue ? "Defrost active" : "Defrost inactive";
  if (channel.capabilityCode === "COMMUNICATION_HEALTH") return measurement.booleanValue ? "Healthy" : "Communication fault";
  return measurement.booleanValue ? "True" : "False";
}

function newest(channels: RefrigerationLiveChannel[]) {
  return channels.reduce<RefrigerationLiveChannel | undefined>((selected, channel) => {
    if (!channel.measurement) return selected;
    if (!selected?.measurement) return channel;
    const time = Date.parse(channel.measurement.observedAt) - Date.parse(selected.measurement.observedAt);
    return time > 0 || (time === 0 && channel.measurement.eventId.localeCompare(selected.measurement.eventId) > 0) ? channel : selected;
  }, undefined);
}

function AlarmState({ alarm }: { alarm: AlarmPresentation }) {
  return <BmsBadge><span style={{ color: alarm.color }}>
    Alarm {alarm.severity ?? "Unknown"} · {alarm.availability ?? "UNAVAILABLE"}
  </span></BmsBadge>;
}

function Reading({ capability, channels, now }: { capability: SensorCapability; channels: RefrigerationLiveChannel[]; now: number }) {
  const channel = newest(channels.filter((row) => row.capabilityCode === capability));
  const measurement = channel?.measurement;
  const lastReceivedAt = newest(channels.filter((row) => row.capabilityCode === capability && row.lastReceivedAt))?.lastReceivedAt;
  const historical = Boolean(measurement && lastReceivedAt && Date.parse(lastReceivedAt) > Date.parse(measurement.receivedAt));
  const age = measurement ? Math.max(0, Math.floor((now - Date.parse(measurement.observedAt)) / 1000)) : undefined;
  return <div className="rounded-lg border border-white/10 p-3">
    <dt className="text-sm text-slate-300">{sensorCapabilities[capability].label}</dt>
    <dd className="mt-1 font-semibold text-white">{valueLabel(channel)}</dd>
    {measurement && <div className="mt-1 space-y-0.5 text-xs text-slate-400">
      <p>{historical ? "Historical last-valid" : "Latest valid"} · {measurement.quality}</p>
      <p><time dateTime={measurement.observedAt}>{new Date(measurement.observedAt).toLocaleString()}</time> · age {age}s</p>
      {lastReceivedAt && <p>Last received <time dateTime={lastReceivedAt}>{new Date(lastReceivedAt).toLocaleString()}</time></p>}
    </div>}
    {!measurement && lastReceivedAt && <p className="mt-1 text-xs text-slate-400">Last received <time dateTime={lastReceivedAt}>{new Date(lastReceivedAt).toLocaleString()}</time></p>}
  </div>;
}

function History({ tenantId, siteId, operatingMode, equipment }: Props & { equipment: RefrigerationEquipment }) {
  const [rows, setRows] = useState<RefrigerationMeasurement[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function load() {
    setLoading(true);
    setError(false);
    const controller = new AbortController();
    const to = new Date(Date.now() - 60_000);
    const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
    try {
      const collected: RefrigerationMeasurement[] = [];
      for (let page = 0; ; page += 1) {
        const result = await loadEquipmentMeasurementHistory(tenantId, siteId, equipment.equipmentId, {
          from: from.toISOString(), to: to.toISOString(), operatingMode, page, size: 100,
        }, controller.signal);
        collected.push(...result.items);
        if (!result.hasNext) break;
      }
      setRows(collected);
    } catch { setError(true); }
    finally { setLoading(false); }
  }
  return <div className="mt-3">
    <BmsButton type="button" size="sm" variant="secondary" disabled={loading} onClick={() => void load()}>
      {loading ? "Loading history…" : "Load last 24 hours"}
    </BmsButton>
    {error && <p role="alert" className="mt-2 text-rose-300">Could not load measurement history.</p>}
    {rows && <div className="mt-3 overflow-x-auto" role="region" aria-label={`${equipment.displayName} measurement history`} tabIndex={0}>
      {rows.length ? <table className="bms-table min-w-96"><thead><tr><th>Observed</th><th>Channel</th><th>Value</th><th>Quality</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.measurementId}><td><time dateTime={row.observedAt}>{new Date(row.observedAt).toLocaleString()}</time></td>
          <td className="[overflow-wrap:anywhere]">{row.channelId}</td><td>{row.numericValue ?? String(row.booleanValue)}</td><td>{row.quality}</td></tr>)}</tbody></table>
        : <p className="bms-empty-state">No measurements in this period.</p>}
    </div>}
  </div>;
}

function RefrigerationTableView({ tenantId, siteId, operatingMode, telemetry }: Props & {
  telemetry: RefrigerationTelemetrySnapshot;
}) {
  const diagnosticRows = telemetry.channels.filter((channel) => diagnostics.includes(channel.capabilityCode));
  return <div className="space-y-4">
    {telemetry.connection === "disconnected" && <p role="status" className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-3 text-amber-200">
      Live monitoring is disconnected. Last retrieved measurements remain visible with their age.
    </p>}
    {telemetry.error && <p role="alert" className="text-rose-300">{telemetry.error} Showing the last confirmed snapshot where available.</p>}
    {!telemetry.equipment.length ? <BmsCard variant="section" className="p-6"><p className="bms-empty-state">No configured refrigeration equipment for this mode.</p></BmsCard>
      : telemetry.equipment.map((equipment) => {
        const equipmentChannels = telemetry.channels.filter((channel) => lower(channel.measurement?.equipmentId) === lower(equipment.equipmentId)
          && channel.measurement?.shelfId === null);
        const shelves = telemetry.shelves[lower(equipment.equipmentId)] ?? [];
        return <BmsCard key={equipment.equipmentId} variant="section" className="space-y-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-2"><h2 className="text-xl font-semibold text-white">{equipment.displayName}</h2>
            <BmsBadge>{equipment.operatingMode}</BmsBadge>
            <AlarmState alarm={alarmPresentation(telemetry.alarmPolicies, telemetry.alarmStatuses, "EQUIPMENT",
              equipment.equipmentId, telemetry.connection === "connected" && equipmentChannels.some((channel) => !!channel.measurement))} /></div>
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{equipmentCapabilities.map((capability) =>
            <Reading key={capability} capability={capability} channels={equipmentChannels} now={telemetry.now} />)}</dl>
          <section className="space-y-3" aria-label={`${equipment.displayName} shelves`}>
            <h3 className="font-semibold text-white">Shelves</h3>
            {!shelves.length ? <p className="bms-empty-state">No configured shelves.</p> : shelves.map((shelf) => {
              const shelfChannels = telemetry.channels.filter((channel) => lower(channel.measurement?.equipmentId) === lower(equipment.equipmentId)
                && lower(channel.measurement?.shelfId) === lower(shelf.shelfId));
              return <div key={shelf.shelfId} className="rounded-xl border border-white/10 p-3">
                <h4 className="font-medium text-white">{shelf.displayName}</h4>
                <AlarmState alarm={alarmPresentation(telemetry.alarmPolicies, telemetry.alarmStatuses, "SHELF",
                  shelf.shelfId, telemetry.connection === "connected" && shelfChannels.some((channel) => !!channel.measurement))} />
                <dl className="mt-3 grid gap-3 sm:grid-cols-2">{shelfCapabilities.map((capability) =>
                  <Reading key={capability} capability={capability} channels={shelfChannels} now={telemetry.now} />)}</dl>
              </div>;
            })}
          </section>
          <History tenantId={tenantId} siteId={siteId} operatingMode={operatingMode} equipment={equipment} />
        </BmsCard>;
      })}
    {diagnosticRows.length > 0 && <BmsCard variant="section" className="space-y-3 p-4 sm:p-6">
      <h2 className="text-xl font-semibold text-white">Sensor diagnostics</h2>
      <dl className="grid gap-3 sm:grid-cols-2">{diagnosticRows.map((channel) =>
        <Reading key={channel.channelId} capability={channel.capabilityCode} channels={[channel]} now={telemetry.now} />)}</dl>
    </BmsCard>}
  </div>;
}

export function RefrigerationMonitoring({ tenantId, siteId, operatingMode }: Props) {
  const telemetry = useSiteRefrigerationTelemetry(tenantId, siteId, operatingMode);
  const [view, setView] = useState<"table" | "3d">("table");
  const [graphicsFailed, setGraphicsFailed] = useState(false);
  const [graphicsRevision, setGraphicsRevision] = useState(0);

  useEffect(() => setGraphicsFailed(false), [tenantId, siteId, operatingMode]);
  const graphicsFailure = useCallback(() => {
    setGraphicsFailed(true);
    setView("table");
  }, []);

  function retryGraphics() {
    setGraphicsFailed(false);
    setGraphicsRevision((revision) => revision + 1);
    setView("3d");
  }

  if (telemetry.blocked) return <p role="alert">Refrigeration monitoring is unavailable. Authorization required.</p>;
  if (telemetry.loading && !telemetry.equipment.length) return <BmsCard variant="section" className="p-6">Loading refrigeration monitoring…</BmsCard>;

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-slate-900/80 p-3 shadow-lg">
      <div>
        <p className="text-sm font-semibold text-white">Monitoring view</p>
        <p className="text-xs text-slate-400">The table and digital twin use the same live monitoring session.</p>
      </div>
      <div role="group" aria-label="Refrigeration monitoring view" className="flex rounded-xl border border-white/10 bg-slate-950 p-1">
        <BmsButton type="button" size="sm" variant={view === "table" ? "primary" : "ghost"}
          aria-pressed={view === "table"} onClick={() => setView("table")}>
          <Table2 className="h-4 w-4" /> Table View
        </BmsButton>
        <BmsButton type="button" size="sm" variant={view === "3d" ? "primary" : "ghost"}
          aria-pressed={view === "3d"} onClick={() => setView("3d")}>
          <Box className="h-4 w-4" /> 3D View
        </BmsButton>
      </div>
    </div>
    {graphicsFailed && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-sm text-amber-100" role="alert">
      <span>3D graphics are unavailable. Table View remains active.</span>
      <BmsButton type="button" size="sm" variant="secondary" onClick={retryGraphics}>Retry 3D</BmsButton>
    </div>}
    {view === "3d" ? <RefrigerationThreeView
      key={JSON.stringify([tenantId, siteId, operatingMode, graphicsRevision])}
      tenantId={tenantId} siteId={siteId} operatingMode={operatingMode}
      telemetry={telemetry} onGraphicsFailure={graphicsFailure} />
      : <RefrigerationTableView tenantId={tenantId} siteId={siteId} operatingMode={operatingMode} telemetry={telemetry} />}
  </div>;
}
