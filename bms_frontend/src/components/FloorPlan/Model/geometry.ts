import { z } from "zod";
import { buildFloorMesh, buildWallMesh, type WallMesh } from "./sceneMesh";

export type PlanPoint = readonly [x: number, z: number];

export type ModelSurface = {
  id: string;
  outline: readonly PlanPoint[];
};

export type ModelBox = {
  position: [x: number, y: number, z: number];
  size: [width: number, height: number, depth: number];
  rotationY: number;
  wallId?: string;
};

export type GeometryIssueType = "endpoint" | "gap" | "alignment" | "fragment" | "duplicate" | "junction" |
  "missing" | "boundary" | "opening" | "invalid";
export type GeometryIssue = {
  id: string;
  type: GeometryIssueType;
  severity: "error" | "warning";
  wallIds: readonly string[];
  endpoints?: readonly { wallId: string; edge: "start" | "end" }[];
  opening?: { layer: OpeningLayer; id: string };
  message: string;
};

export type BuildingScene = {
  source?: GeometryDocument["source"];
  bounds: {
    center: [x: number, y: number, z: number];
    radius: number;
  };
  floor: ModelSurface | null;
  rooms: readonly ModelSurface[];
  walls: readonly ModelBox[];
  frames: readonly ModelBox[];
  glazing: readonly ModelBox[];
  // Metres for calibrated scenes and display units for uncalibrated previews.
  worldUnitsPerSourcePixel: number;
  estimatedScale: boolean;
  reviewRequired: boolean;
  ceilingHeight?: number;
  wallMesh?: WallMesh;
  floorMesh?: ReturnType<typeof buildFloorMesh>;
  issues?: readonly GeometryIssue[];
  invalidElementIds?: readonly string[];
};

type Segment = {
  start: PlanPoint;
  end: PlanPoint;
};

type PlanWall = Segment & {
  id: string;
  thicknessPixels: number;
};

type PlanOpening = Segment & {
  id?: string;
  widthPx?: number;
  kind: "door" | "window";
  wallIds: readonly string[];
  placementMode?: OpeningPlacementMode;
};

export type BuildingPlan = {
  widthPixels: number;
  heightPixels: number;
  metersPerPixel: number | null;
  wallHeightMeters: number;
  floor: ModelSurface | null;
  rooms: readonly ModelSurface[];
  walls: readonly PlanWall[];
  openings: readonly PlanOpening[];
  reviewRequired?: boolean;
};

const PREVIEW_SPAN_TO_WALL_HEIGHT = 6;
// Opening elevations are display estimates.
export const PROVISIONAL_OPENING_HEIGHTS = { door: 2.05, window: 1.2, sill: 0.9 };
const EPSILON = 0.000001;
const OPENING_TOLERANCE_PX = 12;
const ATTACHMENT_TOLERANCE_PX = 6;
const OPENING_WIDTH_TOLERANCE_PX = 2;
const OPENING_ANGLE_TOLERANCE = Math.sin(5 * Math.PI / 180);
const MAX_SURFACE_VERTICES = 50_000;

const pointSchema = z.tuple([z.number(), z.number()]);
const idSchema = z.string().refine((id) => id.trim().length > 0);
const revisionSchema = z.int().positive();
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i);
const flags = {
  uncertain: z.boolean().optional(),
  manualReview: z.boolean().optional(),
};
const surfaceSchema = z.looseObject({
  polygon: z.array(pointSchema).min(3).max(1000),
  ...flags,
});
const roomSchema = surfaceSchema.extend({ id: idSchema });
const wallSchema = z.looseObject({
  id: idSchema,
  start: pointSchema,
  end: pointSchema,
  thicknessPx: z.number().min(1).max(200),
  ...flags,
});
export const openingPlacementModes = ["ALIGNED_GAP", "CORNER_GAP", "WALL_CUT"] as const;
export type OpeningPlacementMode = typeof openingPlacementModes[number];
const openingSchema = z.looseObject({
  id: idSchema,
  start: pointSchema,
  end: pointSchema,
  placementMode: z.enum(openingPlacementModes).optional(),
  wallRefs: z.union([z.tuple([idSchema]), z.tuple([idSchema, idSchema])]),
  widthPx: z.number(),
  ...flags,
}).refine(({ placementMode, wallRefs, widthPx }) =>
  wallRefs.length === (placementMode === "WALL_CUT" ? 1 : 2) &&
  (placementMode !== undefined || widthPx > 0));
const geometrySchema = z.looseObject({
  schemaVersion: z.literal("1.0"),
  source: z.looseObject({
    revision: revisionSchema,
    sha256: sha256Schema,
    width: z.int().min(1).max(5000),
    height: z.int().min(1).max(5000),
    coordinateFrame: z.looseObject({
      origin: z.literal("top-left"),
      positiveX: z.literal("right"),
      positiveY: z.literal("down"),
      unit: z.literal("source-pixel"),
    }),
  }),
  scale: z.looseObject({
    calibrated: z.boolean().optional(),
    metersPerPixel: z.number().positive().max(10).nullable(),
  }),
  wallHeightMeters: z.number().min(1).max(10),
  buildingBoundary: surfaceSchema,
  suitability: z.looseObject(flags).optional(),
  walls: z.array(wallSchema).min(1).max(2000),
  rooms: z.array(roomSchema).min(1).max(500),
  doors: z.array(openingSchema).max(1000),
  windows: z.array(openingSchema).max(1000),
  reviewConfirmed: z.boolean().optional(),
});
const envelopeSchema = z.object({
  revisionId: z.guid(),
  revisionNo: revisionSchema,
  sourceRevision: revisionSchema,
  sourceSha256: sha256Schema,
  geometry: geometrySchema,
});

export type GeometryDocument = z.infer<typeof geometrySchema>;
export type FloorPlanDraft = z.infer<typeof envelopeSchema> & { scene: BuildingScene; geometryReadOnly?: boolean };
export type SourcePoint = z.infer<typeof pointSchema>;
type GeometryOpening = GeometryDocument["doors"][number];
type GeometryWall = GeometryDocument["walls"][number];
export type OpeningLayer = "doors" | "windows";
type ReviewFlags = z.infer<z.ZodObject<typeof flags>>;

export function emptyManualGeometry(source: GeometryDocument["source"]): GeometryDocument {
  return {
    schemaVersion: "1.0",
    source,
    scale: { calibrated: false, metersPerPixel: null },
    wallHeightMeters: 3,
    buildingBoundary: { polygon: [], uncertain: true, manualReview: true },
    suitability: { classification: "architectural_candidate", uncertain: true, manualReview: true },
    walls: [],
    rooms: [],
    doors: [],
    windows: [],
    reviewConfirmed: false,
  };
}

export function manualGeometryIssue(geometry: GeometryDocument) {
  if (!geometry.buildingBoundary.polygon.length || !geometry.walls.length || !geometry.rooms.length) {
    return "Draw a building boundary, at least one wall, and at least one room to save the draft.";
  }
  try {
    buildGeometryScene(geometry);
  } catch {
    return "Correct invalid geometry before saving the manual draft.";
  }
  if (JSON.stringify(geometry).length > 2_000_000) return "The geometry exceeds the server size limit.";
}

export function elementNeedsReview({ uncertain, manualReview }: ReviewFlags) {
  return uncertain !== false || manualReview !== false;
}

export function unresolvedElementCount({ buildingBoundary, walls, rooms, doors, windows }: GeometryDocument) {
  return [buildingBoundary, ...walls, ...rooms, ...doors, ...windows].filter(elementNeedsReview).length;
}

export function suitabilityNeedsReview(suitability: GeometryDocument["suitability"]) {
  return suitability?.classification !== "architectural_candidate" ||
    suitability.manualReview !== false || suitability.uncertain === true;
}

export function isModelReviewed(geometry: GeometryDocument) {
  return geometry.reviewConfirmed === true && !suitabilityNeedsReview(geometry.suitability) &&
    unresolvedElementCount(geometry) === 0;
}

// Geometry editor operations replace the elements they modify and retain the others.
export function reopenGeometryReview(previous: GeometryDocument, next: GeometryDocument): GeometryDocument {
  const scaleChanged = previous.scale.calibrated !== next.scale.calibrated ||
    previous.scale.metersPerPixel !== next.scale.metersPerPixel;
  const heightChanged = previous.wallHeightMeters !== next.wallHeightMeters;
  const oldWalls = new Set(previous.walls);
  const affectedWallIds = new Set(next.walls.filter((wall) => !oldWalls.has(wall)).map(({ id }) => id));
  const physicallyChanged = changedWallIds(previous, next);
  const affectedWallSegments = [...previous.walls, ...next.walls].filter((wall) => physicallyChanged.has(wall.id));
  const affectedOutline = (polygon: SourcePoint[]) => affectedWallSegments.some((wall) => wallTouchesOutline(wall, polygon));
  const reopen = <T extends ReviewFlags>(item: T, affected: boolean): T =>
    affected ? { ...item, uncertain: true, manualReview: true } : item;
  const reopenOpenings = (layer: "doors" | "windows") => {
    const oldOpenings = new Set(previous[layer]);
    return next[layer].map((opening) => reopen(opening, scaleChanged || heightChanged ||
      !oldOpenings.has(opening) || opening.wallRefs.some((id) => affectedWallIds.has(id))));
  };
  const oldRooms = new Set(previous.rooms);
  return {
    ...next,
    reviewConfirmed: false,
    buildingBoundary: reopen(next.buildingBoundary, scaleChanged || previous.buildingBoundary !== next.buildingBoundary ||
      affectedOutline(next.buildingBoundary.polygon)),
    walls: next.walls.map((wall) => reopen(wall, scaleChanged || heightChanged || affectedWallIds.has(wall.id))),
    rooms: next.rooms.map((room) => reopen(room, scaleChanged || !oldRooms.has(room) || affectedOutline(room.polygon))),
    doors: reopenOpenings("doors"),
    windows: reopenOpenings("windows"),
  };
}

