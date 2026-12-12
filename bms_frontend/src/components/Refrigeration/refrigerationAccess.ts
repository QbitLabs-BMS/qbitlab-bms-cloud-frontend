import { useEffect, useState } from "react";
import type { Page, SiteDto, TenantDto } from "@/api/bms";
import { api } from "@/api/http";
import { keycloak, onSessionLoss } from "@/keycloak";

const managementRoles = [
  "ROOT_ADMIN",
  "BMS_ADMIN",
  "ADMIN",
  "TECHNICIAN",
];

export const refrigerationRoles = [
  ...managementRoles,
  "FACILITY_MANAGER",
  "SITE_MANAGER",
];

export function canManageRefrigeration() {
  return keycloak.authenticated && Boolean(keycloak.subject)
    && managementRoles.some((role) => keycloak.hasRealmRole(role));
}

export const refrigerationTenantsPath = "/refrigeration/tenants";

export function refrigerationSitesPath(tenantId: string) {
  return `${refrigerationTenantsPath}/${encodeURIComponent(tenantId)}/sites`;
}

export function useRefrigerationSession() {
  const subject = keycloak.subject;
  const [lostSubject, setLostSubject] = useState<string | null>(null);

  useEffect(() => onSessionLoss(() => setLostSubject(subject ?? "")), [subject]);

  return keycloak.authenticated && lostSubject !== (subject ?? "")
    ? subject ?? ""
    : null;
}

export function isRefrigerationAccessDenied(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error
    && (error.status === 401 || error.status === 403);
}

type RefrigerationTenant = Pick<TenantDto, "tenantId" | "name">;

export async function loadRefrigerationTenants(signal: AbortSignal) {
  const tenants: RefrigerationTenant[] = [];
  const size = 50;
  let totalPages = 1;

  for (let page = 0; page < totalPages; page += 1) {
    signal.throwIfAborted();
    const result = await api<Page<RefrigerationTenant>>(
      `/api/refrigeration/tenants?page=${page}&size=${size}`,
      { signal, handle403Redirect: false },
    );
    tenants.push(...result.content);
    totalPages = result.totalPages;
  }

  return tenants;
}

export function loadRefrigerationSites(tenantId: string, signal: AbortSignal) {
  return api<SiteDto[]>(
    `/api/refrigeration/tenants/${encodeURIComponent(tenantId)}/sites`,
    { signal, handle403Redirect: false },
  );
}
