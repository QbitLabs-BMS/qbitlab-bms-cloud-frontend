import { act, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRoot, extend } from "@react-three/fiber";
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial } from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { RefrigerationEquipment, RefrigerationShelf } from "@/api/refrigeration";
import type { RefrigerationTelemetrySnapshot } from "@/hooks/useSiteRefrigerationTelemetry";
import { RefrigerationEquipmentModel, RefrigerationThreeView } from "./RefrigerationThreeView";

vi.mock("@react-three/fiber", async (importOriginal) => {
  const original = await importOriginal<typeof import("@react-three/fiber")>();
  const canvas = document.createElement("canvas");
  return {
    ...original,
    Canvas: ({ fallback }: { fallback?: ReactNode }) => <div data-testid="three-canvas">{fallback}</div>,
    useThree: (selector: (state: unknown) => unknown) => selector({
      camera: {}, invalidate: vi.fn(), gl: { domElement: canvas },
    }),
  };
});

vi.mock("@react-three/drei", async () => {
  const { forwardRef } = await import("react");
  return { OrbitControls: forwardRef(function MockOrbitControls() { return null; }) };
});

const equipmentRows: RefrigerationEquipment[] = [
  { equipmentId: "freezer", tenantId: "tenant", siteId: "site", displayName: "Display freezer",
    category: "FREEZER", lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION" },
  { equipmentId: "fridge", tenantId: "tenant", siteId: "site", displayName: "Display refrigerator",
    category: "REFRIGERATOR", lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION" },
  { equipmentId: "room", tenantId: "tenant", siteId: "site", displayName: "Display cold room",
    category: "COLD_ROOM", lifecycleStatus: "ACTIVE", operatingMode: "PRODUCTION" },
];

const firstShelf: RefrigerationShelf = {
  shelfId: "shelf-one", equipmentId: "fridge", displayName: "Top shelf", lifecycleStatus: "ACTIVE",
};
const secondShelf: RefrigerationShelf = {
  shelfId: "shelf-two", equipmentId: "fridge", displayName: "Lower shelf", lifecycleStatus: "INACTIVE",
};

function snapshot(shelves: RefrigerationShelf[] = [firstShelf]): RefrigerationTelemetrySnapshot {
  return {
    equipment: equipmentRows,
    shelves: { freezer: [], fridge: shelves, room: [] },
    channels: [], connection: "connected", loading: false, blocked: false, now: Date.now(),
  };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ getExtension: () => null } as never));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("renders distinct procedural geometry for every refrigeration category", async () => {
  extend({ BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial });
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

it("uses stable shelf IDs while shelves are added and removed without remounting the model", async () => {
  extend({ BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial });
  const canvas = document.createElement("canvas");
  const root = createRoot(canvas);
  await root.configure({
    gl: { render: vi.fn(), setSize: vi.fn(), setPixelRatio: vi.fn() } as never,
    frameloop: "never",
    size: { width: 600, height: 400, top: 0, left: 0 },
  });
  let rendered!: ReturnType<typeof root.render>;
  const renderShelves = async (shelves: RefrigerationShelf[]) => act(async () => {
    rendered = root.render(<RefrigerationEquipmentModel equipment={equipmentRows[1]} shelves={shelves}
      position={[0, 0, 0]} onSelect={() => undefined} />);
  });
  try {
    await renderShelves([firstShelf]);
    const firstObject = rendered.getState().scene.getObjectByName("shelf:shelf-one");
    expect(firstObject?.userData.stableKey).toBe("shelf-one");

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

it("selects equipment and shelves and clears obsolete selection on inventory and scope changes", async () => {
  const view = render(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={snapshot()} onGraphicsFailure={vi.fn()} />);

  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: "fridge" } });
  expect(screen.getByRole("heading", { name: "Display refrigerator" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Top shelf/ }));
  expect(screen.getByText(/Selected shelf:/)).toHaveTextContent("Top shelf");

  view.rerender(<RefrigerationThreeView tenantId="tenant" siteId="site" operatingMode="PRODUCTION"
    telemetry={snapshot([secondShelf])} onGraphicsFailure={vi.fn()} />);
  await waitFor(() => expect(screen.queryByText(/Selected shelf:/)).toBeNull());
  expect(screen.getByRole("combobox", { name: "Select refrigeration equipment" })).toHaveValue("");

  fireEvent.change(screen.getByRole("combobox", { name: "Select refrigeration equipment" }), { target: { value: "fridge" } });
  view.rerender(<RefrigerationThreeView tenantId="tenant" siteId="other" operatingMode="DEMO"
    telemetry={snapshot([secondShelf])} onGraphicsFailure={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Select refrigeration equipment" })).toHaveValue(""));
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
