import { api } from "./http";

export type ManufacturerPointRequest = {
  pointKey: string;
  displayName: string;
  manufacturerRef: string | null;
  manufacturerMetadata: Record<string, unknown> | null;
  description: string | null;
  engineeringUnit?: string | null;
  protocolRef: string;
  dataType: string;
  scaleFactor: number | null;
  valueOffset: number | null;
  byteOrder: "big" | "little" | null;
  wordOrder: "big" | "little" | null;
  readable: boolean | null;
  writable: boolean | null;
  minValue: number | null;
  maxValue: number | null;
  enabled: boolean | null;
};
export type ManufacturerPoint = ManufacturerPointRequest & { id: string };
export type PointScope = { tenantId: string; siteId: string; hvacId: string };
const path = ({ tenantId, siteId, hvacId }: PointScope) =>
  `/api/admin/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/hvacs/${encodeURIComponent(hvacId)}/point-mapping/points`;
const options = { handle403Redirect: false };
export const HvacManufacturerPointsApi = {
  list: (scope: PointScope) => api<ManufacturerPoint[]>(path(scope), options),
  create: (scope: PointScope, body: ManufacturerPointRequest) =>
    api<ManufacturerPoint>(path(scope), { ...options, method: "POST", body: JSON.stringify(body) }),
  replace: (scope: PointScope, id: string, body: ManufacturerPointRequest) =>
    api<ManufacturerPoint>(`${path(scope)}/${encodeURIComponent(id)}`, { ...options, method: "PUT", body: JSON.stringify(body) }),
  delete: (scope: PointScope, id: string) =>
    api<void>(`${path(scope)}/${encodeURIComponent(id)}`, { ...options, method: "DELETE" }),
};

export function manufacturerPointError(error: unknown): string {
  const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
  const messages: Record<number, string> = {
    400: "Invalid point configuration or overlapping point. Review the values.",
    401: "Authentication required. Sign in again.",
    403: "You are not authorized to access or modify these points.",
    404: "The HVAC, parent mapping or point no longer exists. Refresh the mapping.",
    409: "Mapping version changed. Refresh and review before saving again.",
  };
  const fallback = messages[status] ?? "Point request failed. Refresh and try again.";
  // Render validation messages as plain text; never interpolate HTML.
  if ((status === 400 || status === 409 || status === 422) && error && typeof error === "object") {
    const failure = error as { message?: unknown; body?: { message?: unknown; errors?: unknown } };
    const detail = failure.body?.message ?? failure.message;
    const fields = failure.body?.errors;
    const details = [typeof detail === "string" ? detail : "", fields && typeof fields === "object" ? JSON.stringify(fields) : ""].filter(Boolean).join(" · ");
    return details ? `${fallback} ${details}` : fallback;
  }
  return fallback;
}
