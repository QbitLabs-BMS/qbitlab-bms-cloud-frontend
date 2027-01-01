import { api } from "./http";

export type DemoNotificationRecipient = {
  userId: string;
  authorisedAt: string;
  authorisedBy: string;
};

function demoRecipientsPath(tenantId: string, siteId: string) {
  return `/api/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/refrigeration/demo-notification-recipients`;
}

export function loadDemoNotificationRecipients(tenantId: string, siteId: string, signal?: AbortSignal) {
  return api<DemoNotificationRecipient[]>(demoRecipientsPath(tenantId, siteId), { signal, handle403Redirect: false });
}

export function setDemoNotificationRecipient(tenantId: string, siteId: string, userId: string, enabled: boolean) {
  return api<void>(`${demoRecipientsPath(tenantId, siteId)}/${encodeURIComponent(userId)}`, {
    method: "PUT", body: JSON.stringify({ enabled }), expectedStatus: 204, handle403Redirect: false,
  });
}

export type RefrigerationLifecycle = "ACTIVE" | "INACTIVE" | "DECOMMISSIONED";
export type RefrigerationCategory = "FREEZER" | "REFRIGERATOR" | "COLD_ROOM";
export type RefrigerationLifecycleAction = "activate" | "deactivate" | "decommission";
export type RefrigerationOperatingMode = "PRODUCTION" | "DEMO";
export type RefrigerationPhysicalModel = "UPRIGHT_CABINET" | "CHEST" | "WALK_IN_ROOM";
export type RefrigerationDoorType = "SOLID" | "GLASS" | "TOP_LID" | "SLIDING";
export type RefrigerationStorageKind = "SHELF" | "BASKET" | "COMPARTMENT" | "RACK";

export type RefrigerationPhysicalConfiguration = {
  physicalModel?: RefrigerationPhysicalModel | null;
  doorType?: RefrigerationDoorType | null;
  doorCount?: number | null;
  widthMm?: number | null;
  heightMm?: number | null;
  depthMm?: number | null;
};

export type RefrigerationStorageConfiguration = {
  storageKind?: RefrigerationStorageKind | null;
  rackGroup?: string | null;
  storagePosition?: string | null;
};

export type RefrigerationEquipment = {
  equipmentId: string;
  tenantId: string;
  siteId: string;
  displayName: string;
  category: RefrigerationCategory;
  lifecycleStatus: RefrigerationLifecycle;
  operatingMode: RefrigerationOperatingMode;
  physicalConfiguration?: RefrigerationPhysicalConfiguration | null;
};

export type RefrigerationShelf = {
  shelfId: string;
  equipmentId: string;
  displayName: string;
  lifecycleStatus: RefrigerationLifecycle;
  storageConfiguration?: RefrigerationStorageConfiguration | null;
};

type ShelfDetails = Pick<RefrigerationShelf, "displayName"> & {
  storageConfiguration?: RefrigerationStorageConfiguration | null;
};
type EquipmentDetails = Pick<RefrigerationEquipment, "displayName" | "category"> & {
  physicalConfiguration?: RefrigerationPhysicalConfiguration | null;
};
type EquipmentRegistration = EquipmentDetails & { operatingMode?: RefrigerationOperatingMode };

export type RefrigerationMutation =
  | { kind: "registerEquipment"; details: EquipmentRegistration }
  | { kind: "editEquipment"; equipmentId: string; details: EquipmentDetails }
  | { kind: "equipmentLifecycle"; equipmentId: string; action: RefrigerationLifecycleAction }
  | { kind: "registerShelf"; equipmentId: string; details: ShelfDetails }
  | { kind: "editShelf"; equipmentId: string; shelfId: string; details: ShelfDetails }
  | { kind: "shelfLifecycle"; equipmentId: string; shelfId: string; action: RefrigerationLifecycleAction };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const categories = new Set(["FREEZER", "REFRIGERATOR", "COLD_ROOM"]);
const lifecycles = new Set(["ACTIVE", "INACTIVE", "DECOMMISSIONED"]);
const operatingModes = new Set<RefrigerationOperatingMode>(["PRODUCTION", "DEMO"]);
const physicalModels = new Set<RefrigerationPhysicalModel>(["UPRIGHT_CABINET", "CHEST", "WALK_IN_ROOM"]);
const doorTypes = new Set<RefrigerationDoorType>(["SOLID", "GLASS", "TOP_LID", "SLIDING"]);
const storageKinds = new Set<RefrigerationStorageKind>(["SHELF", "BASKET", "COMPARTMENT", "RACK"]);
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

function optionalEnum<T extends string>(value: unknown, values: Set<T>) {
  return value === undefined || value === null || (typeof value === "string" && values.has(value as T));
}

function optionalInteger(value: unknown, minimum: number, maximum: number) {
  return value === undefined || value === null
    || (typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum);
}

