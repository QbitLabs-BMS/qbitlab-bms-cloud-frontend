import type { AlarmPolicy, RefrigerationAlarmStatus } from "@/api/refrigeration";

export type AlarmPresentation = { severity: "NORMAL" | "WARNING" | "CRITICAL" | null;
  availability: "AVAILABLE" | "UNAVAILABLE" | null; color: string };

const colors = { NORMAL: "#22c55e", WARNING: "#f59e0b", CRITICAL: "#ef4444",
  unavailable: "#64748b", unbounded: "#22d3ee" } as const;
const rank = { NORMAL: 0, WARNING: 1, CRITICAL: 2 } as const;

export function alarmPresentation(policies: readonly AlarmPolicy[] | undefined,
  statuses: readonly RefrigerationAlarmStatus[] | undefined, scope: "EQUIPMENT" | "SHELF",
  targetId: string, freshReading: boolean): AlarmPresentation {
  if (!policies || !statuses) return { severity: null, availability: null, color: colors.unavailable };
  const relevant = policies.filter((policy) => policy.enabled && policy.scopeType === scope
    && policy.targetId.toLowerCase() === targetId.toLowerCase());
  if (!relevant.length) return { severity: null, availability: freshReading ? "AVAILABLE" : "UNAVAILABLE",
    color: freshReading ? colors.unbounded : colors.unavailable };
  const byId = new Map(statuses.map((status) => [status.policyId.toLowerCase(), status]));
  const evaluated = relevant.map((policy) => byId.get(policy.policyId.toLowerCase()));
  const active = evaluated.filter((status) => status?.severity === "WARNING" || status?.severity === "CRITICAL")
    .sort((a, b) => rank[b!.severity] - rank[a!.severity])[0];
  if (active) return { severity: active.severity, availability: active.availability, color: colors[active.severity] };
  if (evaluated.some((status) => !status || status.availability !== "AVAILABLE"))
    return { severity: null, availability: "UNAVAILABLE", color: colors.unavailable };
  return { severity: "NORMAL", availability: "AVAILABLE", color: colors.NORMAL };
}