export class InvalidModelGeometryError extends Error {}

const renderingEnvelopeSchema = envelopeSchema.extend({
  geometry: geometrySchema.extend({
    buildingBoundary: z.unknown(),
    walls: z.array(z.unknown()).min(1).max(2000),
    rooms: z.array(z.unknown()).min(1).max(500),
    doors: z.array(z.unknown()).max(1000),
    windows: z.array(z.unknown()).max(1000),
  }),
});

export function decodeFloorPlanDraft(payload: unknown, expectedSourceRevision?: number): FloorPlanDraft {
  const parsed = renderingEnvelopeSchema.safeParse(payload);
  if (!parsed.success) fail();
  const { geometry, sourceRevision, sourceSha256 } = parsed.data;
  if (geometry.source.revision !== sourceRevision || geometry.source.sha256.toLowerCase() !== sourceSha256.toLowerCase() ||
      (expectedSourceRevision !== undefined && expectedSourceRevision !== sourceRevision)) fail();

  const invalid: string[] = [];
  function readElement<T>(schema: z.ZodType<T>, element: unknown, label: string): T | undefined {
    const result = schema.safeParse(element);
    if (result.success) return result.data;
    const id = typeof element === "object" && element && "id" in element && typeof element.id === "string"
      ? element.id : label;
    invalid.push(id);
  }

  const boundary = readElement(surfaceSchema, geometry.buildingBoundary, "boundary");
  const document: GeometryDocument = {
    ...geometry,
    buildingBoundary: boundary ?? { polygon: [], uncertain: true },
    walls: geometry.walls.flatMap((item, index) => readElement(wallSchema, item, `wall ${index + 1}`) ?? []),
    rooms: geometry.rooms.flatMap((item, index) => readElement(roomSchema, item, `room ${index + 1}`) ?? []),
    doors: geometry.doors.flatMap((item, index) => readElement(openingSchema, item, `door ${index + 1}`) ?? []),
    windows: geometry.windows.flatMap((item, index) => readElement(openingSchema, item, `window ${index + 1}`) ?? []),
  };
  const scene = renderGeometry(document, true, invalid);
  return { ...parsed.data, geometry: document, scene, geometryReadOnly: invalid.length > 0 };
}

export function decodeBuildingModel(payload: unknown, expectedSourceRevision?: number): BuildingScene {
  return decodeFloorPlanDraft(payload, expectedSourceRevision).scene;
}

export function buildGeometryScene(document: GeometryDocument, tolerant = false): BuildingScene {
  const parsed = geometrySchema.safeParse(document);
  if (!parsed.success) fail();
  return renderGeometry(parsed.data, tolerant);
}

function renderGeometry(geometry: GeometryDocument, tolerant: boolean, invalid: readonly string[] = []): BuildingScene {
  const { source, scale, buildingBoundary, walls, rooms, doors, windows } = geometry;
  if ((scale.calibrated === true) !== (scale.metersPerPixel !== null)) fail();
  const scene = buildScene({
    widthPixels: source.width,
    heightPixels: source.height,
    metersPerPixel: scale.metersPerPixel,
    wallHeightMeters: geometry.wallHeightMeters,
    floor: buildingBoundary.polygon.length === 0 ? null : { id: "boundary", outline: buildingBoundary.polygon },
    rooms: rooms.map(({ id, polygon }) => ({ id, outline: polygon })),
    walls: walls.map(({ id, start, end, thicknessPx }) => ({ id, start, end, thicknessPixels: thicknessPx })),
    openings: [...doors.map((door) => ({ ...door, kind: "door" as const })),
      ...windows.map((window) => ({ ...window, kind: "window" as const }))]
      .map(({ id, widthPx, kind, start, end, wallRefs, placementMode }) => ({ id, widthPx, kind, start, end, wallIds: wallRefs, placementMode })),
    reviewRequired: !isModelReviewed(geometry),
  }, tolerant, invalid);
  return { ...scene, source };
}

export function sourceDistance(start: PlanPoint, end: PlanPoint): number {
  return Math.hypot(end[0] - start[0], end[1] - start[1]);
}

export function changedWallIds(previous: GeometryDocument, next: GeometryDocument) {
  const remaining = new Map(next.walls.map((wall) => [wall.id, wall]));
  const changed = new Set<string>();
  for (const wall of previous.walls) {
    const match = remaining.get(wall.id);
    if (!match || sourceDistance(wall.start, match.start) > EPSILON ||
        sourceDistance(wall.end, match.end) > EPSILON || wall.thicknessPx !== match.thicknessPx) changed.add(wall.id);
    remaining.delete(wall.id);
  }
  for (const id of remaining.keys()) changed.add(id);
  return changed;
}

function pointSegmentDistance(point: PlanPoint, segment: Segment) {
  const length = lengthOf(segment);
  if (length < EPSILON) return sourceDistance(point, segment.start);
  const { along, offset } = measureFrom(segment, point, length);
  return Math.hypot(along - Math.max(0, Math.min(length, along)), offset);
}

export function segmentIntersection(a: Segment, b: Segment) {
  const ax = a.end[0] - a.start[0], ay = a.end[1] - a.start[1];
  const bx = b.end[0] - b.start[0], by = b.end[1] - b.start[1];
  const denominator = ax * by - ay * bx;
  if (Math.abs(denominator) < EPSILON) return undefined;
  const x = b.start[0] - a.start[0], y = b.start[1] - a.start[1];
  return { a: (x * by - y * bx) / denominator, b: (x * ay - y * ax) / denominator };
}

function segmentDistance(a: Segment, b: Segment) {
  const hit = segmentIntersection(a, b);
  if (hit && hit.a >= 0 && hit.a <= 1 && hit.b >= 0 && hit.b <= 1) return 0;
  return Math.min(pointSegmentDistance(a.start, b), pointSegmentDistance(a.end, b),
    pointSegmentDistance(b.start, a), pointSegmentDistance(b.end, a));
}

function wallTouchesOutline(wall: GeometryWall, polygon: SourcePoint[]) {
  return polygon.some((start, index) => segmentDistance({ start, end: polygon[(index + 1) % polygon.length] }, wall)
    <= wall.thicknessPx / 2 + 1);
}

export function disconnectedWallEndpoints(geometry: GeometryDocument) {
  const openings = [...geometry.doors, ...geometry.windows];
  return geometry.walls.flatMap((wall) => [wall.start, wall.end].filter((endpoint) =>
    !geometry.walls.some((other) => {
      const [x, y] = endpoint;
      return wall !== other &&
        x >= Math.min(other.start[0], other.end[0]) - 1 && x <= Math.max(other.start[0], other.end[0]) + 1 &&
        y >= Math.min(other.start[1], other.end[1]) - 1 && y <= Math.max(other.start[1], other.end[1]) + 1 &&
        pointSegmentDistance(endpoint, other) <= 1;
    }) &&
    !openings.some((opening) => {
      if (opening.placementMode === "WALL_CUT") return false;
      const index = opening.wallRefs.indexOf(wall.id);
      const edge = index === 0 ? opening.start : opening.end;
      const distance = sourceDistance(endpoint, edge);
      return index >= 0 && distance <= OPENING_TOLERANCE_PX &&
        distance <= sourceDistance(endpoint === wall.start ? wall.end : wall.start, edge);
    })));
}

export type SnapGuide = { point: SourcePoint; label: "Endpoint" | "Horizontal" | "Vertical" | "Perpendicular" };

