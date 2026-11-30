import { BmsSelect } from "@/components/UI";
import { canConfigureEquipment, canSetSubtypeOnCreate, equipmentLabels, type EquipmentSubtype } from "@/utils/hvacEquipment";

export default function EquipmentSubtypeSelect({ current, value, onChange, disabled }: {
  current?: EquipmentSubtype;
  value?: EquipmentSubtype | null;
  onChange: (value: EquipmentSubtype | null | undefined) => void;
  disabled?: boolean;
}) {
  if (!(current ? canConfigureEquipment() : canSetSubtypeOnCreate())) return null;

  return (
    <BmsSelect label="Visual equipment subtype" value={value === undefined && current ? "keep" : value ?? ""}
      disabled={disabled} onChange={(event) => {
        const option = event.target.value;
        onChange(option === "keep" ? undefined : option === "" ? (current ? null : undefined) : option as EquipmentSubtype);
      }}>
      {current && <option value="keep">Keep current ({equipmentLabels[current]})</option>}
      <option value="">Automatic (from unit type)</option>
      {Object.entries(equipmentLabels).map(([subtype, label]) => <option key={subtype} value={subtype}>{label}</option>)}
    </BmsSelect>
  );
}
