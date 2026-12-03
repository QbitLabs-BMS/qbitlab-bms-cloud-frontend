import type { HvacDto, HvacFloorPlanDetailsDto } from "@/api/bms";
import { useEffect } from "react";
import type { HvacLifecycleAction, HvacLifecycleStatus } from "@/types/hvac";
import { hasNavigationRole } from "./siteNavigation";

export function lifecycleActions(status: HvacLifecycleStatus | null | undefined): HvacLifecycleAction[] {
  if (!hasNavigationRole("ROOT_ADMIN", "BMS_ADMIN")) return [];
  if (status === "ACTIVE") return ["deactivate", "decommission"];
  if (status === "INACTIVE") return ["reactivate", "decommission"];
  if (status === "DECOMMISSIONED") return ["recommission"];
  return [];
}

export function canDeleteHvac(protocol?: string | null) {
  return hasNavigationRole("ROOT_ADMIN") ||
    (hasNavigationRole("BMS_ADMIN") && protocol?.trim().toUpperCase() !== "SIMULATOR");
}

export const lifecycleLabels: Record<HvacLifecycleAction, string> = {
  deactivate: "Deactivate HVAC",
  reactivate: "Reactivate HVAC",
  decommission: "Decommission HVAC",
  recommission: "Recommission HVAC",
};

export function lifecycleStatusLabel(status?: HvacLifecycleStatus | null) {
  if (status === "INACTIVE") return "Deactivated";
  return status === "DECOMMISSIONED" ? "Decommissioned" : status === "ACTIVE" ? "Active" : "Lifecycle unavailable";
}

export function withoutLiveReadings<T extends {
  temperature?: number | null; lifecycleStatus?: HvacLifecycleStatus | null;
}>(hvac: T): T {
  return {
    ...hvac, temperature: undefined, setpoint: undefined, onState: undefined,
    fanSpeed: undefined, flowRate: undefined, fault: undefined, telemetryTime: undefined,
    online: undefined, lastSeenAt: undefined,
  };
}

export function mergeFloorPlanHvacs(
  inventory: HvacDto[], details: HvacFloorPlanDetailsDto[], tenantId?: string, siteId?: string,
): HvacDto[] {
  const inScope = (hvac: { tenantId?: string; siteId?: string }) =>
    (!hvac.tenantId || hvac.tenantId === tenantId) && (!hvac.siteId || hvac.siteId === siteId);
  const detailsById = new Map(details.filter(inScope).map(hvac => [hvac.hvacId, hvac]));
  return inventory.filter(hvac => inScope(hvac) && hvac.lifecycleStatus !== "DECOMMISSIONED").map(hvac => {
    const merged = { ...hvac, ...detailsById.get(hvac.hvacId), lifecycleStatus: hvac.lifecycleStatus };
    return merged.lifecycleStatus === "INACTIVE" ? { ...withoutLiveReadings(merged), status: "INACTIVE" } : merged;
  });
}

type OperationFailure = {
  status?: number;
  message?: string;
  body?: { message?: string; code?: string; error?: string; resolution?: string };
};

export function hvacConflictCode(error: unknown) {
  const failure = error as OperationFailure | null;
  return failure?.status === 409 ? failure.body?.code ?? failure.body?.error : undefined;
}

export function hvacOperationError(error: unknown, fallback: string): string {
  const failure = error as OperationFailure | null;
  return [...new Set([
    hvacConflictCode(error), failure?.body?.message || failure?.message || fallback, failure?.body?.resolution,
  ].filter(Boolean))].join("\n");
}

type LifecycleChange = {
  tenantId: string;
  siteId: string;
  hvacIds: string[];
  status: HvacLifecycleStatus | "DELETED";
};

const lifecycleEvent = "qbitlabs:hvac-lifecycle";

export function publishHvacLifecycleChange(change: LifecycleChange) {
  window.dispatchEvent(new CustomEvent(lifecycleEvent, { detail: change }));
}

export function useHvacLifecycleRefresh(
  refresh: (change: LifecycleChange) => void,
  tenantId?: string,
  siteId?: string,
) {
  useEffect(() => {
    function onChange(event: Event) {
      const change = (event as CustomEvent<LifecycleChange>).detail;
      if ((!tenantId || tenantId === change.tenantId) && (!siteId || siteId === change.siteId)) refresh(change);
    }
    window.addEventListener(lifecycleEvent, onChange);
    return () => window.removeEventListener(lifecycleEvent, onChange);
  }, [refresh, tenantId, siteId]);
}
