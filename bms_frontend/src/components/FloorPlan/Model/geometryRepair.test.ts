import { expect, it } from "vitest";

import { buildGeometryScene, type GeometryDocument, type SourcePoint } from "./geometry";
import { applyGeometryRepairs, diagnoseGeometry, previewGeometryRepairs, stageEndpoint, type StagedRepair } from "./geometryRepair";

const reviewed = { manualReview: false, uncertain: false };
const wall = (id: string, start: SourcePoint, end: SourcePoint, thicknessPx = 10) =>
  ({ id, start, end, thicknessPx, ...reviewed });
function document(walls: GeometryDocument["walls"]): GeometryDocument {
  return {
    schemaVersion: "1.0",
    source: {
      revision: 1, width: 900, height: 600, sha256: "a".repeat(64),
      coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" },
    },
    scale: { calibrated: true, metersPerPixel: 0.02 },
    wallHeightMeters: 3,
    buildingBoundary: { polygon: [[10, 10], [890, 10], [890, 590], [10, 590]], ...reviewed },
    rooms: [{ id: "room", polygon: [[10, 10], [890, 10], [890, 590], [10, 590]], ...reviewed }],
    doors: [], windows: [], suitability: { classification: "architectural_candidate", ...reviewed }, reviewConfirmed: true,
    walls,
  };
}

const safe = (geometry: GeometryDocument, mounted?: readonly string[]) =>
  diagnoseGeometry(geometry, undefined, mounted).filter(({ repair }) => repair);

it("repairs small gaps, aligns collinear walls and corrects L and T junctions in one batch", () => {
  const geometry = document([
    wall("gap-west", [100, 100], [200, 100]), wall("gap-east", [201.5, 100], [300, 100]),
    wall("line-west", [100, 180], [200, 180]), wall("line-east", [200.5, 180.75], [300, 180.75]),
    wall("corner-west", [100, 270], [199, 270]), wall("corner-north", [200, 220], [200, 269]),
    wall("tee-bar", [400, 270], [600, 270]), wall("tee-stem", [480, 390], [480, 271.5]),
    wall("unrelated", [600, 500], [750, 500]),
  ]);
  const repairs = safe(geometry);
  expect(repairs.map(({ type }) => type)).toEqual(["gap", "alignment", "endpoint", "junction"]);
  const { geometry: corrected } = applyGeometryRepairs(geometry, repairs);
  expect(corrected?.walls.map(({ id }) => id)).toEqual(geometry.walls.map(({ id }) => id));
  expect(corrected?.walls[0].end).toEqual([200.75, 100]);
  expect(corrected?.walls[1].start).toEqual([200.75, 100]);
  expect(corrected?.walls[3]).toMatchObject({ start: [200, 180], end: [300, 180], manualReview: true });
  expect(corrected?.walls[4].end).toEqual([200, 270]);
  expect(corrected?.walls[5].end).toEqual([200, 270]);
  expect(corrected?.walls[7].end).toEqual([480, 270]);
  expect(corrected?.walls[6]).toBe(geometry.walls[6]);
  expect(corrected?.walls[8]).toBe(geometry.walls[8]);
  expect(corrected?.rooms[0]).toBe(geometry.rooms[0]);
  expect(corrected?.reviewConfirmed).toBe(false);
  expect(corrected?.source).toBe(geometry.source);
  expect(corrected?.scale).toBe(geometry.scale);
  expect(geometry.walls[0].end).toEqual([200, 100]);
  expect(diagnoseGeometry(corrected)).toHaveLength(0);
});

it("keeps mounted wall geometry and removes an unmounted duplicate", () => {
  const geometry = document([
    wall("fragment", [100, 100], [230, 100]), wall("mounted", [190, 100], [300, 100]),
    wall("duplicate", [100, 180], [250, 180]), wall("retained", [250, 180], [100, 180]),
    wall("thin", [100, 240], [250, 240], 4), wall("thick", [100, 240], [250, 240], 8),
  ]);
  const issues = diagnoseGeometry(geometry, undefined, ["mounted", "retained"]);
  expect(issues.map(({ type, repair }) => [type, !!repair])).toEqual([
    ["fragment", false], ["duplicate", true], ["duplicate", false],
  ]);
  const { geometry: corrected } = applyGeometryRepairs(geometry, issues.filter(({ repair }) => repair));
  expect(corrected?.walls.map(({ id }) => id)).toEqual(["fragment", "mounted", "retained", "thin", "thick"]);
  expect(corrected?.walls[1]).toBe(geometry.walls[1]);
  expect(corrected?.walls[2]).toBe(geometry.walls[3]);
});

