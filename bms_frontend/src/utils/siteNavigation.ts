import { keycloak } from "@/keycloak";

// These role lists mirror existing routes; they do not imply role inheritance.
export function hasNavigationRole(...roles: string[]): boolean {
  return Boolean(keycloak.authenticated && roles.some((role) => keycloak.hasRealmRole(role)));
}

export function navigationFallback() {
  return hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER", "TECHNICIAN")
    ? { path: "/dashboard", label: "Back to Dashboard" }
    : { path: "/access-denied", label: "Access information" };
}

export function sitesParent(tenantId: string, admin = false) {
  if (admin && hasNavigationRole("ADMIN", "BMS_ADMIN")) {
    return { path: `/admin/tenants/query/${tenantId}/sites`, label: "Back to Sites" };
  }
  if (hasNavigationRole("ADMIN", "BMS_ADMIN", "TECHNICIAN")) {
    return { path: `/user/tenants/${tenantId}/sites`, label: "Back to Sites" };
  }
  return navigationFallback();
}

export function hvacReturn(tenantId: string, siteId: string, hvacId: string, requested?: string | null) {
  const query = hvacId ? `?hvacId=${encodeURIComponent(hvacId)}` : "";
  const candidates = [
    { path: `/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs`, label: "Back to HVAC Units", allowed: hasNavigationRole("ADMIN", "BMS_ADMIN") },
    { path: `/user/tenants/${tenantId}/sites/${siteId}/hvacs`, label: "Back to HVAC Details", allowed: hasNavigationRole("ADMIN", "BMS_ADMIN", "TECHNICIAN") },
    { path: `/admin/tenants/${tenantId}/sites/${siteId}/hvac-device-mapping`, label: "Back to Device Mapping", allowed: hasNavigationRole("ADMIN", "BMS_ADMIN") },
  ];
  // Only exact, same-scope destinations are accepted; no arbitrary redirects,
  // query strings, origins, or another HVAC's selection are forwarded.
  const requestedParent = candidates.find((candidate) => candidate.allowed &&
    (requested === candidate.path || requested === `${candidate.path}${query}`));
  const parent = requestedParent ?? candidates.find((candidate) => candidate.allowed && candidate.path.startsWith("/user/"));
  if (!parent) return navigationFallback();
  return { path: parent.path + (parent.path.endsWith("/hvacs") ? query : ""), label: parent.label };
}
