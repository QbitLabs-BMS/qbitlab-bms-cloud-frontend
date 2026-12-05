import {
  buildGeometryScene, geometryEditIssue, isSimpleSourcePolygon, openingSupportIssue, repairOpeningIssue,
  reopenGeometryReview, segmentIntersection, sourceDistance,
  type BuildingScene, type GeometryDocument, type GeometryIssue, type GeometryIssueType, type OpeningLayer, type SourcePoint,
} from "./geometry";

type Wall = GeometryDocument["walls"][number];
export type WallEdge = "start" | "end";
type Edge = WallEdge;
type WallChange = { before: Wall; after?: Wall };
type Endpoint = { wallId: string; edge: Edge };
type Opening = GeometryDocument["doors"][number];
type OpeningChange = { layer: OpeningLayer; before: Opening } &
  ({ after: Opening } | { edge: Edge; point: SourcePoint });
export type StagedRepair = {
  base: GeometryDocument;
  description: string;
  walls?: readonly WallChange[];
  addedWalls?: readonly Wall[];
  opening?: OpeningChange;
  boundary?: GeometryDocument["buildingBoundary"];
  boundaryVertex?: { index: number; point: SourcePoint };
  snap?: Endpoint & { wall: Wall };
};
type Candidate = GeometryIssue & { endpoints: readonly Endpoint[]; changes?: readonly WallChange[] };
export type RepairIssue = GeometryIssue & { repair?: readonly WallChange[] };
type RepairOptions = { staged?: readonly StagedRepair[]; mountedWallIds?: readonly string[] };

export const wallEdges = ["start", "end"] as const;
const edges = wallEdges;
const epsilon = 1e-6;

export const geometryIssueLabels: Record<GeometryIssueType, string> = {
  endpoint: "Endpoint snapping", gap: "Small gaps", alignment: "Collinear alignment",
  fragment: "Wall fragments", duplicate: "Duplicate walls", junction: "Wall junctions",
  missing: "Possible missing wall sections", boundary: "Building boundary",
  opening: "Door and window conflicts", invalid: "Invalid geometry",
};

function basis(wall: Wall) {
  const length = sourceDistance(wall.start, wall.end);
  const x = (wall.end[0] - wall.start[0]) / length;
  const y = (wall.end[1] - wall.start[1]) / length;
  return {
    length, x, y,
    project: ([a, b]: SourcePoint) => ({
      along: (a - wall.start[0]) * x + (b - wall.start[1]) * y,
      offset: Math.abs((a - wall.start[0]) * y - (b - wall.start[1]) * x),
    }),
    point: (distance: number): SourcePoint => [wall.start[0] + x * distance, wall.start[1] + y * distance],
  };
}

function tolerance(geometry: GeometryDocument, a: Wall, b: Wall) {
  const scale = geometry.scale.calibrated ? geometry.scale.metersPerPixel : null;
  return Math.min(2, Math.min(a.thicknessPx, b.thicknessPx) / 3,
    scale ? 0.04 / scale : Math.max(geometry.source.width, geometry.source.height) * 0.004);
}

const endpointKey = ({ wallId, edge }: Endpoint) => JSON.stringify([wallId, edge]);
const endpoint = (wall: Wall, edge: Edge): Endpoint => ({ wallId: wall.id, edge });

function candidate(type: GeometryIssueType, a: Wall, b: Wall, message: string,
  changes?: readonly WallChange[], endpoints = [a, b].flatMap((wall) => edges.map((edge) => endpoint(wall, edge)))): Candidate {
  return {
    id: JSON.stringify([type, ...[a.id, b.id].sort(), ...endpoints.map(endpointKey).sort()]),
    type, severity: "warning", wallIds: [a.id, b.id], endpoints, message, changes,
  };
}

function equalWallMetadata(a: Wall, b: Wall) {
  const metadata = ({ id: _id, start: _start, end: _end, manualReview: _review, uncertain: _uncertain, ...rest }: Wall) => rest;
  return JSON.stringify(metadata(a)) === JSON.stringify(metadata(b));
}

