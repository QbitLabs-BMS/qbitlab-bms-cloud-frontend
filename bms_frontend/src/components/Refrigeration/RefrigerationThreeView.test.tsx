import { act, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRoot, extend } from "@react-three/fiber";
import { BoxGeometry, Color, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PerspectiveCamera, PointLight, Vector3 } from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { RefrigerationEquipment, RefrigerationMeasurement, RefrigerationShelf, SensorCapability } from "@/api/refrigeration";
import type { RefrigerationTelemetrySnapshot } from "@/hooks/useSiteRefrigerationTelemetry";
import {
  RefrigerationEquipmentModel,
  RefrigerationThreeView,
  refrigerationEquipmentPositions,
  refrigerationCalloutPosition,
  resolveEquipmentGeometry,
  resolveStorageLayout,
} from "./RefrigerationThreeView";

vi.mock("@react-three/fiber", async (importOriginal) => {
  const original = await importOriginal<typeof import("@react-three/fiber")>();
  const canvas = document.createElement("canvas");
  const { createContext } = await import("react");
  const domCanvas = createContext(false);
  return {
    ...original,
    __domCanvas: domCanvas,
    Canvas: ({ children, fallback }: { children?: ReactNode; fallback?: ReactNode }) =>
      <div data-testid="three-canvas"><domCanvas.Provider value={true}>{children}{fallback}</domCanvas.Provider></div>,
    useThree: (selector: (state: unknown) => unknown) => selector({
      camera: {}, invalidate: vi.fn(), gl: { domElement: canvas },
    }),
  };
});

vi.mock("@react-three/drei", async () => {
  const { forwardRef, useContext } = await import("react");
  const { __domCanvas } = await import("@react-three/fiber") as unknown as { __domCanvas: import("react").Context<boolean> };
  return {
    Html: function MockHtml({ children, distanceFactor, position }: { children?: ReactNode; distanceFactor?: number; position?: [number, number, number] }) {
      const dom = useContext(__domCanvas);
      return dom ? <div data-testid="anchored-label">{children}</div>
        : <group name="floating-label" position={position} userData={{ distanceFactor }} />;
    },
    OrbitControls: forwardRef(function MockOrbitControls() { return null; }),
  };
});

const equipmentRows: RefrigerationEquipment[] = [
  { equipmentId: "freezer", tenantId: "tenant", siteId: "site", displayName: "Display freezer",
    category: "FREEZER", lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION",
    physicalConfiguration: { physicalModel: "CHEST", doorType: "TOP_LID", doorCount: 2,
      widthMm: 2200, heightMm: 950, depthMm: 1000 } },
  { equipmentId: "fridge", tenantId: "tenant", siteId: "site", displayName: "Display refrigerator",
    category: "REFRIGERATOR", lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION",
    physicalConfiguration: { physicalModel: "UPRIGHT_CABINET", doorType: "GLASS", doorCount: 3,
      widthMm: 1500, heightMm: 2400, depthMm: 850 } },
  { equipmentId: "room", tenantId: "tenant", siteId: "site", displayName: "Display cold room",
    category: "COLD_ROOM", lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION",
    physicalConfiguration: { physicalModel: "WALK_IN_ROOM", doorType: "SLIDING", doorCount: 1,
      widthMm: 4200, heightMm: 2800, depthMm: 3600 } },
];

const firstShelf: RefrigerationShelf = {
  shelfId: "shelf-one", equipmentId: "fridge", displayName: "Top shelf", lifecycleStatus: "ACTIVE",
  storageConfiguration: { storageKind: "SHELF", storagePosition: "A1" },
};
const secondShelf: RefrigerationShelf = {
  shelfId: "shelf-two", equipmentId: "fridge", displayName: "Lower shelf", lifecycleStatus: "INACTIVE",
  storageConfiguration: { storageKind: "RACK", rackGroup: "B", storagePosition: "B2" },
};

function snapshot(shelves: RefrigerationShelf[] = [firstShelf]): RefrigerationTelemetrySnapshot {
  return {
    equipment: equipmentRows,
    shelves: { freezer: [], fridge: shelves, room: [] },
    channels: [], connection: "connected", loading: false, blocked: false, now: Date.now(),
  };
}