function validPhysicalConfiguration(value: unknown): value is RefrigerationPhysicalConfiguration | null | undefined {
  if (value === undefined || value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const configuration = value as RefrigerationPhysicalConfiguration;
  return optionalEnum(configuration.physicalModel, physicalModels)
    && optionalEnum(configuration.doorType, doorTypes)
    && optionalInteger(configuration.doorCount, 1, 100)
    && optionalInteger(configuration.widthMm, 1, 50_000)
    && optionalInteger(configuration.heightMm, 1, 50_000)
    && optionalInteger(configuration.depthMm, 1, 50_000)
    && (configuration.doorCount === undefined || configuration.doorCount === null
      || (configuration.doorType !== undefined && configuration.doorType !== null))
    && (configuration.doorType !== "TOP_LID"
      || configuration.physicalModel === undefined || configuration.physicalModel === null
      || configuration.physicalModel === "CHEST");
}

function optionalStorageText(value: unknown) {
  return value === undefined || value === null
    || (typeof value === "string" && value.length <= 100 && value.length > 0 && value.trim() === value);
}

function validStorageConfiguration(value: unknown): value is RefrigerationStorageConfiguration | null | undefined {
  if (value === undefined || value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const configuration = value as RefrigerationStorageConfiguration;
  return optionalEnum(configuration.storageKind, storageKinds)
    && optionalStorageText(configuration.rackGroup)
    && optionalStorageText(configuration.storagePosition);
}

function validEquipment(value: RefrigerationEquipment, tenantId: string, siteId: string, equipmentId?: string) {
  return validLifecycleRecord(value) && typeof value.equipmentId === "string" && uuid.test(value.equipmentId)
    && sameId(value.tenantId, tenantId) && sameId(value.siteId, siteId)
    && (equipmentId === undefined || sameId(value.equipmentId, equipmentId))
    && categories.has(value.category) && operatingModes.has(value.operatingMode)
    && validPhysicalConfiguration(value.physicalConfiguration);
}

function validShelf(value: RefrigerationShelf, equipmentId: string, shelfId?: string) {
  return validLifecycleRecord(value) && typeof value.shelfId === "string" && uuid.test(value.shelfId)
    && sameId(value.equipmentId, equipmentId) && (shelfId === undefined || sameId(value.shelfId, shelfId))
    && validStorageConfiguration(value.storageConfiguration);
}

const physicalFields = ["physicalModel", "doorType", "doorCount", "widthMm", "heightMm", "depthMm"] as const;
const storageFields = ["storageKind", "rackGroup", "storagePosition"] as const;

function configurationMatches(
  expected: RefrigerationPhysicalConfiguration | RefrigerationStorageConfiguration | null,
  actual: RefrigerationPhysicalConfiguration | RefrigerationStorageConfiguration | null | undefined,
  fields: readonly string[],
) {
  if (expected === null || fields.every((field) => (expected as Record<string, unknown>)[field] === undefined
    || (expected as Record<string, unknown>)[field] === null)) {
    return actual === undefined || actual === null;
  }
  if (actual === undefined || actual === null) return false;
  return fields.every((field) => ((expected as Record<string, unknown>)[field] ?? null)
    === ((actual as Record<string, unknown>)[field] ?? null));
}

function refrigerationPath(tenantId: string, siteId: string) {
  return `/api/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/refrigeration`;
}

function equipmentPath(tenantId: string, siteId: string, equipmentId?: string) {
  const base = `${refrigerationPath(tenantId, siteId)}/equipment`;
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
  if ("details" in mutation) {
    if ("physicalConfiguration" in mutation.details && !validPhysicalConfiguration(mutation.details.physicalConfiguration)) {
      throw new Error("Invalid refrigeration physical configuration.");
    }
    if ("storageConfiguration" in mutation.details && !validStorageConfiguration(mutation.details.storageConfiguration)) {
      throw new Error("Invalid refrigeration storage configuration.");
    }
  }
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
      && (!("details" in mutation) || shelf.displayName === mutation.details.displayName)
      && (!("details" in mutation && "storageConfiguration" in mutation.details)
        || configurationMatches(mutation.details.storageConfiguration!, shelf.storageConfiguration, storageFields))) return;
  } else {
    const equipment = await api<RefrigerationEquipment>(path, request);
    signal.throwIfAborted();
    if (validEquipment(equipment, tenantId, siteId, equipmentId)
      && (expectedLifecycle === undefined || equipment.lifecycleStatus === expectedLifecycle)
      && (!("details" in mutation) || equipment.displayName === mutation.details.displayName)
      && (!("details" in mutation && "category" in mutation.details) || equipment.category === mutation.details.category)
      && (!("details" in mutation && "physicalConfiguration" in mutation.details)
        || configurationMatches(mutation.details.physicalConfiguration!, equipment.physicalConfiguration, physicalFields))) return;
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
      if (code === "SENSOR_NOT_FOUND") return "This sensor is no longer available at this site.";
      if (code === "CHANNEL_NOT_FOUND") return "This channel is no longer available for this sensor.";
      if (code === "SITE_NOT_FOUND") return "This site is no longer available.";
      break;
    case 409:
      if (code === "DUPLICATE_SENSOR_IDENTITY") return "That sensor identity is unavailable. Check the device identity before trying again.";
      if (code === "MAPPING_CONFLICT") return "The current sensor mappings prevent this change. Review the refreshed mappings.";
      return code === "PARENT_LIFECYCLE_CONFLICT"
        ? "The current equipment or shelf status prevents this change."
        : "The record’s current lifecycle status prevents this change.";
    case 503:
      if (code === "REFRIGERATION_DISABLED") return "Refrigeration is disabled for this request.";
  }
  return fallback;
}

export type EdgeCredentialState = "UNISSUED" | "ACTIVE" | "REVOKED";

const edgeActionPermissions = {
  edit: "UPDATE_DISPLAY_NAME",
  activate: "ACTIVATE",
  inactivate: "INACTIVATE",
  decommission: "DECOMMISSION",
  delete: "DELETE",
  issue: "ISSUE_CREDENTIAL",
  rotate: "ROTATE_CREDENTIAL",
  revoke: "REVOKE_CREDENTIAL",
  reissue: "REISSUE_CREDENTIAL",
} as const;
export type EdgeAction = keyof typeof edgeActionPermissions;
type EdgeActionPermission = (typeof edgeActionPermissions)[EdgeAction];
const knownEdgePermissions = new Set<string>(Object.values(edgeActionPermissions));
const edgeCredentialActions = new Set<EdgeAction>(["issue", "rotate", "revoke", "reissue"]);
const edgeLifecycleResults: Partial<Record<"register" | EdgeAction, RefrigerationLifecycle>> = {
  register: "ACTIVE", activate: "ACTIVE", inactivate: "INACTIVE", decommission: "DECOMMISSIONED",
};

export type RefrigerationEdge = {
  edgeId: string;
  edgeKey: string;
  tenantId: string;
  siteId: string;
  displayName: string;
  lifecycleStatus: RefrigerationLifecycle;
  credentialState: EdgeCredentialState;
  permittedActions: EdgeActionPermission[];
  createdAt: string;
  lastSeenAt: string | null;
  softwareVersion: string | null;
  operatingMode: RefrigerationOperatingMode;
};

export type RefrigerationEdgeCredential = {
  edgeId: string;
  edgeKey: string;
  secret: string;
  credentialEpoch: number;
  issuedAt: string;
};

export type RefrigerationEdgeMutation =
  | { kind: "register"; displayName: string; operatingMode?: RefrigerationOperatingMode }
  | { kind: "edit"; edge: RefrigerationEdge; displayName: string }
  | { kind: Exclude<EdgeAction, "edit">; edge: RefrigerationEdge };

const edgeErrors = {
  denied: "The server denied access. Check your session and permissions.",
  disabled: "Refrigeration is disabled.",
  invalid: "Check the controller details and try again.",
  missing: "The controller or site is no longer available.",
  conflict: "The controller’s credential state changed.",
  lifecycleConflict: "The controller’s current lifecycle status prevents this action.",
  deleteConflict: "This controller can no longer be deleted. A heartbeat, active credential, or dependent record can prevent deletion.",
  https: "Credential changes require an HTTPS API endpoint.",
  unconfirmed: "The server response could not be confirmed.",
};

export class RefrigerationEdgeError extends Error {
  readonly kind: keyof typeof edgeErrors;

  constructor(kind: keyof typeof edgeErrors) {
    super(edgeErrors[kind]);
    this.kind = kind;
  }
}