function overlapRepair(first: Wall, second: Wall, exact: boolean, maxMove: number) {
  if (!equalWallMetadata(first, second)) return;
  if (exact) return [{ before: second }];
  const axis = basis(first);
  const { along: start, offset: startOffset } = axis.project(second.start);
  const { along: end, offset: endOffset } = axis.project(second.end);
  if (Math.max(startOffset, endOffset) > Math.min(maxMove / 2, epsilon)) return;
  return [
    { before: first, after: { ...first, start: axis.point(Math.min(0, start, end)), end: axis.point(Math.max(axis.length, start, end)) } },
    { before: second },
  ];
}

function parallelIssue(a: Wall, b: Wall, limit: number, notice: number, search: number, retain: (wall: Wall) => number) {
  const axis = basis(a);
  const p = axis.project(b.start), q = axis.project(b.end);
  const from = Math.min(p.along, q.along), to = Math.max(p.along, q.along);
  const overlap = Math.min(axis.length, to) - Math.max(0, from);
  const offset = Math.max(p.offset, q.offset);
  if (offset > Math.min(notice, limit * 2) || overlap < -search) return;
  const same = Math.abs(from) <= epsilon && Math.abs(to - axis.length) <= epsilon && offset <= epsilon;
  if (same || overlap > epsilon && offset <= Math.max(epsilon, limit / 2)) {
    const [first, second] = retain(b) > retain(a) ? [b, a] : [a, b];
    const changes = retain(second) >= 2 ? undefined : overlapRepair(first, second, same, limit);
    const type = same ? "duplicate" : "fragment";
    return candidate(type, a, b, same ? `Walls ${a.id} and ${b.id} share the same endpoints.` :
      `Walls ${a.id} and ${b.id} overlap along the same line.`, changes);
  }

  if (overlap > epsilon && offset > epsilon) return;
  const aEdge = (from + to) / 2 < axis.length / 2 ? "start" : "end";
  const bEdge = sourceDistance(a[aEdge], b.start) <= sourceDistance(a[aEdge], b.end) ? "start" : "end";
  const distance = sourceDistance(a[aEdge], b[bEdge]);
  if (distance <= epsilon || distance > search) return;
  const offsetAtJoint = axis.project(b[bEdge]).offset;
  const endpoints = [endpoint(a, aEdge), endpoint(b, bEdge)];
  if (distance > notice) {
    if (offset <= epsilon && overlap < 0) return candidate("missing", a, b,
      `Review the possible missing wall between ${a.id} and ${b.id}.`, undefined, endpoints);
    return;
  }
  const type = offsetAtJoint > epsilon ? "alignment" : "gap";
  const midpoint: SourcePoint = [(a[aEdge][0] + b[bEdge][0]) / 2, (a[aEdge][1] + b[bEdge][1]) / 2];
  const bFar = bEdge === "start" ? "end" : "start";
  const projection = axis.project(b[bFar]);
  let changes: WallChange[] | undefined;
  if (distance <= limit && type === "gap") {
    changes = retain(a) > retain(b) ? [{ before: b, after: { ...b, [bEdge]: a[aEdge] } }] :
      retain(b) > retain(a) ? [{ before: a, after: { ...a, [aEdge]: b[bEdge] } }] :
        [{ before: a, after: { ...a, [aEdge]: midpoint } }, { before: b, after: { ...b, [bEdge]: midpoint } }];
  }
  if (distance <= limit && type === "alignment" && projection.offset <= limit) {
    const moveFarEnd = projection.offset > epsilon;
    if (moveFarEnd) endpoints.push(endpoint(b, bFar));
    changes = [{ before: b, after: {
      ...b, [bEdge]: a[aEdge], [bFar]: moveFarEnd ? axis.point(projection.along) : b[bFar],
    } }];
  }
  return candidate(type, a, b, `Walls ${a.id} and ${b.id} have ${type === "gap" ? "a gap" : "misaligned ends"}.`, changes, endpoints);
}

