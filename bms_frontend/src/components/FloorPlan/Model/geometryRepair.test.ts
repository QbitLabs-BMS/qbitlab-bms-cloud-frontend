import { expect, it } from "vitest";

import { buildGeometryScene, type GeometryDocument, type SourcePoint } from "./geometry";
import { applyGeometryRepairs, diagnoseGeometry } from "./geometryRepair";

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

it("joins compatible fragments and removes a duplicate while retaining mounted IDs", () => {
  const geometry = document([
    wall("fragment", [100, 100], [230, 100]), wall("mounted", [190, 100], [300, 100]),
    wall("duplicate", [100, 180], [250, 180]), wall("retained", [250, 180], [100, 180]),
    wall("thin", [100, 240], [250, 240], 4), wall("thick", [100, 240], [250, 240], 8),
  ]);
  const issues = diagnoseGeometry(geometry, undefined, ["mounted", "retained"]);
  expect(issues.map(({ type, repair }) => [type, !!repair])).toEqual([
    ["fragment", true], ["duplicate", true], ["duplicate", false],
  ]);
  const { geometry: corrected } = applyGeometryRepairs(geometry, issues.filter(({ repair }) => repair));
  expect(corrected?.walls.map(({ id }) => id)).toEqual(["mounted", "retained", "thin", "thick"]);
  expect(corrected?.walls[0]).toMatchObject({ start: [100, 100], end: [300, 100] });
  expect(corrected?.walls[1]).toBe(geometry.walls[3]);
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
