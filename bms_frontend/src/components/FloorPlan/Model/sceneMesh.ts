import { Earcut } from "three/src/extras/Earcut.js";
import type { ModelBox, ModelSurface, PlanPoint } from "./geometry";

const EPSILON = 1e-8;
const MAX_MESH_COORDINATES = 4_500_000;
const MAX_NEIGHBOR_CHECKS = 8_000_000;
type Polygon = readonly PlanPoint[];
type Bounds = [minX: number, minZ: number, maxX: number, maxZ: number];
type Region = { polygon: Polygon; bounds: Bounds };
export type WallFace = {
  wallId: string;
  side: 1 | -1;
  start: PlanPoint;
  end: PlanPoint;
  bottom: number;
  top: number;
};

export type WallMesh = { positions: number[]; faces: (WallFace | undefined)[]; exposed: WallFace[] };
type Solid = ModelBox & { wallId?: string };
type Footprint = Region & { solid: Solid; bottom: number; top: number; originalSides: Polygon };

function cross(a: PlanPoint, b: PlanPoint, p: PlanPoint) {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

function interpolate(a: PlanPoint, b: PlanPoint, t: number): PlanPoint {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function region(polygon: Polygon): Region {
  const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, z] of polygon) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], z);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], z);
  }
  return { polygon, bounds };
}

function intersects(a: Bounds, b: Bounds) {
  return a[0] <= b[2] + EPSILON && a[2] >= b[0] - EPSILON &&
    a[1] <= b[3] + EPSILON && a[3] >= b[1] - EPSILON;
}

// The grid is only a broad phase. Exact clipping below determines the visible geometry.
function spatialIndex<T extends Region>(regions: readonly T[]) {
  const extent = region(regions.flatMap(({ bounds: [x, z, maxX, maxZ] }) =>
    [[x, z], [maxX, maxZ]] as PlanPoint[])).bounds;
  const columns = Math.max(1, Math.min(32, Math.ceil(Math.sqrt(regions.length))));
  const dx = (extent[2] - extent[0]) / columns || 1;
  const dz = (extent[3] - extent[1]) / columns || 1;
  const buckets = new Map<number, number[]>();
  function keys([x, z, maxX, maxZ]: Bounds) {
    const cell = (value: number) => Math.min(columns - 1, Math.max(0, Math.floor(value)));
    const result = [];
    for (let row = cell((z - extent[1] - EPSILON) / dz); row <= cell((maxZ - extent[1] + EPSILON) / dz); row++) {
      for (let col = cell((x - extent[0] - EPSILON) / dx); col <= cell((maxX - extent[0] + EPSILON) / dx); col++) {
        result.push(row * columns + col);
      }
    }
    return result;
  }
  const broad: number[] = [];
  regions.forEach(({ bounds }, index) => {
    const cells = keys(bounds);
    if (cells.length > 64) {
      broad.push(index);
      return;
    }
    for (const key of cells) {
      const bucket = buckets.get(key);
      if (bucket) bucket.push(index);
      else buckets.set(key, [index]);
    }
  });
  let checks = 0;
  return (bounds: Bounds) => {
    const candidates = new Set(broad);
    for (const key of keys(bounds)) for (const index of buckets.get(key) ?? []) candidates.add(index);
    checks += candidates.size;
    if (checks > MAX_NEIGHBOR_CHECKS) throw new RangeError("Scene mesh exceeds the intersection limit");
    return [...candidates].filter((index) => intersects(bounds, regions[index].bounds));
  };
}

function hasArea(polygon: Polygon) {
  return polygon.length >= 3 && polygon.some((point, index) =>
    Math.abs(cross(polygon[0], polygon[(index + 1) % polygon.length], point)) > EPSILON ** 2);
}

function clip(polygon: Polygon, a: PlanPoint, b: PlanPoint, side: 1 | -1): Polygon {
  const tolerance = EPSILON * Math.hypot(b[0] - a[0], b[1] - a[1]);
  const distance = (p: PlanPoint) => {
    const value = side * cross(a, b, p);
    return Math.abs(value) <= tolerance ? 0 : value;
  };
  const result: PlanPoint[] = [];
  for (let index = 0; index < polygon.length; index++) {
    const start = polygon[index], end = polygon[(index + 1) % polygon.length];
    const from = distance(start), to = distance(end);
    if (from >= 0) result.push(start);
    if (from * to < 0) result.push(interpolate(start, end, from / (from - to)));
  }
  return result;
}

function subtract(subject: Polygon, cutter: Region): Polygon[] {
  if (!intersects(region(subject).bounds, cutter.bounds)) return [subject];
  let remaining = subject;
  const outside: Polygon[] = [];
  for (let edge = 0; edge < cutter.polygon.length; edge++) {
    const a = cutter.polygon[edge], b = cutter.polygon[(edge + 1) % cutter.polygon.length];
    const piece = clip(remaining, a, b, -1);
    if (hasArea(piece)) outside.push(piece);
    remaining = clip(remaining, a, b, 1);
    if (!hasArea(remaining)) return [subject];
  }
  return outside;
}