function channel(capabilityCode: SensorCapability, numericValue: number | null, booleanValue: boolean | null,
  equipmentId: string | null = "fridge", shelfId: string | null = null,
  operatingMode: "PRODUCTION" | "DEMO" = "PRODUCTION", sensorId = "sensor-one") {
  const measurement: RefrigerationMeasurement = {
    measurementId: `${capabilityCode}-${shelfId ?? "cabinet"}`, edgeId: "edge", tenantId: "tenant", siteId: "site",
    sensorId, channelId: `${capabilityCode}-${shelfId ?? "cabinet"}`, eventId: "event", observedAt: "2026-01-01T00:00:00Z",
    receivedAt: "2026-01-01T00:00:01Z", numericValue, booleanValue,
    unit: numericValue === null ? null : capabilityCode === "TEMPERATURE" ? "°C" : "%",
    quality: "VALID", mappingId: equipmentId ? "mapping" : null, equipmentId, shelfId, operatingMode,
  };
  return { sensorId, channelId: measurement.channelId, capabilityCode, unit: measurement.unit,
    lastReceivedAt: measurement.receivedAt, measurement };
}

it("renders live cabinet and ID-matched shelf readings, including zero and false, on snapshot updates", () => {
  const initial = snapshot([firstShelf, secondShelf]);
  initial.channels = [channel("TEMPERATURE", 0, null), channel("HUMIDITY", 52, null),
    channel("DOOR_STATE", null, false), channel("TEMPERATURE", -4, null, "fridge", "shelf-one"),
    channel("HUMIDITY", 0, null, "fridge", "shelf-one"), channel("TEMPERATURE", 8, null, "fridge", "shelf-two"),
    channel("REFRIGERANT_LEAK_STATE", null, false), channel("POWER_SUPPLY_STATE", null, false),
    channel("BATTERY_LEVEL", 0, null, null, null), channel("COMMUNICATION_HEALTH", null, false, null, null)];
  const view = render(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={initial} onGraphicsFailure={vi.fn()} />);
  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: "fridge" } });
  const canvas = within(screen.getByTestId("three-canvas"));
  const live = canvas.getByRole("region", { name: "Display refrigerator live measurements" });
  expect(live.closest('[data-testid="anchored-label"]')).not.toBeNull();
  expect(live).toHaveTextContent("0 °C");
  expect(live).toHaveTextContent("52 %");
  expect(live).toHaveTextContent("Closed");
  expect(within(live).getByText("0 °C")).toHaveStyle({ color: "#67e8f9" });
  const shelf = canvas.getByRole("region", { name: "Display refrigerator storage A1 live measurements" });
  expect(shelf.closest('[data-testid="anchored-label"]')).not.toBeNull();
  expect(shelf).toHaveTextContent("-4 °C");
  expect(shelf).toHaveTextContent("0 %");
  expect(canvas.getByRole("region", { name: "Display refrigerator storage B2 live measurements" })).toHaveTextContent("8 °C");
  expect(canvas.getByText("No leak detected")).toHaveStyle({ color: "#4ade80" });
  expect(canvas.getByText("Power unavailable")).toHaveStyle({ color: "#fb7185" });
  expect(screen.getByLabelText("3D sensor diagnostics")).toHaveTextContent("Communication fault");
  fireEvent.click(screen.getByRole("button", { name: /A1/ }));
  expect(screen.getByRole("region", { name: "3D selection details" })).not.toHaveTextContent("-4 °C");
  expect(screen.queryByRole("complementary", { name: "3D selection details" })).toBeNull();
  const updated = { ...initial, channels: initial.channels.map((item) => item.capabilityCode === "TEMPERATURE" && item.measurement?.shelfId === "shelf-one"
    ? channel("TEMPERATURE", -7, null, "fridge", "shelf-one") : item) };
  view.rerender(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={updated} onGraphicsFailure={vi.fn()} />);
  expect(canvas.getByRole("region", { name: "Display refrigerator storage A1 live measurements" })).toHaveTextContent("-7 °C");
  view.rerender(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={{ ...updated, connection: "disconnected" }} onGraphicsFailure={vi.fn()} />);
  expect(canvas.getByText("No leak detected")).toHaveStyle({ color: "#fbbf24" });
});

