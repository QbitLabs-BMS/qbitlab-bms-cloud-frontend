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

export function mountingSide(placement: FloorPlanPlacement, published: FloorPlanDraft, wall: Wall): MountingSide {
  const { width, height } = published.geometry.source;
  return measureWall(wall, [placement.x * width / 100, placement.y * height / 100]).across < 0 ? -1 : 1;
}

export function snapToWall(
  placement: FloorPlanPlacement, published: FloorPlanDraft, wall: Wall, side: MountingSide,
  size: [number, number, number], elevation?: number,
): FloorPlanPlacement | undefined {
  const { width, height } = published.geometry.source;
  const scale = published.scene.worldUnitsPerSourcePixel;
  const { length, tangentX, tangentY, along } = measureWall(wall, [placement.x * width / 100, placement.y * height / 100]);
  const inset = size[0] / (2 * scale);
  if (inset * 2 > length) return;
  const center = Math.min(length - inset, Math.max(inset, along));
  const offset = side * (wall.thicknessPx + size[2] / scale) / 2;
  const x = (wall.start[0] + tangentX * center - tangentY * offset) * 100 / width;
  const y = (wall.start[1] + tangentY * center + tangentX * offset) * 100 / height;
  if (x < 0 || x > 100 || y < 0 || y > 100) return;
  const candidate = {
    ...placement, x, y,
    rotationDegrees: normalizedDegrees(Math.atan2(tangentY, tangentX) * 180 / Math.PI + (side === -1 ? 180 : 0)),
    mountingMode: "WALL" as const, wallId: wall.id, wallModelRevisionId: published.revisionId, wallReferenceStatus: "CURRENT" as const,
  };
  if (!wallMountIssue(candidate, published, wall, side, size, elevation)) return candidate;
}

export const wallFitMessage = "The equipment must fit on an exposed wall face, clear of openings and adjacent walls, within the source image.";

export function wallMountIssue(
  placement: FloorPlanPlacement, published: FloorPlanDraft, wall: Wall, side: MountingSide,
  size: [number, number, number], elevation = placement.mountingElevationMeters ?? 0,
) {
  const { width, height } = published.geometry.source;
  const scale = published.scene.worldUnitsPerSourcePixel;
  const center: PlanPoint = [placement.x * width / 100, placement.y * height / 100];
  const { along, across, length, tangentX, tangentY } = measureWall(wall, center);
  const halfWidth = size[0] / 2, halfDepth = size[2] / 2;
  const from = along * scale - halfWidth, to = along * scale + halfWidth;
  const bottom = elevation, top = bottom + size[1];
  const epsilon = 1e-6;
  const faceOffset = wall.thicknessPx * scale / 2;
  if (from < -epsilon || to > length * scale + epsilon || bottom < 0 || top > published.geometry.wallHeightMeters + epsilon ||
      Math.abs(across * scale * side - faceOffset - halfDepth) > epsilon) return wallFitMessage;

  const faces = (published.scene.wallMesh?.exposed ?? []).filter((face) =>
    face.wallId === wall.id && face.side === side && face.top > bottom + epsilon && face.bottom < top - epsilon);
  const levels = [...new Set([bottom, top, ...faces.flatMap((face) =>
    [Math.max(bottom, face.bottom), Math.min(top, face.top)])])].sort((a, b) => a - b);
  const alongFace = ([x, z]: PlanPoint) => (x - wall.start[0] * scale) * tangentX + (z - wall.start[1] * scale) * tangentY;
  for (let index = 1; index < levels.length; index++) {
    if (levels[index] - levels[index - 1] <= epsilon) continue;
    const middle = (levels[index] + levels[index - 1]) / 2;
    const spans = faces.filter((face) => face.bottom < middle && face.top > middle).map((face) => {
      const a = alongFace(face.start), b = alongFace(face.end);
      return [Math.min(a, b), Math.max(a, b)];
    }).sort(([a], [b]) => a - b);
    let cursor = from;
    for (const [start, end] of spans) {
      if (start > cursor + epsilon) break;
      cursor = Math.max(cursor, end);
    }
    if (cursor < to - epsilon) return wallFitMessage;
  }

  const centerX = center[0] * scale, centerZ = center[1] * scale;
  const axis: PlanPoint = [tangentX, tangentY], normal: PlanPoint = [-tangentY, tangentX];
  const dot = ([x, z]: PlanPoint, [u, v]: PlanPoint) => x * u + z * v;
  for (const { position: [x, y, z], size: [w, h, d], rotationY } of published.scene.walls) {
    if (bottom >= y + h / 2 - epsilon || top <= y - h / 2 + epsilon) continue;
    const alongWall: PlanPoint = [Math.cos(rotationY), -Math.sin(rotationY)];
    const acrossWall: PlanPoint = [-alongWall[1], alongWall[0]];
    const delta: PlanPoint = [x - centerX, z - centerZ];
    if ([axis, normal, alongWall, acrossWall].every((direction) =>
      Math.abs(dot(delta, direction)) < halfWidth * Math.abs(dot(axis, direction)) +
        halfDepth * Math.abs(dot(normal, direction)) + w / 2 * Math.abs(dot(alongWall, direction)) +
        d / 2 * Math.abs(dot(acrossWall, direction)) - epsilon)) return wallFitMessage;
  }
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

  return layer.placements.flatMap(placement => {
    const hvac = byId.get(placement.itemId);
    if (!hvac || hvac.lifecycleStatus === "DECOMMISSIONED" || !isAlignedPlacement(placement, source.revision)) return [];
    const subtype = equipmentSubtype(hvac);
    const size = placementSize(placement, subtype);
    const ceilingMounted = placement.mountingMode === "CEILING" || placement.mountingMode == null && subtype === "CEILING_CASSETTE";
    const defaultElevation = ceilingMounted && scene.ceilingHeight !== undefined
      ? Math.max(0, scene.ceilingHeight - size[1]) : equipmentDimensions[subtype].elevation;
    const elevation = placement.mountingMode === "FLOOR" ? 0 : placement.mountingElevationMeters ?? defaultElevation;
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
