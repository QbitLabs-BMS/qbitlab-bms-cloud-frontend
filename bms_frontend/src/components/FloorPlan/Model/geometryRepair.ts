import {
  buildGeometryScene, geometryEditIssue, repairOpeningIssue, reopenGeometryReview, segmentIntersection, sourceDistance,
  type BuildingScene, type GeometryDocument, type GeometryIssue, type GeometryIssueType, type SourcePoint,
} from "./geometry";

type Wall = GeometryDocument["walls"][number];
type Edge = "start" | "end";
type WallChange = { before: Wall; after?: Wall };
type Endpoint = { wallId: string; edge: Edge };
type Candidate = GeometryIssue & { endpoints: readonly Endpoint[]; changes?: readonly WallChange[] };
export type RepairIssue = GeometryIssue & { repair?: readonly WallChange[] };

const edges = ["start", "end"] as const;
const epsilon = 1e-6;

export const geometryIssueLabels: Record<GeometryIssueType, string> = {
  endpoint: "Endpoint snapping", gap: "Small gaps", alignment: "Collinear alignment",
  fragment: "Wall fragments", duplicate: "Duplicate walls", junction: "Wall junctions",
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
  if (Math.max(startOffset, endOffset) > maxMove / 2) return;
  return [
    { before: first, after: { ...first, start: axis.point(Math.min(0, start, end)), end: axis.point(Math.max(axis.length, start, end)) } },
    { before: second },
  ];
}

