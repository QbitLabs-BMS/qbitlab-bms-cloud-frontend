import type { HvacDto } from "@/api/bms";
import { sourceToWorld, type BuildingScene } from "@/components/FloorPlan/Model/geometry";
import type { FloorPlanPlacement } from "@/components/FloorPlan/types/floorplan.types";
import { equipmentSubtype, type EquipmentSubtype } from "@/utils/hvacEquipment";

export type EquipmentLayer = {
  placements: readonly FloorPlanPlacement[];
  hvacs: readonly HvacDto[];
};

export const equipmentDimensions: Record<EquipmentSubtype, {
  size: [width: number, height: number, depth: number];
  elevation: number;
}> = {
  AIR_HANDLING_UNIT: { size: [2.4, 1.5, 1.1], elevation: 0 },
  WALL_MOUNTED_AC: { size: [0.95, 0.3, 0.24], elevation: 2.1 },
  CEILING_CASSETTE: { size: [0.84, 0.2, 0.84], elevation: 2.4 },
  OUTDOOR_CONDENSER: { size: [0.96, 0.7, 0.4], elevation: 0 },
  FAN_COIL_UNIT: { size: [1, 0.42, 0.5], elevation: 0 },
  PACKAGED_UNIT: { size: [2, 1.35, 1.3], elevation: 0 },
  GENERIC: { size: [0.65, 0.6, 0.5], elevation: 0 },
};

export function isAlignedPlacement(placement: FloorPlanPlacement, sourceRevision?: number) {
  return sourceRevision != null && placement.coordinateFrame === "SOURCE_IMAGE_PERCENT_V1" &&
    placement.alignmentStatus === "CURRENT_SOURCE" && placement.sourceRevision === sourceRevision &&
    Number.isFinite(placement.x) && placement.x >= 0 && placement.x <= 100 &&
    Number.isFinite(placement.y) && placement.y >= 0 && placement.y <= 100;
}

export function projectEquipment(scene: BuildingScene, layer?: EquipmentLayer) {
  const { source, worldUnitsPerSourcePixel } = scene;
  if (!source || !layer) return [];
  const byId = new Map(layer.hvacs.map((hvac) => [hvac.hvacId, hvac]));

  return layer.placements.filter((placement) => isAlignedPlacement(placement, source.revision)).map((placement) => {
    const hvac = byId.get(placement.itemId);
    const subtype = equipmentSubtype(hvac);
    const { size, elevation } = equipmentDimensions[subtype];
    return {
      id: placement.itemId,
      name: hvac?.hvacName ?? hvac?.name ?? placement.itemName,
      hvac,
      subtype,
      size,
      position: sourceToWorld(
        [placement.x * source.width / 100, placement.y * source.height / 100],
        placement.mountingElevationMeters ?? elevation,
        worldUnitsPerSourcePixel,
      ),
      // Looking down, positive angles turn clockwise from the source image's positive X axis.
      rotationY: -(placement.rotationDegrees ?? 0) * Math.PI / 180,
    };
  });
}

export type ProjectedEquipment = ReturnType<typeof projectEquipment>[number];