export function snapWallPoint(walls: readonly GeometryWall[], point: SourcePoint, tolerance: number, anchor?: SourcePoint): SnapGuide | undefined {
  let endpoint: SourcePoint | undefined;
  let distance = tolerance;
  for (const wall of walls) {
    for (const candidate of [wall.start, wall.end]) {
      const next = sourceDistance(point, candidate);
      if (next <= distance && (!anchor || sourceDistance(candidate, anchor) >= 1)) {
        endpoint = candidate;
        distance = next;
      }
    }
  }
  if (endpoint) return { point: endpoint, label: "Endpoint" };
  if (!anchor) return;

  const candidates: SnapGuide[] = [
    { point: [point[0], anchor[1]], label: "Horizontal" },
    { point: [anchor[0], point[1]], label: "Vertical" },
  ];
  for (const wall of walls) {
    const length = lengthOf(wall);
    if (length < 1 || pointSegmentDistance(anchor, wall) > tolerance * 2) continue;
    const normal = [(wall.start[1] - wall.end[1]) / length, (wall.end[0] - wall.start[0]) / length];
    const along = (point[0] - anchor[0]) * normal[0] + (point[1] - anchor[1]) * normal[1];
    candidates.push({ point: [anchor[0] + normal[0] * along, anchor[1] + normal[1] * along], label: "Perpendicular" });
  }
  let guide: SnapGuide | undefined;
  for (const candidate of candidates) {
    const next = sourceDistance(point, candidate.point);
    if (next < distance && sourceDistance(anchor, candidate.point) >= 1) {
      guide = candidate;
      distance = next;
    }
  }
  return guide;
}

function cutsOpening(wall: Segment, opening: Segment) {
  const length = lengthOf(opening);
  if (length < 1) return false;
  const hit = segmentIntersection(opening, wall);
  if (hit) {
    // Allow a terminal connection at an opening edge rounded to the nearest source pixel.
    const margin = Math.min(1 / length, 0.15) + EPSILON;
    return hit.a > margin && hit.a < 1 - margin && hit.b >= 0 && hit.b <= 1;
  }
  const start = measureFrom(opening, wall.start, length), end = measureFrom(opening, wall.end, length);
  return Math.max(start.offset, end.offset) <= 1 &&
    Math.min(length, Math.max(start.along, end.along)) - Math.max(0, Math.min(start.along, end.along)) > 1;
}

function projection(point: PlanPoint, { start, end }: Segment) {
  const dx = end[0] - start[0], dy = end[1] - start[1];
  return ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy);
}

function interpolateOn({ start, end }: Segment, t: number): SourcePoint {
  return [start[0] + t * (end[0] - start[0]), start[1] + t * (end[1] - start[1])];
}

function onOpeningSupport(point: PlanPoint, wall: Segment) {
  const t = projection(point, wall);
  return t >= 0 && t <= 1 && sourceDistance(point, interpolateOn(wall, t)) <= ATTACHMENT_TOLERANCE_PX;
}

function directionMeasure(first: Segment, second: Segment, perpendicular = false) {
  const ax = first.end[0] - first.start[0], ay = first.end[1] - first.start[1];
  const bx = second.end[0] - second.start[0], by = second.end[1] - second.start[1];
  return Math.abs(perpendicular ? ax * bx + ay * by : ax * by - ay * bx) / (lengthOf(first) * lengthOf(second));
}

function cornerSupports(span: Segment, perpendicular: Segment, aligned: Segment) {
  const { start, end } = span;
  if (!onOpeningSupport(start, perpendicular) || !nearWallEnd(end, aligned) || !onOpeningSupport(end, aligned) ||
      directionMeasure(span, aligned) > OPENING_ANGLE_TOLERANCE ||
      directionMeasure(span, perpendicular, true) > OPENING_ANGLE_TOLERANCE) return false;
  const far = sourceDistance(end, aligned.start) <= sourceDistance(end, aligned.end) ? aligned.end : aligned.start;
  return (far[0] - end[0]) * (end[0] - start[0]) + (far[1] - end[1]) * (end[1] - start[1]) >= 0;
}

function nearOpeningBoxes(first: Segment, second: Segment, tolerance: number) {
  return ([0, 1] as const).every((axis) =>
    Math.max(first.start[axis], first.end[axis]) + tolerance >= Math.min(second.start[axis], second.end[axis]) &&
    Math.max(second.start[axis], second.end[axis]) + tolerance >= Math.min(first.start[axis], first.end[axis]));
}

// Match the backend's sampling, including the order of the overlap operands and jamb exclusion.
function openingObstructed(span: Segment, wall: Segment, radius: number) {
  if (!nearOpeningBoxes(span, wall, radius)) return false;
  const length = lengthOf(span);
  const samples = Math.max(8, Math.ceil(length));
  for (let index = 1; index < samples; index++) {
    const t = index / samples;
    if (t * length <= ATTACHMENT_TOLERANCE_PX || (1 - t) * length <= ATTACHMENT_TOLERANCE_PX) continue;
    const point = interpolateOn(span, t);
    const wallT = Math.max(0, Math.min(1, projection(point, wall)));
    if (sourceDistance(point, interpolateOn(wall, wallT)) <= radius) return true;
  }
  return false;
}

function openingOverlaps(first: Segment, second: Segment) {
  if (!nearOpeningBoxes(first, second, 1)) return false;
  const samples = Math.max(8, Math.ceil(lengthOf(first)));
  for (let index = 1; index < samples; index++) {
    const point = interpolateOn(first, index / samples);
    const t = projection(point, second);
    if (t > 0 && t < 1 && sourceDistance(point, interpolateOn(second, t)) <= 1) return true;
  }
  return false;
}

type OpeningSupport = Segment & { id: string };
type OpeningPlacement = Segment & { id?: string; widthPx?: number; placementMode?: OpeningPlacementMode };

function explicitOpeningIssue<Wall extends OpeningSupport>(span: OpeningPlacement, refs: readonly string[],
  walls: ReadonlyMap<string, Wall>, thickness: (wall: Wall) => number) {
  if (!span.placementMode || !openingPlacementModes.includes(span.placementMode)) return "Unsupported opening placement mode.";
  const first = walls.get(refs[0]);
  const second = walls.get(refs[1]);
  const cut = span.placementMode === "WALL_CUT";
  if (!first || (cut ? refs.length !== 1 : refs.length !== 2 || !second || first === second)) {
    return "Select the required distinct supporting walls.";
  }
  const length = lengthOf(span);
  if (length < 1 || span.widthPx === undefined || !Number.isFinite(span.widthPx) ||
      Math.abs(span.widthPx - length) > OPENING_WIDTH_TOLERANCE_PX) {
    return "Opening width must match the endpoint distance within 2 px, with a span of at least 1 px.";
  }
  if (cut) {
    if (!onOpeningSupport(span.start, first) || !onOpeningSupport(span.end, first) ||
        directionMeasure(span, first) > OPENING_ANGLE_TOLERANCE) {
      return "Wall cut must lie within the selected carrier wall and follow its direction.";
    }
  } else if (second && span.placementMode === "ALIGNED_GAP") {
    if (!nearWallEnd(span.start, first) || !nearWallEnd(span.end, second) ||
        directionMeasure(span, first) > OPENING_ANGLE_TOLERANCE || directionMeasure(span, second) > OPENING_ANGLE_TOLERANCE ||
        directionMeasure(first, second) > OPENING_ANGLE_TOLERANCE ||
        sourceDistance(span.end, interpolateOn(first, projection(span.end, first))) > ATTACHMENT_TOLERANCE_PX ||
        !onOpeningSupport(span.start, first) || !onOpeningSupport(span.end, second)) {
      return "Aligned gap requires facing wall ends within 5° and 6 px of alignment.";
    }
  } else if (second && !cornerSupports(span, first, second) &&
      !cornerSupports({ start: span.end, end: span.start }, second, first)) {
    return "Corner gap requires a perpendicular wall attachment and an aligned wall end extending away from the opening.";
  }
  for (const wall of walls.values()) {
    if (cut && wall === first) continue;
    if (openingObstructed(span, wall, thickness(wall) / 2)) return `Opening is obstructed by wall ${wall.id}.`;
  }
}

export function openingSupportIssue(geometry: GeometryDocument, opening: GeometryOpening,
  walls = new Map(geometry.walls.map((wall) => [wall.id, wall]))) {
  const inside = ([x, y]: SourcePoint) => x >= 0 && y >= 0 && x <= geometry.source.width && y <= geometry.source.height;
  if (opening.placementMode) {
    if (!inside(opening.start) || !inside(opening.end)) return `Keep opening ${opening.id} inside the source image.`;
    const issue = explicitOpeningIssue(opening, opening.wallRefs, walls, (wall) => wall.thicknessPx);
    return issue && `${opening.id}: ${issue}`;
  }
  const endpoints = [opening.start, opening.end];
  if (opening.wallRefs.length !== 2 || opening.wallRefs[0] === opening.wallRefs[1] ||
    !endpoints.every(inside) || lengthOf(opening) < 1 ||
    Math.abs(opening.widthPx - lengthOf(opening)) > OPENING_TOLERANCE_PX ||
    !opening.wallRefs.every((id, index) => {
      const wall = walls.get(id);
      return wall && nearWallEnd(endpoints[index], wall);
    })) return `Keep both ends of ${opening.id} attached to distinct walls. Reassign the opening first.`;
}

