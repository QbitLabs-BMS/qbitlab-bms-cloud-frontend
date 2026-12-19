import type { ModuleCode } from "@/api/tenantSiteManagement";

const labels: Record<ModuleCode, string> = {
  HVAC: "HVAC",
  REFRIGERATION: "Refrigeration",
};

type Props = {
  value: ModuleCode[];
  allowed?: ModuleCode[];
  disabled?: boolean;
  onChange: (modules: ModuleCode[]) => void;
};

export default function ModuleSelection({ value, allowed = ["HVAC", "REFRIGERATION"], disabled, onChange }: Props) {
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-sm font-medium text-slate-200">Modules</legend>
      <p className="text-xs text-slate-400">Select at least one module for this record.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {allowed.map((code) => (
          <label key={code} className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/4 px-4 py-3 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={value.includes(code)}
              onChange={(event) => onChange(event.target.checked
                ? [...value, code]
                : value.filter((item) => item !== code))}
              className="h-4 w-4 accent-cyan-400"
            />
            {labels[code]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
