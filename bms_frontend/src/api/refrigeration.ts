import { api } from "./http";

export type RefrigerationLifecycle = "ACTIVE" | "INACTIVE" | "DECOMMISSIONED";
export type RefrigerationCategory = "FREEZER" | "REFRIGERATOR" | "COLD_ROOM";
export type RefrigerationLifecycleAction = "activate" | "deactivate" | "decommission";

export type RefrigerationEquipment = {
  equipmentId: string;
  tenantId: string;
  siteId: string;
  displayName: string;
  category: RefrigerationCategory;
  lifecycleStatus: RefrigerationLifecycle;
};

export type RefrigerationShelf = {
  shelfId: string;
  equipmentId: string;
  displayName: string;
  lifecycleStatus: RefrigerationLifecycle;
};

type ShelfDetails = Pick<RefrigerationShelf, "displayName">;
type EquipmentDetails = Pick<RefrigerationEquipment, "displayName" | "category">;

export type RefrigerationMutation =
  | { kind: "registerEquipment"; details: EquipmentDetails }
  | { kind: "editEquipment"; equipmentId: string; details: EquipmentDetails }
  | { kind: "equipmentLifecycle"; equipmentId: string; action: RefrigerationLifecycleAction }
  | { kind: "registerShelf"; equipmentId: string; details: ShelfDetails }
  | { kind: "editShelf"; equipmentId: string; shelfId: string; details: ShelfDetails }
  | { kind: "shelfLifecycle"; equipmentId: string; shelfId: string; action: RefrigerationLifecycleAction };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const categories = new Set(["FREEZER", "REFRIGERATOR", "COLD_ROOM"]);
const lifecycles = new Set(["ACTIVE", "INACTIVE", "DECOMMISSIONED"]);
const lifecycleResults: Record<RefrigerationLifecycleAction, RefrigerationLifecycle> = {
  activate: "ACTIVE",
  deactivate: "INACTIVE",
  decommission: "DECOMMISSIONED",
};

function sameId(value: unknown, expected: string) {
  return typeof value === "string" && value.toLowerCase() === expected.toLowerCase();
}

function validLifecycleRecord(value: RefrigerationEquipment | RefrigerationShelf | null | undefined) {
  return value && typeof value.displayName === "string" && lifecycles.has(value.lifecycleStatus);
}

function validEquipment(value: RefrigerationEquipment, tenantId: string, siteId: string, equipmentId?: string) {
  return validLifecycleRecord(value) && typeof value.equipmentId === "string" && uuid.test(value.equipmentId)
    && sameId(value.tenantId, tenantId) && sameId(value.siteId, siteId)
    && (equipmentId === undefined || sameId(value.equipmentId, equipmentId))
    && categories.has(value.category);
}

function validShelf(value: RefrigerationShelf, equipmentId: string, shelfId?: string) {
  return validLifecycleRecord(value) && typeof value.shelfId === "string" && uuid.test(value.shelfId)
    && sameId(value.equipmentId, equipmentId) && (shelfId === undefined || sameId(value.shelfId, shelfId));
}

function equipmentPath(tenantId: string, siteId: string, equipmentId?: string) {
  const base = `/api/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/refrigeration/equipment`;
  return equipmentId === undefined ? base : `${base}/${encodeURIComponent(equipmentId)}`;
}

function options(signal: AbortSignal, expectedStatus = 200) {
  return { signal, handle403Redirect: false, expectedStatus };
}

export async function loadRefrigerationEquipment(
  tenantId: string,
  siteId: string,
  signal: AbortSignal,
  includeDecommissioned = false,
) {
  const equipment = await api<RefrigerationEquipment[]>(
    `${equipmentPath(tenantId, siteId)}?includeDecommissioned=${includeDecommissioned}`,
    options(signal),
  );
  signal.throwIfAborted();
  if (!Array.isArray(equipment) || equipment.some((item) => !validEquipment(item, tenantId, siteId))) {
    throw new Error("Invalid refrigeration inventory response.");
  }
  return includeDecommissioned ? equipment : equipment.filter((item) => item.lifecycleStatus !== "DECOMMISSIONED");
}