function parallelIssue(a: Wall, b: Wall, limit: number, notice: number, retain: (wall: Wall) => number) {
  const axis = basis(a);
  const p = axis.project(b.start), q = axis.project(b.end);
  const from = Math.min(p.along, q.along), to = Math.max(p.along, q.along);
  const overlap = Math.min(axis.length, to) - Math.max(0, from);
  const offset = Math.max(p.offset, q.offset);
  if (offset > Math.min(notice, limit * 2) || overlap < -notice) return;
  const same = Math.abs(from) <= epsilon && Math.abs(to - axis.length) <= epsilon && offset <= epsilon;
  if (same || overlap > limit && offset <= limit / 2) {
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
  if (distance <= epsilon || distance > notice) return;
  const offsetAtJoint = axis.project(b[bEdge]).offset;
  const type = offsetAtJoint > epsilon ? "alignment" : "gap";
  const midpoint: SourcePoint = [(a[aEdge][0] + b[bEdge][0]) / 2, (a[aEdge][1] + b[bEdge][1]) / 2];
  const bFar = bEdge === "start" ? "end" : "start";
  const projection = axis.project(b[bFar]);
  const endpoints = [endpoint(a, aEdge), endpoint(b, bEdge)];
  let changes: WallChange[] | undefined;
  if (distance <= limit && type === "gap") {
    changes = [{ before: a, after: { ...a, [aEdge]: midpoint } }, { before: b, after: { ...b, [bEdge]: midpoint } }];
  }
  if (distance <= limit && type === "alignment" && projection.offset <= limit) {
    if (projection.offset > epsilon) endpoints.push(endpoint(b, bFar));
    changes = [{ before: b, after: { ...b, [bEdge]: a[aEdge], [bFar]: axis.point(projection.along) } }];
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

export function diagnoseGeometry(geometry: GeometryDocument | undefined, scene?: BuildingScene,
  mountedWallIds: readonly string[] = []): RepairIssue[] {
  const findings: Candidate[] = [];
  const walls = geometry?.walls ?? [];
  const openings = geometry ? [...geometry.doors, ...geometry.windows] : [];
  const anchored = new Set(openings.flatMap(({ wallRefs }) => wallRefs));
  const mounted = new Set(mountedWallIds);
  const retain = (wall: Wall) => (anchored.has(wall.id) ? 4 : 0) + (mounted.has(wall.id) ? 2 : 0);
  if (geometry) {
    const wallIds = new Set<string>();
    const duplicateIds = new Set<string>();
    for (const wall of walls) {
      if (wallIds.has(wall.id)) duplicateIds.add(wall.id);
      wallIds.add(wall.id);
    }
    const usable = walls.filter((wall) => !duplicateIds.has(wall.id) && sourceDistance(wall.start, wall.end) >= 1)
      .map((wall) => ({ wall, axis: basis(wall) }));
    for (const [index, { wall: a, axis: aAxis }] of usable.entries()) {
      for (let next = index + 1; next < usable.length; next++) {
        const { wall: b, axis: bAxis } = usable[next];
        const limit = tolerance(geometry, a, b);
        const notice = Math.max(2, Math.min(12, Math.max(a.thicknessPx, b.thicknessPx) / 2 + 2));
        if (edges.some((_, axis) => Math.min(a.start[axis], a.end[axis]) > Math.max(b.start[axis], b.end[axis]) + notice ||
          Math.min(b.start[axis], b.end[axis]) > Math.max(a.start[axis], a.end[axis]) + notice)) continue;
        const dot = Math.abs(aAxis.x * bAxis.x + aAxis.y * bAxis.y);
        const parallel = dot >= Math.cos(2 * Math.PI / 180);
        const matches = parallel ? [parallelIssue(a, b, limit, notice, retain)] : junctionIssues(a, b, limit, notice, dot);
        for (const match of matches) {
          if (!match) continue;
          const namedOpening = openings.some(({ wallRefs }) => wallRefs.includes(a.id) && wallRefs.includes(b.id));
          if (namedOpening && (match.type === "gap" || match.type === "alignment")) continue;
          const changes = match.changes?.filter(wallWouldMove);
          const safe = changes?.length && !repairOpeningIssue(changes, openings) &&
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
  const displayed = (scene?.issues ?? []).filter(({ type, endpoints }) =>
    type !== "junction" || !endpoints?.length || endpoints.some((end) => !uses.has(endpointKey(end))));
  const invalid = (scene?.invalidElementIds ?? []).filter((id) =>
    !displayed.some((issue) => issue.id === JSON.stringify(["opening", id]))).map((id): GeometryIssue => ({
    id: JSON.stringify(["invalid", id]), type: "invalid", severity: "error",
    wallIds: walls.some((wall) => wall.id === id) ? [id] : [], message: `Invalid geometry: ${id}.`,
  }));
  return [
    ...displayed, ...invalid,
    ...findings.map(({ changes, ...issue }) => ({
      ...issue, repair: issue.endpoints.every((end) => uses.get(endpointKey(end)) === 1) ? changes : undefined,
    })),
  ];
}

export function applyGeometryRepairs(geometry: GeometryDocument, issues: readonly RepairIssue[], baseline?: BuildingScene) {
  const changes = new Map<string, WallChange>();
  const currentWalls = new Set(geometry.walls);
  for (const issue of issues) {
    if (!issue.repair?.length) return { error: "Select safe, current repairs." };
    for (const change of issue.repair) {
      const earlier = changes.get(change.before.id);
      if (!currentWalls.has(change.before) || earlier && (!earlier.after || !change.after)) {
        return { error: "These repairs overlap or the geometry has changed. Refresh the repair selection." };
      }
      if (earlier?.after && change.after) {
        const after = { ...earlier.after };
        for (const edge of edges) {
          if (sourceDistance(change.before[edge], change.after[edge]) <= epsilon) continue;
          if (sourceDistance(change.before[edge], after[edge]) > epsilon) {
            return { error: "The selected repairs move the same wall endpoint." };
          }
          after[edge] = change.after[edge];
        }
        changes.set(change.before.id, { before: change.before, after });
      } else changes.set(change.before.id, change);
    }
  }
  if (!changes.size) return { error: "Select at least one safe repair." };
  const walls = geometry.walls.flatMap((wall) => {
    const change = changes.get(wall.id);
    return change ? change.after ?? [] : wall;
  });
  const next = { ...geometry, walls };
  const openingIssue = repairOpeningIssue([...changes.values()], [...geometry.doors, ...geometry.windows]);
  const invalidEdit = openingIssue ?? geometryEditIssue(geometry, next);
  if (invalidEdit) return { error: invalidEdit };
  const before = new Map(geometry.walls.map((wall) => [wall.id, wall]));
  const crosses = (a: Wall, b: Wall) => {
    const hit = segmentIntersection(a, b);
    return hit && hit.a > epsilon && hit.a < 1 - epsilon && hit.b > epsilon && hit.b < 1 - epsilon;
  };
  for (const { after } of changes.values()) {
    if (after && walls.some((other) => other !== after && crosses(after, other) &&
      !crosses(before.get(after.id)!, before.get(other.id)!))) return { error: "The repairs would create a new wall crossing." };
  }
  try {
    const existing = new Set((baseline ?? buildGeometryScene(geometry, true)).invalidElementIds);
    const repaired = buildGeometryScene(next, true);
    if (repaired.invalidElementIds?.some((id) => !existing.has(id))) {
      return { error: "The combined repairs introduce invalid geometry." };
    }
    return { geometry: reopenGeometryReview(geometry, next) };
  } catch {
    return { error: "The repaired geometry could not be validated." };
  }
}