export function geometryEditIssue(previous: GeometryDocument, next: GeometryDocument, allowEmptyWalls = false,
  incremental = false) {
  const changed = changedWallIds(previous, next);
  const walls = new Map(next.walls.map((wall) => [wall.id, wall]));
  const oldWalls = new Map(previous.walls.map((wall) => [wall.id, wall]));
  if (walls.size > 2000 || walls.size !== next.walls.length || (!allowEmptyWalls && !walls.size)) {
    return "Keep between 1 and 2,000 uniquely identified walls.";
  }
  const inside = ([x, y]: SourcePoint) => x >= 0 && y >= 0 && x <= next.source.width && y <= next.source.height;
  const changedWalls = next.walls.filter((wall) => changed.has(wall.id));
  for (const wall of changedWalls) {
    if (!inside(wall.start) || !inside(wall.end)) return "Keep the wall endpoints inside the source image.";
    if (lengthOf(wall) < 1) return "A wall must be at least one source pixel long.";
    if (!(wall.thicknessPx >= 1 && wall.thicknessPx <= 200)) return "Wall thickness must be between 1 and 200 source pixels.";
    if (next.walls.some((other) => wall !== other &&
        (sourceDistance(wall.start, other.start) < EPSILON && sourceDistance(wall.end, other.end) < EPSILON ||
         sourceDistance(wall.start, other.end) < EPSILON && sourceDistance(wall.end, other.start) < EPSILON))) {
      return "This edit would create a duplicate wall.";
    }
  }
  const touched = [...previous.walls.filter((wall) => changed.has(wall.id)), ...changedWalls];
  const invalidOutline = [next.buildingBoundary, ...next.rooms].some((surface) =>
    touched.some((wall) => wallTouchesOutline(wall, surface.polygon)) && !isSimpleSourcePolygon(surface.polygon));
  if (invalidOutline) return "Correct the nearby room or building outline before changing these walls.";
  if (!(next.wallHeightMeters >= 1 && next.wallHeightMeters <= 10)) return "Global wall height must be between 1 and 10 m.";
  const seen: GeometryOpening[] = [];
  const oldOpenings = new Set([...previous.doors, ...previous.windows]);
  for (const layer of ["doors", "windows"] as const) {
    if (next[layer].length > 1000) return "The plan supports up to 1,000 doors and 1,000 windows.";
    const previousById = new Map(previous[layer].map((opening) => [opening.id, opening]));
    for (const opening of next[layer]) {
      const prior = previousById.get(opening.id);
      const unchangedSupport = prior === opening && !opening.wallRefs.some((id) => changed.has(id));
      if (opening.placementMode || !unchangedSupport) {
        const issue = openingSupportIssue(next, opening, walls);
        if (issue && !(incremental && unchangedSupport && issue === openingSupportIssue(previous, opening, oldWalls))) return issue;
      }
      if (!opening.placementMode) {
        if (changedWalls.some((wall) => {
          if (opening.wallRefs.includes(wall.id) || !cutsOpening(wall, opening)) return false;
          const old = oldWalls.get(wall.id);
          return !old || !prior || !cutsOpening(old, prior);
        })) return `This edit would block the opening ${opening.id}.`;
      }
      if (seen.some((earlier) => (earlier.placementMode || opening.placementMode) &&
          !(incremental && prior === opening && oldOpenings.has(earlier)) &&
          (earlier.id === opening.id || openingOverlaps(earlier, opening)))) {
        return `Opening ${opening.id} overlaps another opening.`;
      }
      seen.push(opening);
    }
  }
}

// Automatic repairs have tighter opening protection than deliberate edits.
export function repairOpeningIssue(changes: readonly { before: GeometryWall; after?: GeometryWall }[],
  openings: readonly GeometryDocument["doors"][number][], deliberate = false) {
  for (const { before, after } of changes) {
    for (const opening of openings) {
      if (!after) {
        if (opening.wallRefs.includes(before.id)) return `Wall ${before.id} anchors opening ${opening.id}.`;
        continue;
      }
      const margin = Math.max(before.thicknessPx, after.thicknessPx) / 2 + 2;
      const ref = opening.wallRefs.indexOf(before.id);
      // An administrator can rotate the far end of an aligned gap support.
      // The full opening validator still checks the fixed jamb and both support axes.
      if (deliberate && ref >= 0 && opening.placementMode === "ALIGNED_GAP") {
        const jamb = ref === 0 ? opening.start : opening.end;
        const attached = sourceDistance(before.start, jamb) < sourceDistance(before.end, jamb) ? "start" : "end";
        if (nearWallEnd(jamb, before) && sourceDistance(before[attached], after[attached]) <= EPSILON &&
          before.thicknessPx === after.thicknessPx) continue;
      }
      const movingOpeningEdge = (["start", "end"] as const).some((edge) =>
        sourceDistance(before[edge], after[edge]) > EPSILON &&
        Math.min(pointSegmentDistance(before[edge], opening), pointSegmentDistance(after[edge], opening)) <= margin);
      const length = lengthOf(opening);
      const inset = Math.min(length / 4, margin);
      const interior = { start: pointAlong(opening, inset, length), end: pointAlong(opening, length - inset, length) };
      if (movingOpeningEdge || cutsOpening(after, opening) || segmentDistance(after, interior) < margin - 2) {
        return `Repair affects opening ${opening.id}.`;
      }
    }
  }
}

function mergeWallSegments(first: GeometryWall, second: GeometryWall, maxGap: number, maxOffset: number) {
  const length = lengthOf(first);
  if (length < 1 || lengthOf(second) < 1 || Math.abs(first.thicknessPx - second.thicknessPx) > 1) return;
  const a = measureFrom(first, second.start, length), b = measureFrom(first, second.end, length);
  const from = Math.min(a.along, b.along), to = Math.max(a.along, b.along);
  if (Math.max(a.offset, b.offset) > maxOffset || Math.max(from - length, -to, 0) > maxGap ||
      (from >= 0 && to <= length)) return;
  const angle = Math.abs(to - from) / lengthOf(second);
  if (angle < Math.cos(5 * Math.PI / 180)) return;
  return { ...first, start: pointAlong(first, Math.min(0, from), length), end: pointAlong(first, Math.max(length, to), length) };
}

export function joinGeometryWalls(geometry: GeometryDocument, first: GeometryWall, second: GeometryWall, tolerance: number) {
  if (first.id === second.id) return;
  const merged = mergeWallSegments(first, second, Math.min(tolerance * 2, 40), Math.min(tolerance / 3, 4));
  if (!merged || [...geometry.doors, ...geometry.windows].some((opening) =>
    opening.wallRefs.some((id) => id === first.id || id === second.id) ||
    (cutsOpening(merged, opening) && !cutsOpening(first, opening) && !cutsOpening(second, opening)))) return;
  const next = { ...geometry, walls: geometry.walls.flatMap((wall) =>
    wall.id === second.id ? [] : wall.id === first.id ? [merged] : [wall]) };
  if (!geometryEditIssue(geometry, next)) return { next, merged };
}

function moveAttachedPoint(point: SourcePoint, before: GeometryWall, after: GeometryWall, wallEnd: boolean) {
  const reverse = wallEnd ? sourceDistance(point, before.end) < sourceDistance(point, before.start)
    : sourceDistance(before.end, after.end) < sourceDistance(before.start, after.start);
  const old = reverse ? { start: before.end, end: before.start } : before;
  const next = reverse ? { start: after.end, end: after.start } : after;
  const oldLength = lengthOf(old), nextLength = lengthOf(next);
  const t = projection(point, old);
  const anchor = pointAlong(next, t * oldLength, nextLength);
  const [x, y] = interpolateOn(old, t);
  const offset = ((point[1] - y) * (old.end[0] - old.start[0]) - (point[0] - x) * (old.end[1] - old.start[1])) / oldLength;
  return [anchor[0] - offset * (next.end[1] - next.start[1]) / nextLength,
    anchor[1] + offset * (next.end[0] - next.start[0]) / nextLength] satisfies SourcePoint;
}

function moveCornerAttachment(original: GeometryOpening, span: { start: SourcePoint; end: SourcePoint },
  perpendicularAtStart: boolean, perpendicular: GeometryWall, alignedBefore: GeometryWall, alignedAfter: GeometryWall) {
  const orient = (segment: Segment) => perpendicularAtStart ? segment : { start: segment.end, end: segment.start };
  const corner = orient(span);
  if (cornerSupports(corner, perpendicular, alignedAfter)) return span;
  // Keep the authored direction relative to the aligned wall as its jamb moves.
  const old = orient(original);
  const [x, y] = [old.start[0] - old.end[0], old.start[1] - old.end[1]];
  const [ax, ay] = [alignedBefore.end[0] - alignedBefore.start[0], alignedBefore.end[1] - alignedBefore.start[1]];
  const [bx, by] = [alignedAfter.end[0] - alignedAfter.start[0], alignedAfter.end[1] - alignedAfter.start[1]];
  const norm = lengthOf(alignedBefore) * lengthOf(alignedAfter);
  const cosine = (ax * bx + ay * by) / norm, sine = (ax * by - ay * bx) / norm;
  const ray = { start: corner.end, end: [corner.end[0] + x * cosine - y * sine,
    corner.end[1] + x * sine + y * cosine] as SourcePoint };
  const hit = segmentIntersection(ray, perpendicular);
  if (!hit || hit.a <= 0 || hit.b < 0 || hit.b > 1) return span;
  const attachment = interpolateOn(perpendicular, hit.b);
  return perpendicularAtStart ? { ...span, start: attachment } : { ...span, end: attachment };
}

