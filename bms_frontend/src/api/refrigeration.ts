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
};

export type RefrigerationEdgeCredential = {
  edgeId: string;
  edgeKey: string;
  secret: string;
  credentialEpoch: number;
  issuedAt: string;
};

export type RefrigerationEdgeMutation =
  | { kind: "register"; displayName: string }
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
    permittedActions, createdAt, lastSeenAt = null, softwareVersion = null } = value as Partial<RefrigerationEdge>;
  if (!isUuid(edgeId) || !isUuid(rowTenant) || !isUuid(rowSite) || !sameId(rowTenant, tenantId)
    || !sameId(rowSite, siteId) || typeof edgeKey !== "string" || !edgeKey.trim()
    || typeof displayName !== "string" || !displayName.trim() || displayName.length > 255
    || !lifecycleStatus || !lifecycles.has(lifecycleStatus)
    || (credentialState !== "UNISSUED" && credentialState !== "ACTIVE" && credentialState !== "REVOKED")
    || !edgeInstant(createdAt) || (lastSeenAt !== null && !edgeInstant(lastSeenAt))
    || (softwareVersion !== null && (typeof softwareVersion !== "string" || softwareVersion.length > 100))) {
    throw new RefrigerationEdgeError("unconfirmed");
  }
  return { edgeId, edgeKey, tenantId: rowTenant, siteId: rowSite, displayName, lifecycleStatus, credentialState,
    permittedActions: parseEdgePermissions(permittedActions), createdAt, lastSeenAt, softwareVersion };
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
      ...(name !== undefined ? { body: JSON.stringify({ displayName: name }) } : {}),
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
  BATTERY_LEVEL: { label: "Battery level", kind: "DEVICE_DIAGNOSTIC", valueType: "NUMERIC", unit: "%", shelf: false },
  COMMUNICATION_HEALTH: { label: "Communication health", kind: "DEVICE_DIAGNOSTIC", valueType: "BOOLEAN", unit: null, shelf: false },
} as const;

export type SensorCapability = keyof typeof sensorCapabilities;
export type SensorProtocol = "LORAWAN" | "MQTT";
type SensorMetadata = { displayName: string; manufacturer: string | null; model: string | null };
type SensorIdentity = { protocol: SensorProtocol; identityNamespace: string; physicalDeviceId: string };

export type WirelessSensor = SensorMetadata & SensorIdentity & {
  sensorId: string;
  tenantId: string;
  siteId: string;
  lifecycleStatus: RefrigerationLifecycle;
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
  | { kind: "registerSensor"; details: SensorMetadata & SensorIdentity & { channels: SensorChannelRequest[] } }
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
    && (value.protocol === "LORAWAN" || value.protocol === "MQTT");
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
