import type { HvacDto } from "@/api/bms";
import { sourceToWorld, type BuildingScene, type FloorPlanDraft, type PlanPoint } from "@/components/FloorPlan/Model/geometry";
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

export const dimensionFields = ["widthMeters", "heightMeters", "depthMeters"] as const;
export type MountingSide = 1 | -1;
type Wall = FloorPlanDraft["geometry"]["walls"][number];

export function placementSize(placement: FloorPlanPlacement, subtype: EquipmentSubtype): [number, number, number] {
  const [width, height, depth] = equipmentDimensions[subtype].size;
  return [placement.widthMeters ?? width, placement.heightMeters ?? height, placement.depthMeters ?? depth];
}

export function worldToPlacement(scene: BuildingScene, x: number, z: number) {
  const { source, worldUnitsPerSourcePixel: scale } = scene;
  if (!source) return undefined;
  return { x: x * 100 / (source.width * scale), y: z * 100 / (source.height * scale) };
}

export function isStaleWall(placement: FloorPlanPlacement, published?: FloorPlanDraft) {
  if (placement.mountingMode !== "WALL" || !placement.wallId) return false;
  return placement.wallReferenceStatus === "STALE" || !!published && (
    placement.wallModelRevisionId?.toLowerCase() !== published.revisionId.toLowerCase() ||
    !published.geometry.walls.some((wall) => wall.id === placement.wallId)
  );
}

function measureWall(wall: Wall, [x, y]: PlanPoint) {
  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  const length = Math.hypot(dx, dy);
  const tangentX = dx / length;
  const tangentY = dy / length;
  const offsetX = x - wall.start[0];
  const offsetY = y - wall.start[1];
  return {
    length, tangentX, tangentY,
    along: offsetX * tangentX + offsetY * tangentY,
    across: -offsetX * tangentY + offsetY * tangentX,
  };
}

export function wallUnderPoint(published: FloorPlanDraft, point: PlanPoint) {
  let match: { wall: Wall; side: MountingSide; distance: number } | undefined;
  for (const wall of published.geometry.walls) {
    const { length, along, across } = measureWall(wall, point);
    const distance = Math.hypot(along - Math.min(length, Math.max(0, along)), across);
    if (distance <= wall.thicknessPx / 2 + 0.01 && (!match || distance < match.distance)) {
      match = { wall, side: across < 0 ? -1 : 1, distance };
    }
  }
  return match;
}

export function mountingSide(placement: FloorPlanPlacement, published: FloorPlanDraft, wall: Wall): MountingSide {
  const { width, height } = published.geometry.source;
  return measureWall(wall, [placement.x * width / 100, placement.y * height / 100]).across < 0 ? -1 : 1;
}

export function snapToWall(
  placement: FloorPlanPlacement, published: FloorPlanDraft, wall: Wall, side: MountingSide,
  size: [number, number, number],
): FloorPlanPlacement | undefined {
  const { width, height } = published.geometry.source;
  const scale = published.scene.worldUnitsPerSourcePixel;
  const { length, tangentX, tangentY, along } = measureWall(wall, [placement.x * width / 100, placement.y * height / 100]);
  const inset = Math.min(length / 2, size[0] / (2 * scale));
  const center = Math.min(length - inset, Math.max(inset, along));
  const offset = side * (wall.thicknessPx + size[2] / scale) / 2;
  const x = (wall.start[0] + tangentX * center - tangentY * offset) * 100 / width;
  const y = (wall.start[1] + tangentY * center + tangentX * offset) * 100 / height;
  if (x < 0 || x > 100 || y < 0 || y > 100) return undefined;
  return {
    ...placement, x, y,
    rotationDegrees: normalizedDegrees(Math.atan2(tangentY, tangentX) * 180 / Math.PI + (side === -1 ? 180 : 0)),
    mountingMode: "WALL", wallId: wall.id, wallModelRevisionId: published.revisionId, wallReferenceStatus: "CURRENT",
  };
}

export function normalizedDegrees(degrees: number) {
  return (Math.round(degrees * 1000) % 360000 + 360000) % 360000 / 1000;
}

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
    const size = placementSize(placement, subtype);
    const elevation = placement.mountingMode === "FLOOR" ? 0
      : placement.mountingElevationMeters ?? equipmentDimensions[subtype].elevation;
    return {
      id: placement.itemId,
      name: hvac?.hvacName ?? hvac?.name ?? placement.itemName,
      hvac,
      subtype,
      placement,
      size,
      position: sourceToWorld(
        [placement.x * source.width / 100, placement.y * source.height / 100],
        elevation,
        worldUnitsPerSourcePixel,
      ),
      // Looking down, positive angles turn clockwise from the source image's positive X axis.
      rotationY: -(placement.rotationDegrees ?? 0) * Math.PI / 180,
    };
  });
}

export type ProjectedEquipment = ReturnType<typeof projectEquipment>[number];