function triangles(polygon: Polygon): Polygon[] {
  const indices = Earcut.triangulate(polygon.flat());
  const result: Polygon[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = polygon[indices[i]], b = polygon[indices[i + 1]], c = polygon[indices[i + 2]];
    result.push(cross(a, b, c) > 0 ? [a, b, c] : [a, c, b]);
  }
  return result;
}

function horizontal(positions: number[], polygon: Polygon, y: number, up: boolean) {
  for (let index = 1; index < polygon.length - 1; index++) {
    const a = polygon[0], b = polygon[index], c = polygon[index + 1];
    if (Math.abs(cross(a, b, c)) <= EPSILON ** 2) continue;
    for (const [x, z] of up ? [a, c, b] : [a, b, c]) positions.push(x, y, z);
  }
}

export function buildFloorMesh(floor: ModelSurface | null, rooms: readonly ModelSurface[]) {
  // Give each point to the first room containing it, then fill gaps with the building floor.
  const surfaces = floor ? [...rooms, floor] : rooms;
  const regions = surfaces.flatMap((surface, owner) =>
    triangles(surface.outline).map((polygon) => ({ ...region(polygon), owner })));
  const nearby = spatialIndex(regions);
  const batches = surfaces.map((surface) => ({ id: surface.id, positions: [] as number[], room: surface !== floor }));
  let coordinates = 0;
  regions.forEach(({ polygon, bounds, owner }) => {
    let pieces = [polygon];
    for (const index of nearby(bounds)) {
      if (regions[index].owner >= owner) continue;
      pieces = pieces.flatMap((piece) => subtract(piece, regions[index]));
      if (pieces.length === 0) break;
      if (pieces.length > 20_000) throw new RangeError("Floor mesh exceeds the rendering limit");
    }
    const positions = batches[owner].positions;
    const previousLength = positions.length;
    for (const piece of pieces) horizontal(positions, piece, 0, true);
    coordinates += positions.length - previousLength;
    if (coordinates > MAX_MESH_COORDINATES) throw new RangeError("Floor mesh exceeds the rendering limit");
  });
  return batches.filter(({ positions }) => positions.length > 0);
}

function footprint(solid: Solid): Footprint {
  const { position: [x, y, z], size: [width, height, depth], rotationY } = solid;
  const cos = Math.cos(rotationY), sin = Math.sin(rotationY);
  const corners: PlanPoint[] = [[-width / 2, -depth / 2], [width / 2, -depth / 2],
    [width / 2, depth / 2], [-width / 2, depth / 2]];
  const originalSides: Polygon = corners.map(([u, v]) => [x + u * cos + v * sin, z - u * sin + v * cos]);
  return { ...region(originalSides), originalSides, solid, bottom: y - height / 2, top: y + height / 2 };
}

// Return the interval of an edge covered by a neighboring footprint. A shared edge
// hides both faces if the solids lie on opposite sides. Otherwise the first owns it.
function coveredEdge(a: PlanPoint, b: PlanPoint, other: Polygon, neighborOwnsTie: (edge: number) => boolean) {
  let from = 0, to = 1;
  for (let index = 0; index < other.length; index++) {
    const p = other[index], q = other[(index + 1) % other.length];
    const tolerance = EPSILON * Math.hypot(q[0] - p[0], q[1] - p[1]);
    const first = cross(p, q, a), last = cross(p, q, b);
    if (Math.abs(first) <= tolerance && Math.abs(last) <= tolerance) {
      const sameDirection = (b[0] - a[0]) * (q[0] - p[0]) + (b[1] - a[1]) * (q[1] - p[1]) > 0;
      if (sameDirection && !neighborOwnsTie(index)) return;
    } else if (first < -tolerance || last < -tolerance) {
      if (first < -tolerance && last < -tolerance) return;
      const t = first / (first - last);
      if (first < -tolerance) from = Math.max(from, t);
      else to = Math.min(to, t);
    }
    if (to <= from) return;
  }
  return [from, to] as const;
}

function mountingSide({ polygon, solid, originalSides }: Footprint, edge: number): WallFace["side"] | undefined {
  if (!solid.wallId) return;
  if (polygon === originalSides) return edge === 0 ? -1 : edge === 2 ? 1 : undefined;
  for (const side of [0, 2] as const) {
    const a = originalSides[side], b = originalSides[side + 1];
    const tolerance = EPSILON * Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (Math.abs(cross(a, b, polygon[edge])) <= tolerance &&
        Math.abs(cross(a, b, polygon[(edge + 1) % polygon.length])) <= tolerance) return side === 0 ? -1 : 1;
  }
}