function safeEdgeError(error: unknown) {
  const { status, code } = refrigerationError(error);
  if (status === 401 || status === 403) return new RefrigerationEdgeError("denied");
  if (status === 503 && code === "REFRIGERATION_DISABLED") return new RefrigerationEdgeError("disabled");
  if (status === 400 && code === "INVALID_REQUEST") return new RefrigerationEdgeError("invalid");
  if (status === 404 && (code === "EDGE_NOT_FOUND" || code === "SITE_NOT_FOUND")) return new RefrigerationEdgeError("missing");
  if (status === 409 && code === "EDGE_CREDENTIAL_STATE_CONFLICT") return new RefrigerationEdgeError("conflict");
  if (status === 409 && code === "EDGE_LIFECYCLE_CONFLICT") return new RefrigerationEdgeError("lifecycleConflict");
  if (status === 409 && code === "EDGE_DELETE_CONFLICT") return new RefrigerationEdgeError("deleteConflict");
  if (error instanceof Error && error.message === "Credential issuance requires an HTTPS API endpoint.") {
    return new RefrigerationEdgeError("https");
  }
  return new RefrigerationEdgeError("unconfirmed");
}

export function canManageRefrigerationEdge(edge: RefrigerationEdge, action: EdgeAction) {
  return edge.permittedActions.includes(edgeActionPermissions[action]);
}

function parseEdgePermissions(value: unknown): EdgeActionPermission[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return [];
  return [...new Set(value.filter((item): item is EdgeActionPermission => knownEdgePermissions.has(item)))];
}

function edgeInstant(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function parseRefrigerationEdge(value: unknown, tenantId: string, siteId: string): RefrigerationEdge {
  if (typeof value !== "object" || value === null) throw new RefrigerationEdgeError("unconfirmed");
  const { edgeId, edgeKey, tenantId: rowTenant, siteId: rowSite, displayName, lifecycleStatus, credentialState,
    permittedActions, createdAt, lastSeenAt = null, softwareVersion = null, operatingMode } = value as Partial<RefrigerationEdge>;
  if (!isUuid(edgeId) || !isUuid(rowTenant) || !isUuid(rowSite) || !sameId(rowTenant, tenantId)
    || !sameId(rowSite, siteId) || typeof edgeKey !== "string" || !edgeKey.trim()
    || typeof displayName !== "string" || !displayName.trim() || displayName.length > 255
    || !lifecycleStatus || !lifecycles.has(lifecycleStatus)
    || (credentialState !== "UNISSUED" && credentialState !== "ACTIVE" && credentialState !== "REVOKED")
    || !edgeInstant(createdAt) || (lastSeenAt !== null && !edgeInstant(lastSeenAt))
    || (softwareVersion !== null && (typeof softwareVersion !== "string" || softwareVersion.length > 100))
    || !operatingMode || !operatingModes.has(operatingMode)) {
    throw new RefrigerationEdgeError("unconfirmed");
  }
  return { edgeId, edgeKey, tenantId: rowTenant, siteId: rowSite, displayName, lifecycleStatus, credentialState,
    permittedActions: parseEdgePermissions(permittedActions), createdAt, lastSeenAt, softwareVersion, operatingMode };
}

export async function loadRefrigerationEdges(tenantId: string, siteId: string, signal: AbortSignal) {
  let response: unknown;
  try {
    response = await api<unknown>(`${refrigerationPath(tenantId, siteId)}/edge-controllers`, options(signal, 200));
  } catch (error) {
    signal.throwIfAborted();
    throw safeEdgeError(error);
  }
  signal.throwIfAborted();
  if (!Array.isArray(response)) throw new RefrigerationEdgeError("unconfirmed");
  const edges = response.map((row) => parseRefrigerationEdge(row, tenantId, siteId));
  if (new Set(edges.map((edge) => edge.edgeId.toLowerCase())).size !== edges.length
    || new Set(edges.map((edge) => edge.edgeKey)).size !== edges.length) {
    throw new RefrigerationEdgeError("unconfirmed");
  }
  return edges;
}

export async function submitRefrigerationEdgeMutation(
  tenantId: string, siteId: string, mutation: RefrigerationEdgeMutation, signal: AbortSignal,
): Promise<RefrigerationEdgeCredential | undefined> {
  let path = `${refrigerationPath(tenantId, siteId)}/edge-controllers`;
  const action = mutation.kind;
  const credentialAction = action !== "register" && edgeCredentialActions.has(action);
  let name: string | undefined;
  if ("displayName" in mutation) {
    name = mutation.displayName.trim();
    if (!name || mutation.displayName.length > 255) throw new RefrigerationEdgeError("invalid");
  }
  const edge = mutation.kind === "register" ? undefined : parseRefrigerationEdge(mutation.edge, tenantId, siteId);
  if (edge && action !== "register") {
    if (!canManageRefrigerationEdge(edge, action)) throw new RefrigerationEdgeError("denied");
    path += `/${encodeURIComponent(edge.edgeId)}`;
    if (credentialAction) path += `/credential/${action}`;
    else if (action !== "edit" && action !== "delete") path += `/${action}`;
  }
  let response: unknown;
  try {
    response = await api<unknown>(path, {
      ...options(signal, action === "delete" ? 204 : action === "register" ? 201 : 200),
      method: action === "delete" ? "DELETE" : action === "edit" ? "PUT" : "POST",
      ...(credentialAction ? { requireHttps: true } : {}),
      ...(name !== undefined ? { body: JSON.stringify({ displayName: name,
        ...(action === "register" && mutation.operatingMode ? { operatingMode: mutation.operatingMode } : {}) }) } : {}),
    });
  } catch (error) {
    signal.throwIfAborted();
    throw safeEdgeError(error);
  }
  signal.throwIfAborted();
  if (action === "delete") return;
  if (!credentialAction || action === "revoke") {
    const saved = parseRefrigerationEdge(response, tenantId, siteId);
    const expectedLifecycle = edgeLifecycleResults[action];
    if ((edge && (!sameId(saved.edgeId, edge.edgeId) || saved.edgeKey !== edge.edgeKey))
      || (name !== undefined && saved.displayName !== name)
      || (expectedLifecycle !== undefined && saved.lifecycleStatus !== expectedLifecycle)
      || (action === "register" && saved.credentialState !== "UNISSUED")
      || (action === "revoke" && saved.credentialState !== "REVOKED")) {
      throw new RefrigerationEdgeError("unconfirmed");
    }
    return;
  }
  if (!edge || typeof response !== "object" || response === null) throw new RefrigerationEdgeError("unconfirmed");
  const { edgeId, edgeKey, secret, credentialEpoch, issuedAt } = response as Partial<RefrigerationEdgeCredential>;
  if (!isUuid(edgeId) || !sameId(edgeId, edge.edgeId) || edgeKey !== edge.edgeKey
    || typeof secret !== "string" || !secret.trim() || typeof credentialEpoch !== "number"
    || !Number.isSafeInteger(credentialEpoch) || (action === "issue" ? credentialEpoch !== 1 : credentialEpoch < 2)
    || !edgeInstant(issuedAt)) {
    throw new RefrigerationEdgeError("unconfirmed");
  }
  return { edgeId, edgeKey, secret, credentialEpoch, issuedAt };
}

export const sensorCapabilities = {
  TEMPERATURE: { label: "Temperature", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "°C", shelf: true },
  HUMIDITY: { label: "Humidity", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "%", shelf: true },
  DOOR_STATE: { label: "Door state", kind: "MEASUREMENT", valueType: "BOOLEAN", unit: null, shelf: false },
  REFRIGERANT_PRESSURE: { label: "Refrigerant pressure", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "kPa", shelf: false },
  REFRIGERANT_LEAK_STATE: { label: "Refrigerant leak state", kind: "MEASUREMENT", valueType: "BOOLEAN", unit: null, shelf: false },
  REFRIGERANT_LEVEL: { label: "Refrigerant level", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "%", shelf: false },
  COMPRESSOR_TEMPERATURE: { label: "Compressor temperature", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "°C", shelf: false },
  COMPRESSOR_RUNNING_STATE: { label: "Compressor running state", kind: "MEASUREMENT", valueType: "BOOLEAN", unit: null, shelf: false },
  COMPRESSOR_CURRENT: { label: "Compressor current", kind: "MEASUREMENT", valueType: "NUMERIC", unit: "A", shelf: false },
  POWER_SUPPLY_STATE: { label: "Power supply state", kind: "MEASUREMENT", valueType: "BOOLEAN", unit: null, shelf: false },
  DEFROST_STATE: { label: "Defrost state", kind: "MEASUREMENT", valueType: "BOOLEAN", unit: null, shelf: false },
  BATTERY_LEVEL: { label: "Battery level", kind: "DEVICE_DIAGNOSTIC", valueType: "NUMERIC", unit: "%", shelf: false },
  COMMUNICATION_HEALTH: { label: "Communication health", kind: "DEVICE_DIAGNOSTIC", valueType: "BOOLEAN", unit: null, shelf: false },
} as const;

export type AlarmPolicyScope = "EQUIPMENT" | "SHELF" | "SENSOR";
export type AlarmPolicyCondition = "HIGH" | "LOW" | "BOOLEAN";
export type AlarmPolicyInput = {
  operatingMode: RefrigerationOperatingMode;
  scopeType: AlarmPolicyScope;
  targetId: string;
  capabilityCode: SensorCapability;
  conditionType: AlarmPolicyCondition;
  unit: string | null;
  warningNumeric: number | null;
  criticalNumeric: number | null;
  warningBoolean: boolean | null;
  criticalBoolean: boolean | null;
  persistenceMs: number;
  hysteresis: number | null;
  recoveryMs: number;
  maximumMeasurementAgeMs: number;
  enabled: boolean;
};
export type AlarmPolicy = AlarmPolicyInput & { policyId: string; tenantId: string; siteId: string };
export type RefrigerationAlarmStatus = {
  policyId: string;
  severity: "NORMAL" | "WARNING" | "CRITICAL";
  availability: "AVAILABLE" | "UNAVAILABLE";
  pendingSeverity: "NORMAL" | "WARNING" | "CRITICAL" | null;
  pendingSince: string | null;
  lastObservedAt: string | null;
  evaluatedAt: string;
  openEpisodeId: string | null;
  openedAt: string | null;
};

const policyScopes = new Set<AlarmPolicyScope>(["EQUIPMENT", "SHELF", "SENSOR"]);
const policyConditions = new Set<AlarmPolicyCondition>(["HIGH", "LOW", "BOOLEAN"]);
const policyDecimal = /^-?\d{1,14}(?:\.\d{1,6})?$/;
const policyMilliseconds = (value: unknown, positive = false) => Number.isSafeInteger(value)
  && (positive ? (value as number) > 0 : (value as number) >= 0);
const policyNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value)
  && policyDecimal.test(String(value));