it("keeps intentional door/window gaps and rejects a fragment join crossing an opening corridor", () => {
  const geometry = document([
    wall("door-west", [100, 400], [190, 400]), wall("door-east", [192, 400], [290, 400]),
    wall("window-west", [310, 500], [450, 500]), wall("window-east", [451.5, 500], [600, 500]),
    wall("other-west", [170, 401], [189, 401]), wall("other-east", [191, 401], [215, 401]),
  ]);
  geometry.doors = [{ id: "door", start: [190, 400], end: [192, 400], widthPx: 2, wallRefs: ["door-west", "door-east"] }];
  geometry.windows = [{ id: "window", start: [450, 500], end: [451.5, 500], widthPx: 1.5, wallRefs: ["window-west", "window-east"] }];
  expect(safe(geometry)).toHaveLength(0);
  const [before] = geometry.walls;
  const forged = { id: "forged", wallIds: [before.id], message: "", severity: "warning", type: "gap",
    repair: [{ before, after: { ...before, end: [200, 400] as SourcePoint } }] } as const;
  expect(applyGeometryRepairs(geometry, [forged]).error).toMatch(/opening door/);
});

it("keeps competing junctions and discrepancies beyond the physical tolerance for manual review", () => {
  const geometry = document([
    wall("tee-a", [300, 239], [490, 239]), wall("tee-b", [300, 242], [490, 242]),
    wall("stem", [355, 360], [355, 240.5]),
    wall("west", [100, 100], [200, 100]), wall("east", [201, 100], [300, 100]),
    wall("far-west", [100, 180], [200, 180]), wall("far-east", [207, 180], [300, 180]),
  ]);
  expect(safe(geometry).map(({ type }) => type)).toEqual(["gap"]);
  expect(diagnoseGeometry(geometry).filter(({ wallIds, repair }) => wallIds.includes("stem") && !repair)).toHaveLength(2);
  expect(safe({ ...geometry, scale: { calibrated: true, metersPerPixel: 0.08 } })).toHaveLength(0);
});

it("validates overlapping and stale selections before making any change", () => {
  const geometry = document([wall("west", [100, 100], [200, 100]), wall("east", [201, 100], [300, 100])]);
  const [repair] = safe(geometry);
  expect(applyGeometryRepairs(geometry, [repair, repair]).error).toMatch(/same wall endpoint/);
  const stale = structuredClone(geometry);
  expect(applyGeometryRepairs(stale, [repair]).error).toMatch(/geometry has changed/);
  const baseline = buildGeometryScene(geometry);
  expect(applyGeometryRepairs(geometry, [repair], baseline).geometry?.walls[0].end).toEqual([200.5, 100]);
});

it("does not repair away a wall carrying an explicit opening", () => {
  const carrier = wall("carrier", [100, 140], [240, 140]);
  const geometry = document([carrier, wall("duplicate", [100, 140], [240, 140])]);
  geometry.doors = [{ id: "opening", placementMode: "WALL_CUT", start: [145, 140], end: [195, 140],
    widthPx: 50, wallRefs: [carrier.id] }];
  const forged = { id: "forged", wallIds: [carrier.id], message: "", severity: "warning", type: "duplicate",
    repair: [{ before: carrier }] } as const;
  expect(applyGeometryRepairs(geometry, [forged]).error).toMatch(/anchors opening/);
  expect(geometry.doors[0].wallRefs).toEqual([carrier.id]);
});

function cornerWithDoor() {
  const base = document([
    wall("Wall 7", [100, 653], [303, 653]), wall("Wall 14", [300.1, 525], [300.1, 652.9]),
    wall("upper", [300.1, 400], [300.1, 490]),
    wall("gap-west", [400, 280], [500, 280]), wall("gap-east", [520, 280], [650, 280]),
  ]);
  base.source.height = 800;
  base.buildingBoundary.polygon = [[0, 0], [900, 0], [900, 800], [0, 800]];
  base.doors = [{ id: "upper door", placementMode: "ALIGNED_GAP", start: [300.1, 490], end: [300.1, 525],
    widthPx: 35, wallRefs: ["upper", "Wall 14"] }];
  return base;
}

