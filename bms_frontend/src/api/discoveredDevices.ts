import { keycloak } from "../keycloak";
import { api } from "./http";

export function canManageDiscoveredDevices() {
  return Boolean(keycloak.authenticated && (keycloak.hasRealmRole("ROOT_ADMIN") || keycloak.hasRealmRole("ADMIN")));
}
export type DiscoveredDeviceMetadataUpdate = {
  adminDisplayName: string | null;
  adminDescription: string | null;
  expectedMetadataVersion: number;
};
function recordPath(tenantId: string, siteId: string, deviceId: string, version: number) {
  if (!canManageDiscoveredDevices()) throw { status: 403 };
  if (!tenantId || !siteId || !deviceId) throw { status: 404 };
  if (!Number.isSafeInteger(version) || version < 0) throw { status: 400 };
  return `/api/admin/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/hvac-device-mapping/discovered-devices/${encodeURIComponent(deviceId)}`;
}
export async function updateDiscoveredDevice(tenantId: string, siteId: string, deviceId: string, metadata: DiscoveredDeviceMetadataUpdate) {
  const path = recordPath(tenantId, siteId, deviceId, metadata.expectedMetadataVersion);
  await api<void>(path, { method: "PUT", handle403Redirect: false, body: JSON.stringify({
    adminDisplayName: metadata.adminDisplayName, adminDescription: metadata.adminDescription,
    expectedMetadataVersion: metadata.expectedMetadataVersion,
  }) });
}
export async function deleteDiscoveredDevice(tenantId: string, siteId: string, deviceId: string, version: number) {
  const path = recordPath(tenantId, siteId, deviceId, version);
  await api<void>(`${path}?${new URLSearchParams({ expectedMetadataVersion: String(version) })}`, { method: "DELETE", handle403Redirect: false });
}
export function discoveredDeviceError(error: unknown) {
  switch ((error as { status?: number } | null)?.status) {
    case 400: return "Invalid administrator metadata or metadata version. Check the values and refresh the record.";
    case 401: return "Your session is unauthorized or expired. Sign in again.";
    case 403: return "You are not authorized to manage discovered devices for this tenant and site.";
    case 404: return "The discovered device was not found in this tenant and site. Refresh the records.";
    case 409: return "The record changed or has protected dependencies, such as an HVAC mapping. Refresh and review before trying again. No automatic retry was made.";
    default: return "Unable to confirm the change. Refresh the records before trying again.";
  }
}