export function validAlarmPolicyInput(value: AlarmPolicyInput): boolean {
  if (!value || !operatingModes.has(value.operatingMode) || !policyScopes.has(value.scopeType)
    || !isUuid(value.targetId) || !(value.capabilityCode in sensorCapabilities)
    || !policyConditions.has(value.conditionType) || typeof value.enabled !== "boolean"
    || !policyMilliseconds(value.persistenceMs) || !policyMilliseconds(value.recoveryMs)
    || !policyMilliseconds(value.maximumMeasurementAgeMs, true)) return false;
  const capability = sensorCapabilities[value.capabilityCode];
  if (value.scopeType === "SHELF" && !capability.shelf) return false;
  if (value.scopeType === "SENSOR" ? capability.kind !== "DEVICE_DIAGNOSTIC"
    : capability.kind === "DEVICE_DIAGNOSTIC") return false;
  if (capability.valueType === "BOOLEAN") return value.conditionType === "BOOLEAN" && value.unit === null
    && value.warningNumeric === null && value.criticalNumeric === null && value.hysteresis === null
    && (typeof value.warningBoolean === "boolean" || value.warningBoolean === null)
    && (typeof value.criticalBoolean === "boolean" || value.criticalBoolean === null)
    && (value.warningBoolean !== null || value.criticalBoolean !== null);
  if (value.conditionType === "BOOLEAN" || value.unit !== capability.unit
    || value.warningBoolean !== null || value.criticalBoolean !== null
    || !policyNumber(value.warningNumeric) || !policyNumber(value.criticalNumeric)
    || !policyNumber(value.hysteresis) || value.hysteresis! < 0) return false;
  if (capability.unit === "%" && (value.warningNumeric! < 0 || value.warningNumeric! > 100
    || value.criticalNumeric! < 0 || value.criticalNumeric! > 100)) return false;
  if (value.capabilityCode === "COMPRESSOR_CURRENT" && (value.warningNumeric! < 0 || value.criticalNumeric! < 0)) return false;
  return value.conditionType === "HIGH" ? value.warningNumeric! < value.criticalNumeric!
    : value.warningNumeric! > value.criticalNumeric!;
}

