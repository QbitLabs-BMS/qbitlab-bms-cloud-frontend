import { act } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { createRoot, extend } from "@react-three/fiber";
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial } from "three";
import { afterEach, expect, it, vi } from "vitest";
import EquipmentIcon from "./EquipmentIcon";
import EquipmentModel from "./EquipmentModel";
import { equipmentDimensions, projectEquipment } from "./equipmentPlacement";
import { equipmentLabels, equipmentSubtype, type EquipmentSubtype } from "@/utils/hvacEquipment";
import type { FloorPlanPlacement } from "@/components/FloorPlan/types/floorplan.types";
import type { BuildingScene } from "@/components/FloorPlan/Model/geometry";

const variants = Object.keys(equipmentLabels) as EquipmentSubtype[];
const source = { revision: 3, width: 400, height: 200, sha256: "a".repeat(64),
  coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" } as const,
};
const scene: BuildingScene = {
  source, bounds: { center: [4, 0, 2], radius: 5 },
  floor: null, rooms: [], walls: [{ position: [2, 1.5, 2], size: [4, 3, 0.15], rotationY: 0 }],
  frames: [], glazing: [], worldUnitsPerSourcePixel: 0.02, estimatedScale: false, reviewRequired: false,
};
const placed: FloorPlanPlacement = {
  itemId: "hvac", itemType: "HVAC", itemName: "Unit", x: 25, y: 75, locked: true,
  coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: 3, alignmentStatus: "CURRENT_SOURCE",
  rotationDegrees: 90, mountingElevationMeters: 1.6,
};
afterEach(cleanup);

it("uses explicit subtypes first and mirrors backend legacy classification", () => {
  for (const subtype of variants) expect(equipmentSubtype({ visualEquipmentSubtype: subtype, unitType: "AHU" })).toBe(subtype);
  expect(equipmentSubtype({ unitType: "AHU" })).toBe("AIR_HANDLING_UNIT");
  expect(equipmentSubtype({ visualEquipmentSubtype: null, unitType: "FAN_COIL" })).toBe("FAN_COIL_UNIT");
  expect(equipmentSubtype({ visualEquipmentSubtype: "unknown", unitType: "SPLIT" })).toBe("GENERIC");
  expect(equipmentSubtype()).toBe("GENERIC");
});

it("renders seven distinct equipment icons", () => {
  render(<>{variants.map((subtype) => <EquipmentIcon key={subtype} subtype={subtype} rotation={90} />)}</>);
  const icons = variants.map((subtype) => screen.getByRole("img", { name: equipmentLabels[subtype] }));
  expect(new Set(icons.map((icon) => icon.innerHTML)).size).toBe(7);
  expect(icons[0]).toHaveStyle({ transform: "rotate(90deg)" });
});

it("projects matching source percentages with persistent elevation and orientation without changing geometry", () => {
  const legacy = { ...placed, coordinateFrame: "LEGACY_WRAPPER_PERCENT" as const };
  const stale = { ...placed, alignmentStatus: "STALE_SOURCE" as const };
  const wrongRevision = { ...placed, sourceRevision: 2 };
  const walls = scene.walls;
  const [item] = projectEquipment(scene, {
    placements: [placed, legacy, stale, wrongRevision, { ...placed, x: NaN }],
    hvacs: [{ hvacId: "hvac", visualEquipmentSubtype: "CEILING_CASSETTE" }],
  });
  expect(item).toMatchObject({ position: [2, 1.6, 3], rotationY: -Math.PI / 2, size: equipmentDimensions.CEILING_CASSETTE.size });
  const [reset, ...other] = projectEquipment(scene, {
    placements: [{ ...placed, rotationDegrees: null, mountingElevationMeters: null }, legacy, stale, wrongRevision],
    hvacs: [{ hvacId: "hvac", visualEquipmentSubtype: "CEILING_CASSETTE" }],
  });
  expect(reset.position).toEqual([2, equipmentDimensions.CEILING_CASSETTE.elevation, 3]);
  expect(other).toHaveLength(0);
  expect(scene.walls).toBe(walls);
  expect(scene.walls[0].position).toEqual([2, 1.5, 2]);
});

it("mounts distinct procedural Three.js meshes and the saved transform for all seven models", async () => {
  extend({ BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial });
  const canvas = document.createElement("canvas");
  const root = createRoot(canvas);
  const gl = { render: vi.fn(), setSize: vi.fn(), setPixelRatio: vi.fn() };
  await root.configure({
    gl,
    frameloop: "never",
    size: { width: 400, height: 300, top: 0, left: 0 },
  });
  const layer = {
    placements: variants.map((itemId) => ({ ...placed, itemId })),
    hvacs: variants.map((subtype) => ({ hvacId: subtype, visualEquipmentSubtype: subtype })),
  };
  let rendered!: ReturnType<typeof root.render>;
  try {
    await act(async () => {
      rendered = root.render(<>{projectEquipment(scene, layer).map((item) =>
        <EquipmentModel key={item.id} item={item} selected={false} onSelect={() => undefined} />)}</>);
    });
    const groups = rendered.getState().scene.children as Group[];
    expect(groups).toHaveLength(7);
    const shapes = groups.map((group, index) => {
      expect(group.position.toArray()).toEqual([2, 1.6, 3]);
      expect(group.rotation.y).toBeCloseTo(-Math.PI / 2);
      expect(group.children[0].scale.toArray()).toEqual(equipmentDimensions[variants[index]].size);
      const parts: string[] = [];
      group.traverse((node) => {
        if (node instanceof Mesh && (node.geometry instanceof BoxGeometry || node.geometry instanceof CylinderGeometry)) {
          parts.push(JSON.stringify([node.geometry.type, node.geometry.parameters, node.position.toArray()]));
        }
      });
      expect(parts.length).toBeGreaterThan(2);
      return parts.join();
    });
    expect(new Set(shapes).size).toBe(7);
  } finally {
    await act(async () => root.unmount());
  }
});