export function moveGeometryWall(geometry: GeometryDocument, wall: GeometryWall, allowEmptyWalls = false) {
  const before = geometry.walls.find(({ id }) => id === wall.id);
  if (!before) return { issue: "The wall no longer exists." };
  if (lengthOf(wall) < 1) return { issue: "A wall must be at least one source pixel long." };
  const walls = new Map(geometry.walls.map((item) => [item.id, item]));
  function moveOpening(opening: GeometryOpening) {
    const ref = opening.wallRefs.indexOf(wall.id);
    if (ref < 0 || before === undefined || before.start === wall.start && before.end === wall.end) return opening;
    const cut = opening.placementMode === "WALL_CUT";
    const first = walls.get(opening.wallRefs[0]);
    const second = opening.wallRefs.length === 2 ? walls.get(opening.wallRefs[1]) : undefined;
    const supports = opening.placementMode === "CORNER_GAP" && first && second
      ? cornerSupports(opening, first, second)
        ? { perpendicularAtStart: true, perpendicular: first, aligned: second }
        : { perpendicularAtStart: false, perpendicular: second, aligned: first }
      : undefined;
    const wallEnd = !cut && supports?.perpendicular.id !== wall.id;
    const anchored = {
      start: ref === 0 ? moveAttachedPoint(opening.start, before, wall, wallEnd) : opening.start,
      end: cut || ref === 1 ? moveAttachedPoint(opening.end, before, wall, wallEnd) : opening.end,
    };
    const span = supports ? moveCornerAttachment(opening, anchored, supports.perpendicularAtStart,
      wallEnd ? supports.perpendicular : wall, supports.aligned, wallEnd ? wall : supports.aligned) : anchored;
    return { ...opening, ...span, widthPx: sourceDistance(span.start, span.end) };
  }
  const next = { ...geometry, walls: geometry.walls.map((item) => item === before ? wall : item),
    doors: geometry.doors.map(moveOpening), windows: geometry.windows.map(moveOpening) };
  const issue = geometryEditIssue(geometry, next, allowEmptyWalls);
  return issue ? { issue } : { next };
}

export type OpeningAnchor = { point: SourcePoint; wallId: string };

export function openingAnchors(walls: readonly GeometryWall[], point: SourcePoint, tolerance: number, endpoint: boolean) {
  return walls.flatMap((wall) => {
    const points = endpoint ? [wall.start, wall.end] :
      [interpolateOn(wall, Math.max(0, Math.min(1, projection(point, wall))))];
    return points.map((snapped) => ({ point: snapped, wallId: wall.id, distance: sourceDistance(point, snapped) }))
      .filter(({ distance }) => distance <= tolerance);
  }).sort((a, b) => a.distance - b.distance);
}

type PlacedOpening = { next: GeometryDocument; opening: GeometryOpening; issue?: never };

export function placeGeometryOpening(geometry: GeometryDocument, layer: OpeningLayer, placementMode: OpeningPlacementMode,
  first: OpeningAnchor, second: OpeningAnchor, openingId: string, replace = false, removeWallId?: string, incremental = false,
): PlacedOpening |
   { issue: string; next?: never; opening?: never } {
  const existing = geometry[layer].find((opening) => opening.id === openingId);
  if (replace && !existing) return { issue: "The opening to reassign no longer exists." };
  if (placementMode === "WALL_CUT" && first.wallId !== second.wallId) {
    return { issue: "Select both edges on the same carrier wall." };
  }
  const wallRefs: GeometryOpening["wallRefs"] = placementMode === "WALL_CUT"
    ? [first.wallId] : [first.wallId, second.wallId];
  const opening = { ...existing, id: openingId, start: first.point, end: second.point,
    widthPx: sourceDistance(first.point, second.point), wallRefs, placementMode };
  if (removeWallId && (!existing?.wallRefs.includes(removeWallId) || wallRefs.includes(removeWallId))) {
    return { issue: "Only a previous support released by this reassignment can be removed." };
  }
  const next = {
    ...geometry,
    walls: removeWallId ? geometry.walls.filter(({ id }) => id !== removeWallId) : geometry.walls,
    [layer]: replace ? geometry[layer].map((item) => item === existing ? opening : item) : [...geometry[layer], opening],
  };
  const issue = geometryEditIssue(geometry, next, false, incremental);
  return issue ? { issue } : { next, opening };
}

export function alignedOpeningOptions(geometry: GeometryDocument, layer: OpeningLayer, firstWallId: string,
  secondWallId: string, openingId: string, replace = false, removeWallId?: string, incremental = false,
): { options: PlacedOpening[]; issue?: never } | { issue: string; options?: never } {
  const first = geometry.walls.find(({ id }) => id === firstWallId);
  const second = geometry.walls.find(({ id }) => id === secondWallId);
  if (!first || !second || first === second) return { issue: "Select the required distinct supporting walls." };
  const pairs = [first.start, first.end].flatMap((start) => [second.start, second.end].map((end) =>
    ({ start, end, distance: sourceDistance(start, end) }))).sort((a, b) => a.distance - b.distance);
  const evaluated = pairs.map(({ start, end }) => placeGeometryOpening(geometry, layer, "ALIGNED_GAP",
    { point: start, wallId: firstWallId }, { point: end, wallId: secondWallId }, openingId, replace, removeWallId, incremental));
  const options = evaluated.filter((result): result is PlacedOpening => !!result.next);
  // If every pair fails, report the validator's reason for the closest endpoints.
  return options.length ? { options } : { issue: evaluated[0].issue! };
}

export function proposeGeometryOpening(geometry: GeometryDocument, layer: OpeningLayer, mode: OpeningPlacementMode,
  first: ReturnType<typeof openingAnchors>, second: ReturnType<typeof openingAnchors>,
  openingId: string, replace = false, removeWallId?: string, incremental = false): ReturnType<typeof placeGeometryOpening> {
  if (!first.length || !second.length) return { issue: "Select both edges of the opening." };
  if (first.length * second.length > 256) {
    return { issue: "Too many supports are near these points. Zoom in or choose the supporting walls by name." };
  }
  let closest = Infinity;
  let failure = "No compatible placement was found.";
  const valid = first.flatMap((start) => second.flatMap((end) => {
    const distance = start.distance + end.distance;
    const result = placeGeometryOpening(geometry, layer, mode, start, end, openingId, replace, removeWallId, incremental);
    if (result.next) return [{ result, distance }];
    if (distance < closest) {
      closest = distance;
      failure = result.issue;
    }
    return [];
  })).sort((a, b) => a.distance - b.distance);
  const [best, other] = valid;
  if (!best) return { issue: failure };
  if (other && other.distance - best.distance <= EPSILON) {
    return { issue: "Multiple placements fit these points. Zoom in or choose the supporting walls by name." };
  }
  return best.result;
}

export type OpeningClick = { point: SourcePoint; scale: readonly [number, number] };
type OpeningHit = OpeningAnchor & { wall: GeometryWall; distance: number };
const openingHitRadius = 10;

function openingClickDistance(click: OpeningClick, point: PlanPoint) {
  return Math.hypot((point[0] - click.point[0]) * click.scale[0], (point[1] - click.point[1]) * click.scale[1]);
}

function openingClickHits(walls: readonly GeometryWall[], click: OpeningClick) {
  const ends: OpeningHit[] = [];
  const faces: OpeningHit[] = [];
  for (const wall of walls) {
    if (lengthOf(wall) < 1) continue;
    const addHit = (hits: OpeningHit[], point: SourcePoint) => {
      const distance = openingClickDistance(click, point);
      if (distance <= openingHitRadius || sourceDistance(click.point, point) <= wall.thicknessPx / 2) {
        hits.push({ point, wallId: wall.id, wall, distance });
      }
    };
    addHit(ends, wall.start);
    addHit(ends, wall.end);
    const position = projection(click.point, wall);
    addHit(faces, position <= 0 ? wall.start : position >= 1 ? wall.end : interpolateOn(wall, position));
  }
  return { ends, faces };
}

export function hasOpeningClickSupport(walls: readonly GeometryWall[], click: OpeningClick) {
  const { ends, faces } = openingClickHits(walls, click);
  return !!(ends.length || faces.length);
}

