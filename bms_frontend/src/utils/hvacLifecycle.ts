import type { HvacLifecycleAction, HvacLifecycleStatus } from "@/types/hvac";
import { hasNavigationRole } from "./siteNavigation";

export function lifecycleActions(status: HvacLifecycleStatus | null | undefined, protocol?: string | null): HvacLifecycleAction[] {
  if (!hasNavigationRole("ROOT_ADMIN", "BMS_ADMIN") ||
      protocol?.trim().toUpperCase() === "SIMULATOR" && !hasNavigationRole("ROOT_ADMIN")) return [];
  if (status === "ACTIVE") return ["deactivate", "decommission"];
  if (status === "INACTIVE") return ["reactivate", "decommission"];
  return [];
}

export const lifecycleLabels: Record<HvacLifecycleAction, string> = {
  deactivate: "Deactivate HVAC", reactivate: "Reactivate HVAC", decommission: "Decommission HVAC",
};

type OperationFailure = {
  status?: number;
  message?: string;
  body?: { message?: string; code?: string; error?: string };
};

export function hvacConflictCode(error: unknown) {
  const failure = error as OperationFailure | null;
  return failure?.status === 409 ? failure.body?.code ?? failure.body?.error : undefined;
}

export function hvacOperationError(error: unknown, fallback: string): string {
  const failure = error as OperationFailure | null;
  const message = failure?.body?.message || failure?.message || fallback;
  const code = hvacConflictCode(error);
  const detail = code && !message.includes(code) ? `${code}: ${message}` : message;
  if (failure?.status !== 409 || code === "POINT_MAPPING_EXISTS") return detail;
  return `${detail} If command authority is outstanding, wait until the command execution deadline has passed, refresh, and retry manually.`;
}
