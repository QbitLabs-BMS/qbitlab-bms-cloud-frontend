import { describe, expect, it } from "vitest";

import { buildScene, decodeBuildingModel, sourceToWorld, type BuildingPlan } from "./geometry";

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
    expect(scene.walls[1].position).toEqual([1.5, 1.5, 1.2]);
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
  suitability: { manualReview: false },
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
    expect(scene.reviewRequired).toBe(false);
    expect(scene.floor?.outline[2]).toEqual([4, 3.2]);
    expect(scene.rooms).toHaveLength(2);
    expect(scene.walls.at(-1)?.size[1]).toBe(3.5);
    expect(scene.glazing).toHaveLength(1);
  });

  it("uses provisional scale for explicit null and flags missing review evidence", () => {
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