export function automaticOpeningOptions(geometry: GeometryDocument, layer: OpeningLayer,
  firstClick: OpeningClick, secondClick: OpeningClick, openingId: string,
): { options: PlacedOpening[]; issue?: never } | { issue: string; options?: never } {
  const first = openingClickHits(geometry.walls, firstClick);
  const second = openingClickHits(geometry.walls, secondClick);
  const firstCount = first.ends.length + first.faces.length;
  const secondCount = second.ends.length + second.faces.length;
  if (!firstCount || !secondCount) {
    const edge = !firstCount ? "first" : "second";
    return { issue: `The ${edge} click is away from the modeled walls. Click the wall or its end where that edge should attach. If the wall is missing, add it first.` };
  }
  if (firstCount * secondCount > 256) {
    return { issue: "Several walls are close to these points. Zoom in or choose the supporting walls in Placement details." };
  }

  const candidates: {
    mode: OpeningPlacementMode;
    start: OpeningHit;
    end: OpeningHit;
    spanFits: boolean;
    fallback?: { start: OpeningHit; end: OpeningHit };
  }[] = [];
  for (const start of first.ends) for (const end of second.ends) {
    if (start.wallId !== end.wallId) {
      const span = { start: start.point, end: end.point };
      const spanFits = directionMeasure(span, start.wall) <= OPENING_ANGLE_TOLERANCE &&
        directionMeasure(span, end.wall) <= OPENING_ANGLE_TOLERANCE;
      candidates.push({ mode: "ALIGNED_GAP", start, end, spanFits });
    }
  }
  for (const start of first.faces) for (const end of second.faces) {
    if (start.wallId === end.wallId) candidates.push({ mode: "WALL_CUT", start, end, spanFits: true });
  }

  function addCorners(faces: OpeningHit[], ends: OpeningHit[], click: OpeningClick, faceFirst: boolean) {
    for (const face of faces) for (const end of ends) {
      if (face.wallId === end.wallId) continue;
      const far = end.point === end.wall.start ? end.wall.end : end.wall.start;
      const hit = segmentIntersection({ start: end.point, end: far }, face.wall);
      const intersection = hit && hit.a < 0 && hit.b >= 0 && hit.b <= 1
        ? interpolateOn(face.wall, hit.b) : undefined;
      const snapped = intersection && (openingClickDistance(click, intersection) <= openingHitRadius ||
        sourceDistance(face.point, intersection) <= ATTACHMENT_TOLERANCE_PX)
        ? { ...face, point: intersection, distance: openingClickDistance(click, intersection) } : undefined;
      const support = snapped && cornerSupports({ start: snapped.point, end: end.point }, face.wall, end.wall)
        ? snapped : face;
      candidates.push({
        mode: "CORNER_GAP", start: faceFirst ? support : end, end: faceFirst ? end : support,
        spanFits: cornerSupports({ start: support.point, end: end.point }, face.wall, end.wall),
        fallback: support !== face && cornerSupports({ start: face.point, end: end.point }, face.wall, end.wall)
          ? { start: faceFirst ? face : end, end: faceFirst ? end : face } : undefined,
      });
    }
  }

  addCorners(first.faces, second.ends, firstClick, true);
  addCorners(second.faces, first.ends, secondClick, false);

  candidates.sort((a, b) => Number(b.spanFits) - Number(a.spanFits) ||
    a.start.distance + a.end.distance - b.start.distance - b.end.distance);
  const valid: PlacedOpening[] = [];
  const keys = new Set<string>();
  let issue: string | undefined;
  for (const { mode, start, end, fallback } of candidates) {
    let result = placeGeometryOpening(geometry, layer, mode, start, end, openingId);
    if (!result.next && fallback) {
      const alternative = placeGeometryOpening(geometry, layer, mode, fallback.start, fallback.end, openingId);
      if (alternative.next) result = alternative;
    }
    if (!result.next) {
      issue ??= result.issue;
      continue;
    }
    const key = JSON.stringify([mode, result.opening.wallRefs, result.opening.start, result.opening.end]);
    if (keys.has(key)) continue;
    keys.add(key);
    valid.push(result);
  }
  if (valid.length) return { options: valid };
  return { issue: issue ?? "These points have no compatible wall supports. Choose both ends of a gap, or choose both edges on the same wall." };
}

export function calibrateScale(start: PlanPoint, end: PlanPoint, metres: number): number | null {
  const pixels = sourceDistance(start, end);
  const scale = metres / pixels;
  return Number.isFinite(scale) && scale > 0 && scale <= 10 && pixels >= 1 ? scale : null;
}

type Interval = readonly [from: number, to: number];

function lengthOf({ start, end }: Segment) {
  return sourceDistance(start, end);
}

export function sourceToWorld(point: PlanPoint, elevation: number, worldUnitsPerSourcePixel: number): ModelBox["position"] {
  return [point[0] * worldUnitsPerSourcePixel, elevation, point[1] * worldUnitsPerSourcePixel];
}

function pointAlong(segment: Segment, distance: number, length: number): SourcePoint {
  const fraction = distance / length;
  return [
    segment.start[0] + (segment.end[0] - segment.start[0]) * fraction,
    segment.start[1] + (segment.end[1] - segment.start[1]) * fraction,
  ];
}

function measureFrom(segment: Segment, point: PlanPoint, length: number) {
  const dx = (segment.end[0] - segment.start[0]) / length;
  const dz = (segment.end[1] - segment.start[1]) / length;
  const x = point[0] - segment.start[0];
  const z = point[1] - segment.start[1];
  return { along: x * dx + z * dz, offset: Math.abs(x * dz - z * dx) };
}

function boxAlong(
  segment: Segment,
  [from, to]: Interval,
  length: number,
  bottom: number,
  top: number,
  thickness: number,
  scale: number,
): ModelBox {
  return {
    position: sourceToWorld(pointAlong(segment, (from + to) / 2, length), (bottom + top) / 2, scale),
    size: [(to - from) * scale, top - bottom, thickness],
    rotationY: -Math.atan2(segment.end[1] - segment.start[1], segment.end[0] - segment.start[0]),
  };
}

function fail(): never {
  throw new InvalidModelGeometryError("This model contains invalid or excessive geometry.");
}

function openingOffsetLimit(thickness: number) {
  return Math.min(OPENING_TOLERANCE_PX, thickness / 2 + 1);
}

function measureOpeningAlignment(wall: Segment, opening: Segment) {
  const length = lengthOf(wall);
  const start = measureFrom(wall, opening.start, length);
  const end = measureFrom(wall, opening.end, length);
  return { cosine: Math.abs(start.along - end.along) / lengthOf(opening), offset: Math.max(start.offset, end.offset) };
}

function alignmentIssue({ cosine, offset }: ReturnType<typeof measureOpeningAlignment>, tolerance: number) {
  if (!(cosine >= Math.cos(5 * Math.PI / 180))) return "angle";
  if (!(offset <= tolerance)) return "offset";
}

function nearWallEnd(point: PlanPoint, wall: Segment) {
  return [wall.start, wall.end].some((endpoint) => sourceDistance(point, endpoint) <= OPENING_TOLERANCE_PX);
}

function validPlanElements(plan: BuildingPlan, invalid: Set<string>) {
  const { widthPixels, heightPixels, metersPerPixel, wallHeightMeters, floor, rooms, walls, openings } = plan;
  if (
    !Number.isSafeInteger(widthPixels) || widthPixels < 1 || widthPixels > 5000 ||
    !Number.isSafeInteger(heightPixels) || heightPixels < 1 || heightPixels > 5000 ||
    (metersPerPixel !== null && (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0 || metersPerPixel > 10)) ||
    !Number.isFinite(wallHeightMeters) || wallHeightMeters < 1 || wallHeightMeters > 10 ||
    walls.length > 2000 || openings.length > 2000 || rooms.length > 500
  ) fail();

  const validPoint = ([x, z]: PlanPoint) =>
    Number.isFinite(x) && Number.isFinite(z) && x >= 0 && z >= 0 && x <= widthPixels && z <= heightPixels;
  const validSegment = ({ start, end }: Segment) => validPoint(start) && validPoint(end) && sourceDistance(start, end) >= 1;
  const keep = (id: string, valid: boolean) => {
    if (!valid) invalid.add(id);
    return valid;
  };
  let totalVertices = 0;
  const validSurface = ({ id, outline }: ModelSurface) => {
    totalVertices += outline.length;
    if (totalVertices > MAX_SURFACE_VERTICES) fail();
    return keep(id, outline.length >= 3 && outline.length <= 1000 && outline.every(validPoint) && isSimpleSourcePolygon(outline));
  };
  const verifiedFloor = floor && validSurface(floor) ? floor : null;
  const verifiedRooms = rooms.filter(validSurface);
  const byId = new Map<string, PlanWall>();
  const segmentKeys = new Set<string>();
  for (const wall of walls) {
    const key = [wall.start.join(","), wall.end.join(",")].sort().join("/") + `:${wall.thicknessPixels}`;
    if (!keep(wall.id, validSegment(wall) && wall.thicknessPixels >= 1 && wall.thicknessPixels <= 200 &&
        !byId.has(wall.id) && !segmentKeys.has(key))) continue;
    byId.set(wall.id, wall);
    segmentKeys.add(key);
  }

  const openingIds = new Set<string>();
  const verifiedOpenings: PlanOpening[] = [];
  const seenOpenings: PlanOpening[] = [];
  for (const opening of openings) {
    const id = opening.id ?? opening.kind + " " + (openingIds.size + 1);
    const length = lengthOf(opening);
    const ids = opening.wallIds;
    const explicit = opening.placementMode !== undefined;
    const explicitOverlap = seenOpenings.some((earlier) => (earlier.placementMode || explicit) &&
      ((id === earlier.id) || openingOverlaps(earlier, opening)));
    if (validSegment(opening)) seenOpenings.push(opening);
    if (explicit) {
      const valid = validSegment(opening) && !explicitOverlap &&
        !explicitOpeningIssue(opening, ids, byId, (wall) => wall.thicknessPixels);
      if (keep(id, valid)) verifiedOpenings.push(opening);
      continue;
    }
    const matchingWalls = ids.length === 2 && ids[0] !== ids[1] && ids.every((wallId, index) => {
      const wall = byId.get(wallId);
      return wall && nearWallEnd(index ? opening.end : opening.start, wall) &&
        !alignmentIssue(measureOpeningAlignment(wall, opening), openingOffsetLimit(wall.thicknessPixels));
    });
    const overlaps = explicitOverlap || verifiedOpenings.some((other) => {
      if (other.placementMode) return false;
      const a = measureFrom(other, opening.start, lengthOf(other));
      const b = measureFrom(other, opening.end, lengthOf(other));
      return Math.max(a.offset, b.offset) <= 1 &&
        Math.min(lengthOf(other), Math.max(a.along, b.along)) - Math.max(0, Math.min(a.along, b.along)) > EPSILON;
    });
    if (!keep(id, validSegment(opening) && matchingWalls && !openingIds.has(id) && !overlaps &&
        (opening.widthPx === undefined || Math.abs(opening.widthPx - length) <= OPENING_TOLERANCE_PX))) continue;
    openingIds.add(id);
    verifiedOpenings.push(opening);
  }

  return { ...plan, floor: verifiedFloor, rooms: verifiedRooms, walls: [...byId.values()], openings: verifiedOpenings };
}