it("keeps unavailable and foreign-mode readings out of the selected equipment", () => {
  const state = snapshot();
  state.channels = [channel("DOOR_STATE", null, null), channel("TEMPERATURE", 99, null, "fridge", null, "DEMO"),
    channel("HUMIDITY", 75, null, "other")];
  render(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={state} onGraphicsFailure={vi.fn()} />);
  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: "fridge" } });
  const live = screen.getByRole("region", { name: "Display refrigerator live measurements" });
  expect(live).toHaveTextContent("Unavailable");
  expect(within(live).queryByText("99 °C")).toBeNull();
  expect(within(live).queryByText("75 %")).toBeNull();
  expect(live).not.toHaveTextContent("Closed");
});

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ getExtension: () => null } as never));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("renders distinct recorded physical models independently of refrigeration category", async () => {
  extend({ BoxGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PointLight });
  const canvas = document.createElement("canvas");
  const root = createRoot(canvas);
  await root.configure({
    gl: { render: vi.fn(), setSize: vi.fn(), setPixelRatio: vi.fn() } as never,
    frameloop: "never",
    size: { width: 600, height: 400, top: 0, left: 0 },
  });
  let rendered!: ReturnType<typeof root.render>;
  try {
    await act(async () => {
      rendered = root.render(<>{equipmentRows.map((equipment, index) => <RefrigerationEquipmentModel
        key={equipment.equipmentId} equipment={equipment} shelves={[]} position={[index * 5, 0, 0]}
        onSelect={() => undefined} />)}</>);
    });
    const signatures = equipmentRows.map((equipment) => {
      const model = rendered.getState().scene.getObjectByName(`equipment:${equipment.equipmentId}`) as Group;
      expect(model.userData.category).toBe(equipment.category);
      expect(model.userData.physicalModel).toBe(equipment.physicalConfiguration?.physicalModel);
      const parts: string[] = [];
      model.traverse((node) => {
        if (node instanceof Mesh) parts.push(JSON.stringify([
          node.geometry.type,
          node.position.toArray(),
          node.scale.toArray(),
        ]));
      });
      expect(parts.length).toBeGreaterThan(5);
      return parts.join("|");
    });
    expect(new Set(signatures).size).toBe(3);
  } finally {
    await act(async () => root.unmount());
  }
});

it("positions side instrument labels beyond the projected cabinet in front and angled views", () => {
  const anchor = new Object3D();
  anchor.position.set(0, 1, 0);
  anchor.updateMatrixWorld(true);
  const size = { width: 1400, height: 600 };
  const dimensions: [number, number, number] = [0.9, 2, 0.8];
  const camera = new PerspectiveCamera(42, size.width / size.height, 0.01, 100);
  for (const view of [new Vector3(0, 1.35, 3.8), new Vector3(1.5, 1.8, 3.8)]) {
    camera.position.copy(view);
    camera.lookAt(anchor.position);
    camera.updateMatrixWorld(true);
    const xs = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => {
      const point = new Vector3(x * dimensions[0] / 2, y * dimensions[1] / 2, z * dimensions[2] / 2)
        .applyMatrix4(anchor.matrixWorld).project(camera);
      return (point.x + 1) * size.width / 2;
    })));
    const left = refrigerationCalloutPosition("left", dimensions)(anchor, camera, size);
    const right = refrigerationCalloutPosition("right", dimensions)(anchor, camera, size);
    expect(left[0] + 112).toBeLessThan(Math.min(...xs));
    expect(right[0] - 112).toBeGreaterThan(Math.max(...xs));
    expect(left[0]).toBeGreaterThanOrEqual(124);
    expect(right[0]).toBeLessThanOrEqual(size.width - 124);
    expect(left[1]).toBe(right[1]);
  }
});

