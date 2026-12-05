import { expect, it } from "vitest";
import { Vector3 } from "three";
import { floorPlacementCoordinates } from "./BuildingModelViewer";
import type { BuildingScene } from "./geometry";

it("converts an offset, rotated and elevated floor pick to source percentages without changing the world point", () => {
  const scene = {
    source: { width: 400, height: 600 },
    worldUnitsPerSourcePixel: 0.025,
  } as BuildingScene;
  const floor = { scene, position: [12, 3.4, -2] as [number, number, number], rotation: Math.PI / 2 };
  const picked = new Vector3(18, 4.65, -4.5);
  const placement = floorPlacementCoordinates(floor, picked);
  expect(placement?.x).toBeCloseTo(25);
  expect(placement?.y).toBeCloseTo(40);
  expect(picked.toArray()).toEqual([18, 4.65, -4.5]);
});
