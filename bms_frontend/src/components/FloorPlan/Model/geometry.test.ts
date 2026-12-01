import { describe, expect, it } from "vitest";

import { buildGeometryScene, buildScene, calibrateScale, decodeBuildingModel, decodeFloorPlanDraft,
  disconnectedWallEndpoints, geometryEditIssue, isModelReviewed, isSimpleSourcePolygon, joinGeometryWalls,
  placeGeometryOpening, reopenGeometryReview, snapWallPoint, sourceToWorld,
  unresolvedElementCount, type BuildingPlan, type PlanPoint } from "./geometry";

const plan: BuildingPlan = {
  widthPixels: 1000,
  heightPixels: 600,
  wallHeightMeters: 3,
  metersPerPixel: 0.02,
  floor: null,
  rooms: [],
  reviewRequired: true,
  walls: [
    { id: "left", start: [100, 120], end: [200, 120], thicknessPixels: 10 },
    { id: "right", start: [250, 120], end: [500, 120], thicknessPixels: 10 },
  ],
  openings: [
    { kind: "door", start: [200, 120], end: [250, 120], wallIds: ["left", "right"] },
  ],
};

describe("building scene geometry", () => {
  it("uses source pixels for X and Z and keeps elevation on Y", () => {
    expect(sourceToWorld([125, 250], 3, 0.02)).toEqual([2.5, 3, 5]);
    const scene = buildScene({ ...plan, metersPerPixel: null, reviewRequired: undefined });
    expect(scene.estimatedScale).toBe(true);
    expect(scene.reviewRequired).toBe(true);
    expect(scene.walls[1].position).toEqual(sourceToWorld([150, 120], 1.5, scene.worldUnitsPerSourcePixel));
  });

  it("renders the same uncalibrated proportions and anchor at both resolutions despite image padding", () => {
    const outline: PlanPoint[] = [[60, 70], [420, 70], [420, 310], [60, 310]];
    const lowResolution: BuildingPlan = {
      ...plan,
      widthPixels: 499,
      heightPixels: 400,
      metersPerPixel: null,
      floor: { id: "boundary", outline },
      rooms: [{ id: "room", outline }],
      walls: [
        { id: "left", start: [60, 100], end: [140, 100], thicknessPixels: 4 },
        { id: "right", start: [160, 100], end: [420, 100], thicknessPixels: 4 },
      ],
      openings: [{ kind: "window", start: [140, 100], end: [160, 100], wallIds: ["left", "right"] }],
    };
    const upscale = ([x, z]: PlanPoint): PlanPoint => [x * 4, z * 4];
    const highResolution: BuildingPlan = {
      ...lowResolution,
      widthPixels: 2400,
      heightPixels: 1900,
      floor: { id: "boundary", outline: outline.map(upscale) },
      rooms: [{ id: "room", outline: outline.map(upscale) }],
      walls: lowResolution.walls.map((wall) => ({
        ...wall, start: upscale(wall.start), end: upscale(wall.end), thicknessPixels: wall.thicknessPixels * 4,
      })),
      openings: lowResolution.openings.map((opening) => ({
        ...opening, start: upscale(opening.start), end: upscale(opening.end),
      })),
    };
    const original = structuredClone(lowResolution);
    const { worldUnitsPerSourcePixel: lowScale, ...low } = buildScene(lowResolution);
    const { worldUnitsPerSourcePixel: highScale, ...high } = buildScene(highResolution);

    expect(lowResolution).toEqual(original);
    expect(low.estimatedScale).toBe(true);
    expect(high).toEqual(low);
    expect(highScale * 4).toBe(lowScale);
    expect(360 * lowScale).toBeCloseTo(6 * lowResolution.wallHeightMeters);
    const anchor: PlanPoint = [195, 135];
    expect(sourceToWorld(anchor, 1, lowScale)).toEqual(sourceToWorld(upscale(anchor), 1, highScale));
    expect(low.bounds.center[1]).toBe(1.5);
    expect(low.bounds.radius).toBeCloseTo(Math.hypot(18, 3, 12) / 2);
  });

  it("can scale a narrow wall and rejects a zero-length uncalibrated footprint", () => {
    const wall = { id: "wall", start: [1, 1], end: [2, 1], thicknessPixels: 2 } as const;
    const uncalibrated = { ...plan, metersPerPixel: null, openings: [] };
    const scene = buildScene({ ...uncalibrated, walls: [wall] });
    expect(scene.walls[0].size).toEqual([9, 3, 18]);
    expect(() => buildScene({ ...uncalibrated, walls: [{ ...wall, end: wall.start }] })).toThrow(/invalid/);
  });

  it("bridges a split door with a lintel while leaving the gap open underneath", () => {
    const scene = buildScene(plan);
    expect(scene.walls).toHaveLength(3);
    expect(scene.walls[0].position).toEqual([4.5, 2.525, 2.4]);
    expect(scene.walls[0].size[0]).toBe(1);
    expect(scene.walls[0].size[1]).toBeCloseTo(0.95);
    expect(scene.walls.slice(1).every((wall) => wall.size[1] === 3)).toBe(true);
    expect(scene.frames).toHaveLength(3);
    expect(scene.glazing).toEqual([]);
  });

  it("cuts overlapping wall ends and uses a single lintel, sill and pane", () => {
    const scene = buildScene({
      ...plan,
      openings: [
        { kind: "window", start: [190, 120], end: [260, 120], wallIds: ["left", "right"] },
      ],
    });
    expect(scene.walls).toHaveLength(4);
    [1.4, 1.4, 1.8, 4.8].forEach((width, index) => {
      expect(scene.walls[index].size[0]).toBeCloseTo(width);
    });
    expect(scene.walls[1].size[1]).toBeCloseTo(0.9);
    expect(scene.frames).toHaveLength(4);
    expect(scene.glazing).toHaveLength(1);
    expect(scene.glazing[0].position[1]).toBeCloseTo(1.5);
  });

  it.each([
    { metersPerPixel: Infinity },
    { wallHeightMeters: NaN },
    { widthPixels: 1_000_000 },
    { walls: [{ ...plan.walls[0], start: [-1, 0] }] },
    { openings: [{ ...plan.openings[0], wallIds: ["missing"] }] },
    { openings: [{ ...plan.openings[0], start: [200, 220], end: [250, 220] }] },
  ] satisfies Partial<BuildingPlan>[])("rejects nonfinite, invalid or excessive geometry", (override) => {
    expect(() => buildScene({ ...plan, ...override })).toThrow(/invalid or excessive geometry/);
  });
});