export async function loadRefrigerationEquipmentDetails(
  tenantId: string, siteId: string, equipmentId: string, signal: AbortSignal,
) {
  const equipment = await api<RefrigerationEquipment>(equipmentPath(tenantId, siteId, equipmentId), options(signal));
  signal.throwIfAborted();
  if (!validEquipment(equipment, tenantId, siteId, equipmentId)) {
    throw new Error("Invalid refrigeration equipment response.");
  }
  return equipment;
}

export async function loadRefrigerationShelves(tenantId: string, siteId: string, equipmentId: string, signal: AbortSignal) {
  const shelves = await api<RefrigerationShelf[]>(`${equipmentPath(tenantId, siteId, equipmentId)}/shelves`, options(signal));
  signal.throwIfAborted();
  if (!Array.isArray(shelves) || shelves.some((shelf) => !validShelf(shelf, equipmentId))) {
    throw new Error("Invalid refrigeration shelf inventory response.");
  }
  return shelves;
}

export async function submitRefrigerationMutation(
  tenantId: string, siteId: string, mutation: RefrigerationMutation, signal: AbortSignal,
) {
  const equipmentId = "equipmentId" in mutation ? mutation.equipmentId : undefined;
  const shelfId = "shelfId" in mutation ? mutation.shelfId : undefined;
  const isShelf = mutation.kind === "registerShelf" || shelfId !== undefined;
  const creating = mutation.kind === "registerEquipment" || mutation.kind === "registerShelf";
  let path = equipmentPath(tenantId, siteId, equipmentId);
  if (isShelf) path += "/shelves";
  if (shelfId !== undefined) path += `/${encodeURIComponent(shelfId)}`;
  if ("action" in mutation) path += `/${mutation.action}`;

  const request = {
    ...options(signal, creating ? 201 : 200),
    method: creating || "action" in mutation ? "POST" : "PUT",
    ...("details" in mutation ? { body: JSON.stringify(mutation.details) } : {}),
  };
  const expectedLifecycle = creating ? "INACTIVE" : "action" in mutation ? lifecycleResults[mutation.action] : undefined;
  if (isShelf && equipmentId !== undefined) {
    const shelf = await api<RefrigerationShelf>(path, request);
    signal.throwIfAborted();
    if (validShelf(shelf, equipmentId, shelfId)
      && (expectedLifecycle === undefined || shelf.lifecycleStatus === expectedLifecycle)
      && (!("details" in mutation) || shelf.displayName === mutation.details.displayName)) return;
  } else {
    const equipment = await api<RefrigerationEquipment>(path, request);
    signal.throwIfAborted();
    if (validEquipment(equipment, tenantId, siteId, equipmentId)
      && (expectedLifecycle === undefined || equipment.lifecycleStatus === expectedLifecycle)
      && (!("details" in mutation) || equipment.displayName === mutation.details.displayName)
      && (!("details" in mutation && "category" in mutation.details) || equipment.category === mutation.details.category)) return;
  }
  throw new Error("Invalid refrigeration mutation response.");
}

export function refrigerationError(error: unknown) {
  if (typeof error !== "object" || error === null) return {};
  const status = "status" in error && typeof error.status === "number" ? error.status : undefined;
  const body = "body" in error ? error.body : undefined;
  const code = typeof body === "object" && body !== null && "code" in body ? body.code : undefined;
  return { status, code };
}

export function isRefrigerationDisabled(error: unknown) {
  const { status, code } = refrigerationError(error);
  return status === 503 && code === "REFRIGERATION_DISABLED";
}

export function refrigerationErrorMessage(error: unknown, fallback: string): string {
  const { status, code } = refrigerationError(error);
  switch (status) {
    case 400:
      if (code === "INVALID_REQUEST") return "Check the information entered and try again.";
      break;
    case 401: return "Your session has expired. Sign in again.";
    case 403: return "You no longer have permission for this operation.";
    case 404:
      if (code === "EQUIPMENT_NOT_FOUND") return "This equipment is no longer available at this site.";
      if (code === "SHELF_NOT_FOUND") return "This shelf is no longer available for this equipment.";
      if (code === "SITE_NOT_FOUND") return "This site is no longer available.";
      break;
    case 409:
      return code === "PARENT_LIFECYCLE_CONFLICT"
        ? "The current equipment or shelf status prevents this change."
        : "The record’s current lifecycle status prevents this change.";
    case 503:
      if (code === "REFRIGERATION_DISABLED") return "Refrigeration is disabled for this request.";
  }
  return fallback;
}
