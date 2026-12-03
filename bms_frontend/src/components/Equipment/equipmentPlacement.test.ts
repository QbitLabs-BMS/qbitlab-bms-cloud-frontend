import { describe, expect, it } from "vitest";

import { decodeFloorPlanDraft } from "@/components/FloorPlan/Model/geometry";
import type { FloorPlanPlacement } from "@/components/FloorPlan/types/floorplan.types";
import { isStaleWall, mountingSide, placementSize, projectEquipment, snapToWall, worldToPlacement } from "./equipmentPlacement";

const sha256 = "a".repeat(64);
const outline = [[0, 0], [800, 0], [800, 500], [0, 500]];
const model = decodeFloorPlanDraft({
  revisionId: "00000000-0000-4000-8000-000000000001",
  revisionNo: 1,
  sourceRevision: 2,
  sourceSha256: sha256,
  geometry: {
    schemaVersion: "1.0",
    source: {
      width: 800, height: 500, revision: 2, sha256,
      coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" },
    },
    scale: { calibrated: true, metersPerPixel: 0.02 },
    wallHeightMeters: 3,
    buildingBoundary: { polygon: outline },
    rooms: [{ id: "room", polygon: outline }],
    walls: [{ id: "diagonal", start: [100, 100], end: [400, 400], thicknessPx: 10 }],
    doors: [], windows: [],
  },
});
const placement: FloorPlanPlacement = {
  itemId: "ac", itemName: "Wall unit", itemType: "HVAC", locked: false,
  x: 31.25, y: 50, sourceRevision: 2, coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", alignmentStatus: "CURRENT_SOURCE",
  heightMeters: 0.4, depthMeters: 0.6, mountingElevationMeters: 1.8,
};

describe("equipment placement projection", () => {
  it.each([1, -1] as const)("fits the equipment back to side %s at calibrated scale", (side) => {
    const wall = model.geometry.walls[0];
    const size = placementSize(placement, "WALL_MOUNTED_AC");
    const snapped = snapToWall(placement, model, wall, side, size)!;
    const [projected] = projectEquipment(model.scene, {
      placements: [snapped],
      hvacs: [{ hvacId: "ac", visualEquipmentSubtype: "WALL_MOUNTED_AC" }],
    });
    expect(projected.size).toEqual([0.95, 0.4, 0.6]);
    expect(projected.position[1]).toBe(1.8);
    expect(snapped.wallId).toBe(wall.id);
    expect(snapped.wallModelRevisionId).toBe(model.revisionId);
    expect(mountingSide(snapped, model, wall)).toBe(side);
    expect(projected.rotationY).toBeCloseTo(side === 1 ? -Math.PI / 4 : -5 * Math.PI / 4);
    const [x, , z] = projected.position;
    expect((z - x) / Math.SQRT2).toBeCloseTo(side * (0.2 + size[2]) / 2);
    expect(worldToPlacement(model.scene, x, z)?.x).toBeCloseTo(snapped.x);
    expect(worldToPlacement(model.scene, x, z)?.y).toBeCloseTo(snapped.y);
  });

  it("renders a stale wall placement at its saved pose", () => {
    const stale: FloorPlanPlacement = {
      ...placement, mountingMode: "WALL", wallId: "diagonal",
      wallModelRevisionId: "00000000-0000-4000-8000-000000000002", rotationDegrees: 75,
    };
    expect(isStaleWall(stale, model)).toBe(true);
    const [projected] = projectEquipment(model.scene, { placements: [stale], hvacs: [{ hvacId: "ac" }] });
    expect(projected.position).toEqual([5, 1.8, 5]);
    expect(projected.rotationY).toBeCloseTo(-75 * Math.PI / 180);
  });
});

it("rejects mounts that overhang the wall, cross a junction, or collide with an opening", () => {
  const geometry = {
    ...model.geometry,
    walls: [
      { id: "left", start: [100, 220], end: [320, 220], thicknessPx: 10 },
      { id: "right", start: [380, 220], end: [650, 220], thicknessPx: 10 },
      { id: "tee", start: [220, 220], end: [220, 310], thicknessPx: 12 },
      { id: "overlap", start: [300, 222], end: [450, 222], thicknessPx: 10 },
    ],
    windows: [{ id: "window", start: [320, 220], end: [380, 220], widthPx: 60, wallRefs: ["left", "right"] }],
  };
  const published = decodeFloorPlanDraft({ ...model, geometry });
  const left = published.geometry.walls[0];
  const at = { ...placement, x: 27.5, y: 44 };
  expect(snapToWall(at, published, left, 1, [0.9, 0.4, 0.6])).toBeUndefined();
  expect(snapToWall(at, published, left, -1, [0.9, 0.4, 0.6])).toBeDefined();
  expect(snapToWall(at, published, left, -1, [5, 0.4, 0.6])).toBeUndefined();
  expect(snapToWall({ ...at, mountingElevationMeters: 2.85 }, published, left, -1, [0.9, 0.4, 0.6])).toBeUndefined();
  const fragment = published.geometry.walls[3];
  expect(snapToWall({ ...at, x: 43.75 }, published, fragment, 1, [0.9, 0.4, 0.6])).toBeUndefined();
});

it("uses scene ceiling height when an elevation is absent and retains a saved elevation", () => {
  const [defaultMounted, savedMounted] = projectEquipment(model.scene, {
    placements: [
      { ...placement, mountingElevationMeters: null },
      { ...placement, itemId: "saved", mountingMode: "CEILING", mountingElevationMeters: 1.6 },
    ],
    hvacs: [{ hvacId: "ac", visualEquipmentSubtype: "CEILING_CASSETTE" }, { hvacId: "saved" }],
  });
  expect(defaultMounted.position[1]).toBeCloseTo(2.6);
  expect(savedMounted.position[1]).toBe(1.6);
});

it("projects deactivated equipment at its saved pose and excludes decommissioned and deleted equipment", () => {
  const inactive = { ...placement, itemId: "inactive", mountingMode: "CEILING" } as const;
  const equipment = projectEquipment(model.scene, {
    placements: [placement, inactive, { ...placement, itemId: "deleted" }],
    hvacs: [{ hvacId: "ac", lifecycleStatus: "DECOMMISSIONED" }, { hvacId: "inactive", lifecycleStatus: "INACTIVE" }],
  });
  expect(equipment.map(item => item.id)).toEqual(["inactive"]);
  expect(equipment[0].placement).toBe(inactive);
  expect(equipment[0].position).toEqual([5, 1.8, 5]);
});
