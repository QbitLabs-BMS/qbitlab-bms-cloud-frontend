import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { alignedOpeningOptions, buildGeometryScene, buildScene, calibrateScale, decodeBuildingModel, decodeFloorPlanDraft,
  disconnectedWallEndpoints, geometryEditIssue, isModelReviewed, isSimpleSourcePolygon, joinGeometryWalls,
  moveGeometryWall, openingAnchors, placeGeometryOpening, proposeGeometryOpening, reopenGeometryReview, snapWallPoint, sourceToWorld,
  unresolvedElementCount, type BuildingPlan, type GeometryDocument, type OpeningPlacementMode, type PlanPoint, type SourcePoint } from "./geometry";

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

function wallHits(scene: ReturnType<typeof buildScene>, point: [number, number, number], direction: [number, number, number]) {
  const geometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(scene.wallMesh!.positions, 3));
  const material = new MeshBasicMaterial();
  const mesh = new Mesh(geometry, material);
  try {
    return new Raycaster(new Vector3(...point), new Vector3(...direction)).intersectObject(mesh);
  } finally {
    geometry.dispose();
    material.dispose();
  }
}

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
    expect(wallHits(scene, [4.45, 1.5, 0], [0, 0, 1])).toHaveLength(0);
    expect(wallHits(scene, [4.45, 0.5, 0], [0, 0, 1])).toHaveLength(1);
    expect(wallHits(scene, [4.45, 2.5, 0], [0, 0, 1])).toHaveLength(1);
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
  ])("rejects geometry outside the verified schema or source", (override) => {
    expect(() => decodeBuildingModel({ ...envelope, geometry: { ...geometry, ...override } })).toThrow(/invalid/);
  });

  it.each([
    { walls: [...geometry.walls, { ...geometry.walls[0], id: "reverse", start: [40, 0], end: [0, 0] }] },
    { windows: [{ ...geometry.windows[0], wallRefs: ["w1", "w1"] }] },
    { windows: [{ ...geometry.windows[0], wallRefs: ["w1", "missing"] }] },
    { windows: [{ ...geometry.windows[0], widthPx: 35 }] },
    { windows: [{ ...geometry.windows[0], end: [60, 13] }] },
  ])("isolates invalid elements on read and rejects them in strict validation", (override) => {
    const draft = decodeFloorPlanDraft({ ...envelope, geometry: { ...geometry, ...override } });
    expect(draft.scene.invalidElementIds).not.toHaveLength(0);
    expect(draft.scene.floorMesh).not.toHaveLength(0);
    expect(() => buildGeometryScene(draft.geometry)).toThrow(/invalid/);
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

const gapWalls: GeometryDocument["walls"] = [
  { id: "near", start: [10, 30], end: [30, 30], thicknessPx: 8 },
  { id: "far", start: [50, 30], end: [95, 30], thicknessPx: 8 },
];
const anchor = (wallId: string, point: SourcePoint) => ({ wallId, point });

function openingDocument(walls = gapWalls): GeometryDocument {
  return { ...decodeFloorPlanDraft(envelope).geometry, walls, doors: [], windows: [] };
}

it("finds the supplied kitchen facing endpoints and reports the exact validation error if blocked", () => {
  const first = "wall-candidate-004", second = "wall-candidate-005";
  const base = openingDocument([
    { id: first, start: [91, 508.9], end: [146.5, 508.9], thicknessPx: 6.7 },
    { id: second, start: [189, 505.6], end: [298.7, 505.6], thicknessPx: 4.8 },
  ]);
  base.source = { ...base.source, width: 329, height: 711 };
  const result = alignedOpeningOptions(base, "doors", first, second, "kitchen");
  expect(result.options).toHaveLength(1);
  expect(result.options?.[0].opening).toMatchObject({
    id: "kitchen", placementMode: "ALIGNED_GAP", wallRefs: [first, second],
    start: [146.5, 508.9], end: [189, 505.6],
  });
  expect(result.options?.[0].next.walls).toBe(base.walls);
  expect(base.doors).toEqual([]);
  const blocked: GeometryDocument = { ...base, walls: [...base.walls,
    { id: "blocker", start: [165, 491], end: [165, 520], thicknessPx: 4 }] };
  const direct = placeGeometryOpening(blocked, "doors", "ALIGNED_GAP",
    anchor(first, [146.5, 508.9]), anchor(second, [189, 505.6]), "kitchen");
  expect(direct.issue).toContain("Opening is obstructed by wall blocker.");
  expect(alignedOpeningOptions(blocked, "doors", first, second, "kitchen")).toEqual({ issue: direct.issue });
});

it("returns all backend-valid endpoint pairs for short supporting walls", () => {
  const base = openingDocument([
    { id: "left", start: [10, 30], end: [14, 30], thicknessPx: 2 },
    { id: "right", start: [19, 30], end: [23, 30], thicknessPx: 2 },
  ]);
  const existing = placeGeometryOpening(base, "windows", "WALL_CUT",
    anchor("left", [11, 30]), anchor("left", [13, 30]), "window").next!;
  const { options } = alignedOpeningOptions(existing, "windows", "left", "right", "window", true);
  expect(options?.map(({ opening }) => [opening.start[0], opening.end[0]])).toEqual([
    [14, 19], [10, 19], [14, 23], [10, 23],
  ]);
  expect(options?.every(({ next }) => next.windows.length === 1 && next.windows[0].id === "window")).toBe(true);
});

it.each([
  { thicknessPx: 10, end: [95, 30] as SourcePoint },
  { thicknessPx: 8, end: [95, 33] as SourcePoint },
])("places an aligned opening across compatible walls (%o)", (change) => {
  const base = openingDocument([gapWalls[0], { ...gapWalls[1], ...change }]);
  const result = placeGeometryOpening(base, "windows", "ALIGNED_GAP", anchor("far", [50, 30]), anchor("near", [30, 30]), "new");
  expect(result.issue).toBeUndefined();
  expect(result.next?.walls).toBe(base.walls);
  expect(result.opening).toMatchObject({ start: [50, 30], end: [30, 30], widthPx: 20, wallRefs: ["far", "near"] });
  expect(buildGeometryScene(result.next!).glazing).toHaveLength(1);
  expect(joinGeometryWalls(result.next!, base.walls[0], base.walls[1], 25)).toBeUndefined();
});

it("chooses compatible wall ends at a junction and rejects genuine selection ties", () => {
  const base = openingDocument([
    { id: "wall-candidate-002", start: [45.4, 411.5], end: [58, 411.5], thicknessPx: 6.5 },
    { id: "vertical-top", start: [58.4, 386], end: [58.4, 412.4], thicknessPx: 6.5 },
    { id: "vertical-bottom", start: [58.4, 440], end: [58.4, 470], thicknessPx: 6.5 },
  ]);
  base.source = { ...base.source, height: 500 };
  const propose = (document: GeometryDocument, first: SourcePoint, second: SourcePoint, tolerance = 2) =>
    proposeGeometryOpening(document, "windows", "ALIGNED_GAP", openingAnchors(document.walls, first, tolerance, true),
      openingAnchors(document.walls, second, tolerance, true), "new");
  expect(propose(base, [58, 411.5], [58.4, 440]).opening).toMatchObject({
    start: [58.4, 412.4], end: [58.4, 440], wallRefs: ["vertical-top", "vertical-bottom"],
  });
  const walls: GeometryDocument["walls"] = [
    { id: "upper-left", start: [10, 30], end: [30, 30], thicknessPx: 2 },
    { id: "upper-right", start: [70, 30], end: [95, 30], thicknessPx: 2 },
    { id: "lower-left", start: [10, 32], end: [30, 32], thicknessPx: 2 },
    { id: "lower-right", start: [70, 32], end: [95, 32], thicknessPx: 2 },
  ];
  expect(propose(openingDocument(walls), [30, 31], [70, 31]).issue).toMatch(/Multiple placements/);
  expect(propose(openingDocument(walls), [30, 30], [70, 30]).opening?.wallRefs).toEqual(["upper-left", "upper-right"]);
  const dense = Array.from({ length: 17 }, (_, index) => walls.slice(0, 2).map((wall) => ({ ...wall, id: wall.id + index }))).flat();
  expect(propose(openingDocument(dense), [30, 30], [70, 30]).issue).toMatch(/Too many supports/);
});

it("matches backend opening attachment, angle, width and overlap limits", () => {
  const base = openingDocument([
    { id: "near", start: [10, 30], end: [30, 30], thicknessPx: 1 },
    { id: "far", start: [110, 36], end: [140, 36], thicknessPx: 1 },
  ]);
  base.source = { ...base.source, width: 150 };
  const place = (geometry: GeometryDocument, end: SourcePoint = [110, 36]) =>
    placeGeometryOpening(geometry, "windows", "ALIGNED_GAP", anchor("near", [30, 30]), anchor("far", end), "aligned");
  const { next, opening } = place(base);
  expect(next).toBeDefined(); // An offset of exactly 6 px is supported even on thin walls.
  const widthIssue = (delta: number) => geometryEditIssue(next!, { ...next!, windows: [{ ...opening!, widthPx: opening!.widthPx + delta }] });
  expect(widthIssue(2)).toBeUndefined();
  expect(widthIssue(2.001)).toMatch(/within 2 px/);
  expect(place({ ...base, walls: [base.walls[0], { ...base.walls[1], start: [110, 36.01], end: [140, 36.01] }] }, [110, 36.01]).issue)
    .toMatch(/within 5° and 6 px/);
  expect(place({ ...base, walls: [
    { ...base.walls[0], start: [10, 31.4] }, { ...base.walls[1], start: [110, 30], end: [140, 32.1] },
  ] }, [110, 30]).issue).toMatch(/within 5°/);
  expect(place(base, [123, 36]).issue).toMatch(/facing wall ends/);
  expect(place(base, [109.99, 36]).issue).toMatch(/facing wall ends/);
  const legacy = { ...opening!, placementMode: undefined, id: "legacy", widthPx: opening!.widthPx + 12 };
  expect(geometryEditIssue(base, { ...base, doors: [legacy] })).toBeUndefined();
  expect(place({ ...base, doors: [legacy] }).issue).toMatch(/overlaps another opening/);
  expect(place({ ...base, doors: [{ ...legacy, id: "aligned", start: [1, 2], end: [3, 2] }] }).issue)
    .toMatch(/overlaps another opening/);

  const decoded = decodeFloorPlanDraft({ ...envelope, geometry: next });
  expect(decoded.geometry.windows).toEqual(next!.windows);
  for (const placementMode of ["UNKNOWN", null]) {
    expect(decodeFloorPlanDraft({ ...envelope, geometry: { ...next!, windows: [{ ...opening, placementMode }] } }).geometryReadOnly)
      .toBe(true);
  }
});

it("reassigns the backend-fixture entrance, removes an obsolete support atomically and cuts the bathroom wall", () => {
  const base = openingDocument([
    { id: "wall-candidate-009", start: [45.4, 411.5], end: [45.4, 513], thicknessPx: 6.7 },
    { id: "wall-candidate-004", start: [91, 508.9], end: [146.5, 508.9], thicknessPx: 6.7 },
    { id: "wall-candidate-003", start: [141, 455.6], end: [304, 455.6], thicknessPx: 8.6 },
    { id: "wall-14", start: [45.4, 508.9], end: [70, 508.9], thicknessPx: 6.7 },
  ]);
  base.source = { ...base.source, width: 329, height: 711 };
  base.doors = [{ id: "entrance", start: [70, 508.9], end: [91, 508.9], widthPx: 21,
    wallRefs: ["wall-14", "wall-candidate-004"], ...reviewed }];
  const original = structuredClone(base);
  const entrance = (removeWallId?: string) => placeGeometryOpening(base, "doors", "CORNER_GAP",
    anchor("wall-candidate-009", [45.4, 505.85]), anchor("wall-candidate-004", [91, 508.9]), "entrance", true, removeWallId);
  expect(geometryEditIssue(base, { ...base, walls: base.walls.slice(0, 3) })).toMatch(/Reassign the opening/);
  expect(entrance().issue).toMatch(/obstructed by wall wall-14/);
  const corrected = entrance("wall-14").next!;
  expect(corrected.doors[0]).toMatchObject({ id: "entrance", placementMode: "CORNER_GAP",
    wallRefs: ["wall-candidate-009", "wall-candidate-004"] });
  expect(corrected.walls).toEqual(base.walls.slice(0, 3));
  const bathroom = placeGeometryOpening(corrected, "doors", "WALL_CUT",
    anchor("wall-candidate-003", [205, 455.6]), anchor("wall-candidate-003", [232, 455.6]), "bathroom").next!;
  expect(base).toEqual(original);
  expect(bathroom.walls).toBe(corrected.walls);
  expect(bathroom.doors[1]).toMatchObject({ wallRefs: ["wall-candidate-003"], widthPx: 27 });
  expect(decodeFloorPlanDraft({ ...envelope, geometry: bathroom }).geometry.doors).toEqual(bathroom.doors);
  expect(buildGeometryScene(bathroom).frames).toHaveLength(6);

  const blocker = { id: "blocker", start: [218, 459] as SourcePoint, end: [218, 470] as SourcePoint, thicknessPx: 8 };
  expect(geometryEditIssue(bathroom, { ...bathroom, walls: [...bathroom.walls, blocker] })).toMatch(/obstructed by wall blocker/);
  expect(geometryEditIssue(bathroom, { ...bathroom, walls: [...bathroom.walls, { ...blocker, thicknessPx: 6 }] })).toBeUndefined();
  const carrier = bathroom.walls[2];
  const translated = moveGeometryWall(bathroom, { ...carrier, start: [141, 475.6], end: [304, 475.6] }).next!;
  expect(translated.doors[1]).toMatchObject({ id: "bathroom", start: [205, 475.6], end: [232, 475.6], widthPx: 27,
    wallRefs: ["wall-candidate-003"] });
  expect(translated.doors[0]).toBe(bathroom.doors[0]);
  expect(moveGeometryWall(bathroom, { ...carrier, end: [210, 455.6] }).issue).toMatch(/within the selected carrier/);
});

it("accepts either corner order and rejects backwards aligned support", () => {
  const base = openingDocument([
    { id: "perpendicular", start: [30, 10], end: [30, 50], thicknessPx: 6 },
    { id: "aligned", start: [60, 30], end: [90, 30], thicknessPx: 6 },
  ]);
  const first = anchor("aligned", [60, 30]), second = anchor("perpendicular", [30, 30]);
  const corner = placeGeometryOpening(base, "doors", "CORNER_GAP", first, second, "corner").next!;
  const moved = moveGeometryWall(corner, { ...base.walls[0], start: [29, 10], end: [29, 50] }).next!;
  expect(moved.doors[0]).toMatchObject({ id: "corner", start: first.point, end: [29, 30], widthPx: 31,
    wallRefs: ["aligned", "perpendicular"] });
  const slid = moveGeometryWall(corner, { ...base.walls[1], start: [60, 36], end: [90, 36] }).next!;
  expect(slid.doors[0]).toMatchObject({ id: "corner", start: [60, 36], end: [30, 36], widthPx: 30,
    wallRefs: ["aligned", "perpendicular"] });
  expect(moveGeometryWall(corner, { ...base.walls[0], start: [29, 10], end: [48, 50] }).issue).toMatch(/perpendicular wall/);
  expect(placeGeometryOpening({ ...base, walls: [base.walls[0], { ...base.walls[1], end: [40, 30] }] },
    "doors", "CORNER_GAP", first, second, "corner").issue).toMatch(/extending away/);

  const aligned = placeGeometryOpening(openingDocument(), "doors", "ALIGNED_GAP",
    anchor("near", [30, 30]), anchor("far", [50, 30]), "aligned").next!;
  const movedAligned = moveGeometryWall(aligned, { ...gapWalls[1], start: [55, 30] }).next!;
  expect(movedAligned.doors[0]).toMatchObject({ id: "aligned", start: [30, 30], end: [55, 30], widthPx: 25,
    wallRefs: ["near", "far"] });
});

it.each(["ALIGNED_GAP", "CORNER_GAP", "WALL_CUT"] as OpeningPlacementMode[])(
  "renders clear door and window volumes, with a single header and the correct sill for %s", (mode) => {
    const carrier = { id: "carrier", start: [10, 30] as SourcePoint, end: [95, 30] as SourcePoint, thicknessPx: 8 };
    const perpendicular = { id: "perpendicular", start: [30, 10] as SourcePoint, end: [30, 50] as SourcePoint, thicknessPx: 8 };
    const base = openingDocument(mode === "WALL_CUT" ? [carrier] : mode === "CORNER_GAP" ? [perpendicular, gapWalls[1]] : gapWalls);
    const first = anchor(base.walls[0].id, [30, 30]);
    const second = anchor(base.walls.at(-1)!.id, [50, 30]);
    for (const layer of ["doors", "windows"] as const) {
      const result = placeGeometryOpening(base, layer, mode, first, second, "opening");
      expect(result.issue).toBeUndefined();
      const scene = buildGeometryScene({ ...result.next!, scale: { calibrated: true, metersPerPixel: 0.02 } });
      const through = (height: number) => wallHits(scene, [0.79, height, 0], [0, 0, 1]);
      expect(through(1.45)).toHaveLength(0);
      expect(through(2.7)).toHaveLength(1);
      expect(through(0.4)).toHaveLength(layer === "windows" ? 1 : 0);
      if (mode === "WALL_CUT") {
        expect(scene.walls.every(({ wallId }) => wallId === carrier.id)).toBe(true);
        expect(scene.wallMesh?.exposed.some(({ wallId }) => wallId === carrier.id)).toBe(true);
      }
      if (mode === "CORNER_GAP") expect(wallHits(scene, [0.63, 1.45, 0.58], [0, 0, 1])
        .every(({ point }) => point.z >= 0.68 - 0.00001)).toBe(true);
      expect(scene.glazing).toHaveLength(layer === "windows" ? 1 : 0);
    }
  },
);

it("unions L, T and cross junctions while preserving exposed side ownership", () => {
  const scene = buildScene({ ...plan, openings: [], walls: [
    { id: "horizontal", start: [100, 120], end: [500, 120], thicknessPixels: 10 },
    { id: "corner", start: [100, 121], end: [100, 330], thicknessPixels: 12 },
    { id: "tee", start: [220, 120], end: [220, 330], thicknessPixels: 12 },
    { id: "cross", start: [380, 60], end: [380, 330], thicknessPixels: 12 },
  ] });
  const expected = ["corner", "tee", "cross"];
  for (const [index, pixel] of [100, 220, 380].entries()) {
    const hits = wallHits(scene, [0, 1.123, index === 0 ? 2.327 : 3.137], [1, 0, 0]);
    const hit = hits.find(({ point }) => Math.abs(point.x - (pixel - 6) * 0.02) < 0.001);
    expect(scene.wallMesh?.faces[hit!.faceIndex!]?.wallId).toBe(expected[index]);
  }
  const top = wallHits(scene, [7.59, 6, 2.39], [0, -1, 0]);
  expect(top).toHaveLength(1);
  expect(top[0].point.y).toBeCloseTo(3);
});

it("clears overlapping fragments from an opening without cutting an adjacent wall", () => {
  const scene = buildScene({ ...plan, walls: [...plan.walls,
    { id: "overlap", start: [175, 123], end: [275, 123], thicknessPixels: 12 },
    { id: "parallel", start: [175, 140], end: [275, 140], thicknessPixels: 10 },
  ] });
  expect(wallHits(scene, [4.4, 1, 0], [0, 0, 1]).map(({ point }) => point.z)).toEqual([expect.closeTo(2.7)]);
  expect(wallHits(scene, [4.4, 2.55, 0], [0, 0, 1])).toHaveLength(2);
  expect(scene.frames).toHaveLength(3);
});

it("uses one coplanar floor layer and omits malformed and self-intersecting rooms by ID", () => {
  const draft = decodeFloorPlanDraft({ ...envelope, geometry: { ...geometry, rooms: [
    { id: "first", polygon: [[0, 0], [70, 0], [70, 80], [0, 80]] },
    { id: "second", polygon: [[30, 0], [100, 0], [100, 80], [30, 80]] },
    { id: "bad-topology", polygon: [[10, 10], [20, 20], [20, 10], [10, 20]] },
    { id: "bad-shape", polygon: [[10, 10], ["x", 15]] },
  ] } });
  expect(draft.geometryReadOnly).toBe(true);
  expect(draft.scene.invalidElementIds).toEqual(["bad-shape", "bad-topology"]);
  const area = (positions: number[]) => {
    let total = 0;
    for (let i = 0; i < positions.length; i += 9) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.slice(i, i + 9);
      expect([ay, by, cy]).toEqual([0, 0, 0]);
      total += Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) / 2;
    }
    return total;
  };
  expect(draft.scene.floorMesh?.map(({ id }) => id)).toEqual(["first", "second"]);
  expect(draft.scene.floorMesh?.reduce((sum, { positions }) => sum + area(positions), 0)).toBeCloseTo(4 * 3.2);
});