it("uses recorded dimensions exactly and identifies every renderer-only representative value", () => {
  expect(resolveEquipmentGeometry(equipmentRows[0])).toMatchObject({
    physicalModel: "CHEST", doorType: "TOP_LID", doorCount: 2, size: [2.2, 0.95, 1],
    representativeConstruction: false, representativeDimensions: false, representativeDoors: false,
  });
  const representative = resolveEquipmentGeometry({
    ...equipmentRows[0], category: "COLD_ROOM", physicalConfiguration: { physicalModel: null, widthMm: 1, heightMm: 50_000 },
  });
  expect(representative.physicalModel).toBe("UPRIGHT_CABINET");
  expect(representative.size).toEqual([0.001, 50, 0.82]);
  expect(representative).toMatchObject({ representativeConstruction: true, representativeDimensions: true, representativeDoors: true });
});

it("lays out every eligible storage identity deterministically with kinds, positions, and rack grouping", () => {
  const shelves: RefrigerationShelf[] = [
    firstShelf,
    secondShelf,
    { ...firstShelf, shelfId: "basket", displayName: "Basket", storageConfiguration: { storageKind: "BASKET", storagePosition: "A2" } },
    { ...firstShelf, shelfId: "compartment", displayName: "Compartment", storageConfiguration: { storageKind: "COMPARTMENT", storagePosition: "A3" } },
    { ...firstShelf, shelfId: "rack-a", displayName: "Rack A", storageConfiguration: { storageKind: "RACK", rackGroup: "A", storagePosition: "1" } },
    { ...firstShelf, shelfId: "removed", lifecycleStatus: "DECOMMISSIONED" },
  ];
  const room = { ...equipmentRows[2], category: "FREEZER" as const };
  const first = resolveStorageLayout(room, shelves);
  const second = resolveStorageLayout(room, [...shelves].reverse());
  expect(first.map((row) => row.shelf.shelfId)).toEqual(second.map((row) => row.shelf.shelfId));
  expect(first).toHaveLength(5);
  expect(new Set(first.map((row) => row.kind))).toEqual(new Set(["SHELF", "BASKET", "COMPARTMENT", "RACK"]));
  expect(first.find((row) => row.shelf.shelfId === "rack-a")).toMatchObject({ rackGroup: "A", label: "1" });
  expect(first.every((row) => row.size.every((value) => Number.isFinite(value) && value > 0))).toBe(true);
  const chest = resolveStorageLayout(equipmentRows[0], shelves);
  expect(chest).toHaveLength(5);
  expect(new Set(chest.map((row) => row.position[1])).size).toBe(1);
  expect(chest.every((row) => !row.fullWidthShelf)).toBe(true);
});

it("renders dynamic ungrouped upright shelves as full-width vertical tiers while preserving special storage", () => {
  const upright: RefrigerationEquipment = {
    ...equipmentRows[1], physicalConfiguration: {
      physicalModel: "UPRIGHT_CABINET", doorType: "GLASS", doorCount: 1, widthMm: 900, heightMm: 2000, depthMm: 800,
    },
  };
  const shelves: RefrigerationShelf[] = Array.from({ length: 5 }, (_, index) => ({
    ...firstShelf, shelfId: `shelf-${index}`, displayName: `Shelf ${index}`,
    storageConfiguration: index === 1 ? undefined : { storageKind: "SHELF", storagePosition: `${index + 1}` },
  }));
  const tiers = resolveStorageLayout(upright, shelves);
  expect(tiers).toHaveLength(5);
  expect(tiers.every((row) => row.fullWidthShelf)).toBe(true);
  expect(tiers.every((row) => row.position[0] === 0 && row.size[0] === 0.9 * 0.82 && row.size[2] === 0.8 * 0.72)).toBe(true);
  expect(tiers.every((row) => row.size[1] >= 0.012 && row.size[1] <= 0.04)).toBe(true);
  expect(new Set(tiers.map((row) => row.position[1])).size).toBe(5);

  const mixed = resolveStorageLayout(upright, [...shelves, {
    ...firstShelf, shelfId: "basket-special", storageConfiguration: { storageKind: "BASKET", storagePosition: "B1" },
  }]);
  expect(mixed.find((row) => row.shelf.shelfId === "basket-special")?.size[0]).toBeLessThan(0.9 * 0.82);
  expect(mixed.filter((row) => row.kind === "SHELF").every((row) => row.size[0] === 0.9 * 0.82)).toBe(true);
});

