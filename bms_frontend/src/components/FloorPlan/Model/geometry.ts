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

export type GeometryIssueType = "endpoint" | "gap" | "alignment" | "fragment" | "duplicate" | "junction" | "opening" | "invalid";
export type GeometryIssue = {
  id: string;
  type: GeometryIssueType;
  severity: "error" | "warning";
  wallIds: readonly string[];
  endpoints?: readonly { wallId: string; edge: "start" | "end" }[];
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
const MAX_OPENING_ENDPOINT_PAIRS = 256;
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
const openingSchema = z.looseObject({
  id: idSchema,
  start: pointSchema,
  end: pointSchema,
  wallRefs: z.tuple([idSchema, idSchema]),
  widthPx: z.number().positive(),
  ...flags,
});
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
      .map(({ id, widthPx, kind, start, end, wallRefs }) => ({ id, widthPx, kind, start, end, wallIds: wallRefs })),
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

export function geometryEditIssue(previous: GeometryDocument, next: GeometryDocument, allowEmptyWalls = false) {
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
  for (const layer of ["doors", "windows"] as const) {
    if (next[layer].length > 1000) return "The plan supports up to 1,000 doors and 1,000 windows.";
    const oldOpenings = new Map(previous[layer].map((opening) => [opening.id, opening]));
    for (const opening of next[layer]) {
      const prior = oldOpenings.get(opening.id);
      if (prior !== opening || opening.wallRefs.some((id) => changed.has(id))) {
        const endpoints = [opening.start, opening.end];
        if (opening.wallRefs[0] === opening.wallRefs[1] || !endpoints.every(inside) || lengthOf(opening) < 1 ||
            !opening.wallRefs.every((id, index) => {
              const wall = walls.get(id);
              return wall && Math.min(sourceDistance(endpoints[index], wall.start),
                sourceDistance(endpoints[index], wall.end)) <= OPENING_TOLERANCE_PX;
            })) return `Keep both ends of ${opening.id} attached to distinct walls. Reposition the opening first.`;
      }
      if (changedWalls.some((wall) => {
        if (opening.wallRefs.includes(wall.id) || !cutsOpening(wall, opening)) return false;
        const old = oldWalls.get(wall.id);
        return !old || !prior || !cutsOpening(old, prior);
      })) return `This edit would block the opening ${opening.id}.`;
    }
  }
}

// Automatic repairs have tighter opening protection than deliberate edits.
export function repairOpeningIssue(changes: readonly { before: GeometryWall; after?: GeometryWall }[],
  openings: readonly GeometryDocument["doors"][number][]) {
  for (const { before, after } of changes) {
    for (const opening of openings) {
      if (!after) {
        if (opening.wallRefs.includes(before.id)) return `Wall ${before.id} anchors opening ${opening.id}.`;
        continue;
      }
      const margin = Math.max(before.thicknessPx, after.thicknessPx) / 2 + 2;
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

function mergeWallReferences(geometry: GeometryDocument, merged: GeometryWall, removedId: string): GeometryDocument {
  function openings(layer: OpeningLayer) {
    return geometry[layer].map((opening) => {
      const wallRefs: [string, string] = [...opening.wallRefs];
      const index = wallRefs.indexOf(removedId);
      if (index < 0) return opening;
      wallRefs[index] = merged.id;
      return { ...opening, wallRefs };
    });
  }
  return {
    ...geometry, walls: geometry.walls.filter((wall) => wall.id !== removedId)
      .map((wall) => wall.id === merged.id ? merged : wall),
    doors: openings("doors"), windows: openings("windows"),
  };
}

export function joinGeometryWalls(geometry: GeometryDocument, first: GeometryWall, second: GeometryWall, tolerance: number) {
  if (first.id === second.id) return;
  const merged = mergeWallSegments(first, second, Math.min(tolerance * 2, 40), Math.min(tolerance / 3, 4));
  if (!merged || [...geometry.doors, ...geometry.windows].some((opening) =>
    opening.wallRefs.every((id) => id === first.id || id === second.id) ||
    (cutsOpening(merged, opening) && !cutsOpening(first, opening) && !cutsOpening(second, opening)))) return;
  const next = mergeWallReferences(geometry, merged, second.id);
  if (!geometryEditIssue(geometry, next)) return { next, merged };
}

type OpeningGap = Pick<GeometryDocument["windows"][number], "start" | "end" | "widthPx" | "wallRefs">;

function openingConflict(geometry: GeometryDocument, opening: OpeningGap) {
  const length = lengthOf(opening);
  const overlap = [...geometry.doors, ...geometry.windows].find((item) => {
    const a = measureFrom(opening, item.start, length), b = measureFrom(opening, item.end, length);
    return Math.max(a.offset, b.offset) <= 2 &&
      Math.min(length, Math.max(a.along, b.along)) - Math.max(0, Math.min(a.along, b.along)) > EPSILON;
  });
  if (overlap) return `This placement overlaps opening ${overlap.id}.`;
  const obstruction = geometry.walls.find((wall) => !opening.wallRefs.includes(wall.id) && cutsOpening(wall, opening));
  if (obstruction) return `Wall ${obstruction.id} crosses the selected opening.`;
}

function nearbyWallEnds(walls: GeometryDocument["walls"], point: SourcePoint, tolerance: number) {
  return walls.flatMap((wall) => [wall.start, wall.end].flatMap((endpoint) => {
    const distance = sourceDistance(point, endpoint);
    return distance <= tolerance ? [{ wall, endpoint, distance }] : [];
  }));
}

type WallEnd = ReturnType<typeof nearbyWallEnds>[number];
type ScoredGap = { gap: OpeningGap; distance: number; angularDeviation: number; offset: number };

function scoreOpeningGap(geometry: GeometryDocument, first: WallEnd, second: WallEnd, cutIssue?: string): ScoredGap | string {
  if (first.wall.id === second.wall.id) {
    return cutIssue ?? `Both points snapped to wall ${first.wall.id}. Select distinct walls across the gap or two points inside one wall.`;
  }
  const start = first.endpoint, end = second.endpoint;
  const widthPx = sourceDistance(start, end);
  if (widthPx < 1) return "The snapped opening edges must be at least one source pixel apart.";
  const { width, height } = geometry.source;
  if ([start, end].some(([x, y]) => x < 0 || x > width || y < 0 || y > height)) {
    return "Keep both opening edges inside the source image.";
  }
  const gap: OpeningGap = { start, end, widthPx, wallRefs: [first.wall.id, second.wall.id] };
  let angularDeviation = 0, offset = 0;
  for (const match of [first, second]) {
    const { wall, endpoint } = match;
    if (lengthOf(wall) < 1) return `Wall ${wall.id} is shorter than one source pixel.`;
    const alignment = measureOpeningAlignment(wall, gap);
    switch (alignmentIssue(alignment, openingOffsetLimit(wall.thicknessPx))) {
      case "angle": return `The gap is angled more than 5° from wall ${wall.id}.`;
      case "offset": return `The gap is too far off the centreline of wall ${wall.id} for its thickness.`;
    }
    const farEnd = endpoint === wall.start ? wall.end : wall.start;
    const alongGap = measureFrom(gap, farEnd, widthPx).along;
    if ((match === first ? alongGap : widthPx - alongGap) > EPSILON || cutsOpening(wall, gap)) {
      return `Wall ${wall.id} extends into the selected gap. Select the facing wall ends.`;
    }
    angularDeviation += 1 - Math.min(1, alignment.cosine);
    offset += alignment.offset;
  }
  const conflict = openingConflict(geometry, gap);
  return conflict ?? { gap, distance: first.distance + second.distance, angularDeviation, offset };
}

function selectOpeningGap(geometry: GeometryDocument, first: SourcePoint, second: SourcePoint,
  tolerance: number, cutIssue?: string): OpeningGap | string {
  const firstEnds = nearbyWallEnds(geometry.walls, first, tolerance);
  const secondEnds = nearbyWallEnds(geometry.walls, second, tolerance);
  if (!firstEnds.length || !secondEnds.length) {
    return cutIssue ?? `No wall endpoint is close enough to the ${firstEnds.length ? "second" : "first"} point. Select the end of the wall beside the gap.`;
  }
  // Decline a dense junction before scoring pairs. Truncating could hide a better match or a tie.
  if (firstEnds.length * secondEnds.length > MAX_OPENING_ENDPOINT_PAIRS) {
    return "Too many wall ends are near these points. Zoom in and select the two wall ends beside the gap again.";
  }
  let valid: ScoredGap[] = [];
  let closestFailure = { distance: Infinity, issue: "No compatible wall ends were found." };
  for (const a of firstEnds) {
    for (const b of secondEnds) {
      const result = scoreOpeningGap(geometry, a, b, cutIssue);
      if (typeof result !== "string") {
        valid.push(result);
      } else if (a.distance + b.distance < closestFailure.distance) {
        closestFailure = { distance: a.distance + b.distance, issue: result };
      }
    }
  }
  if (valid.length === 0) return closestFailure.issue;
  for (const metric of ["distance", "angularDeviation", "offset"] as const) {
    const best = Math.min(...valid.map((candidate) => candidate[metric]));
    valid = valid.filter((candidate) => candidate[metric] <= best + EPSILON);
    if (valid.length === 1) return valid[0].gap;
  }
  return "Multiple wall pairs fit these points equally well. Zoom in and click closer to the facing wall ends.";
}

export function placeGeometryOpening(
  geometry: GeometryDocument, layer: OpeningLayer, first: SourcePoint, second: SourcePoint,
  tolerance: number, newWallId: () => string, openingId: string, replace = false,
): { next: GeometryDocument; opening: GeometryDocument["doors"][number]; issue?: never } |
   { issue: string; next?: never; opening?: never } {
  const old = replace ? geometry[layer].find((opening) => opening.id === openingId) : undefined;
  if (replace && !old) return { issue: "The opening to reposition no longer exists." };
  let draft = geometry;
  if (old) {
    const [left, right] = old.wallRefs.map((id) => geometry.walls.find((wall) => wall.id === id));
    if (!left || !right || left === right || !nearWallEnd(old.start, left) || !nearWallEnd(old.end, right)) {
      return { issue: "Repositioning requires both opening ends to be attached to distinct walls." };
    }
    const merged = mergeWallSegments(left, right, lengthOf(old) + 2 * OPENING_TOLERANCE_PX, 1);
    if (!merged) return { issue: "Repositioning requires the current opening walls to re-form a single compatible wall run." };
    draft = mergeWallReferences({ ...geometry, [layer]: geometry[layer].filter((opening) => opening !== old) }, merged, right.id);
    const issue = geometryEditIssue(geometry, draft);
    if (issue) return { issue };
  }

  const candidates = draft.walls.flatMap((wall) => {
    const length = lengthOf(wall);
    const a = measureFrom(wall, first, length), b = measureFrom(wall, second, length);
    const from = Math.min(a.along, b.along), to = Math.max(a.along, b.along);
    return Math.max(a.offset, b.offset) <= tolerance && from >= 0 && to <= length
      ? [{ wall, from, to, length, offset: a.offset + b.offset }] : [];
  }).sort((a, b) => a.offset - b.offset);
  const cut = candidates.find(({ from, to, length }) => from >= 1 && to <= length - 1 && to - from >= 1);
  let opening: GeometryDocument["doors"][number];
  if (cut) {
    const { wall, from, to, length } = cut;
    const start = pointAlong(wall, from, length), end = pointAlong(wall, to, length);
    const right = { ...wall, id: old?.wallRefs[0] === wall.id ? old.wallRefs[1] : newWallId(), start: end };
    const retarget = (kind: OpeningLayer) => draft[kind].map((item) => {
      const index = item.wallRefs.indexOf(wall.id);
      if (index < 0 || sourceDistance(index === 0 ? item.start : item.end, wall.end) >
          sourceDistance(index === 0 ? item.start : item.end, wall.start)) {
        return item;
      }
      const wallRefs: [string, string] = [...item.wallRefs];
      wallRefs[index] = right.id;
      return { ...item, wallRefs };
    });
    draft = {
      ...draft, walls: draft.walls.flatMap((item) => item === wall ? [{ ...wall, end: start }, right] : [item]),
      doors: retarget("doors"), windows: retarget("windows"),
    };
    opening = { ...old, id: openingId, start, end, widthPx: sourceDistance(start, end), wallRefs: [wall.id, right.id] };
    const conflict = openingConflict(draft, opening);
    if (conflict) return { issue: conflict };
  } else {
    const incompleteCut = candidates[0];
    const cutIssue = incompleteCut && (incompleteCut.to - incompleteCut.from < 1
      ? `The snapped edges on wall ${incompleteCut.wall.id} are less than one source pixel apart.`
      : `Leave at least one source pixel of wall at each end when cutting wall ${incompleteCut.wall.id}.`);
    const gap = selectOpeningGap(draft, first, second, tolerance, cutIssue);
    if (typeof gap === "string") return { issue: gap };
    opening = { ...old, id: openingId, ...gap };
  }
  const next = { ...draft, [layer]: [...draft[layer], opening] };
  const issue = geometryEditIssue(geometry, next);
  return issue ? { issue } : { next, opening };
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
  for (const opening of openings) {
    const id = opening.id ?? opening.kind + " " + (openingIds.size + 1);
    const length = lengthOf(opening);
    const ids = opening.wallIds;
    const matchingWalls = ids.length === 2 && ids[0] !== ids[1] && ids.every((wallId, index) => {
      const wall = byId.get(wallId);
      return wall && nearWallEnd(index ? opening.end : opening.start, wall) &&
        !alignmentIssue(measureOpeningAlignment(wall, opening), openingOffsetLimit(wall.thicknessPixels));
    });
    const overlaps = verifiedOpenings.some((other) => {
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
  openings.forEach((opening) => opening.wallIds.forEach((id, index) => {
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
  const cuts = new Map<string, { interval: Interval; bottom: number; top: number }[]>();
  for (const opening of plan.openings) {
    const segments = opening.wallIds.map((id) => wallById.get(id) ?? fail());
    const length = lengthOf(opening);
    const depthPixels = Math.min(...segments.map((wall) => wall.thicknessPixels));
    const thickness = depthPixels * scale;
    const isWindow = opening.kind === "window";
    const bottom = isWindow ? Math.min(PROVISIONAL_OPENING_HEIGHTS.sill, wallHeight * 0.4) : 0;
    const top = isWindow
      ? Math.min(bottom + PROVISIONAL_OPENING_HEIGHTS.window, wallHeight * 0.9)
      : Math.min(PROVISIONAL_OPENING_HEIGHTS.door, wallHeight * 0.95);
    const affected: { wallId: string; interval: Interval }[] = [];
    const conflicts: string[] = [];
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
    addBox(walls, [0, length], top, wallHeight, thickness);
    addBox(walls, [0, length], 0, bottom, thickness);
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
      wallMesh: buildWallMesh(ownedFirst),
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
