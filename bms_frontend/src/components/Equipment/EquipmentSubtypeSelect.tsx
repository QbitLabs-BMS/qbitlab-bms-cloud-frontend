import EquipmentIcon from "./EquipmentIcon";
import { BmsSelect } from "@/components/UI";
import {
  canConfigureEquipment, canSetSubtypeOnCreate, equipmentLabels, equipmentSubtype,
  vrfEquipmentGroups, type EquipmentSubtype,
} from "@/utils/hvacEquipment";

export default function EquipmentSubtypeSelect({ current, unitType, value, onChange, disabled }: {
  current?: EquipmentSubtype | null;
  unitType: string;
  value?: EquipmentSubtype | null;
  onChange: (value: EquipmentSubtype | null | undefined) => void;
  disabled?: boolean;
}) {
  const editing = current !== undefined;
  if (!(editing ? canConfigureEquipment() : canSetSubtypeOnCreate())) return null;

  const selected = value === undefined ? current : value;
  const preview = equipmentSubtype({ visualEquipmentSubtype: selected, unitType });
  const option = (subtype: EquipmentSubtype) => (
    <option key={subtype} value={subtype}>{equipmentLabels[subtype]}</option>
  );

  return (
    <div className="min-w-0 space-y-2">
      <BmsSelect label="Visual equipment subtype" value={value === undefined && current ? "keep" : value ?? ""}
        disabled={disabled} onChange={(event) => {
          const choice = event.target.value;
          onChange(choice === "keep" ? undefined : choice === "" ? (editing ? null : undefined) : choice as EquipmentSubtype);
        }}>
        {current && <option value="keep">Keep current ({equipmentLabels[current]})</option>}
        <option value="">Automatic (from unit type)</option>
        {unitType === "VRF"
          ? Object.entries(vrfEquipmentGroups).map(([label, subtypes]) => (
            <optgroup key={label} label={label}>{subtypes.map(option)}</optgroup>
          ))
          : (Object.keys(equipmentLabels) as EquipmentSubtype[]).map(option)}
      </BmsSelect>
      <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-slate-950/40 px-3 py-2 text-sm text-slate-200">
        <EquipmentIcon subtype={preview} className="size-8 shrink-0 text-cyan-300" />
        <span>{equipmentLabels[preview]}</span>
      </div>
    </div>
  );
}