it("spaces equipment from resolved extreme footprints without overlap", () => {
  expect(resolveEquipmentGeometry({ ...equipmentRows[0], physicalConfiguration: {
    physicalModel: "CHEST", doorType: "TOP_LID", doorCount: 100, widthMm: 1, heightMm: 50_000, depthMm: 1,
  } })).toMatchObject({ doorCount: 100, size: [0.001, 50, 0.001] });
  const manyShelves = Array.from({ length: 250 }, (_, index): RefrigerationShelf => ({
    ...firstShelf, shelfId: `storage-${index}`, displayName: `Storage ${index}`,
  }));
  const largeLayout = resolveStorageLayout(equipmentRows[1], manyShelves);
  expect(largeLayout).toHaveLength(250);
  expect(largeLayout.every((row) => row.position.every(Number.isFinite) && row.size.every((value) => value > 0))).toBe(true);
  const positions = refrigerationEquipmentPositions([
    { ...equipmentRows[0], physicalConfiguration: { ...equipmentRows[0].physicalConfiguration, widthMm: 50_000 } },
    equipmentRows[1], equipmentRows[2],
  ]);
  expect(positions).toHaveLength(3);
  expect(positions[1][0]).toBeGreaterThanOrEqual(54);
  expect(positions.flat().every(Number.isFinite)).toBe(true);
});

