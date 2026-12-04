import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { buildGeometryScene, buildScene, calibrateScale, decodeBuildingModel, decodeFloorPlanDraft,
  disconnectedWallEndpoints, geometryEditIssue, isModelReviewed, isSimpleSourcePolygon, joinGeometryWalls,
  placeGeometryOpening, reopenGeometryReview, snapWallPoint, sourceToWorld,
  unresolvedElementCount, type BuildingPlan, type GeometryDocument, type PlanPoint } from "./geometry";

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

it("adds and relocates openings by changing their wall gaps and retaining unrelated rooms and openings", () => {
  const { geometry: document } = decodeFloorPlanDraft(envelope);
  const quietRoom = { id: "quiet", polygon: [[3, 52], [17, 52], [17, 68], [3, 68]] as typeof document.rooms[0]["polygon"], ...reviewed };
  const base = { ...document, rooms: [...document.rooms, quietRoom], walls: [
    ...document.walls, { id: "run", start: [10, 30] as [number, number], end: [90, 30] as [number, number], thicknessPx: 4, ...reviewed },
  ] };
  const added = placeGeometryOpening(base, "doors", [25, 31], [40, 29], 3, () => "split", "door").next!;
  expect(added.doors[0]).toMatchObject({ start: [25, 30], end: [40, 30], widthPx: 15, wallRefs: ["run", "split"] });
  const moved = placeGeometryOpening(added, "doors", [50, 30], [60, 30], 3, () => "unused", "door", true).next!;
  expect(moved.doors[0]).toMatchObject({ start: [50, 30], end: [60, 30], widthPx: 10, wallRefs: ["run", "split"] });
  expect(moved.walls.find(({ id }) => id === "run")?.end).toEqual([50, 30]);
  expect(moved.windows[0]).toBe(document.windows[0]);
  expect(reopenGeometryReview(added, moved).rooms[1]).toBe(quietRoom);
  expect(buildGeometryScene(moved).frames.length).toBeGreaterThan(0);
});

const gapWalls: GeometryDocument["walls"] = [
  { id: "near", start: [10, 30], end: [30, 30], thicknessPx: 8 },
  { id: "far", start: [50, 30], end: [95, 30], thicknessPx: 8 },
];

it.each([
  { thicknessPx: 10, end: [95, 30] as [number, number] },
  { thicknessPx: 8, end: [95, 33] as [number, number] },
])("places a renderer-valid opening across irregular, intact walls (%o)", (change) => {
  const base = { ...decodeFloorPlanDraft(envelope).geometry, walls: [gapWalls[0], { ...gapWalls[1], ...change }], windows: [] };
  const newWallId = () => { throw new Error("An opening in an existing gap must keep both walls."); };
  const result = placeGeometryOpening(base, "windows", [51, 30], [29, 30], 2, newWallId, "new");
  expect(result.issue).toBeUndefined();
  expect(result.next?.walls).toBe(base.walls);
  expect(result.opening).toMatchObject({ start: [50, 30], end: [30, 30], widthPx: 20, wallRefs: ["far", "near"] });
  expect(buildGeometryScene(result.next!).glazing).toHaveLength(1);
  expect(joinGeometryWalls(result.next!, base.walls[0], base.walls[1], 25)).toBeUndefined();
});

it("snaps both opening edges to the vertical gap when a nearer perpendicular endpoint competes", () => {
  const { geometry: document } = decodeFloorPlanDraft(envelope);
  const base: GeometryDocument = { ...document, source: { ...document.source, height: 500 }, walls: [
    ...document.walls,
    { id: "wall-candidate-002", start: [45.4, 411.5], end: [58, 411.5], thicknessPx: 6.5 },
    { id: "vertical-top", start: [58.4, 386], end: [58.4, 412.4], thicknessPx: 6.5 },
    { id: "vertical-bottom", start: [58.4, 440], end: [58.4, 470], thicknessPx: 6.5 },
  ] };
  const newWallId = () => { throw new Error("Gap placement must keep existing walls."); };
  const result = placeGeometryOpening(base, "windows", [58, 411.5], [58.4, 440], 2, newWallId, "new");
  expect(result.issue).toBeUndefined();
  expect(result.opening).toMatchObject({ start: [58.4, 412.4], end: [58.4, 440], wallRefs: ["vertical-top", "vertical-bottom"] });
  expect(result.next?.windows.at(-1)).toBe(result.opening);
  expect(result.next?.windows[0]).toBe(document.windows[0]);
  expect(result.next?.walls).toBe(base.walls);
});

