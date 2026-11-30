import { hasNavigationRole } from "./siteNavigation";

export const equipmentLabels = {
  AIR_HANDLING_UNIT: "Air Handling Unit (AHU)",
  WALL_MOUNTED_AC: "Wall-mounted Air Conditioner",
  CEILING_CASSETTE: "Ceiling Cassette",
  OUTDOOR_CONDENSER: "Outdoor Condenser",
  FAN_COIL_UNIT: "Fan Coil Unit (FCU)",
  PACKAGED_UNIT: "Packaged HVAC Unit",
  GENERIC: "Other HVAC Equipment",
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

export const hvacUnitTypeLabels: Record<HvacUnitType, string> = {
  AHU: "AHU",
  SPLIT: "Split",
  VRF: "VRF / VRV",
  FAN_COIL: "Fan Coil",
  OTHER: "Other",
};

export const vrfEquipmentGroups = {
  "VRF / VRV indoor": ["WALL_MOUNTED_AC", "CEILING_CASSETTE", "FAN_COIL_UNIT"],
  "VRF / VRV outdoor": ["OUTDOOR_CONDENSER"],
  "Other equipment": ["AIR_HANDLING_UNIT", "PACKAGED_UNIT", "GENERIC"],
} as const satisfies Record<string, readonly EquipmentSubtype[]>;