it("previews and applies the explicit Wall 14 snap with an administrator-drawn missing wall", () => {
  const base = cornerWithDoor();
  const [seven, fourteen] = base.walls;
  expect(diagnoseGeometry(base)).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "endpoint", wallIds: [seven.id, fourteen.id], repair: undefined }),
    expect.objectContaining({ type: "missing", wallIds: ["gap-west", "gap-east"], repair: undefined }),
  ]));
  const snap = stageEndpoint(base, fourteen, "end", seven.end, { wall: seven, edge: "end" });
  const inserted = wall("inserted", [500, 280], [520, 280]);
  const options = { staged: [snap, { base, description: "Add missing wall", addedWalls: [inserted] }] };
  const preview = previewGeometryRepairs(base, [], undefined, options);
  expect(preview.error).toBeUndefined();
  expect(preview.draft?.walls[1]).toMatchObject({ start: [300.1, 525], end: [303, 653] });
  expect(preview.draft?.doors[0]).toBe(base.doors[0]);
  const result = applyGeometryRepairs(base, [], undefined, options);
  expect(result.geometry?.doors[0]).toMatchObject(base.doors[0]);
  expect(result.geometry?.walls.at(-1)?.id).toBe(inserted.id);
  expect(base.walls[1].end).toEqual([300.1, 652.9]);
  expect(base.walls).toHaveLength(5);
});

it("rejects stale, conflicting, out-of-range and equipment-bound endpoint changes", () => {
  const base = cornerWithDoor();
  const [seven, fourteen] = base.walls;
  const snap = stageEndpoint(base, fourteen, "end", seven.end, { wall: seven, edge: "end" });
  const apply = (staged: (typeof snap)[], geometry = base, mountedWallIds: string[] = []) =>
    applyGeometryRepairs(geometry, [], undefined, { staged, mountedWallIds });
  expect(apply([snap], { ...base }).error).toMatch(/geometry has changed/);
  expect(apply([snap], base, [fourteen.id]).error).toMatch(/equipment placement/);
  expect(apply([snap, stageEndpoint(base, fourteen, "end", [302, 652])]).error).toMatch(/same wall endpoint/);
  expect(apply([snap, stageEndpoint(base, seven, "end", [302, 652])]).error).toMatch(/snap target/);
  expect(apply([stageEndpoint(base, fourteen, "end", [303, 900])]).error).toMatch(/inside the source image/);
  expect(apply([stageEndpoint(base, fourteen, "end", [400, 652.9])]).error).toMatch(/Aligned gap/);
  expect(apply([stageEndpoint(base, fourteen, "start", [300.1, 500])]).error).toMatch(/opening upper door/);
  expect(base.walls[1].end).toEqual([300.1, 652.9]);
});

it("permits incremental correction and can repair an invalid opening and boundary in the same batch", () => {
  const base = cornerWithDoor();
  const [door] = base.doors;
  const brokenDoor = { ...door, wallRefs: ["upper", "missing support"] as [string, string] };
  base.doors = [brokenDoor];
  base.buildingBoundary = { polygon: [[10, 10], [30, 30], [30, 10], [10, 30]] };
  const baseline = buildGeometryScene(base, true);
  expect(diagnoseGeometry(base, baseline)).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "opening", opening: { layer: "doors", id: door.id } }),
    expect.objectContaining({ type: "boundary" }),
  ]));
  expect(diagnoseGeometry(base, baseline).find(({ type }) => type === "boundary")?.repair).toBeUndefined();
  const [,,,, east] = base.walls;
  const endpoint = stageEndpoint(base, east, "end", [655, 280]);
  expect(applyGeometryRepairs(base, [], baseline, { staged: [endpoint] }).geometry?.walls[4].end).toEqual([655, 280]);
  const repaired = applyGeometryRepairs(base, [], baseline, { staged: [
    { base, description: "Reassign opening", opening: { layer: "doors", before: brokenDoor, after: door } },
    { base, description: "Redraw boundary", boundary: { polygon: [[0, 0], [900, 0], [900, 800], [0, 800]] } },
  ] });
  expect(repaired.geometry?.doors[0].wallRefs).toEqual(door.wallRefs);
  expect(buildGeometryScene(repaired.geometry!, true).invalidElementIds).toEqual([]);

  const changedDoor = { ...door, start: [300.1, 489] as SourcePoint };
  expect(applyGeometryRepairs(repaired.geometry!, [], undefined, { staged: [{
    base: repaired.geometry!, description: "Move a valid door",
    opening: { layer: "doors", before: repaired.geometry!.doors[0], after: changedDoor },
  }] }).error).toMatch(/already has valid geometry/);
});

