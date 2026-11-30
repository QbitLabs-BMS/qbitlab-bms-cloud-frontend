import { z } from "zod";

export type PlanPoint = readonly [x: number, z: number];

export type ModelSurface = {
  id: string;
  outline: readonly PlanPoint[];
};

export type ModelBox = {
  position: [x: number, y: number, z: number];
  size: [width: number, height: number, depth: number];
  rotationY: number;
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
  rooms: z.array(surfaceSchema.extend({ id: idSchema })).min(1).max(500),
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
export type FloorPlanDraft = z.infer<typeof envelopeSchema> & { scene: BuildingScene };
export type SourcePoint = z.infer<typeof pointSchema>;
type ReviewFlags = z.infer<z.ZodObject<typeof flags>>;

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
    buildingBoundary: reopen(next.buildingBoundary, scaleChanged || previous.buildingBoundary !== next.buildingBoundary),
    walls: next.walls.map((wall) => reopen(wall, scaleChanged || heightChanged || affectedWallIds.has(wall.id))),
    rooms: next.rooms.map((room) => reopen(room, scaleChanged || !oldRooms.has(room))),
    doors: reopenOpenings("doors"),
    windows: reopenOpenings("windows"),
  };
}

export class InvalidModelGeometryError extends Error {}

export function decodeFloorPlanDraft(payload: unknown, expectedSourceRevision?: number): FloorPlanDraft {
  const parsed = envelopeSchema.safeParse(payload);
  if (!parsed.success) fail();
  const { geometry, sourceRevision, sourceSha256 } = parsed.data;
  if (geometry.source.revision !== sourceRevision || geometry.source.sha256.toLowerCase() !== sourceSha256.toLowerCase() ||
      (expectedSourceRevision !== undefined && expectedSourceRevision !== sourceRevision)) fail();
  return { ...parsed.data, scene: buildGeometryScene(geometry) };
}

export function decodeBuildingModel(payload: unknown, expectedSourceRevision?: number): BuildingScene {
  return decodeFloorPlanDraft(payload, expectedSourceRevision).scene;
}

export function buildGeometryScene(document: GeometryDocument): BuildingScene {
  const parsed = geometrySchema.safeParse(document);
  if (!parsed.success) fail();
  const geometry = parsed.data;
  const { source, scale, buildingBoundary, walls, rooms, doors, windows } = geometry;
  if ((scale.calibrated === true) !== (scale.metersPerPixel !== null)) fail();

  const segmentKeys = new Set<string>();
  const wallIds = new Set<string>();
  for (const wall of walls) {
    const key = [wall.start.join(","), wall.end.join(",")].sort().join("/");
    if (segmentKeys.has(key) || wallIds.has(wall.id) || lengthOf(wall) < 1) fail();
    segmentKeys.add(key);
    wallIds.add(wall.id);
  }

  const openings = [
    ...doors.map((door) => ({ ...door, kind: "door" as const })),
    ...windows.map((window) => ({ ...window, kind: "window" as const })),
  ];
  for (const opening of openings) {
    if (lengthOf(opening) < 1 || Math.abs(opening.widthPx - lengthOf(opening)) > OPENING_TOLERANCE_PX) fail();
  }

  const scene = buildScene({
    widthPixels: source.width,
    heightPixels: source.height,
    metersPerPixel: scale.metersPerPixel,
    wallHeightMeters: geometry.wallHeightMeters,
    floor: { id: "boundary", outline: buildingBoundary.polygon },
    rooms: rooms.map(({ id, polygon }) => ({ id, outline: polygon })),
    walls: walls.map(({ id, start, end, thicknessPx }) => ({ id, start, end, thicknessPixels: thicknessPx })),
    openings: openings.map(({ kind, start, end, wallRefs }) => ({ kind, start, end, wallIds: wallRefs })),
    reviewRequired: !isModelReviewed(geometry),
  });
  return { ...scene, source };
}