function junctionIssues(a: Wall, b: Wall, limit: number, notice: number, dot: number): Candidate[] {
  const intersection = segmentIntersection(a, b);
  if (!intersection) return [];
  const aAxis = basis(a), bAxis = basis(b);
  const aEdge = intersection.a <= 0.5 ? "start" : "end", bEdge = intersection.b <= 0.5 ? "start" : "end";
  const aDistance = Math.abs(intersection.a - (aEdge === "start" ? 0 : 1)) * aAxis.length;
  const bDistance = Math.abs(intersection.b - (bEdge === "start" ? 0 : 1)) * bAxis.length;
  const point = aAxis.point(intersection.a * aAxis.length);
  const nearA = aDistance <= notice, nearB = bDistance <= notice;
  const ortho = dot <= Math.sin(10 * Math.PI / 180);

  if (nearA && nearB && (aDistance > epsilon || bDistance > epsilon)) {
    const changes: WallChange[] = [];
    if (aDistance > epsilon) changes.push({ before: a, after: { ...a, [aEdge]: point } });
    if (bDistance > epsilon) changes.push({ before: b, after: { ...b, [bEdge]: point } });
    return [candidate("endpoint", a, b, `Align the corner at walls ${a.id} and ${b.id}.`,
      ortho && Math.max(aDistance, bDistance) <= limit ? changes : undefined, [endpoint(a, aEdge), endpoint(b, bEdge)])];
  }
  if (nearA && aDistance > epsilon && intersection.b > 0 && intersection.b < 1) {
    return [candidate("junction", a, b, `Wall ${a.id} ends near wall ${b.id}.`,
      ortho && aDistance <= limit ? [{ before: a, after: { ...a, [aEdge]: point } }] : undefined, [endpoint(a, aEdge)])];
  }
  if (nearB && bDistance > epsilon && intersection.a > 0 && intersection.a < 1) {
    return [candidate("junction", b, a, `Wall ${b.id} ends near wall ${a.id}.`,
      ortho && bDistance <= limit ? [{ before: b, after: { ...b, [bEdge]: point } }] : undefined, [endpoint(b, bEdge)])];
  }
  if (crosses(a, b)) return [candidate("junction", a, b, `Review the crossing of walls ${a.id} and ${b.id}.`, undefined, [])];
  return [];
}

function wallWouldMove(change: WallChange) {
  return !change.after || sourceDistance(change.before.start, change.after.start) > epsilon ||
    sourceDistance(change.before.end, change.after.end) > epsilon;
}

function breaksExistingContact(change: WallChange, participants: readonly string[], walls: readonly Wall[]) {
  return !!change.after && edges.some((edge) => {
    const before = change.before[edge];
    if (sourceDistance(before, change.after![edge]) <= epsilon) return false;
    return walls.some((wall) => {
      if (participants.includes(wall.id)) return false;
      const axis = basis(wall);
      const projection = axis.project(before);
      return projection.offset <= epsilon && projection.along >= -epsilon && projection.along <= axis.length + epsilon;
    });
  });
}

function insideBoundary(point: SourcePoint, polygon: readonly SourcePoint[], margin: number) {
  const [x, y] = point;
  let inside = false;
  for (const [index, [ax, ay]] of polygon.entries()) {
    const [bx, by] = polygon[(index + 1) % polygon.length];
    const lengthSquared = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / lengthSquared));
    if (Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay))) <= margin) return true;
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
  }
  return inside;
}