const hash = "a".repeat(64);
const reviewed = { uncertain: false, manualReview: false };
const polygon = [[0, 0], [100, 0], [100, 80], [0, 80]];
const geometry = {
  schemaVersion: "1.0",
  source: {
    revision: 1,
    sha256: hash,
    width: 100,
    height: 80,
    coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" },
  },
  scale: { calibrated: true, metersPerPixel: 0.04 },
  wallHeightMeters: 3.5,
  buildingBoundary: { polygon, ...reviewed },
  suitability: { classification: "architectural_candidate", manualReview: false },
  walls: [
    { id: "w1", start: [0, 0], end: [40, 0], thicknessPx: 4, ...reviewed },
    { id: "w2", start: [60, 0], end: [100, 0], thicknessPx: 4, ...reviewed },
  ],
  rooms: [{ id: "r1", polygon, ...reviewed }],
  doors: [],
  windows: [{ id: "window", start: [40, 0], end: [60, 0], wallRefs: ["w1", "w2"], widthPx: 20, ...reviewed }],
  reviewConfirmed: true,
};
const envelope = {
  revisionId: "00000000-0000-4000-8000-000000000001",
  revisionNo: 1,
  sourceRevision: 1,
  sourceSha256: hash,
  geometry,
};

describe("schema 1.0 model envelope", () => {
  it("maps calibrated geometry and accepts duplicate room IDs and additional fields", () => {
    const scene = decodeBuildingModel({
      ...envelope,
      geometry: { ...geometry, rooms: [...geometry.rooms, ...geometry.rooms], extra: "allowed" },
    }, 1);
    expect(scene.estimatedScale).toBe(false);
    expect(scene.worldUnitsPerSourcePixel).toBe(0.04);
    expect(scene.reviewRequired).toBe(false);
    expect(scene.floor?.outline[2]).toEqual([4, 3.2]);
    expect(scene.rooms).toHaveLength(2);
    expect(scene.walls.at(-1)?.size[1]).toBe(3.5);
    expect(scene.glazing).toHaveLength(1);
  });

  it("uses preview proportions for explicit null and flags missing review evidence", () => {
    const scene = decodeBuildingModel({
      ...envelope,
      geometry: {
        ...geometry,
        scale: { metersPerPixel: null },
        buildingBoundary: { polygon },
      },
    });
    expect(scene.estimatedScale).toBe(true);
    expect(scene.reviewRequired).toBe(true);
  });

  it.each([
    { schemaVersion: "1" },
    { source: { ...geometry.source, revision: 2 } },
    { source: { ...geometry.source, sha256: "b".repeat(64) } },
    { source: { ...geometry.source, width: 5001 } },
    { source: { ...geometry.source, coordinateFrame: { ...geometry.source.coordinateFrame, positiveY: "up" } } },
    { scale: { calibrated: false, metersPerPixel: 0.04 } },
    { scale: { calibrated: false } },
    { wallHeightMeters: 10.01 },
    { rooms: [] },
    { walls: [...geometry.walls, { ...geometry.walls[0], id: "reverse", start: [40, 0], end: [0, 0] }] },
    { windows: [{ ...geometry.windows[0], wallRefs: ["w1", "w1"] }] },
    { windows: [{ ...geometry.windows[0], wallRefs: ["w1", "missing"] }] },
    { windows: [{ ...geometry.windows[0], widthPx: 35 }] },
    { windows: [{ ...geometry.windows[0], end: [60, 13] }] },
  ])("rejects geometry outside the verified schema or source", (override) => {
    expect(() => decodeBuildingModel({ ...envelope, geometry: { ...geometry, ...override } })).toThrow(/invalid/);
  });

  it("rejects a draft from a different source revision than the generation status", () => {
    expect(() => decodeBuildingModel(envelope, 2)).toThrow(/invalid/);
  });
});