it("uses stable storage IDs while records change without remounting retained geometry", async () => {
  extend({ BoxGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PointLight });
  const canvas = document.createElement("canvas");
  const root = createRoot(canvas);
  await root.configure({
    gl: { render: vi.fn(), setSize: vi.fn(), setPixelRatio: vi.fn() } as never,
    frameloop: "never",
    size: { width: 600, height: 400, top: 0, left: 0 },
  });
  let rendered!: ReturnType<typeof root.render>;
  const renderShelves = async (shelves: RefrigerationShelf[], mode: "exterior" | "cutaway" | "exploded" = "cutaway") => act(async () => {
    rendered = root.render(<RefrigerationEquipmentModel equipment={equipmentRows[1]} shelves={shelves}
      position={[0, 0, 0]} mode={mode} onSelect={() => undefined} />);
  });
  try {
    await renderShelves([firstShelf], "exterior");
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-one")).toBeDefined();
    await renderShelves([firstShelf]);
    const firstObject = rendered.getState().scene.getObjectByName("shelf:shelf-one");
    expect(firstObject?.userData.stableKey).toBe("shelf-one");
    const cutawayPosition = firstObject?.position.clone();

    await renderShelves([firstShelf], "exploded");
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-one")).toBe(firstObject);
    expect(firstObject?.position.equals(cutawayPosition!)).toBe(false);

    await renderShelves([firstShelf, secondShelf]);
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-one")).toBe(firstObject);
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-two")?.userData.stableKey).toBe("shelf-two");

    await renderShelves([secondShelf]);
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-one")).toBeUndefined();
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-two")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows compact unlabeled storage behind exterior glass, hides it behind solid doors, and outlines the selected slab", async () => {
  extend({ BoxGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PointLight });
  const canvas = document.createElement("canvas");
  const root = createRoot(canvas);
  await root.configure({
    gl: { render: vi.fn(), setSize: vi.fn(), setPixelRatio: vi.fn() } as never,
    frameloop: "never", size: { width: 600, height: 400, top: 0, left: 0 },
  });
  let rendered!: ReturnType<typeof root.render>;
  const renderModel = async (doorType: "GLASS" | "SOLID", mode: "exterior" | "cutaway", selected = false,
    live = false, shelfChannels = [channel("TEMPERATURE", 0, null, "fridge", firstShelf.shelfId)], connected = true,
    lightColor = "#22d3ee") => act(async () => {
    rendered = root.render(<RefrigerationEquipmentModel equipment={{ ...equipmentRows[1], physicalConfiguration: {
      ...equipmentRows[1].physicalConfiguration, doorType, doorCount: 1, widthMm: 900, heightMm: 2000, depthMm: 800,
    } }} shelves={[firstShelf, secondShelf]} position={[0, 0, 0]} mode={mode}
    selection={selected ? { equipmentId: "fridge", shelfId: firstShelf.shelfId } : undefined}
    live={live ? { cabinet: [channel("POWER_SUPPLY_STATE", null, true), channel("REFRIGERANT_LEAK_STATE", null, true)],
      byShelf: new Map([[firstShelf.shelfId, shelfChannels]]),
      shelfAlarms: new Map([
        [firstShelf.shelfId, { severity: null, availability: null, color: lightColor }],
        [secondShelf.shelfId, { severity: "WARNING", availability: "AVAILABLE", color: "#f59e0b" }],
      ]),
      connected, now: Date.now(), showDetails: true } : undefined} onSelect={() => undefined} />);
  });
  try {
    await renderModel("GLASS", "exterior");
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-one")).toBeDefined();
    expect(rendered.getState().scene.getObjectsByProperty("name", "floating-label")).toHaveLength(0);

    await renderModel("GLASS", "exterior", false, true);
    const liveShelf = rendered.getState().scene.getObjectByName("shelf:shelf-one") as Group;
    expect(liveShelf.getObjectByName("floating-label")).toBeDefined();
    const fixture = liveShelf.getObjectByName("storage-illumination") as Group;
    expect(fixture).toBeDefined();
    expect(fixture.children).toHaveLength(2);
    const lights = fixture.children as PointLight[];

    for (const light of lights) {
      expect(light.isPointLight).toBe(true);
      expect(new Color(light.color).getHexString()).toBe("22d3ee");
      expect(light.intensity).toBeGreaterThan(0);
      expect(light.distance).toBeGreaterThan(0);
      expect(light.position.y).toBeGreaterThan(0);
      expect(light.decay).toBe(2);
    }
    const secondLight = (rendered.getState().scene.getObjectByName("shelf:shelf-two") as Group)
      .getObjectByName("compartment-light-left") as PointLight;
    expect(new Color(secondLight.color).getHexString()).toBe("f59e0b");

    expect(lights[0].position.x).toBeLessThan(0);
    expect(lights[1].position.x).toBeGreaterThan(0);
    const model = rendered.getState().scene.getObjectByName("equipment:fridge") as Group;
    expect(model.getObjectsByProperty("name", "status-lamp:POWER_SUPPLY_STATE")).toHaveLength(0);
    expect(model.getObjectsByProperty("name", "status-lamp:REFRIGERANT_LEAK_STATE")).toHaveLength(0);
    expect(model.getObjectsByProperty("name", "status-lamp:DOOR_STATE")).toHaveLength(0);

    for (const expected of ["22c55e", "f59e0b", "ef4444", "64748b"] as const) {
      await renderModel("GLASS", "exterior", false, true, undefined, true, `#${expected}`);
      const shelf = rendered.getState().scene.getObjectByName("shelf:shelf-one") as Group;
      for (const name of ["compartment-light-left", "compartment-light-right"]) {
        const light = shelf.getObjectByName(name) as PointLight;
        expect(light.isPointLight).toBe(true);
        expect(new Color(light.color).getHexString()).toBe(expected);
      }
    }

    await renderModel("SOLID", "exterior", false, true);
    expect(rendered.getState().scene.getObjectByName("shelf:shelf-one")).toBeUndefined();

    await renderModel("GLASS", "cutaway", true, true);
    const shelf = rendered.getState().scene.getObjectByName("shelf:shelf-one") as Group;
    expect(shelf.getObjectByName("compartment-light-left")).toBeDefined();
    expect(shelf.getObjectByName("compartment-light-right")).toBeDefined();
    expect(shelf.getObjectByName("back-wall-wash")).toBeUndefined();
    expect(shelf.getObjectByName("shelf-surface-wash")).toBeUndefined();
    await renderModel("GLASS", "cutaway", true);
    const selectedShelf = rendered.getState().scene.getObjectByName("shelf:shelf-one") as Group;
    const outline = selectedShelf.children.find((node) => node instanceof Mesh
      && node.material instanceof MeshBasicMaterial && node.material.wireframe) as Mesh;
    expect(outline).toBeDefined();
    expect(outline.scale.y).toBeLessThan(outline.scale.x * 0.1);
    const labels = rendered.getState().scene.getObjectsByProperty("name", "floating-label");
    expect(labels).toHaveLength(2);
    expect(labels.every((label) => label.userData.distanceFactor === 2.25)).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps valid storage selected across configuration refresh and safely clears ineligible storage", async () => {
  const view = render(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={snapshot()} onGraphicsFailure={vi.fn()} />);

  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: "fridge" } });
  expect(screen.getByRole("heading", { name: "Display refrigerator" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /A1/ }));
  expect(screen.getByText(/Selected storage:/)).toHaveTextContent("A1");
  expect(screen.getByRole("button", { name: "Cutaway" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Focus selected" })).toBeEnabled();

  const refreshedEquipment = equipmentRows.map((row) => row.equipmentId === "fridge" ? {
    ...row, physicalConfiguration: { ...row.physicalConfiguration, widthMm: 1700 },
  } : row);
  view.rerender(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={{ ...snapshot(), equipment: refreshedEquipment }} onGraphicsFailure={vi.fn()} />);
  expect(screen.getByText(/Selected storage:/)).toHaveTextContent("A1");
  expect(screen.getByText("1700 mm × 2400 mm × 850 mm", { exact: false })).toBeInTheDocument();

  view.rerender(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={snapshot([secondShelf])} onGraphicsFailure={vi.fn()} />);
  await waitFor(() => expect(screen.queryByText(/Selected storage:/)).toBeNull());
  expect(screen.getByRole("combobox", { name: "Select refrigeration equipment" })).toHaveValue("fridge");
  expect(screen.getByRole("button", { name: "Focus selected" })).toBeDisabled();

  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: "fridge" } });
  view.rerender(<RefrigerationThreeView tenantId="tenant" siteId="other" operatingMode="DEMO"
    telemetry={snapshot([secondShelf])} onGraphicsFailure={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Select refrigeration equipment" })).toHaveValue(""));
});

it("provides exterior, cutaway, exploded, preset, reset, and focus controls", () => {
  render(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={snapshot([firstShelf, secondShelf])} onGraphicsFailure={vi.fn()} />);
  for (const mode of ["Exterior", "Cutaway", "Exploded"]) expect(screen.getByRole("button", { name: mode })).toBeInTheDocument();
  for (const preset of ["Front", "Top", "Side", "Perspective"]) expect(screen.getByRole("button", { name: preset })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reset camera" })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: "fridge" } });
  fireEvent.click(screen.getByRole("button", { name: /A1/ }));
  fireEvent.click(screen.getByRole("button", { name: "Exploded" }));
  expect(screen.getByRole("button", { name: "Exploded" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Top" }));
  fireEvent.click(screen.getByRole("button", { name: "Focus selected" }));
});

it("reports unavailable WebGL so the monitoring owner can return to Table View", async () => {
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  const onFailure = vi.fn();
  render(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={snapshot()} onGraphicsFailure={onFailure} />);
  await waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1));
  expect(console.error).toHaveBeenCalledWith("[Refrigeration 3D] WebGL2 initialization is unavailable.");
});

it("does not report failure when supported Canvas mounts its passive fallback content", async () => {
  const onFailure = vi.fn();
  render(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={snapshot()} onGraphicsFailure={onFailure} />);
  expect(screen.getByText("3D graphics require WebGL2 support.")).toBeInTheDocument();
  await waitFor(() => expect(onFailure).not.toHaveBeenCalled());
});