export function diagnoseGeometry(geometry: GeometryDocument | undefined, scene?: BuildingScene,
  mountedWallIds: readonly string[] = []): RepairIssue[] {
  const findings: Candidate[] = [];
  const walls = geometry?.walls ?? [];
  const openings = geometry ? [...geometry.doors, ...geometry.windows] : [];
  const anchored = new Set(openings.flatMap(({ wallRefs }) => wallRefs));
  const mounted = new Set(mountedWallIds);
  const retain = (wall: Wall) => (anchored.has(wall.id) ? 4 : 0) + (mounted.has(wall.id) ? 2 : 0);
  const repeatedWallIds = new Set<string>();
  if (geometry) {
    const wallIds = new Set<string>();
    for (const wall of walls) {
      if (wallIds.has(wall.id)) repeatedWallIds.add(wall.id);
      wallIds.add(wall.id);
    }
    const usable = walls.filter((wall) => !repeatedWallIds.has(wall.id) && sourceDistance(wall.start, wall.end) >= 1)
      .map((wall) => ({ wall, axis: basis(wall) }));
    for (const [index, { wall: a, axis: aAxis }] of usable.entries()) {
      for (let next = index + 1; next < usable.length; next++) {
        const { wall: b, axis: bAxis } = usable[next];
        const limit = tolerance(geometry, a, b);
        const notice = Math.max(2, Math.min(12, Math.max(a.thicknessPx, b.thicknessPx) / 2 + 2));
        const search = Math.max(notice, Math.min(48, Math.min(a.thicknessPx, b.thicknessPx) * 4));
        if (edges.some((_, axis) => Math.min(a.start[axis], a.end[axis]) > Math.max(b.start[axis], b.end[axis]) + search ||
          Math.min(b.start[axis], b.end[axis]) > Math.max(a.start[axis], a.end[axis]) + search)) continue;
        const dot = Math.abs(aAxis.x * bAxis.x + aAxis.y * bAxis.y);
        const parallel = dot >= Math.cos(2 * Math.PI / 180);
        const matches = parallel ? [parallelIssue(a, b, limit, notice, search, retain)] : junctionIssues(a, b, limit, notice, dot);
        for (const match of matches) {
          if (!match) continue;
          const namedOpening = openings.some(({ wallRefs }) => wallRefs.includes(a.id) && wallRefs.includes(b.id));
          if (namedOpening && ["gap", "alignment", "missing"].includes(match.type)) continue;
          if (match.type === "missing") {
            const [start, end] = [a[match.endpoints[0].edge], b[match.endpoints[1].edge]];
            const span = { ...a, start, end };
            const [from, to] = [aAxis.project(span.start).along, aAxis.project(span.end).along].sort((x, y) => x - y);
            if (repairOpeningIssue([{ before: span, after: span }], openings) || walls.some((wall) => {
              if (wall === a || wall === b) return false;
              const sides = [wall.start, wall.end].map(aAxis.project);
              return sides.every(({ offset }) => offset <= epsilon) &&
                Math.min(to, Math.max(sides[0].along, sides[1].along)) -
                Math.max(from, Math.min(sides[0].along, sides[1].along)) > epsilon;
            })) continue;
          }
          const changes = match.changes?.filter(wallWouldMove);
          const safe = changes?.length && !changes.some(({ before }) => mounted.has(before.id)) &&
            !repairOpeningIssue(changes, openings) &&
            !changes.some((change) => breaksExistingContact(change, match.wallIds, walls));
          findings.push({ ...match, changes: safe ? changes : undefined });
        }
      }
    }
  }
  const uses = new Map<string, number>();
  for (const issue of findings) for (const end of issue.endpoints) {
    const key = endpointKey(end);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  const invalidIds = new Set(scene?.invalidElementIds);
  const wallMap = new Map(walls.map((wall) => [wall.id, wall]));
  const details: GeometryIssue[] = [];
  if (geometry) {
    for (const id of repeatedWallIds) {
      details.push({ id: JSON.stringify(["duplicate-id", id]), type: "duplicate", severity: "error",
        wallIds: [id], message: `Multiple walls share the ID ${id}. Review the duplicate wall records.` });
      invalidIds.delete(id);
    }
    for (const layer of ["doors", "windows"] as const) {
      for (const opening of geometry[layer]) {
        const problem = openingSupportIssue(geometry, opening, wallMap);
        if (!problem && !invalidIds.has(opening.id)) continue;
        details.push({ id: JSON.stringify(["opening", layer, opening.id]), type: "opening", severity: "error",
          opening: { layer, id: opening.id }, wallIds: opening.wallRefs,
          message: problem ?? scene?.issues?.find(({ id }) => id === JSON.stringify(["opening", opening.id]))?.message ??
            `Review the supporting walls or overlaps for opening ${opening.id}.` });
        invalidIds.delete(opening.id);
      }
    }
    const { polygon } = geometry.buildingBoundary;
    if (!polygon.length || invalidIds.has("boundary") || !isSimpleSourcePolygon(polygon) ||
        polygon.some(([x, y]) => x < 0 || y < 0 || x > geometry.source.width || y > geometry.source.height)) {
      details.push({ id: "building-boundary", type: "boundary", severity: "error", wallIds: [],
        message: polygon.length ? "Review the invalid building boundary." : "Define the missing building boundary." });
      invalidIds.delete("boundary");
    } else {
      const boundary = polygon.map((start, index) => ({ start, end: polygon[(index + 1) % polygon.length] }));
      const crossingWalls = walls.filter((wall) => boundary.some((edge) => crosses(wall, edge)) ||
        edges.some((edge) => !insideBoundary(wall[edge], polygon, wall.thicknessPx / 2 + 1)));
      if (crossingWalls.length) details.push({ id: "boundary-crossing", type: "boundary", severity: "warning",
        wallIds: crossingWalls.map(({ id }) => id), message: "Review walls crossing or lying outside the building boundary." });
    }
  }
  const explained = new Set(details.flatMap(({ id, opening }) => opening ? [id, JSON.stringify(["opening", opening.id])] : [id]));
  const displayed = (scene?.issues ?? []).filter(({ id, type, endpoints }) => !explained.has(id) &&
    (type !== "junction" || !endpoints?.length || endpoints.some((end) => !uses.has(endpointKey(end)))));
  const invalid = [...invalidIds].filter((id) =>
    !displayed.some((issue) => issue.id === JSON.stringify(["opening", id]))).map((id): GeometryIssue => ({
    id: JSON.stringify(["invalid", id]), type: "invalid", severity: "error",
    wallIds: walls.some((wall) => wall.id === id) ? [id] : [], message: `Invalid geometry: ${id}.`,
  }));
  return [
    ...displayed, ...invalid, ...details,
    ...findings.map(({ changes, ...issue }) => ({
      ...issue, repair: issue.endpoints.every((end) => uses.get(endpointKey(end)) === 1) ? changes : undefined,
    })),
  ];
}

type Segment = Pick<Wall, Edge>;

function crosses(a: Segment, b: Segment) {
  const hit = segmentIntersection(a, b);
  return hit && hit.a > epsilon && hit.a < 1 - epsilon && hit.b > epsilon && hit.b < 1 - epsilon;
}

function collinearOverlap(a: Wall, b: Wall) {
  const axis = basis(a);
  const start = axis.project(b.start);
  const end = axis.project(b.end);
  if (Math.max(start.offset, end.offset) > epsilon) return 0;
  return Math.max(0, Math.min(axis.length, Math.max(start.along, end.along)) -
    Math.max(0, Math.min(start.along, end.along)));
}

function samePoint(a: SourcePoint, b: SourcePoint) {
  return a[0] === b[0] && a[1] === b[1];
}

export function stageEndpoint(base: GeometryDocument, wall: Wall, edge: Edge, point: SourcePoint,
  target?: { wall: Wall; edge: Edge }): StagedRepair {
  return {
    base,
    description: `${wall.id} ${edge}: (${wall[edge].join(", ")}) → (${point.join(", ")})` +
      (target ? ` at ${target.wall.id} ${target.edge}` : ""),
    walls: [{ before: wall, after: { ...wall, [edge]: point } }],
    snap: target && { ...target, wallId: target.wall.id },
  };
}

export function mountedWallEditIssue(previous: GeometryDocument, next: GeometryDocument,
  mountedWallIds: readonly string[]) {
  if (!mountedWallIds.length) return;
  const protectedIds = new Set(mountedWallIds);
  const nextWalls = new Map(next.walls.map((wall) => [wall.id, wall]));
  for (const wall of previous.walls) {
    if (!protectedIds.has(wall.id)) continue;
    const edited = nextWalls.get(wall.id);
    if (!edited || edges.some((edge) => !samePoint(wall[edge], edited[edge])) ||
      wall.thicknessPx !== edited.thicknessPx) return `Wall ${wall.id} supports an equipment placement.`;
  }
}

export function previewGeometryRepairs(geometry: GeometryDocument, issues: readonly RepairIssue[],
  baseline?: BuildingScene, { staged = [], mountedWallIds = [] }: RepairOptions = {}):
  { draft?: GeometryDocument; error?: string } {
  if (!issues.length && !staged.length) return { error: "Select at least one repair." };
  if (staged.some(({ base }) => base !== geometry)) {
    return { error: "The geometry has changed. Discard the staged repairs and select them again." };
  }

  const changes = new Map<Wall, WallChange>();
  const addedWalls = new Map<string, Wall>();
  const currentWalls = new Set(geometry.walls);
  const before = new Map(geometry.walls.map((wall) => [wall.id, wall]));
  type OpeningEdit = { after: Opening; endpoints?: Set<Edge> };
  const openingChanges: Record<OpeningLayer, Map<Opening, OpeningEdit>> = { doors: new Map(), windows: new Map() };
  const boundaryVertices = new Map<number, SourcePoint>();
  let boundary: StagedRepair["boundary"];
  const automaticChanges: WallChange[] = [];
  const deliberateChanges: WallChange[] = [];
  for (const issue of issues) {
    if (!issue.repair?.length) return { error: "Select safe, current repairs." };
    automaticChanges.push(...issue.repair);
  }
  for (const repair of staged) {
    deliberateChanges.push(...repair.walls ?? []);
    for (const wall of repair.addedWalls ?? []) {
      if (before.has(wall.id) || addedWalls.has(wall.id)) return { error: "The selected repairs add the same wall ID." };
      addedWalls.set(wall.id, wall);
    }
    if (repair.boundary) {
      if (boundary || boundaryVertices.size) return { error: "The selected repairs conflict on the building boundary." };
      boundary = repair.boundary;
    }
    if (repair.boundaryVertex) {
      const { index, point } = repair.boundaryVertex;
      if (boundary || boundaryVertices.has(index) || !geometry.buildingBoundary.polygon[index]) {
        return { error: "The selected repairs conflict on the building boundary or its geometry has changed." };
      }
      boundaryVertices.set(index, point);
    }
    if (repair.opening) {
      const { layer, before: original } = repair.opening;
      const earlier = openingChanges[layer].get(original);
      const conflict = { error: "The selected repairs conflict on an opening or its geometry has changed." };
      if (!geometry[layer].includes(original)) return conflict;
      if ("after" in repair.opening) {
        const { after } = repair.opening;
        if (earlier || original.id !== after.id) return conflict;
        openingChanges[layer].set(original, { after });
      } else {
        const { edge, point } = repair.opening;
        if (earlier && (!earlier.endpoints || earlier.endpoints.has(edge))) return conflict;
        const after = { ...(earlier?.after ?? original), [edge]: point };
        after.widthPx = sourceDistance(after.start, after.end);
        openingChanges[layer].set(original, { after, endpoints: new Set([...(earlier?.endpoints ?? []), edge]) });
      }
    }
  }
  for (const change of [...automaticChanges, ...deliberateChanges]) {
    const earlier = changes.get(change.before);
    if (!currentWalls.has(change.before) || earlier && (!earlier.after || !change.after)) {
      return { error: "These repairs overlap or the geometry has changed. Refresh the repair selection." };
    }
    if (change.after && (change.after.id !== change.before.id || change.after.thicknessPx !== change.before.thicknessPx)) {
      return { error: "Endpoint repairs must keep the wall ID and thickness." };
    }
    if (earlier?.after && change.after) {
      const after = { ...earlier.after };
      for (const edge of edges) {
        if (samePoint(change.before[edge], change.after[edge])) continue;
        if (!samePoint(change.before[edge], after[edge])) {
          return { error: "The selected repairs move the same wall endpoint." };
        }
        after[edge] = change.after[edge];
      }
      changes.set(change.before, { before: change.before, after });
    } else changes.set(change.before, change);
  }

  for (const { snap } of staged) {
    if (!snap) continue;
    const target = changes.get(snap.wall);
    if (before.get(snap.wallId) !== snap.wall ||
      target && (!target.after || !samePoint(target.after[snap.edge], snap.wall[snap.edge]))) {
      return { error: `The snap target ${snap.wallId} ${snap.edge} also changes in this batch.` };
    }
  }

  const walls = [...geometry.walls.flatMap((wall) => {
    const change = changes.get(wall);
    return change ? change.after ?? [] : wall;
  }), ...addedWalls.values()];
  if (boundaryVertices.size) boundary = {
    ...geometry.buildingBoundary,
    polygon: geometry.buildingBoundary.polygon.map((point, index) => boundaryVertices.get(index) ?? point),
  };
  const draft = {
    ...geometry, walls, buildingBoundary: boundary ?? geometry.buildingBoundary,
    doors: geometry.doors.map((opening) => openingChanges.doors.get(opening)?.after ?? opening),
    windows: geometry.windows.map((opening) => openingChanges.windows.get(opening)?.after ?? opening),
  };

  const equipmentIssue = mountedWallEditIssue(geometry, draft, mountedWallIds);
  if (equipmentIssue) return { draft, error: equipmentIssue };

  try {
    if (boundary && (!isSimpleSourcePolygon(boundary.polygon) ||
        boundary.polygon.some(([x, y]) => x < 0 || y < 0 || x > geometry.source.width || y > geometry.source.height))) {
      return { draft, error: "The building boundary must enclose an area inside the source image without crossing or overlapping edges." };
    }
    const existing = new Set((baseline ?? buildGeometryScene(geometry, true)).invalidElementIds);
    for (const layer of ["doors", "windows"] as const) {
      const corrected = openingChanges[layer];
      for (const opening of corrected.keys()) {
        if (!existing.has(opening.id) && !openingSupportIssue(geometry, opening)) {
          return { draft, error: `Opening ${opening.id} already has valid geometry and supports.` };
        }
      }
    }
    const originalOpenings = [...geometry.doors, ...geometry.windows];
    const openings = [...draft.doors, ...draft.windows];
    const openingIssue = repairOpeningIssue(automaticChanges, originalOpenings) ??
      repairOpeningIssue(automaticChanges, openings) ??
      repairOpeningIssue([...changes.values()].filter(({ before }) =>
        deliberateChanges.some((change) => change.before === before)), openings, true) ??
      repairOpeningIssue([...addedWalls.values()].map((wall) => ({ before: wall, after: wall })), openings);
    const invalidEdit = openingIssue ?? geometryEditIssue(geometry, draft, false, true);
    if (invalidEdit) return { draft, error: invalidEdit };

    const modified = [...[...changes.values()].flatMap(({ after }) => after ? [after] : []), ...addedWalls.values()];
    for (const wall of modified) {
      const oldWall = before.get(wall.id);
      if (walls.some((other) => {
        if (other === wall || !crosses(wall, other)) return false;
        const oldOther = before.get(other.id);
        return !oldWall || !oldOther || !crosses(oldWall, oldOther);
      })) return { draft, error: "The repairs would create a new wall crossing." };
      if (walls.some((other) => {
        if (other === wall) return false;
        const oldOther = before.get(other.id);
        const earlier = oldWall && oldOther ? collinearOverlap(oldWall, oldOther) : 0;
        return collinearOverlap(wall, other) > earlier + epsilon;
      })) return { draft, error: "The repairs would introduce or extend a wall overlap." };
    }

    const repaired = buildGeometryScene(draft, true);
    const changedElements = new Set([
      ...modified.map(({ id }) => id), ...(boundary ? ["boundary"] : []),
      ...[...openingChanges.doors.keys(), ...openingChanges.windows.keys()].map(({ id }) => id),
    ]);
    if (repaired.invalidElementIds?.some((id) => !existing.has(id) || changedElements.has(id))) {
      return { draft, error: "The combined repairs introduce invalid geometry or leave an edited element invalid." };
    }
    return { draft };
  } catch {
    return { draft, error: "The repaired geometry could not be validated." };
  }
}

export function applyGeometryRepairs(geometry: GeometryDocument, issues: readonly RepairIssue[],
  baseline?: BuildingScene, options?: RepairOptions) {
  const { draft, error } = previewGeometryRepairs(geometry, issues, baseline, options);
  return error || !draft ? { error } : { geometry: reopenGeometryReview(geometry, draft) };
}