it("rejects an administrator-drawn wall across a modeled architectural opening", () => {
  const base = cornerWithDoor();
  const fill = wall("fill", base.doors[0].start, base.doors[0].end);
  expect(applyGeometryRepairs(base, [], undefined, { staged: [
    { base, description: "Add wall", addedWalls: [fill] },
  ] }).error).toMatch(/opening upper door/);
});

it("preserves a nearly aligned far endpoint when composing an automatic alignment with a deliberate correction", () => {
  const base = document([wall("west", [100, 100], [200, 100]), wall("east", [200.5, 100.5], [300, 100.0000005])]);
  const [, east] = base.walls;
  const [alignment] = safe(base);
  expect(alignment.type).toBe("alignment");
  const result = applyGeometryRepairs(base, [alignment], undefined, {
    staged: [stageEndpoint(base, east, "end", [310, 100])],
  });
  expect(result.error).toBeUndefined();
  expect(result.geometry?.walls[1]).toMatchObject({ start: [200, 100], end: [310, 100] });
  expect(alignment.repair?.[0].after?.end).toBe(east.end);
  expect(applyGeometryRepairs(base, [alignment], undefined, {
    staged: [stageEndpoint(base, east, "start", [201, 100])],
  }).error).toMatch(/same wall endpoint/);
});

it("composes boundary vertex moves and rejects repeated writes, structural changes and invalid final outlines", () => {
  const base = document([wall("wall", [30, 40], [80, 40])]);
  const move = (index: number, point: SourcePoint): StagedRepair =>
    ({ base, description: "Move vertex", boundaryVertex: { index, point } });
  const first = move(0, [20, 20]);
  const second = move(1, [880, 20]);
  const apply = (...staged: StagedRepair[]) => applyGeometryRepairs(base, [], undefined, { staged });
  expect(apply(first, second).geometry?.buildingBoundary.polygon)
    .toEqual([[20, 20], [880, 20], [890, 590], [10, 590]]);
  const redraw = { base, description: "Redraw", boundary: { polygon: [[20, 20], [850, 20], [850, 590]] as SourcePoint[] } };
  expect(apply(first, redraw).error).toMatch(/conflict on the building boundary/);
  expect(apply(redraw, first).error).toMatch(/conflict on the building boundary/);
  expect(apply(first, move(0, [25, 25])).error).toMatch(/conflict on the building boundary/);
  expect(apply(move(4, [25, 25])).error).toMatch(/geometry has changed/);
  const invalid = apply(first, move(1, [20, 20]));
  expect(invalid.error).toMatch(/boundary must enclose/);
  expect(invalid.geometry).toBeUndefined();
  expect(base.buildingBoundary.polygon[0]).toEqual([10, 10]);
});

it("composes an opening's independent endpoint repairs and validates the derived span and original supports", () => {
  const base = document([wall("carrier", [100, 140], [240, 140])]);
  const door = { id: "door", placementMode: "WALL_CUT", start: [135, 155], end: [175, 155],
    widthPx: 40, wallRefs: ["carrier"] } satisfies GeometryDocument["doors"][number];
  base.doors = [door];
  const move = (edge: "start" | "end", point: SourcePoint): StagedRepair =>
    ({ base, description: "Move jamb", opening: { layer: "doors", before: door, edge, point } });
  const start = move("start", [140, 140]), end = move("end", [185, 140]);
  const apply = (...staged: StagedRepair[]) => applyGeometryRepairs(base, [], undefined, { staged });
  for (const batch of [[start, end], [end, start]]) {
    const result = apply(...batch);
    expect(result.error).toBeUndefined();
    expect(result.geometry?.doors[0]).toMatchObject({ start: [140, 140], end: [185, 140], widthPx: 45 });
    expect(result.geometry?.doors[0].wallRefs).toBe(door.wallRefs);
  }
  expect(apply(start, move("start", [141, 140])).error).toMatch(/conflict on an opening/);
  const replace: StagedRepair = { base, description: "Replace", opening: {
    layer: "doors", before: door, after: { ...door, start: [140, 140], end: [180, 140] },
  } };
  expect(apply(start, replace).error).toMatch(/conflict on an opening/);
  expect(apply(replace, end).error).toMatch(/conflict on an opening/);
  const invalid = apply(start, move("end", [185, 160]));
  expect(invalid.error).toMatch(/Wall cut/);
  expect(invalid.geometry).toBeUndefined();
  expect(base.doors[0]).toBe(door);
});
