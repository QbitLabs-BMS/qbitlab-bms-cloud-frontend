import { hasNavigationRole } from "./siteNavigation";

export const equipmentLabels = {
  AIR_HANDLING_UNIT: "Air handling unit",
  WALL_MOUNTED_AC: "Wall-mounted AC",
  CEILING_CASSETTE: "Ceiling cassette",
  OUTDOOR_CONDENSER: "Outdoor condenser",
  FAN_COIL_UNIT: "Fan coil unit",
  PACKAGED_UNIT: "Packaged unit",
  GENERIC: "Generic equipment",
} as const;

export type EquipmentSubtype = keyof typeof equipmentLabels;

export function canConfigureEquipment() {
  return hasNavigationRole("ADMIN", "BMS_ADMIN", "ROOT_ADMIN");
}

export function canSetSubtypeOnCreate() {
  // The create endpoint admits BMS_ADMIN and TECHNICIAN. ROOT_ADMIN inherits BMS_ADMIN on the backend.
  return hasNavigationRole("BMS_ADMIN", "ROOT_ADMIN");
}

export function equipmentSubtype(hvac?: { visualEquipmentSubtype?: string | null; unitType?: string }): EquipmentSubtype {
  const subtype = hvac?.visualEquipmentSubtype;
  if (subtype && Object.hasOwn(equipmentLabels, subtype)) return subtype as EquipmentSubtype;
  if (hvac?.unitType === "AHU") return "AIR_HANDLING_UNIT";
  if (hvac?.unitType === "FAN_COIL") return "FAN_COIL_UNIT";
  return "GENERIC";
}

export const hvacUnitTypes = ["AHU", "SPLIT", "VRF", "FAN_COIL", "OTHER"] as const;
export type HvacUnitType = typeof hvacUnitTypes[number];
