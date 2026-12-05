import { lifecycleStatusLabel } from "@/utils/hvacLifecycle";
import type { HvacDto } from "@/api/bms";
import { equipmentLabels, equipmentSubtype } from "@/utils/hvacEquipment";
import { isFailedHvac } from "@/utils/hvac.utils";
import { readingValue } from "@/utils/hvacPointTelemetry";
import type { EquipmentTelemetry } from "@/hooks/useSiteHvacTelemetry";
import EquipmentIcon from "./EquipmentIcon";

export default function EquipmentDetails({ hvac, name, live, operational = false, location, stale, zone }: {
  hvac?: HvacDto;
  name: string;
  live?: EquipmentTelemetry;
  operational?: boolean;
  location?: string;
  stale?: boolean;
  zone?: string;
}) {
  const subtype = equipmentSubtype(hvac);
  const inactive = hvac?.lifecycleStatus === "INACTIVE";
  const failed = operational ? live?.state === "Faulted" : !inactive && isFailedHvac(hvac);
  const seen = operational ? live?.seen : inactive ? undefined : hvac?.lastSeenAt;
  const date = seen ? new Date(seen) : undefined;
  const status = inactive ? lifecycleStatusLabel("INACTIVE") : operational ? live?.state ?? "Unknown" : hvac?.status || "—";
  const temperature = operational ? live?.temperature ?? "—" : inactive || hvac?.temperature == null ? "—" : `${hvac.temperature.toFixed(1)}°C`;

  return (
    <div className="text-sm text-slate-200">
      <div className="mb-3 flex items-center gap-3">
        <EquipmentIcon subtype={subtype} className="size-8 shrink-0 text-cyan-300" />
        <div className="min-w-0">
          <p className="break-words font-semibold text-white">{name}</p>
          <p className="text-xs text-slate-400">{hvac?.externalDeviceId || hvac?.deviceId || "No device ID"}</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3">
        {[
          ["Equipment", equipmentLabels[subtype]],
          ["Protocol", hvac?.protocol || "—"],
          ["Unit Type", hvac?.unitType || "—"],
          ["Status", status],
          ["Temperature", temperature],
          ...(operational ? [
            ["Placement", stale ? "Stale wall binding · rebind required" : "Placed"],
            ...(location ? [["Floor", location]] : []),
            ...(zone ? [["Equipment zone", zone]] : []),
            ["Setpoint", live?.setpoint == null ? "—" : `${live.setpoint} °C`],
            ["Fan speed", live?.fanSpeed == null ? "—" : `${live.fanSpeed}%`],
            ["Airflow", live?.flowRate == null ? "—" : `${live.flowRate} m³/h`],
            ["Fault", live?.fault == null ? "—" : live.fault ? "Fault reported" : "No fault reported"],
          ] : []),
          ["Last Seen", date && Number.isFinite(date.getTime()) ? date.toLocaleString() : seen || "—"],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs uppercase tracking-wide text-slate-400">{label}</dt>
            <dd className={label === "Status" && failed ? "font-medium text-rose-300" : "font-medium"}>{value}</dd>
          </div>
        ))}
      </dl>
      {!!live?.readings.length && <details className="mt-3">
        <summary className="cursor-pointer text-cyan-200">Additional live readings</summary>
        <dl className="mt-2 grid grid-cols-2 gap-2">
          {live.readings.map(reading => <div key={reading.pointId} className="min-w-0 break-words">
            <dt className="text-xs text-slate-400">{reading.pointKey}</dt>
            <dd>{readingValue(reading)}{reading.engineeringUnit && ` ${reading.engineeringUnit}`}</dd>
          </div>)}
        </dl>
      </details>}
    </div>
  );
}