it("retains complete schema 1.0 metadata and derives the same source transform", () => {
  const document = {
    ...geometry,
    source: { ...geometry.source, coordinateFrame: { ...geometry.source.coordinateFrame, originMetadata: "source" } },
    suitability: { ...geometry.suitability, classification: "architectural_candidate" },
    windows: [{ ...geometry.windows[0], confidence: 0.95 }],
  };
  const draft = decodeFloorPlanDraft({ ...envelope, geometry: document });
  expect(draft.geometry).toEqual(document);
  expect(draft.revisionNo).toBe(envelope.revisionNo);
  expect(sourceToWorld([40, 20], 2, draft.scene.worldUnitsPerSourcePixel)).toEqual([1.6, 2, 0.8]);
});

it("requires explicit review of every element, suitability and the whole document", () => {
  const { geometry: document } = decodeFloorPlanDraft(envelope);
  expect(isModelReviewed(document)).toBe(true);
  expect(isModelReviewed({ ...document, reviewConfirmed: undefined })).toBe(false);
  expect(isModelReviewed({ ...document, suitability: { ...document.suitability, manualReview: true } })).toBe(false);
  expect(isModelReviewed({ ...document, suitability: { manualReview: false } })).toBe(false);
  expect(isModelReviewed({ ...document, walls: [{ ...document.walls[0], uncertain: undefined }] })).toBe(false);
});

it("reopens changed walls, linked openings and touching outlines while preserving preview proportions", () => {
  const { geometry: document, scene } = decodeFloorPlanDraft(envelope);
  const edited = reopenGeometryReview(document, {
    ...document, walls: [{ ...document.walls[0], thicknessPx: 5 }, document.walls[1]],
  });
  expect(edited.reviewConfirmed).toBe(false);
  expect(unresolvedElementCount(edited)).toBe(4);
  expect(edited.walls[0]).toMatchObject({ uncertain: true, manualReview: true });
  expect(edited.windows[0]).toMatchObject({ uncertain: true, manualReview: true });
  expect(edited.rooms[0]).toMatchObject({ ...document.rooms[0], uncertain: true, manualReview: true });
  expect(edited.buildingBoundary).toMatchObject({ ...document.buildingBoundary, uncertain: true, manualReview: true });
  expect(edited.walls[1]).toBe(document.walls[1]);
  expect(isModelReviewed(document)).toBe(true);
  const editedScene = buildGeometryScene(edited);
  expect(editedScene.reviewRequired).toBe(true);
  expect(editedScene.floor).toEqual(scene.floor);
  expect(editedScene.worldUnitsPerSourcePixel).toBe(scene.worldUnitsPerSourcePixel);
  const rescaled = reopenGeometryReview(document, { ...document, scale: { calibrated: false, metersPerPixel: null } });
  expect(unresolvedElementCount(rescaled)).toBe(5);
  expect(buildGeometryScene(rescaled).estimatedScale).toBe(true);
});

