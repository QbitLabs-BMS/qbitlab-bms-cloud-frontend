import type { HvacDto } from "@/api/bms";
import { equipmentLabels, equipmentSubtype } from "@/utils/hvacEquipment";
import { isFailedHvac } from "@/utils/hvac.utils";
import EquipmentIcon from "./EquipmentIcon";

export default function EquipmentDetails({ hvac, name }: { hvac?: HvacDto; name: string }) {
  const subtype = equipmentSubtype(hvac);
  const failed = isFailedHvac(hvac);
  const seen = hvac?.lastSeenAt;
  const date = seen ? new Date(seen) : undefined;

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
          ["Status", hvac?.status || "—"],
          ["Temperature", hvac?.temperature == null ? "—" : `${hvac.temperature.toFixed(1)}°C`],
          ["Last Seen", date && Number.isFinite(date.getTime()) ? date.toLocaleString() : seen || "—"],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs uppercase tracking-wide text-slate-400">{label}</dt>
            <dd className={label === "Status" && failed ? "font-medium text-rose-300" : "font-medium"}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
