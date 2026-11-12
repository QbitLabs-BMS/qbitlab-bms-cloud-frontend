import type { HvacPointMappingRequest, HvacPointMappingResponse } from "@/api/bms";
import type { ManufacturerPointRequest, ManufacturerPoint } from "@/api/hvacManufacturerPoints";

export const legacyPointFields = ["temperaturePoint", "setpointPoint", "onoffPoint", "fanSpeedPoint", "flowRatePoint", "faultPoint", "ambientTempPoint"] as const;
export type LegacyPointField = typeof legacyPointFields[number];
const parentFields = ["edgeControllerId", "protocol", "externalDeviceId", "modbusTcpHost", "modbusTcpPort", "modbusUnitId", "modbusRtuBusId", "unitName", ...legacyPointFields,
  "writableSetpoint", "writableOnoff", "writableFanSpeed", "writableFlowRate", "writableRestart", "minSetpoint", "maxSetpoint", "enabled"] as const satisfies readonly (keyof HvacPointMappingRequest)[];

/** Copy every request field, retaining nulls, false flags, addresses and unrelated references. */
export function parentMappingRequest(parent: HvacPointMappingResponse): HvacPointMappingRequest {
  return Object.fromEntries(parentFields.map(key => [key, parent[key]])) as HvacPointMappingRequest;
}
function addressSpan(reference: string, dataType: string) {
  const [area, rawAddress, legacyType] = reference.split(":");
  let address = Number(rawAddress);
  if (!rawAddress || !Number.isInteger(address)) return null;
  if (area === "holdingRegister" && address >= 40001 && address <= 49999) address -= 40000;
  if (area === "inputRegister" && address >= 30001 && address <= 39999) address -= 30000;
  const type = (legacyType && !legacyType.includes("=") ? legacyType : dataType).toLowerCase();
  const width = ["coil", "discreteInput"].includes(area) ? 1 : type === "float64" ? 4 : ["int32", "uint32", "float32"].includes(type) ? 2 : 1;
  return { area, address, end: address + width - 1 };
}
function overlaps(a: string, aType: string, b: string, bType: string, protocol: string) {
  if (protocol === "BACNET") {
    const left = a.split(":"), right = b.split(":");
    return left[0] === right[0] && Number(left[1]) === Number(right[1]);
  }
  const left = addressSpan(a, aType), right = addressSpan(b, bType);
  return left && right && left.area === right.area && left.address <= right.end && right.address <= left.end;
}
export function pointConflict(point: ManufacturerPointRequest, points: ManufacturerPoint[], parent: HvacPointMappingResponse, editingId: string | null, converting: LegacyPointField | null): string | null {
  for (const existing of points) {
    if (existing.id === editingId) continue;
    if (existing.pointKey === point.pointKey) return `Point key ${point.pointKey} already exists, including disabled points.`;
    if (overlaps(point.protocolRef, point.dataType, existing.protocolRef, existing.dataType, parent.protocol)) return `Address overlaps child point ${existing.pointKey}.`;
  }
  for (const field of legacyPointFields) {
    if (field === converting || !parent[field]) continue;
    if (point.pointKey === (field === "ambientTempPoint" ? "ambientTemperature" : field.replace(/Point$/, ""))) return `Point key is reserved by legacy ${field}. Choose explicit conversion or another key.`;
    // Legacy references may embed a datatype and transformations. The backend
    // uses a one-register uint16 default when no datatype is specified.
    if (overlaps(point.protocolRef, point.dataType, parent[field]!, "uint16", parent.protocol)) return `Address overlaps legacy ${field}. Choose explicit conversion or another address.`;
  }
  return null;
}