it("rejects unusable calibration and degenerate or self-intersecting edited polygons", () => {
  expect(calibrateScale([0, 0], [30, 40], 5)).toBe(0.1);
  for (const value of [0, -1, 501, Infinity, NaN]) {
    expect(calibrateScale([0, 0], [30, 40], value)).toBeNull();
  }
  expect(calibrateScale([1, 1], [1, 1], 2)).toBeNull();
  expect(isSimpleSourcePolygon([[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(true);
  expect(isSimpleSourcePolygon([[0, 0], [10, 10], [10, 0], [0, 10]])).toBe(false);
  expect(isSimpleSourcePolygon([[0, 0], [0, 0], [10, 10], [0, 10]])).toBe(false);
});

it("snaps to endpoints, source axes and a perpendicular to a nearby diagonal", () => {
  const diagonal = { ...geometry.walls[0], start: [10, 10] as [number, number], end: [50, 50] as [number, number] };
  expect(snapWallPoint([diagonal], [48, 50], 3)?.point).toEqual([50, 50]);
  expect(snapWallPoint([], [33, 21], 3, [10, 20])).toEqual({ point: [33, 20], label: "Horizontal" });
  expect(snapWallPoint([], [11, 38], 3, [10, 20])).toEqual({ point: [10, 38], label: "Vertical" });
  const normal = snapWallPoint([diagonal], [29, 12], 3, [20, 20]);
  expect(normal?.label).toBe("Perpendicular");
  expect(normal?.point[0]).toBeCloseTo(28.5);
  expect(normal?.point[1]).toBeCloseTo(11.5);
});

it("protects opening gaps and their wall references while diagnosing disconnected endpoints", () => {
  const { geometry: document } = decodeFloorPlanDraft(envelope);
  expect(joinGeometryWalls(document, document.walls[0], document.walls[1], 13)).toBeUndefined();
  expect(disconnectedWallEndpoints(document)).toEqual([[0, 0], [100, 0]]);
  expect(geometryEditIssue(document, { ...document, walls: [document.walls[0]] })).toMatch(/distinct walls/);
  expect(geometryEditIssue(document, { ...document, walls: [
    ...document.walls, { id: "block", start: [50, 0], end: [50, 30], thicknessPx: 4 },
  ] })).toMatch(/block the opening/);
});

it("adds and relocates openings by changing their wall gaps and retaining unrelated rooms and openings", () => {
  const { geometry: document } = decodeFloorPlanDraft(envelope);
  const quietRoom = { id: "quiet", polygon: [[3, 52], [17, 52], [17, 68], [3, 68]] as typeof document.rooms[0]["polygon"], ...reviewed };
  const base = { ...document, rooms: [...document.rooms, quietRoom], walls: [
    ...document.walls, { id: "run", start: [10, 30] as [number, number], end: [90, 30] as [number, number], thicknessPx: 4, ...reviewed },
  ] };
  const added = placeGeometryOpening(base, "doors", [25, 31], [40, 29], 3, () => "split", "door")!;
  expect(added.doors[0]).toMatchObject({ start: [25, 30], end: [40, 30], widthPx: 15, wallRefs: ["run", "split"] });
  const moved = placeGeometryOpening(added, "doors", [50, 30], [60, 30], 3, () => "unused", "door", true)!;
  expect(moved.doors[0]).toMatchObject({ start: [50, 30], end: [60, 30], widthPx: 10, wallRefs: ["run", "split"] });
  expect(moved.walls.find(({ id }) => id === "run")?.end).toEqual([50, 30]);
  expect(moved.windows[0]).toBe(document.windows[0]);
  expect(reopenGeometryReview(added, moved).rooms[1]).toBe(quietRoom);
  expect(buildGeometryScene(moved).frames.length).toBeGreaterThan(0);
});
