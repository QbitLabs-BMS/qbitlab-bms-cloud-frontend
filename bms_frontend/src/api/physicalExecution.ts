import { keycloak } from "../keycloak";
import { api } from "./http";

export type ExecutionScope = { tenantId: string; siteId: string; edgeControllerId: string };
export type PhysicalExecutionStatus = ExecutionScope & {
  requestedEnabled: boolean;
  backendEligible: boolean;
  eligibilityScope: "BACKEND_PREFLIGHT_ONLY";
  blockingGates: string[];
};
export type PhysicalExecutionSession = ExecutionScope & { generationId: string; credentialEpoch: number };
export type ExecutionAction = "enable" | "disable" | "session";

export function canManagePhysicalExecution() {
  return Boolean(keycloak.authenticated && keycloak.hasRealmRole("ROOT_ADMIN"));
}

function scoped(value: unknown, scope: ExecutionScope): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return Object.entries(scope).every(([key, id]) => row[key] === id);
}
function base(scope: ExecutionScope) {
  if (Object.values(scope).some(id => !id.trim())) throw { status: 404 };
  return `/api/admin/tenants/${encodeURIComponent(scope.tenantId)}/sites/${encodeURIComponent(scope.siteId)}/edge-assignments/${encodeURIComponent(scope.edgeControllerId)}/physical-execution`;
}
function statusResponse(value: unknown, scope: ExecutionScope): PhysicalExecutionStatus {
  if (!scoped(value, scope) || typeof value.requestedEnabled !== "boolean" ||
    typeof value.backendEligible !== "boolean" || value.eligibilityScope !== "BACKEND_PREFLIGHT_ONLY" ||
    !Array.isArray(value.blockingGates) || !value.blockingGates.every(gate => typeof gate === "string")) {
    throw new Error("Invalid physical-execution status.");
  }
  return { ...scope, requestedEnabled: value.requestedEnabled, backendEligible: value.backendEligible,
    eligibilityScope: "BACKEND_PREFLIGHT_ONLY", blockingGates: [...value.blockingGates] };
}
export async function getPhysicalExecutionStatus(scope: ExecutionScope) {
  return statusResponse(await api<unknown>(base(scope), {
    handle403Redirect: false, headers: { "Cache-Control": "no-store" },
  }), scope);
}
export async function setPhysicalExecution(scope: ExecutionScope, enabled: boolean) {
  if (!canManagePhysicalExecution()) throw { status: 403 };
  return statusResponse(await api<unknown>(`${base(scope)}/${enabled ? "enable" : "disable"}`, {
    method: "PUT", handle403Redirect: false,
  }), scope);
}
export async function createPhysicalExecutionSession(scope: ExecutionScope): Promise<PhysicalExecutionSession> {
  if (!canManagePhysicalExecution()) throw { status: 403 };
  const value = await api<unknown>(`${base(scope)}/session`, { method: "POST", handle403Redirect: false });
  if (!scoped(value, scope) || typeof value.generationId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.generationId) ||
    typeof value.credentialEpoch !== "number" || !Number.isSafeInteger(value.credentialEpoch) || value.credentialEpoch <= 0) {
    throw new Error("Invalid physical-execution session.");
  }
  return { ...scope, generationId: value.generationId, credentialEpoch: value.credentialEpoch };
}
export function physicalExecutionError(error: unknown) {
  switch ((error as { status?: number } | null)?.status) {
    case 401: return "Session unauthorized or expired. Sign in again.";
    case 403: return "Not authorized for physical execution on this assignment.";
    case 404: return "Authorized Edge assignment not found. Verify the tenant, site and controller.";
    case 409: return "Physical-execution conflict. Refreshing status; verify the assignment before another action.";
    default: return "Unable to confirm physical-execution state. The action may have taken effect. Do not retry blindly.";
  }
}