export function buildWallMesh(solids: readonly Solid[], openings: readonly ModelBox[] = []): WallMesh {
  const voids = openings.map(footprint);
  const nearVoid = voids.length ? spatialIndex(voids) : undefined;
  const footprints = solids.flatMap((solid) => {
    const wall = footprint(solid);
    const cuts = (nearVoid?.(wall.bounds) ?? []).map((index) => voids[index])
      .filter((cut) => cut.bottom < wall.top - EPSILON && cut.top > wall.bottom + EPSILON);
    if (!cuts.length) return [wall];
    const elevations = [...new Set([wall.bottom, wall.top, ...cuts.flatMap((cut) =>
      [Math.max(wall.bottom, cut.bottom), Math.min(wall.top, cut.top)])])].sort((a, b) => a - b);
    return elevations.slice(1).flatMap((top, index) => {
      const bottom = elevations[index];
      if (top - bottom <= EPSILON) return [];
      let pieces = [wall.polygon];
      for (const cut of cuts) {
        if (cut.bottom > bottom + EPSILON || cut.top < top - EPSILON) continue;
        pieces = pieces.flatMap((piece) => subtract(piece, cut));
        if (pieces.length > 20_000) throw new RangeError("Wall mesh exceeds the rendering limit");
      }
      return pieces.map((piece) => ({ ...wall, ...region(piece), bottom, top }));
    });
  });
  const nearby = spatialIndex(footprints);
  const mesh: WallMesh = { positions: [], faces: [], exposed: [] };
  footprints.forEach(({ polygon, bounds, bottom, top, solid }, owner) => {
    const neighbors = nearby(bounds).filter((index) => index !== owner);
    for (const up of [false, true]) {
      const y = up ? top : bottom;
      let pieces = [polygon];
      for (const index of neighbors) {
        const other = footprints[index];
        const above = other.top > y + EPSILON && other.bottom <= y + EPSILON;
        const below = other.bottom < y - EPSILON && other.top >= y - EPSILON;
        const tied = index < owner && Math.abs(y - (up ? other.top : other.bottom)) <= EPSILON;
        if (!(up ? above : below) && !tied) continue;
        pieces = pieces.flatMap((piece) => subtract(piece, other));
        if (pieces.length === 0) break;
        if (pieces.length > 20_000) throw new RangeError("Wall mesh exceeds the rendering limit");
      }
      for (const piece of pieces) {
        const firstFace = mesh.positions.length / 9;
        horizontal(mesh.positions, piece, y, up);
        mesh.faces.length = mesh.positions.length / 9;
        mesh.faces.fill(undefined, firstFace);
      }
    }

    for (let edge = 0; edge < polygon.length; edge++) {
      const a = polygon[edge], b = polygon[(edge + 1) % polygon.length];
      const covers = neighbors.flatMap((index) => {
        const other = footprints[index];
        if (other.top <= bottom + EPSILON || other.bottom >= top - EPSILON) return [];
        const priority = (footprint: Footprint, edgeIndex: number) => footprint.solid.wallId ? mountingSide(footprint, edgeIndex) ? 2 : 1 : 0;
        const own = priority(footprints[owner], edge);
        const interval = coveredEdge(a, b, other.polygon, (otherEdge) => {
          const competing = priority(other, otherEdge);
          return competing > own || competing === own && index < owner;
        });
        return interval ? [{ interval, bottom: other.bottom, top: other.top }] : [];
      });
      const levels = [...new Set([bottom, top, ...covers.flatMap((cover) =>
        [Math.max(bottom, cover.bottom), Math.min(top, cover.top)])])].sort((a, b) => a - b);
      for (let level = 1; level < levels.length; level++) {
        const low = levels[level - 1], high = levels[level];
        if (high - low <= EPSILON) continue;
        const intervals = covers.filter((cover) => cover.bottom < high - EPSILON && cover.top > low + EPSILON)
          .map(({ interval }) => interval).sort(([a], [b]) => a - b);
        let cursor = 0;
        function face(from: number, to: number) {
          if ((to - from) * Math.hypot(b[0] - a[0], b[1] - a[1]) <= EPSILON) return;
          const start = interpolate(a, b, from), end = interpolate(a, b, to);
          const [x, z] = start, [u, v] = end;
          mesh.positions.push(x, low, z, u, high, v, u, low, v, x, low, z, x, high, z, u, high, v);
          const side = mountingSide(footprints[owner], edge);
          const exposed = solid.wallId && side
            ? { wallId: solid.wallId, side, start, end, bottom: low, top: high }
            : undefined;
          mesh.faces.push(exposed, exposed);
          if (exposed) mesh.exposed.push(exposed);
        }
        for (const [from, to] of intervals) {
          face(cursor, from);
          cursor = Math.max(cursor, to);
        }
        face(cursor, 1);
      }
    }
    if (mesh.positions.length > MAX_MESH_COORDINATES) throw new RangeError("Wall mesh exceeds the rendering limit");
  });
  return mesh;
}