function validAlarmPolicy(value: AlarmPolicy, tenantId: string, siteId: string,
  mode: RefrigerationOperatingMode, policyId?: string): boolean {
  return Boolean(value && isUuid(value.policyId) && sameId(value.tenantId, tenantId)
    && sameId(value.siteId, siteId) && value.operatingMode === mode
    && (policyId === undefined || sameId(value.policyId, policyId)) && validAlarmPolicyInput(value));
}

function alarmPolicyPath(tenantId: string, siteId: string, policyId?: string,
  mode?: RefrigerationOperatingMode) {
  const base = `${refrigerationPath(tenantId, siteId)}/alarm-policies`;
  return `${base}${policyId ? `/${encodeURIComponent(policyId)}` : ""}${mode ? `?operatingMode=${mode}` : ""}`;
}

export async function loadAlarmPolicies(tenantId: string, siteId: string,
  mode: RefrigerationOperatingMode, signal: AbortSignal) {
  const rows = await api<AlarmPolicy[]>(alarmPolicyPath(tenantId, siteId, undefined, mode), options(signal));
  signal.throwIfAborted();
  if (!Array.isArray(rows) || rows.some((row) => !validAlarmPolicy(row, tenantId, siteId, mode)))
    throw new Error("Invalid alarm policy response.");
  return rows;
}

export async function loadRefrigerationAlarmStatus(tenantId: string, siteId: string,
  mode: RefrigerationOperatingMode, signal: AbortSignal) {
  const rows = await api<RefrigerationAlarmStatus[]>(
    `${refrigerationPath(tenantId, siteId)}/alarm-status?operatingMode=${mode}`, options(signal));
  signal.throwIfAborted();
  const severity = new Set(["NORMAL", "WARNING", "CRITICAL"]);
  const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
  if (!Array.isArray(rows) || rows.some((row) => !row || !uuid.test(row.policyId)
    || !severity.has(row.severity) || !["AVAILABLE", "UNAVAILABLE"].includes(row.availability)
    || (row.pendingSeverity !== null && !severity.has(row.pendingSeverity))
    || (row.pendingSince !== null && !date(row.pendingSince))
    || (row.lastObservedAt !== null && !date(row.lastObservedAt)) || !date(row.evaluatedAt)
    || (row.openEpisodeId !== null && !uuid.test(row.openEpisodeId))
    || (row.openedAt !== null && !date(row.openedAt)))) throw new Error("Invalid refrigeration alarm status response.");
  return rows;
}

export async function loadAlarmPolicy(tenantId: string, siteId: string, policyId: string,
  mode: RefrigerationOperatingMode, signal: AbortSignal) {
  const row = await api<AlarmPolicy>(alarmPolicyPath(tenantId, siteId, policyId, mode), options(signal));
  signal.throwIfAborted();
  if (!validAlarmPolicy(row, tenantId, siteId, mode, policyId)) throw new Error("Invalid alarm policy response.");
  return row;
}

export async function submitAlarmPolicy(tenantId: string, siteId: string,
  input: AlarmPolicyInput, signal: AbortSignal, previous?: AlarmPolicy) {
  if (!validAlarmPolicyInput(input)) throw new Error("Check the alarm policy settings.");
  if (previous && (!validAlarmPolicy(previous, tenantId, siteId, input.operatingMode)
    || previous.operatingMode !== input.operatingMode || previous.scopeType !== input.scopeType
    || !sameId(previous.targetId, input.targetId) || previous.capabilityCode !== input.capabilityCode
    || previous.conditionType !== input.conditionType)) throw new Error("Alarm policy identity cannot change.");
  const row = await api<AlarmPolicy>(alarmPolicyPath(tenantId, siteId, previous?.policyId,
    previous ? input.operatingMode : undefined), {
    ...options(signal, previous ? 200 : 201), method: previous ? "PUT" : "POST", body: JSON.stringify(input),
  });
  signal.throwIfAborted();
  if (!validAlarmPolicy(row, tenantId, siteId, input.operatingMode, previous?.policyId)
    || row.scopeType !== input.scopeType || !sameId(row.targetId, input.targetId)
    || row.capabilityCode !== input.capabilityCode || row.conditionType !== input.conditionType)
    throw new Error("Could not confirm the alarm policy change.");
  return row;
}

export async function setAlarmPolicyEnabled(tenantId: string, siteId: string,
  policy: AlarmPolicy, enabled: boolean, signal: AbortSignal) {
  if (!validAlarmPolicy(policy, tenantId, siteId, policy.operatingMode)) throw new Error("Invalid alarm policy.");
  const row = await api<AlarmPolicy>(`${alarmPolicyPath(tenantId, siteId, policy.policyId, policy.operatingMode).replace("?", "/enabled?")}`, {
    ...options(signal), method: "PATCH", body: JSON.stringify({ enabled }),
  });
  signal.throwIfAborted();
  if (!validAlarmPolicy(row, tenantId, siteId, policy.operatingMode, policy.policyId) || row.enabled !== enabled)
    throw new Error("Could not confirm the alarm policy change.");
  return row;
}

export async function deleteAlarmPolicy(tenantId: string, siteId: string,
  policy: AlarmPolicy, signal: AbortSignal) {
  if (!validAlarmPolicy(policy, tenantId, siteId, policy.operatingMode)) throw new Error("Invalid alarm policy.");
  await api<void>(alarmPolicyPath(tenantId, siteId, policy.policyId, policy.operatingMode), {
    ...options(signal, 204), method: "DELETE",
  });
  signal.throwIfAborted();
}

export type SensorCapability = keyof typeof sensorCapabilities;
export type SensorProtocol = "LORAWAN" | "MQTT";
type SensorMetadata = { displayName: string; manufacturer: string | null; model: string | null };
type SensorIdentity = { protocol: SensorProtocol; identityNamespace: string; physicalDeviceId: string };

export type WirelessSensor = SensorMetadata & SensorIdentity & {
  sensorId: string;
  tenantId: string;
  siteId: string;
  lifecycleStatus: RefrigerationLifecycle;
  operatingMode: RefrigerationOperatingMode;
};

export type SensorDiscovery = SensorIdentity & {
  discoveryId: string;
  edgeId: string;
  adapterIdentifier: string;
  firstSeenAt: string;
  lastSeenAt: string;
  observationCount: number;
};

export type SensorDiscoveryPage = {
  content: SensorDiscovery[];
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
};

export type SensorChannelRequest = {
  channelKey: string;
  capabilityCode: SensorCapability;
  kind: "MEASUREMENT" | "DEVICE_DIAGNOSTIC";
  valueType: "NUMERIC" | "BOOLEAN";
  unit: string | null;
};
export type SensorChannel = SensorChannelRequest & { channelId: string; sensorId: string };