function joinRenderWalls(walls: readonly PlanWall[], openings: readonly PlanOpening[], issues: GeometryIssue[]) {
  const near = 2;
  const meetsOpening = (point: PlanPoint) =>
    openings.some((opening) => pointSegmentDistance(point, opening) <= near);
  const openingEnds = new Map<string, PlanPoint[]>();
  openings.filter(({ placementMode }) => placementMode !== "WALL_CUT").forEach((opening) => opening.wallIds.forEach((id, index) => {
    openingEnds.set(id, [...openingEnds.get(id) ?? [], index ? opening.end : opening.start]);
  }));
  return walls.map((wall) => {
    const length = lengthOf(wall);
    function join(point: PlanPoint, anchor: PlanPoint): PlanPoint {
      if (openingEnds.get(wall.id)?.some((end) => sourceDistance(point, end) <= OPENING_TOLERANCE_PX) || meetsOpening(point)) return point;
      const candidates: PlanPoint[] = [];
      let gap = false;
      for (const other of walls) {
        if (wall === other) continue;
        const otherLength = lengthOf(other);
        const projection = measureFrom(other, point, otherLength);
        const distance = sourceDistance(point, pointAlong(other, Math.max(0, Math.min(otherLength, projection.along)), otherLength));
        if (distance > Math.max(near, Math.min(12, other.thicknessPixels / 2 + near))) continue;
        const contact = segmentIntersection(wall, other);
        if (!contact) {
          // Close a small straight terminal gap without moving the wall laterally.
          if (projection.offset > EPSILON) continue;
          const closest = [other.start, other.end].find((end) => sourceDistance(point, end) <= near &&
            lengthOf({ start: anchor, end }) > length);
          if (closest) candidates.push([(point[0] + closest[0]) / 2, (point[1] + closest[1]) / 2]);
          else if (distance > near) gap = true;
          continue;
        }
        const pointT = point === wall.start ? 0 : 1;
        const fromEnd = Math.abs(contact.a - pointT) * length;
        const fromOther = Math.max(0, -contact.b, contact.b - 1) * otherLength;
        if (fromEnd > near || fromOther > near) {
          if (distance > near && fromEnd <= 12) gap = true;
          continue;
        }
        const intersection = pointAlong(wall, contact.a * length, length);
        const terminal = Math.min(Math.abs(contact.b), Math.abs(contact.b - 1)) * otherLength <= near;
        const dot = Math.abs((wall.end[0] - wall.start[0]) * (other.end[0] - other.start[0]) +
          (wall.end[1] - wall.start[1]) * (other.end[1] - other.start[1])) / (length * otherLength);
        // At a right-angle terminal corner, fill the outside quadrant with the original wall thicknesses.
        const extension = terminal && dot <= 0.01 ? other.thicknessPixels / 2 : 0;
        candidates.push(pointAlong({ start: anchor, end: point }, sourceDistance(anchor, intersection) + extension, length));
      }
      if (candidates.length && candidates.every((next) => sourceDistance(next, candidates[0]) <= 0.1)) return candidates[0];
      if (gap || candidates.length > 1) {
        const edge = point === wall.start ? "start" : "end";
        issues.push({
          id: JSON.stringify(["render-junction", wall.id, edge]), type: "junction", severity: "warning",
          wallIds: [wall.id], endpoints: [{ wallId: wall.id, edge }], message: `Review the junction at wall ${wall.id}.`,
        });
      }
      return point;
    }
    const start = join(wall.start, wall.end), end = join(wall.end, wall.start);
    const rendered = { ...wall, start, end };
    return lengthOf(rendered) >= 1 && measureFrom(wall, end, length).along > measureFrom(wall, start, length).along
      ? rendered : wall;
  });
}

function horizontalBounds() {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  function include(x: number, z: number) {
    minX = Math.min(minX, x);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxZ = Math.max(maxZ, z);
  }
  return { include, extents: () => ({ minX, minZ, maxX, maxZ }) };
}

function previewScale({ floor, rooms, walls, openings, wallHeightMeters }: BuildingPlan, wallById: ReadonlyMap<string, PlanWall>) {
  const { include, extents } = horizontalBounds();
  function includeSegment({ start, end }: Segment, thicknessPixels: number) {
    const dx = end[0] - start[0];
    const dz = end[1] - start[1];
    const length = Math.hypot(dx, dz);
    const halfX = Math.abs(dz / length) * thicknessPixels / 2;
    const halfZ = Math.abs(dx / length) * thicknessPixels / 2;
    include(Math.min(start[0], end[0]) - halfX, Math.min(start[1], end[1]) - halfZ);
    include(Math.max(start[0], end[0]) + halfX, Math.max(start[1], end[1]) + halfZ);
  }
  for (const { outline } of floor ? [floor, ...rooms] : rooms) {
    for (const point of outline) include(...point);
  }
  for (const wall of walls) {
    includeSegment(wall, wall.thicknessPixels);
  }
  for (const opening of openings) {
    const thickness = Math.min(...opening.wallIds.map((id) => (wallById.get(id) ?? fail()).thicknessPixels));
    includeSegment(opening, thickness);
  }
  const { minX, minZ, maxX, maxZ } = extents();
  const span = Math.max(maxX - minX, maxZ - minZ);
  if (!Number.isFinite(span) || span <= 0) fail();
  return PREVIEW_SPAN_TO_WALL_HEIGHT * wallHeightMeters / span;
}

function trackBounds(surfaces: readonly ModelSurface[], boxes: readonly ModelBox[]): BuildingScene["bounds"] {
  const { include, extents } = horizontalBounds();
  let maxY = 0;
  for (const surface of surfaces) {
    for (const [x, z] of surface.outline) include(x, z);
  }
  for (const { position: [x, y, z], size: [width, height, depth], rotationY } of boxes) {
    const cos = Math.abs(Math.cos(rotationY));
    const sin = Math.abs(Math.sin(rotationY));
    const halfX = (cos * width + sin * depth) / 2;
    const halfZ = (sin * width + cos * depth) / 2;
    include(x - halfX, z - halfZ);
    include(x + halfX, z + halfZ);
    maxY = Math.max(maxY, y + height / 2);
  }
  const { minX, minZ, maxX, maxZ } = extents();
  if (!Number.isFinite(minX)) fail();
  return {
    center: [(minX + maxX) / 2, maxY / 2, (minZ + maxZ) / 2],
    radius: Math.hypot(maxX - minX, maxY, maxZ - minZ) / 2,
  };
}

