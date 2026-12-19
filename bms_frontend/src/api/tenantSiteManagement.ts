import { api } from "./http";

export const moduleCodes = ["HVAC", "REFRIGERATION"] as const;
export type ModuleCode = (typeof moduleCodes)[number];
export type AssignmentState = "ENABLED" | "DISABLED";
export type EffectiveModuleState =
  | "ENABLED"
  | "TENANT_INACTIVE"
  | "SITE_INACTIVE"
  | "TENANT_MODULE_NOT_ASSIGNED"
  | "TENANT_MODULE_DISABLED"
  | "SITE_MODULE_NOT_ASSIGNED"
  | "SITE_MODULE_DISABLED";

export type ModuleProfile = {
  tenantId: string;
  siteId: string | null;
  modules: ModuleCode[];
  effectiveModuleStates: Record<ModuleCode, EffectiveModuleState>;
  permittedActions: string[];
};

export type LifecycleProfile = {
  tenantId: string;
  siteId: string | null;
  lifecycleStatus: "ACTIVE" | "INACTIVE";
  moduleAssignmentStates: Record<ModuleCode, AssignmentState | null>;
  effectiveModuleStates: Record<ModuleCode, EffectiveModuleState>;
  permittedActions: string[];
};

export type DeletionEligibility = {
  tenantId: string;
  siteId: string | null;
  dependencyFree: boolean;
  deletionAvailable: boolean;
  blockerCodes: string[];
};

export type TenantProfile = {
  tenantId: string;
  name: string;
  country: string;
  addressLine1: string;
  city: string;
  postcode: string;
  moduleProfile: ModuleProfile;
};

export type SiteProfile = {
  siteId: string;
  tenantId: string;
  siteName: string;
  addressLine1: string;
  city: string;
  postcode: string;
  timezone: string;
  moduleProfile: ModuleProfile;
};

export type ManagementScope = { tenantId: string; siteId?: string };

const segment = encodeURIComponent;
const base = ({ tenantId, siteId }: ManagementScope) =>
  `/api/tenants/${segment(tenantId)}${siteId ? `/sites/${segment(siteId)}` : ""}`;

export const tenantSiteManagementApi = {
  getTenantProfile: (tenantId: string, signal?: AbortSignal) =>
    api<TenantProfile>(`/api/tenants/${segment(tenantId)}/profile`, { signal, handle403Redirect: false }),

  getSiteProfile: (tenantId: string, siteId: string, signal?: AbortSignal) =>
    api<SiteProfile>(`${base({ tenantId, siteId })}/profile`, { signal, handle403Redirect: false }),

  getLifecycle: (scope: ManagementScope, signal?: AbortSignal) =>
    api<LifecycleProfile>(`${base(scope)}/lifecycle`, { signal, handle403Redirect: false }),

  setLifecycle: (scope: ManagementScope, status: "ACTIVE" | "INACTIVE") =>
    api<LifecycleProfile>(`${base(scope)}/lifecycle`, {
      method: "PUT", body: JSON.stringify({ status }), handle403Redirect: false,
    }),

  addModule: (scope: ManagementScope, moduleCode: ModuleCode) =>
    api<ModuleProfile>(`${base(scope)}/modules/${moduleCode}`, {
      method: "PUT", handle403Redirect: false,
    }),

  setModuleState: (scope: ManagementScope, moduleCode: ModuleCode, state: AssignmentState) =>
    api<LifecycleProfile>(`${base(scope)}/modules/${moduleCode}/state`, {
      method: "PUT", body: JSON.stringify({ state }), handle403Redirect: false,
    }),

  getDeletionEligibility: (scope: ManagementScope, signal?: AbortSignal) =>
    api<DeletionEligibility>(`${base(scope)}/deletion-eligibility`, {
      signal, handle403Redirect: false,
    }),

  delete: (scope: ManagementScope) => api<void>(base(scope), {
    method: "DELETE", expectedStatus: 204, handle403Redirect: false,
  }),
};

export function isModuleEffective(profile: Pick<ModuleProfile, "effectiveModuleStates">, code: ModuleCode) {
  return profile.effectiveModuleStates[code] === "ENABLED";
}

export function apiErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object") return "The request failed.";
  const value = error as { status?: number; message?: string; body?: unknown };
  const body = value.body && typeof value.body === "object"
    ? value.body as { code?: string; blockerCodes?: string[] }
    : undefined;
  if (value.status === 409) {
    const blockers = body?.blockerCodes?.length
      ? `: ${body.blockerCodes.join(", ")}`
      : value.message && !value.message.startsWith("Request failed") ? `: ${value.message}` : "";
    return `The operation is blocked by current dependencies${blockers}.`;
  }
  if (value.status === 503) {
    return `Deletion eligibility could not be verified because a required service is unavailable${body?.code ? ` (${body.code})` : ""}.`;
  }
  if (value.status === 403) return "You are not authorized to perform this operation.";
  return value.message || "The request failed.";
}
