import { keycloak } from "../keycloak";
import { api } from "./http";

export function canManageProductionSite() {
  return Boolean(keycloak.authenticated && (
    keycloak.hasRealmRole("ROOT_ADMIN") || keycloak.hasRealmRole("ADMIN")
  ));
}

export async function setProductionSite(tenantId: string, siteId: string, edgeControllerId: string) {
  if (!canManageProductionSite()) throw { status: 403 };
  if (!tenantId || !siteId || !edgeControllerId) throw { status: 404 };
  await api<void>(
    `/api/admin/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/edge-assignments/${encodeURIComponent(edgeControllerId)}/production-site`,
    { method: "PUT", handle403Redirect: false },
  );
}

export function productionSiteError(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  switch (status) {
    case 401: return "Your session is unauthorized or has expired. Sign in again before selecting a PRODUCTION site.";
    case 403: return "You are not authorized to select a PRODUCTION site for this tenant and controller.";
    case 404: return "The tenant, site, controller, or authorized edge assignment was not found. Refresh and verify the assignment.";
    case 409: return "The PRODUCTION site could not be selected because the assignment or controller state conflicts with this change. Refresh and verify the assignment before trying again.";
    default: return "Unable to confirm the PRODUCTION site change. Refresh and verify the current selection before trying again.";
  }
}