export function sourceDistance(start: PlanPoint, end: PlanPoint): number {
  return Math.hypot(end[0] - start[0], end[1] - start[1]);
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

function pointAlong(segment: Segment, distance: number, length: number): PlanPoint {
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

function validatePlan(plan: BuildingPlan) {
  const { widthPixels, heightPixels, metersPerPixel, wallHeightMeters, floor, rooms, walls, openings } = plan;
  if (
    !Number.isSafeInteger(widthPixels) || widthPixels < 1 || widthPixels > 5000 ||
    !Number.isSafeInteger(heightPixels) || heightPixels < 1 || heightPixels > 5000 ||
    (metersPerPixel !== null && (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0 || metersPerPixel > 10)) ||
    !Number.isFinite(wallHeightMeters) || wallHeightMeters < 1 || wallHeightMeters > 10 ||
    walls.length < 1 || walls.length > 2000 || openings.length > 2000 || rooms.length > 500
  ) fail();

  const validPoint = ([x, z]: PlanPoint) =>
    Number.isFinite(x) && Number.isFinite(z) && x >= 0 && z >= 0 && x <= widthPixels && z <= heightPixels;
  const validSegment = (segment: Segment) =>
    validPoint(segment.start) && validPoint(segment.end) && lengthOf(segment) > 0;

  const surfaces = floor ? [floor, ...rooms] : rooms;
  let totalVertices = 0;
  for (const { outline } of surfaces) {
    totalVertices += outline.length;
    if (totalVertices > MAX_SURFACE_VERTICES || outline.length < 3 || outline.length > 1000 ||
        !outline.every(validPoint)) fail();

    let doubleArea = 0;
    outline.forEach(([x, z], index) => {
      const [nextX, nextZ] = outline[(index + 1) % outline.length];
      doubleArea += x * nextZ - z * nextX;
    });
    if (Math.abs(doubleArea) <= EPSILON ** 2) fail();
  }

  for (const wall of walls) {
    if (!validSegment(wall) || !Number.isFinite(wall.thicknessPixels) || wall.thicknessPixels < 1 ||
        wall.thicknessPixels > 200) fail();
  }
  for (const opening of openings) {
    if (!validSegment(opening) || opening.wallIds.length !== 2 ||
        new Set(opening.wallIds).size !== opening.wallIds.length) fail();
  }
}

function openingCuts(segments: readonly PlanWall[], opening: PlanOpening, cuts: Map<string, Interval[]>) {
  for (const wall of segments) {
    const length = lengthOf(wall);
    const start = measureFrom(wall, opening.start, length);
    const end = measureFrom(wall, opening.end, length);
    const tolerance = Math.max(wall.thicknessPixels, OPENING_TOLERANCE_PX);

    // A referenced end can stop at the opening edge, leaving no original wall to cut.
    const from = Math.min(start.along, end.along);
    const to = Math.max(start.along, end.along);
    if (Math.max(start.offset, end.offset) > tolerance) continue;

    const overlap: Interval = [Math.max(0, from), Math.min(length, to)];
    if (overlap[1] <= overlap[0]) continue;
    const intervals = cuts.get(wall.id) ?? [];
    intervals.push(overlap);
    cuts.set(wall.id, intervals);
  }
}

function nearWallEnd(point: PlanPoint, wall: PlanWall) {
  return [wall.start, wall.end].some(
    (endpoint) => lengthOf({ start: point, end: endpoint }) <= OPENING_TOLERANCE_PX,
  );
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

export function buildScene(plan: BuildingPlan): BuildingScene {
  validatePlan(plan);
  const wallById = new Map(plan.walls.map((wall) => [wall.id, wall]));
  if (wallById.size !== plan.walls.length) fail();
  const scale = plan.metersPerPixel ?? previewScale(plan, wallById);
  const wallHeight = plan.wallHeightMeters;

  const walls: ModelBox[] = [];
  const frames: ModelBox[] = [];
  const glazing: ModelBox[] = [];
  const cuts = new Map<string, Interval[]>();
  for (const opening of plan.openings) {
    const segments = opening.wallIds.map((id) => wallById.get(id) ?? fail());
    if (!nearWallEnd(opening.start, segments[0]) || !nearWallEnd(opening.end, segments[1])) fail();
    openingCuts(segments, opening, cuts);

    const length = lengthOf(opening);
    const thickness = Math.min(...segments.map((wall) => wall.thicknessPixels)) * scale;
    const isWindow = opening.kind === "window";
    const bottom = isWindow ? Math.min(PROVISIONAL_OPENING_HEIGHTS.sill, wallHeight * 0.4) : 0;
    const top = isWindow
      ? Math.min(bottom + PROVISIONAL_OPENING_HEIGHTS.window, wallHeight * 0.9)
      : Math.min(PROVISIONAL_OPENING_HEIGHTS.door, wallHeight * 0.95);
    const width: Interval = [0, length];
    const addBox = (
      boxes: ModelBox[], span: Interval, lower: number, upper: number, depth: number,
    ) => {
      if (upper - lower > EPSILON && (span[1] - span[0]) * scale > EPSILON) {
        boxes.push(boxAlong(opening, span, length, lower, upper, depth, scale));
      }
    };

    // Add the lintel and sill once across the entire opening, including any gap between wall segments.
    addBox(walls, width, top, wallHeight, thickness);
    addBox(walls, width, 0, bottom, thickness);

    const trimWidth = Math.min(0.045, length * scale / 8, (top - bottom) / 6);
    const inset = trimWidth / scale;
    const interior: Interval = [inset, length - inset];
    addBox(frames, [0, inset], bottom, top, thickness);
    addBox(frames, [length - inset, length], bottom, top, thickness);
    addBox(frames, interior, top - trimWidth, top, thickness);
    if (isWindow) {
      addBox(frames, interior, bottom, bottom + trimWidth, thickness);
      addBox(glazing, interior, bottom + trimWidth, top - trimWidth, Math.min(thickness, 0.018));
    }
  }

  for (const wall of plan.walls) {
    const length = lengthOf(wall);
    const thickness = wall.thicknessPixels * scale;
    const intervals = (cuts.get(wall.id) ?? []).sort(([a], [b]) => a - b);
    let cursor = 0;
    for (const [from, to] of intervals) {
      if (from > cursor) walls.push(boxAlong(wall, [cursor, from], length, 0, wallHeight, thickness, scale));
      cursor = Math.max(cursor, to);
    }
    if (length > cursor) walls.push(boxAlong(wall, [cursor, length], length, 0, wallHeight, thickness, scale));
  }

  const scaleSurface = (surface: ModelSurface): ModelSurface => ({
    id: surface.id,
    outline: surface.outline.map((point) => {
      const [x, , z] = sourceToWorld(point, 0, scale);
      return [x, z];
    }),
  });
  const floor = plan.floor ? scaleSurface(plan.floor) : null;
  const rooms = plan.rooms.map(scaleSurface);
  return {
    bounds: trackBounds(floor ? [floor, ...rooms] : rooms, [...walls, ...frames, ...glazing]),
    floor,
    rooms,
    walls,
    frames,
    glazing,
    worldUnitsPerSourcePixel: scale,
    estimatedScale: plan.metersPerPixel === null,
    reviewRequired: plan.reviewRequired !== false,
  };
}

// Edits must keep a simple outline even when the draft service accepts any in-bounds polygon.
export function isSimpleSourcePolygon(polygon: SourcePoint[]) {
  const cross = (a: SourcePoint, b: SourcePoint, c: SourcePoint) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const onSegment = (a: SourcePoint, b: SourcePoint, p: SourcePoint) =>
    p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
  const intersects = (a: SourcePoint, b: SourcePoint, c: SourcePoint, d: SourcePoint) => {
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