export type SensorMappingTarget = { equipmentId: string; shelfId: string | null };
export type SensorMapping = SensorMappingTarget & {
  mappingId: string;
  tenantId: string;
  siteId: string;
  sensorId: string;
  channelId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type SensorMutation =
  | { kind: "registerSensor"; details: SensorMetadata & SensorIdentity & { channels: SensorChannelRequest[]; operatingMode?: RefrigerationOperatingMode } }
  | { kind: "editSensor"; sensorId: string; details: SensorMetadata & { newChannels?: SensorChannelRequest[] } }
  | { kind: "sensorLifecycle"; sensorId: string; action: RefrigerationLifecycleAction }
  | { kind: "mapChannel" | "reassignChannel"; sensorId: string; channelId: string; details: SensorMappingTarget }
  | { kind: "unmapChannel"; sensorId: string; channelId: string };

function sensorPath(tenantId: string, siteId: string, sensorId?: string) {
  const base = `${refrigerationPath(tenantId, siteId)}/sensors`;
  return sensorId === undefined ? base : `${base}/${encodeURIComponent(sensorId)}`;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

function nullableString(value: unknown) {
  return value === null || typeof value === "string";
}

function validSensor(value: WirelessSensor, tenantId: string, siteId: string, sensorId?: string) {
  return value && isUuid(value.sensorId) && sameId(value.tenantId, tenantId) && sameId(value.siteId, siteId)
    && (sensorId === undefined || sameId(value.sensorId, sensorId))
    && typeof value.displayName === "string" && lifecycles.has(value.lifecycleStatus)
    && nullableString(value.manufacturer) && nullableString(value.model)
    && typeof value.identityNamespace === "string" && typeof value.physicalDeviceId === "string"
    && (value.protocol === "LORAWAN" || value.protocol === "MQTT")
    && operatingModes.has(value.operatingMode);
}

function validChannel(value: SensorChannel, sensorId: string) {
  if (!value || !isUuid(value.channelId) || !sameId(value.sensorId, sensorId)
    || !Object.hasOwn(sensorCapabilities, value.capabilityCode) || typeof value.channelKey !== "string") return false;
  const capability = sensorCapabilities[value.capabilityCode];
  return value.kind === capability.kind && value.valueType === capability.valueType && value.unit === capability.unit;
}

function validInstant(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function validMapping(value: SensorMapping, tenantId: string, siteId: string) {
  return value && isUuid(value.mappingId) && sameId(value.tenantId, tenantId) && sameId(value.siteId, siteId)
    && isUuid(value.sensorId) && isUuid(value.channelId) && isUuid(value.equipmentId)
    && (value.shelfId === null || isUuid(value.shelfId)) && validInstant(value.effectiveFrom)
    && (value.effectiveTo === null || (validInstant(value.effectiveTo) && Date.parse(value.effectiveTo) >= Date.parse(value.effectiveFrom)));
}

function validDiscovery(value: SensorDiscovery) {
  return value && isUuid(value.discoveryId) && isUuid(value.edgeId)
    && (value.protocol === "LORAWAN" || value.protocol === "MQTT")
    && typeof value.identityNamespace === "string" && Boolean(value.identityNamespace)
    && typeof value.physicalDeviceId === "string" && Boolean(value.physicalDeviceId)
    && typeof value.adapterIdentifier === "string" && Boolean(value.adapterIdentifier)
    && validInstant(value.firstSeenAt) && validInstant(value.lastSeenAt)
    && Date.parse(value.firstSeenAt) <= Date.parse(value.lastSeenAt)
    && Number.isSafeInteger(value.observationCount) && value.observationCount > 0;
}

function checkedList<T>(rows: T[], valid: (value: T) => unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!Array.isArray(rows) || !rows.every(valid)) throw new Error("Invalid refrigeration collection response.");
  return rows;
}

export async function loadWirelessSensors(tenantId: string, siteId: string, signal: AbortSignal, includeDecommissioned = false) {
  const rows = await api<WirelessSensor[]>(`${sensorPath(tenantId, siteId)}?includeDecommissioned=${includeDecommissioned}`, options(signal));
  return checkedList(rows, (row) => validSensor(row, tenantId, siteId), signal)
    .filter((row) => includeDecommissioned || row.lifecycleStatus !== "DECOMMISSIONED");
}

export async function loadSensorDiscoveries(
  tenantId: string, siteId: string, page: number, size: number, signal: AbortSignal,
): Promise<SensorDiscoveryPage> {
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(size) || size < 1 || size > 100) {
    throw new Error("Invalid sensor discovery pagination.");
  }
  const value = await api<unknown>(
    `${refrigerationPath(tenantId, siteId)}/sensor-discoveries?page=${page}&size=${size}`,
    options(signal),
  );
  signal.throwIfAborted();
  if (typeof value !== "object" || value === null) throw new Error("Invalid sensor discovery response.");
  const result = value as Partial<SensorDiscoveryPage>;
  if (!Array.isArray(result.content) || result.number !== page || result.size !== size
    || !Number.isSafeInteger(result.totalElements) || result.totalElements! < 0
    || !Number.isSafeInteger(result.totalPages) || result.totalPages! < 0
    || result.content.length > size || result.content.some((row) => !validDiscovery(row))) {
    throw new Error("Invalid sensor discovery response.");
  }
  return result as SensorDiscoveryPage;
}

export async function loadWirelessSensor(tenantId: string, siteId: string, sensorId: string, signal: AbortSignal) {
  const row = await api<WirelessSensor>(sensorPath(tenantId, siteId, sensorId), options(signal));
  signal.throwIfAborted();
  if (!validSensor(row, tenantId, siteId, sensorId)) throw new Error("Invalid sensor response.");
  return row;
}

export async function loadSensorChannels(tenantId: string, siteId: string, sensorId: string, signal: AbortSignal) {
  const rows = await api<SensorChannel[]>(`${sensorPath(tenantId, siteId, sensorId)}/channels`, options(signal));
  return checkedList(rows, (row) => validChannel(row, sensorId), signal);
}

export async function loadSensorMappings(
  tenantId: string, siteId: string, sensorId: string, signal: AbortSignal, includeHistory = false,
) {
  const rows = await api<SensorMapping[]>(`${sensorPath(tenantId, siteId, sensorId)}/mappings?includeHistory=${includeHistory}`, options(signal));
  return checkedList(rows, (row) => validMapping(row, tenantId, siteId) && sameId(row.sensorId, sensorId)
    && (includeHistory || row.effectiveTo === null), signal);
}

export async function loadEquipmentSensorMappings(
  tenantId: string, siteId: string, equipmentId: string, signal: AbortSignal, shelfId?: string,
) {
  const query = shelfId === undefined ? "" : `?shelfId=${encodeURIComponent(shelfId)}`;
  const rows = await api<SensorMapping[]>(`${equipmentPath(tenantId, siteId, equipmentId)}/sensor-mappings${query}`, options(signal));
  return checkedList(rows, (row) => validMapping(row, tenantId, siteId) && sameId(row.equipmentId, equipmentId)
    && (shelfId === undefined || sameId(row.shelfId, shelfId)) && row.effectiveTo === null, signal);
}

function matchesRegisteredIdentity(sensor: WirelessSensor, identity: SensorIdentity) {
  if (sensor.protocol !== identity.protocol) return false;
  if (identity.protocol === "LORAWAN") {
    return sensor.identityNamespace === "LORAWAN"
      && sensor.physicalDeviceId === identity.physicalDeviceId.trim().replace(/[-:]/g, "").toUpperCase();
  }
  return sensor.identityNamespace === identity.identityNamespace.trim().toLowerCase()
    && sensor.physicalDeviceId === identity.physicalDeviceId.trim().toLowerCase();
}

export async function submitSensorMutation(tenantId: string, siteId: string, mutation: SensorMutation, signal: AbortSignal) {
  const sensorId = "sensorId" in mutation ? mutation.sensorId : undefined;
  let path = sensorPath(tenantId, siteId, sensorId);
  if ("channelId" in mutation) {
    path += `/channels/${encodeURIComponent(mutation.channelId)}/mappings`;
    if (mutation.kind === "unmapChannel") {
      await api<void>(`${path}/current`, { ...options(signal, 204), method: "DELETE" });
      signal.throwIfAborted();
      return;
    }
    const { equipmentId, shelfId } = mutation.details;
    if (mutation.kind === "reassignChannel") path += "/reassign";
    const row = await api<SensorMapping>(path, {
      ...options(signal, mutation.kind === "mapChannel" ? 201 : 200), method: "POST", body: JSON.stringify(mutation.details),
    });
    signal.throwIfAborted();
    if (validMapping(row, tenantId, siteId) && sameId(row.sensorId, mutation.sensorId)
      && sameId(row.channelId, mutation.channelId) && sameId(row.equipmentId, equipmentId)
      && (shelfId === null ? row.shelfId === null : sameId(row.shelfId, shelfId)) && row.effectiveTo === null) return;
    throw new Error("Invalid sensor mapping mutation response.");
  }

  const creating = mutation.kind === "registerSensor";
  const expectedLifecycle = creating ? "INACTIVE" : "action" in mutation ? lifecycleResults[mutation.action] : undefined;
  if ("action" in mutation) path += `/${mutation.action}`;
  const row = await api<WirelessSensor>(path, {
    ...options(signal, creating ? 201 : 200),
    method: mutation.kind === "editSensor" ? "PUT" : "POST",
    ...("details" in mutation ? { body: JSON.stringify(mutation.details) } : {}),
  });
  signal.throwIfAborted();
  if (validSensor(row, tenantId, siteId, sensorId)
    && (expectedLifecycle === undefined || row.lifecycleStatus === expectedLifecycle)
    && (!("details" in mutation) || row.displayName === mutation.details.displayName)
    && (!creating || matchesRegisteredIdentity(row, mutation.details))) return;
  throw new Error("Invalid sensor mutation response.");
}

export type RefrigerationMeasurement = {
  measurementId: string;
  edgeId: string;
  tenantId: string;
  siteId: string;
  sensorId: string;
  channelId: string;
  eventId: string;
  observedAt: string;
  receivedAt: string;
  numericValue: number | null;
  booleanValue: boolean | null;
  unit: string | null;
  quality: "VALID" | "INVALID";
  mappingId: string | null;
  equipmentId: string | null;
  shelfId: string | null;
  operatingMode: RefrigerationOperatingMode;
};

export type ChannelMonitoring = {
  channelId: string;
  capabilityCode: SensorCapability;
  unit: string | null;
  lastReceivedAt: string | null;
  latestValidMeasurement: RefrigerationMeasurement | null;
};

export type SensorMonitoring = {
  sensorId: string;
  lifecycleStatus: RefrigerationLifecycle;
  channels: ChannelMonitoring[];
  operatingMode: RefrigerationOperatingMode;
};

export type RefrigerationHistoryPage = {
  items: RefrigerationMeasurement[];
  page: number;
  size: number;
  hasNext: boolean;
};

function nullableUuid(value: unknown): value is string | null {
  return value === null || isUuid(value);
}

export function parseRefrigerationMeasurement(
  value: unknown, tenantId: string, siteId: string, operatingMode: RefrigerationOperatingMode,
): RefrigerationMeasurement {
  if (typeof value !== "object" || value === null) throw new Error("Invalid refrigeration measurement response.");
  const row = value as Partial<RefrigerationMeasurement>;
  const numeric = row.numericValue === null || (typeof row.numericValue === "number" && Number.isFinite(row.numericValue));
  const boolean = row.booleanValue === null || typeof row.booleanValue === "boolean";
  const exactlyOneValue = (row.numericValue === null) !== (row.booleanValue === null);
  if (!isUuid(row.measurementId) || !isUuid(row.edgeId) || !isUuid(row.sensorId) || !isUuid(row.channelId)
    || !isUuid(row.tenantId) || !sameId(row.tenantId, tenantId) || !isUuid(row.siteId) || !sameId(row.siteId, siteId)
    || typeof row.eventId !== "string" || !row.eventId || !validInstant(row.observedAt) || !validInstant(row.receivedAt)
    || !numeric || !boolean || !exactlyOneValue || !nullableString(row.unit)
    || (row.quality !== "VALID" && row.quality !== "INVALID") || !nullableUuid(row.mappingId)
    || !nullableUuid(row.equipmentId) || !nullableUuid(row.shelfId)
    || row.operatingMode !== operatingMode || (row.shelfId !== null && row.equipmentId === null)) {
    throw new Error("Invalid refrigeration measurement response.");
  }
  return row as RefrigerationMeasurement;
}

function parsePage(value: unknown, expectedPage: number, expectedSize: number) {
  if (typeof value !== "object" || value === null) throw new Error("Invalid refrigeration page response.");
  const page = value as { items?: unknown; page?: unknown; size?: unknown; hasNext?: unknown };
  if (!Array.isArray(page.items) || page.page !== expectedPage || page.size !== expectedSize || typeof page.hasNext !== "boolean") {
    throw new Error("Invalid refrigeration page response.");
  }
  return page as { items: unknown[]; page: number; size: number; hasNext: boolean };
}

function parseMonitoringChannel(
  value: unknown, tenantId: string, siteId: string, mode: RefrigerationOperatingMode, sensorId: string,
): ChannelMonitoring {
  if (typeof value !== "object" || value === null) throw new Error("Invalid refrigeration monitoring response.");
  const row = value as Partial<ChannelMonitoring>;
  if (!isUuid(row.channelId) || !Object.hasOwn(sensorCapabilities, row.capabilityCode ?? "")
    || !nullableString(row.unit) || (row.lastReceivedAt !== null && !validInstant(row.lastReceivedAt))) {
    throw new Error("Invalid refrigeration monitoring response.");
  }
  const latest = row.latestValidMeasurement === null ? null
    : parseRefrigerationMeasurement(row.latestValidMeasurement, tenantId, siteId, mode);
  if (latest && (!sameId(latest.sensorId, sensorId) || !sameId(latest.channelId, row.channelId) || latest.quality !== "VALID")) {
    throw new Error("Invalid refrigeration monitoring response.");
  }
  return { channelId: row.channelId, capabilityCode: row.capabilityCode!, unit: row.unit ?? null,
    lastReceivedAt: row.lastReceivedAt ?? null, latestValidMeasurement: latest };
}

export async function loadRefrigerationMonitoring(
  tenantId: string, siteId: string, operatingMode: RefrigerationOperatingMode, signal: AbortSignal,
) {
  const rows: SensorMonitoring[] = [];
  const size = 100;
  for (let page = 0; ; page += 1) {
    signal.throwIfAborted();
    const response = await api<unknown>(`${refrigerationPath(tenantId, siteId)}/monitoring/sensors?includeDecommissioned=false&operatingMode=${operatingMode}&page=${page}&size=${size}`, options(signal));
    const parsed = parsePage(response, page, size);
    for (const value of parsed.items) {
      if (typeof value !== "object" || value === null) throw new Error("Invalid refrigeration monitoring response.");
      const item = value as Partial<SensorMonitoring>;
      if (!isUuid(item.sensorId) || !item.lifecycleStatus || !lifecycles.has(item.lifecycleStatus)
        || item.operatingMode !== operatingMode || !Array.isArray(item.channels)) {
        throw new Error("Invalid refrigeration monitoring response.");
      }
      const channels = item.channels.map((channel) => parseMonitoringChannel(channel, tenantId, siteId, operatingMode, item.sensorId!));
      if (new Set(channels.map((channel) => channel.channelId.toLowerCase())).size !== channels.length) {
        throw new Error("Invalid refrigeration monitoring response.");
      }
      rows.push({ sensorId: item.sensorId, lifecycleStatus: item.lifecycleStatus, operatingMode, channels });
    }
    if (!parsed.hasNext) break;
    if (page >= 10000) throw new Error("Invalid refrigeration monitoring pagination.");
  }
  signal.throwIfAborted();
  return rows;
}

type HistoryQuery = {
  from: string;
  to: string;
  operatingMode: RefrigerationOperatingMode;
  page?: number;
  size?: number;
  channelId?: string;
  shelfId?: string;
};

async function loadHistoryPage(path: string, tenantId: string, siteId: string, query: HistoryQuery, signal: AbortSignal) {
  const page = query.page ?? 0;
  const size = query.size ?? 100;
  const fromTime = Date.parse(query.from);
  const toTime = Date.parse(query.to);
  if (!Number.isInteger(page) || page < 0 || page > 10000 || !Number.isInteger(size) || size < 1 || size > 500
    || !validInstant(query.from) || !validInstant(query.to) || fromTime >= toTime || toTime > Date.now()
    || toTime - fromTime > 31 * 24 * 60 * 60 * 1000 || !operatingModes.has(query.operatingMode)
    || (query.channelId !== undefined && !isUuid(query.channelId)) || (query.shelfId !== undefined && !isUuid(query.shelfId))) {
    throw new Error("Invalid refrigeration history request.");
  }
  const params = new URLSearchParams({ from: query.from, to: query.to, operatingMode: query.operatingMode,
    page: String(page), size: String(size) });
  if (query.channelId) params.set("channelId", query.channelId);
  if (query.shelfId) params.set("shelfId", query.shelfId);
  const response = parsePage(await api<unknown>(`${path}?${params}`, options(signal)), page, size);
  const items = response.items.map((item) => parseRefrigerationMeasurement(item, tenantId, siteId, query.operatingMode));
  return { items, page, size, hasNext: response.hasNext } satisfies RefrigerationHistoryPage;
}

export function loadSensorMeasurementHistory(
  tenantId: string, siteId: string, sensorId: string, query: Omit<HistoryQuery, "shelfId">, signal: AbortSignal,
) {
  return loadHistoryPage(`${sensorPath(tenantId, siteId, sensorId)}/measurements`, tenantId, siteId, query, signal);
}

export function loadEquipmentMeasurementHistory(
  tenantId: string, siteId: string, equipmentId: string, query: Omit<HistoryQuery, "channelId">, signal: AbortSignal,
) {
  return loadHistoryPage(`${equipmentPath(tenantId, siteId, equipmentId)}/measurements`, tenantId, siteId, query, signal);
}

export async function loadDemoSensorAssignments(
  tenantId: string, siteId: string, edgeId: string, signal: AbortSignal,
) {
  const response = await api<unknown>(
    `${refrigerationPath(tenantId, siteId)}/edge-controllers/${encodeURIComponent(edgeId)}/demo-sensors`,
    options(signal)
  );

  if (!Array.isArray(response) || !response.every(isUuid)
    || new Set(response.map((id) => id.toLowerCase())).size !== response.length) {
    throw new RefrigerationEdgeError("unconfirmed");
  }

  return (response as string[]).sort((a, b) => a.localeCompare(b));
}

export async function setDemoSensorAssignment(
  tenantId: string, siteId: string, edge: RefrigerationEdge, sensorId: string, assigned: boolean, signal: AbortSignal,
) {
  if (edge.operatingMode !== "DEMO" || !isUuid(sensorId)) throw new RefrigerationEdgeError("invalid");
  const base = `${refrigerationPath(tenantId, siteId)}/edge-controllers/${encodeURIComponent(edge.edgeId)}/demo-sensors`;
  let response: unknown;
  try {
    response = await api<unknown>(assigned ? base : `${base}/${encodeURIComponent(sensorId)}`, {
      ...options(signal), method: assigned ? "POST" : "DELETE",
      ...(assigned ? { body: JSON.stringify({ sensorId }) } : {}),
    });
  } catch (error) {
    signal.throwIfAborted();
    throw safeEdgeError(error);
  }
  const saved = parseRefrigerationEdge(response, tenantId, siteId);
  if (!sameId(saved.edgeId, edge.edgeId) || saved.operatingMode !== "DEMO") throw new RefrigerationEdgeError("unconfirmed");
}
