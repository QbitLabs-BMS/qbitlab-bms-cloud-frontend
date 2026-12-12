import { api } from "./http";

export type RefrigerationEquipment = {
  equipmentId: string;
  tenantId: string;
  siteId: string;
  displayName: string;
  category: "FREEZER" | "REFRIGERATOR" | "COLD_ROOM";
  lifecycleStatus: "ACTIVE" | "INACTIVE" | "DECOMMISSIONED";
};

export async function loadRefrigerationEquipment(
  tenantId: string,
  siteId: string,
  signal: AbortSignal,
) {
  const equipment = await api<RefrigerationEquipment[]>(
    `/api/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/refrigeration/equipment?includeDecommissioned=false`,
    { signal, handle403Redirect: false },
  );
  signal.throwIfAborted();

  const tenant = tenantId.toLowerCase();
  const site = siteId.toLowerCase();
  if (!Array.isArray(equipment) || equipment.some((item) =>
    item?.tenantId?.toLowerCase() !== tenant || item.siteId?.toLowerCase() !== site,
  )) {
    throw new Error("Invalid refrigeration inventory response.");
  }

  return equipment.filter((item) => item.lifecycleStatus !== "DECOMMISSIONED");
}

export function isRefrigerationDisabled(error: unknown) {
  if (typeof error !== "object" || error === null || !("status" in error)
    || error.status !== 503 || !("body" in error)) return false;

  const { body } = error;
  return typeof body === "object" && body !== null && "code" in body
    && body.code === "REFRIGERATION_DISABLED";
}