export function buildScene(sourcePlan: BuildingPlan, tolerant = false, invalidIds: readonly string[] = []): BuildingScene {
  const invalid = new Set(invalidIds);
  const plan = validPlanElements(sourcePlan, invalid);
  if (!tolerant && (invalid.size || plan.walls.length === 0)) fail();
  if (!plan.floor && plan.rooms.length === 0 && plan.walls.length === 0) fail();
  const wallById = new Map(plan.walls.map((wall) => [wall.id, wall]));
  const scale = plan.metersPerPixel ?? previewScale(plan, wallById);
  const wallHeight = plan.wallHeightMeters;
  const issues: GeometryIssue[] = [];
  const renderWalls = joinRenderWalls(plan.walls, plan.openings, issues);

  const walls: ModelBox[] = [];
  const frames: ModelBox[] = [];
  const glazing: ModelBox[] = [];
  const openingVoids: ModelBox[] = [];
  const cuts = new Map<string, { interval: Interval; bottom: number; top: number }[]>();
  for (const stored of plan.openings) {
    const carrierId = stored.placementMode === "WALL_CUT" ? stored.wallIds[0] : undefined;
    const carrier = carrierId === undefined ? undefined : wallById.get(carrierId);
    const opening = carrier ? { ...stored,
      start: interpolateOn(carrier, projection(stored.start, carrier)),
      end: interpolateOn(carrier, projection(stored.end, carrier)),
    } : stored;
    const segments = opening.wallIds.map((id) => wallById.get(id) ?? fail());
    const length = lengthOf(opening);
    const depthPixels = Math.min(...segments.map((wall) => wall.thicknessPixels));
    const thickness = depthPixels * scale;
    if (length <= EPSILON) continue;
    const isWindow = opening.kind === "window";
    const bottom = isWindow ? Math.min(PROVISIONAL_OPENING_HEIGHTS.sill, wallHeight * 0.4) : 0;
    const top = isWindow
      ? Math.min(bottom + PROVISIONAL_OPENING_HEIGHTS.window, wallHeight * 0.9)
      : Math.min(PROVISIONAL_OPENING_HEIGHTS.door, wallHeight * 0.95);
    const affected: { wallId: string; interval: Interval }[] = [];
    const conflicts: string[] = [];
    if (carrier) {
      const wall = renderWalls.find(({ id }) => id === carrier.id) ?? carrier;
      const wallLength = lengthOf(wall);
      const a = measureFrom(wall, opening.start, wallLength).along;
      const b = measureFrom(wall, opening.end, wallLength).along;
      const interval: Interval = [Math.max(0, Math.min(a, b)), Math.min(wallLength, Math.max(a, b))];
      if (interval[1] - interval[0] > EPSILON) affected.push({ wallId: carrier.id, interval });
    } else if (!opening.placementMode) {
      for (const wall of renderWalls) {
        const wallLength = lengthOf(wall);
        const a = measureFrom(wall, opening.start, wallLength);
        const b = measureFrom(wall, opening.end, wallLength);
        const interval: Interval = [Math.max(0, Math.min(a.along, b.along)), Math.min(wallLength, Math.max(a.along, b.along))];
        const reference = opening.wallIds.includes(wall.id);
        const tolerance = reference ? openingOffsetLimit(wall.thicknessPixels)
          : (wall.thicknessPixels + depthPixels) / 2 - EPSILON;
        if (!alignmentIssue(measureOpeningAlignment(wall, opening), tolerance) && interval[1] - interval[0] > EPSILON) {
          affected.push({ wallId: wall.id, interval });
        } else if (!reference && cutsOpening(wall, opening)) {
          conflicts.push(wall.id);
        }
      }
    }
    if (conflicts.length) {
      const id = opening.id ?? opening.kind;
      issues.push({
        id: JSON.stringify(["opening", id]), type: "opening", severity: "error", wallIds: conflicts,
        message: `Walls ${conflicts.join(", ")} cross opening ${id}.`,
      });
      invalid.add(id);
      continue;
    }
    for (const { wallId, interval } of affected) {
      const cut = { interval, bottom, top };
      const existing = cuts.get(wallId);
      if (existing) existing.push(cut);
      else cuts.set(wallId, [cut]);
    }

    const addBox = (boxes: ModelBox[], span: Interval, lower: number, upper: number, depth: number) => {
      if (upper - lower > EPSILON && (span[1] - span[0]) * scale > EPSILON) {
        boxes.push(boxAlong(opening, span, length, lower, upper, depth, scale));
      }
    };
    if (!carrier) {
      addBox(walls, [0, length], top, wallHeight, thickness);
      addBox(walls, [0, length], 0, bottom, thickness);
    }
    if (opening.placementMode) addBox(openingVoids, [0, length], bottom, top, thickness);
    const trimWidth = Math.min(0.045, length * scale / 8, (top - bottom) / 6);
    const inset = trimWidth / scale;
    const interior: Interval = [inset, length - inset];
    const frameDepth = thickness * 0.97;
    addBox(frames, [0, inset], bottom, top, frameDepth);
    addBox(frames, [length - inset, length], bottom, top, frameDepth);
    addBox(frames, interior, top - trimWidth, top, frameDepth);
    if (isWindow) {
      addBox(frames, interior, bottom, bottom + trimWidth, frameDepth);
      addBox(glazing, interior, bottom + trimWidth, top - trimWidth, Math.min(frameDepth, 0.018));
    }
  }

  // Keep original thickness above and below an opening, even when the frame is narrower.
  for (const wall of renderWalls) {
    const length = lengthOf(wall);
    const wallCuts = cuts.get(wall.id) ?? [];
    const edges = [...new Set([0, length, ...wallCuts.flatMap(({ interval }) => interval)])].sort((a, b) => a - b);
    const add = (span: Interval, bottom: number, top: number) => {
      if (top - bottom > EPSILON) walls.push({
        ...boxAlong(wall, span, length, bottom, top, wall.thicknessPixels * scale, scale), wallId: wall.id,
      });
    };
    for (let index = 1; index < edges.length; index++) {
      const span: Interval = [edges[index - 1], edges[index]];
      if (span[1] - span[0] <= EPSILON) continue;
      const middle = (span[0] + span[1]) / 2;
      const active = wallCuts.filter(({ interval }) => interval[0] < middle && interval[1] > middle).sort((a, b) => a.bottom - b.bottom);
      let cursor = 0;
      for (const { bottom, top } of active) {
        add(span, cursor, bottom);
        cursor = Math.max(cursor, top);
      }
      add(span, cursor, wallHeight);
    }
  }
  if (!tolerant && invalid.size) fail();
  const scaleSurface = ({ id, outline }: ModelSurface): ModelSurface =>
    ({ id, outline: outline.map(([x, z]) => [x * scale, z * scale]) });
  const floor = plan.floor ? scaleSurface(plan.floor) : null;
  const rooms = plan.rooms.map(scaleSurface);
  try {
    // Source walls take precedence over synthetic lintels and sills on coincident faces.
    const ownedFirst = [...walls.filter((wall) => wall.wallId), ...walls.filter((wall) => !wall.wallId)];
    return {
      bounds: trackBounds(floor ? [floor, ...rooms] : rooms, [...walls, ...frames, ...glazing]),
      floor, rooms, walls, frames, glazing,
      wallMesh: buildWallMesh(ownedFirst, openingVoids),
      floorMesh: buildFloorMesh(floor, rooms),
      ceilingHeight: wallHeight,
      issues,
      invalidElementIds: [...invalid],
      worldUnitsPerSourcePixel: scale,
      estimatedScale: plan.metersPerPixel === null,
      reviewRequired: plan.reviewRequired !== false || invalid.size > 0 || issues.length > 0,
    };
  } catch (error) {
    if (error instanceof RangeError) fail();
    throw error;
  }
}

// Edits must keep a simple outline even when the draft service accepts any in-bounds polygon.
export function isSimpleSourcePolygon(polygon: readonly PlanPoint[]) {
  const cross = (a: PlanPoint, b: PlanPoint, c: PlanPoint) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const onSegment = (a: PlanPoint, b: PlanPoint, p: PlanPoint) =>
    p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
  const intersects = (a: PlanPoint, b: PlanPoint, c: PlanPoint, d: PlanPoint) => {
    const abC = cross(a, b, c);
    const abD = cross(a, b, d);
    const cdA = cross(c, d, a);
    const cdB = cross(c, d, b);
    return (abC === 0 && onSegment(a, b, c)) || (abD === 0 && onSegment(a, b, d)) ||
      (cdA === 0 && onSegment(c, d, a)) || (cdB === 0 && onSegment(c, d, b)) ||
      (abC * abD < 0 && cdA * cdB < 0);
  };

  let area = 0;
  for (let index = 0; index < polygon.length; index++) {
    const a = polygon[index];
    const b = polygon[(index + 1) % polygon.length];
    const c = polygon[(index + 2) % polygon.length];
    if (sourceDistance(a, b) <= EPSILON ||
        (Math.abs(cross(a, b, c)) <= EPSILON && (onSegment(a, b, c) || onSegment(b, c, a)))) return false;
    area += a[0] * b[1] - a[1] * b[0];
    for (let other = index + 2; other < polygon.length; other++) {
      if (index === 0 && other === polygon.length - 1) continue;
      if (intersects(a, b, polygon[other], polygon[(other + 1) % polygon.length])) return false;
    }
  }
  return Math.abs(area) > EPSILON;
}
