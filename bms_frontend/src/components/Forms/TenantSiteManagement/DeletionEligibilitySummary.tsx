import type { DeletionEligibility } from "@/api/tenantSiteManagement";

type Props = {
  eligibility: DeletionEligibility | null;
  error: string | null;
  loading: boolean;
  canInactivate: boolean;
  entityLabel: "tenant" | "site";
};

const dependencyDescriptions: Record<string, { group: string; description: string }> = {
  PRIMARY_BMS_NOTIFICATIONS: { group: "Building operations", description: "Building notifications still depend on this record." },
  PRIMARY_ENERGY_METERS: { group: "Building operations", description: "Energy meters still depend on this record." },
  PRIMARY_BUILDINGS: { group: "Building configuration", description: "Buildings are still configured under this record." },
  PRIMARY_BUILDING_LEVELS: { group: "Building configuration", description: "Building levels are still configured under this record." },
  PRIMARY_FLOOR_PLANS: { group: "Building configuration", description: "Floor plans are still configured under this record." },
  PRIMARY_HVACS: { group: "HVAC and controllers", description: "HVAC equipment still depends on this record." },
  PRIMARY_EDGE_SITE_ASSIGNMENTS: { group: "HVAC and controllers", description: "Edge Controller site assignments still depend on this record." },
};

function validEligibility(value: DeletionEligibility | null): value is DeletionEligibility {
  return Boolean(value && typeof value.deletionAvailable === "boolean" && typeof value.dependencyFree === "boolean"
    && Array.isArray(value.blockerCodes) && value.blockerCodes.every((code) => typeof code === "string" && code.length > 0));
}

export default function DeletionEligibilitySummary({ eligibility, error, loading, canInactivate, entityLabel }: Props) {
  const valid = validEligibility(eligibility);
  const available = valid && eligibility.deletionAvailable && eligibility.dependencyFree && eligibility.blockerCodes.length === 0;
  const contradictory = valid && ((eligibility.deletionAvailable && !eligibility.dependencyFree)
    || (eligibility.dependencyFree && eligibility.blockerCodes.length > 0)
    || (eligibility.deletionAvailable && eligibility.blockerCodes.length > 0));
  const blocked = valid && !contradictory && !available;
  const groups = new Map<string, string[]>();

  if (blocked) {
    for (const code of eligibility.blockerCodes) {
      const known = dependencyDescriptions[code];
      const group = known?.group ?? "Other dependencies";
      const description = known?.description ?? `Unrecognized dependency: ${code}`;
      groups.set(group, [...(groups.get(group) ?? []), description]);
    }
  }

  return <section className="rounded-2xl border border-white/10 bg-white/4 p-4">
    <h3 className="font-semibold text-white">Permanent deletion eligibility</h3>
    {loading && !eligibility && !error ? <p className="mt-2 text-sm text-slate-400">Checking eligibility…</p>
      : error || !valid || contradictory ? <div className="mt-2 space-y-2 text-sm text-amber-200">
        <p className="font-semibold">Unable to verify permanent deletion.</p>
        <p>{error ?? "The eligibility response was missing or inconsistent. Permanent deletion remains unavailable."}</p>
      </div>
        : available ? <div className="mt-2 space-y-1 text-sm text-emerald-200">
          <p className="font-semibold">Permanent deletion is available.</p>
          <p>The backend reports no remaining protected dependencies. Deletion still requires permission and explicit confirmation.</p>
        </div>
          : <div className="mt-2 space-y-3 text-sm text-amber-200">
            <div><p className="font-semibold">Permanent deletion is blocked.</p>
              <p>{eligibility.blockerCodes.length
                ? "Remove or reassign the dependencies below before trying again."
                : "The backend reports that dependencies or policy conditions still prevent deletion."}</p></div>
            {[...groups].map(([group, descriptions]) => <div key={group}>
              <p className="font-medium text-amber-100">{group}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">{descriptions.map((description, index) =>
                <li key={`${description}-${index}`}>{description}</li>)}</ul>
            </div>)}
            {canInactivate && <p>As an alternative, you can inactivate this {entityLabel} while its dependencies are reviewed.</p>}
            {eligibility.blockerCodes.length > 0 && <details className="text-slate-300">
              <summary className="w-fit cursor-pointer">Technical dependency identifiers</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5">{eligibility.blockerCodes.map((code, index) =>
                <li key={`${code}-${index}`}><code>{code}</code></li>)}</ul>
            </details>}
          </div>}
  </section>;
}
