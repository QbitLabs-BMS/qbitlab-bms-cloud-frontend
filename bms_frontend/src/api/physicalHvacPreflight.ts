import { keycloak } from "@/keycloak";
import { api } from "./http";

export type PhysicalPreflightScope = { tenantId: string; siteId: string; hvacId: string };
export type PhysicalPreflightRequest =
  | { commandType: "SET_ON_OFF"; value: boolean }
  | { commandType: "SET_SETPOINT" | "SET_FAN_SPEED"; value: number }
  | { commandType: "SET_VENDOR_POINT"; value: number; physicalPointId: string };
export type PhysicalPreflightResponse = {
  eligible: boolean;
  physicalPointId: string | null;
  minValue: number | null;
  maxValue: number | null;
  engineeringUnit: string | null;
  blockingReasons: string[];
  advisory: true;
  equipmentReadinessEstablished: false;
};

// Preflight is advisory and never establishes physical equipment readiness.
export async function preflightPhysicalHvacCommand(
  scope: PhysicalPreflightScope, request: PhysicalPreflightRequest,
): Promise<PhysicalPreflightResponse> {
  if (!keycloak.authenticated || !(keycloak.hasRealmRole("ADMIN") || keycloak.hasRealmRole("BMS_ADMIN"))) {
    throw { status: 403, message: "Physical preflight is not authorized." };
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (Object.values(scope).some(id => !id.trim()) ||
    !(request.commandType === "SET_ON_OFF" && typeof request.value === "boolean" ||
      (request.commandType === "SET_SETPOINT" || request.commandType === "SET_FAN_SPEED" || request.commandType === "SET_VENDOR_POINT") && typeof request.value === "number" && Number.isFinite(request.value) && (request.commandType !== "SET_VENDOR_POINT" || typeof request.physicalPointId === "string" && uuid.test(request.physicalPointId)))) {
    throw new Error("Invalid physical preflight request.");
  }
  const result = await api<unknown>(
    `/api/admin/tenants/${encodeURIComponent(scope.tenantId)}/sites/${encodeURIComponent(scope.siteId)}/hvacs/${encodeURIComponent(scope.hvacId)}/physical/commands/preflight`,
    { method: "POST", handle403Redirect: false, headers: { "Cache-Control": "no-store" },
      body: JSON.stringify({ commandType: request.commandType, value: request.value,
        ...(request.commandType === "SET_VENDOR_POINT" ? { physicalPointId: request.physicalPointId } : {}) }) },
  ).catch((error: unknown) => {
    const status = (error as { status?: number } | null)?.status;
    throw { status, message: status === 401 ? "Session unauthorized or expired."
      : status === 403 ? "Physical preflight is not authorized."
      : status === 409 ? "Physical preflight conflicts with current state. Review before another action."
      : "Physical preflight could not be confirmed. No command was submitted." };
  });
  if (!result || typeof result !== "object") throw new Error("Invalid physical preflight response.");
  const row = result as Record<string, unknown>;
  const finiteOrNull = (value: unknown): value is number | null => value === null || typeof value === "number" && Number.isFinite(value);
  if (typeof row.eligible !== "boolean" ||
    !(row.physicalPointId === null || typeof row.physicalPointId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.physicalPointId)) ||
    !finiteOrNull(row.minValue) || !finiteOrNull(row.maxValue) ||
    row.minValue !== null && row.maxValue !== null && row.minValue > row.maxValue ||
    !(row.engineeringUnit === null || typeof row.engineeringUnit === "string") ||
    !Array.isArray(row.blockingReasons) || !row.blockingReasons.every(reason => typeof reason === "string") || row.advisory !== true || row.equipmentReadinessEstablished !== false ||
    row.eligible && (row.blockingReasons.length > 0 || request.commandType !== "SET_ON_OFF" &&
      (row.physicalPointId === null || request.commandType === "SET_VENDOR_POINT" && row.physicalPointId !== request.physicalPointId || row.minValue !== null && request.value < row.minValue || row.maxValue !== null && request.value > row.maxValue))) {
    throw new Error("Invalid physical preflight response.");
  }
  return { eligible: row.eligible, physicalPointId: row.physicalPointId, minValue: row.minValue,
    maxValue: row.maxValue, engineeringUnit: row.engineeringUnit, blockingReasons: [...row.blockingReasons],
    advisory: true, equipmentReadinessEstablished: false };
}