it("rejects tied opening pairs at a junction and accepts a more precise selection", () => {
  const walls: GeometryDocument["walls"] = [
    { id: "upper-left", start: [10, 30], end: [30, 30], thicknessPx: 4 },
    { id: "upper-right", start: [70, 30], end: [95, 30], thicknessPx: 4 },
    { id: "lower-left", start: [10, 32], end: [30, 32], thicknessPx: 4 },
    { id: "lower-right", start: [70, 32], end: [95, 32], thicknessPx: 4 },
  ];
  const base = { ...decodeFloorPlanDraft(envelope).geometry, walls, windows: [] };
  const placeAt = (geometry: GeometryDocument, y: number) =>
    placeGeometryOpening(geometry, "windows", [30, y], [70, y], 2, () => "unused", "new");
  for (const geometry of [base, { ...base, walls: [...walls].reverse() }]) {
    expect(placeAt(geometry, 31)).toEqual({ issue: expect.stringMatching(/Multiple wall pairs.*Zoom in/) });
  }
  expect(placeAt(base, 30).opening?.wallRefs).toEqual(["upper-left", "upper-right"]);
});

it("asks for a tighter selection before evaluating a dense set of endpoint pairs", () => {
  const walls: GeometryDocument["walls"] = Array.from({ length: 17 }, (_, index) => [
    { id: `left-${index}`, start: [10, 20 + index], end: [30, 20 + index], thicknessPx: 4 },
    { id: `right-${index}`, start: [70, 20 + index], end: [95, 20 + index], thicknessPx: 4 },
  ] satisfies GeometryDocument["walls"]).flat();
  const base = { ...decodeFloorPlanDraft(envelope).geometry, walls, windows: [] };
  expect(placeGeometryOpening(base, "windows", [30, 28], [70, 28], 9, () => "unused", "new"))
    .toEqual({ issue: expect.stringMatching(/Too many wall ends.*Zoom in/) });
});

it("reports the endpoint, alignment, obstruction, overlap and reference failures individually", () => {
  const base = { ...decodeFloorPlanDraft(envelope).geometry, walls: gapWalls, doors: [], windows: [] };
  const place = (geometry: GeometryDocument, first: [number, number] = [30, 30], second: [number, number] = [50, 30]) =>
    placeGeometryOpening(geometry, "windows", first, second, 2, () => "split", "new");
  expect(place(base, [26, 29]).issue).toMatch(/first point/);
  expect(place(base, [10, 30], [30, 30]).issue).toMatch(/Leave at least one source pixel of wall/);
  expect(place(base, [20, 29], [20, 31]).issue).toMatch(/snapped edges on wall near are less than one source pixel/);
  expect(place({ ...base, walls: [{ ...gapWalls[0], start: [29.5, 30] }, gapWalls[1]] }).issue)
    .toMatch(/Wall near is shorter than one source pixel/);
  expect(place({ ...base, walls: [gapWalls[0], { ...gapWalls[1], start: [50, 33], end: [95, 33] }] }, [30, 30], [50, 33]).issue)
    .toMatch(/more than 5° from wall near/);
  const offsetWalls: typeof gapWalls = [
    { ...gapWalls[0], thicknessPx: 1 }, { ...gapWalls[1], start: [60, 32], end: [95, 32] },
  ];
  expect(place({ ...base, walls: offsetWalls }, [30, 30], [60, 32]).issue).toMatch(/centreline of wall near/);
  expect(place({ ...base, walls: [...gapWalls, { id: "cross", start: [40, 21], end: [40, 39], thicknessPx: 4 }] }).issue)
    .toMatch(/Wall cross crosses/);

  const opening = place(base).opening!;
  expect(place({ ...base, doors: [{ ...opening, id: "existing door" }] }).issue).toMatch(/overlaps opening existing door/);
  const badReference = { ...base, windows: [{ ...opening, wallRefs: ["near", "missing"] as [string, string] }] };
  expect(placeGeometryOpening(badReference, "windows", [30, 30], [50, 30], 2, () => "split", opening.id, true).issue)
    .toMatch(/attached to distinct walls/);
});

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
