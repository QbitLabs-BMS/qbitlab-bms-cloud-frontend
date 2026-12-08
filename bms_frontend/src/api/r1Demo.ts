import { keycloak } from "../keycloak";
import { api } from "./http";

export type R1State = {
  edgeControllerId: string;
  edgeKey: string;
  epoch: number;
  mode: string;
  gateState: string;
  activationId: string | null;
};
export type R1DemoCommand =
  | { commandType: "SET_ON_OFF"; payload: { value: boolean } }
  | { commandType: "SET_SETPOINT"; payload: { value: number } }
  | { commandType: "RESTART_HVAC" | "SIMULATE_FAULT" | "CLEAR_FAULT"; payload: Record<string, never> };
export type R1DemoResult = {
  commandId: string;
  activationId: string;
  executionDeadlineUtc: string;
  status: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}
function requireRoot() {
  if (!keycloak.authenticated || !keycloak.hasRealmRole("ROOT_ADMIN")) {
    throw new Error("R1 DEMO requires ROOT_ADMIN.");
  }
}
function base(tenantId: string, siteId: string) {
  return `/api/admin/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}`;
}
export async function requestR1State(tenantId: string, siteId: string, action: "state" | "demo/activate" | "demo/close" = "state"): Promise<R1State> {
  requireRoot();
  try {
    const data = await api<R1State>(`${base(tenantId, siteId)}/edge-controller/r1-credential/${action}`, {
      method: action === "state" ? "GET" : "POST", requireHttps: true, handle403Redirect: false,
    });
    if (!data || !isUuid(data.edgeControllerId) || typeof data.edgeKey !== "string" ||
        !Number.isSafeInteger(data.epoch) || data.epoch < 1 || typeof data.mode !== "string" ||
        typeof data.gateState !== "string" || !(data.activationId == null || isUuid(data.activationId))) throw new Error();
    if (action === "demo/activate" && (data.mode !== "DEMO" || data.gateState !== "OPEN" || !isUuid(data.activationId))) throw new Error();
    if (action === "demo/close" && (data.gateState !== "CLOSED" || data.activationId != null)) throw new Error();
    // Select only state fields; never retain unexpected credential material.
    return { edgeControllerId: data.edgeControllerId, edgeKey: data.edgeKey, epoch: data.epoch,
      mode: data.mode, gateState: data.gateState, activationId: data.activationId ?? null };
  } catch {
    throw new Error("R1 DEMO state could not be confirmed. No automatic retry of activation or closure; verify state before another action.");
  }
}
export function isDemoOpen(state: R1State | null, controllerId: string): state is R1State {
  return !!state && state.edgeControllerId === controllerId && state.mode === "DEMO" && state.gateState === "OPEN" && isUuid(state.activationId);
}
export async function createR1DemoCommand(tenantId: string, siteId: string,
  request: R1DemoCommand & { activationId: string; hvacId: string }): Promise<R1DemoResult> {
  requireRoot();
  if (!isUuid(request.activationId) || !isUuid(request.hvacId) ||
      !(request.commandType === "SET_ON_OFF" && typeof request.payload.value === "boolean" ||
        request.commandType === "SET_SETPOINT" && Number.isFinite(request.payload.value) && request.payload.value >= 16 && request.payload.value <= 30 ||
        ["RESTART_HVAC", "SIMULATE_FAULT", "CLEAR_FAULT"].includes(request.commandType) &&
          Object.keys(request.payload).length === 0)) {
    throw new Error("Invalid R1 DEMO command.");
  }
  const executionDeadlineUtc = new Date(Date.now() + (request.commandType === "RESTART_HVAC" ? 60_000 : 120_000)).toISOString();
  try {
    const data = await api<R1DemoResult>(`${base(tenantId, siteId)}/r1-demo-commands`, {
      method: "POST", requireHttps: true, handle403Redirect: false,
      body: JSON.stringify({ activationId: request.activationId, hvacId: request.hvacId,
        commandType: request.commandType, payload: request.payload, executionDeadlineUtc }),
    });
    if (!data || !isUuid(data.commandId) || data.activationId !== request.activationId ||
        typeof data.status !== "string" || !data.status || typeof data.executionDeadlineUtc !== "string" ||
        Date.parse(data.executionDeadlineUtc) !== Date.parse(executionDeadlineUtc)) throw new Error();
    return { commandId: data.commandId, activationId: data.activationId, executionDeadlineUtc: data.executionDeadlineUtc, status: data.status };
  } catch {
    throw new Error("R1 DEMO command could not be confirmed. It may have been accepted. Check history; do not retry blindly.");
  }
}
