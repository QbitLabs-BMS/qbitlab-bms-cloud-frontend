import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Box3, PerspectiveCamera, Sphere, Vector3 } from "three";
import { Maximize, Minimize, RotateCcw } from "lucide-react";

import type { RefrigerationEquipment, RefrigerationShelf } from "@/api/refrigeration";
import type { RefrigerationTelemetrySnapshot } from "@/hooks/useSiteRefrigerationTelemetry";
import { BmsBadge, BmsButton } from "@/components/UI";

type Props = {
  tenantId: string;
  siteId: string;
  operatingMode: "PRODUCTION" | "DEMO";
  telemetry: RefrigerationTelemetrySnapshot;
  onGraphicsFailure: () => void;
};

type Selection = { equipmentId: string; shelfId?: string };
type Position = [number, number, number];
type GraphicsFailure = "initialization" | "scene" | "context";

const categoryLabel = {
  FREEZER: "Freezer",
  REFRIGERATOR: "Refrigerator",
  COLD_ROOM: "Cold room",
} as const;

const categorySize = {
  FREEZER: [2.8, 1.45, 1.55],
  REFRIGERATOR: [1.75, 2.7, 1.35],
  COLD_ROOM: [3.6, 2.9, 2.8],
} satisfies Record<RefrigerationEquipment["category"], Position>;

const shell = "#7f919d";
const shellDark = "#263746";
const trim = "#b9c8d0";
const interior = "#d9e3e8";
const shelfColor = "#9fb8c4";
const selectedColor = "#22d3ee";

export function refrigerationEquipmentPositions(count: number): Position[] {
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
  return Array.from({ length: count }, (_, index) => [
    (index % columns) * 5.2,
    0,
    Math.floor(index / columns) * 4.6,
  ]);
}

export function refrigerationShelfHeights(category: RefrigerationEquipment["category"], count: number) {
  if (count <= 0) return [];
  const [bottom, top] = category === "FREEZER" ? [0.28, 1.05]
    : category === "COLD_ROOM" ? [0.38, 2.3] : [0.32, 2.22];
  const step = (top - bottom) / Math.max(count, 1);
  return Array.from({ length: count }, (_, index) => bottom + step * (index + 0.5));
}

function Panel({ position, scale, color = shell, transparent = false, opacity = 1 }: {
  position: Position;
  scale: Position;
  color?: string;
  transparent?: boolean;
  opacity?: number;
}) {
  return <mesh position={position} scale={scale} castShadow receiveShadow>
    <boxGeometry />
    <meshStandardMaterial color={color} roughness={transparent ? 0.16 : 0.52} metalness={transparent ? 0.08 : 0.28}
      transparent={transparent} opacity={opacity} depthWrite={!transparent} />
  </mesh>;
}

function Fan({ position }: { position: Position }) {
  return <group position={position} rotation-x={Math.PI / 2}>
    <mesh castShadow>
      <cylinderGeometry args={[0.24, 0.24, 0.055, 28]} />
      <meshStandardMaterial color="#17232d" roughness={0.72} metalness={0.38} />
    </mesh>
    {[0, 1, 2, 3, 4].map((blade) => <group key={blade} rotation-y={blade * Math.PI * 2 / 5}>
      <Panel position={[0.12, 0.04, 0]} scale={[0.2, 0.025, 0.07]} color="#738996" />
    </group>)}
  </group>;
}

function ShelfMeshes({ equipment, shelves, selected, onSelect }: {
  equipment: RefrigerationEquipment;
  shelves: readonly RefrigerationShelf[];
  selected?: string;
  onSelect: (shelfId: string) => void;
}) {
  const heights = refrigerationShelfHeights(equipment.category, shelves.length);
  const width = equipment.category === "FREEZER" ? 2.25 : equipment.category === "COLD_ROOM" ? 2.85 : 1.28;
  const depth = equipment.category === "FREEZER" ? 1.05 : equipment.category === "COLD_ROOM" ? 2.05 : 0.86;
  const front = equipment.category === "FREEZER" ? 0 : equipment.category === "COLD_ROOM" ? 0.12 : 0.06;
  return <>{shelves.map((shelf, index) => {
    const active = shelf.lifecycleStatus === "ACTIVE";
    return <group key={shelf.shelfId} name={`shelf:${shelf.shelfId}`} position={[0, heights[index], front]}
      userData={{ shelfId: shelf.shelfId, stableKey: shelf.shelfId }}
      onClick={(event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        if (event.delta < 5) onSelect(shelf.shelfId);
      }}>
      <Panel position={[0, 0, 0]} scale={[width, 0.055, depth]}
        color={selected === shelf.shelfId ? selectedColor : active ? shelfColor : "#657985"} />
      <Panel position={[0, 0.075, depth / 2]} scale={[width, 0.12, 0.035]}
        color={selected === shelf.shelfId ? "#67e8f9" : trim} />
      {equipment.category === "FREEZER" && <>
        <Panel position={[-width / 2, 0.16, 0]} scale={[0.035, 0.3, depth]} color={trim} />
        <Panel position={[width / 2, 0.16, 0]} scale={[0.035, 0.3, depth]} color={trim} />
      </>}
    </group>;
  })}</>;
}

function RefrigeratorHousing() {
  return <>
    <Panel position={[-0.82, 1.35, 0]} scale={[0.11, 2.7, 1.35]} />
    <Panel position={[0.82, 1.35, 0]} scale={[0.11, 2.7, 1.35]} />
    <Panel position={[0, 2.65, 0]} scale={[1.75, 0.1, 1.35]} color={trim} />
    <Panel position={[0, 0.08, 0]} scale={[1.75, 0.16, 1.35]} color={shellDark} />
    <Panel position={[0, 1.35, -0.64]} scale={[1.55, 2.45, 0.07]} color={interior} />
    <Panel position={[0, 1.47, 0.69]} scale={[1.5, 2.25, 0.055]} color="#89c9dc" transparent opacity={0.26} />
    <Panel position={[0.66, 1.48, 0.74]} scale={[0.055, 1.42, 0.06]} color="#dce8eb" />
    <Panel position={[0, 0.2, 0.7]} scale={[1.5, 0.16, 0.08]} color={shellDark} />
  </>;
}

function FreezerHousing() {
  return <>
    <Panel position={[0, 0.68, -0.72]} scale={[2.8, 1.35, 0.1]} />
    <Panel position={[-1.35, 0.68, 0]} scale={[0.1, 1.35, 1.55]} />
    <Panel position={[1.35, 0.68, 0]} scale={[0.1, 1.35, 1.55]} />
    <Panel position={[0, 0.08, 0]} scale={[2.8, 0.16, 1.55]} color={shellDark} />
    <Panel position={[-0.69, 1.39, 0]} scale={[1.3, 0.06, 1.44]} color="#8bc7d7" transparent opacity={0.3} />
    <Panel position={[0.69, 1.39, 0]} scale={[1.3, 0.06, 1.44]} color="#8bc7d7" transparent opacity={0.3} />
    <Panel position={[0, 0.58, 0.75]} scale={[2.55, 0.94, 0.07]} color="#526978" />
    <Panel position={[0, 0.12, 0.8]} scale={[1.25, 0.12, 0.08]} color="#111c25" />
  </>;
}

function ColdRoomHousing() {
  return <>
    <Panel position={[-1.76, 1.45, 0]} scale={[0.1, 2.9, 2.8]} color="#8b9ba5" />
    <Panel position={[1.76, 1.45, 0]} scale={[0.1, 2.9, 2.8]} color="#8b9ba5" />
    <Panel position={[0, 2.85, 0]} scale={[3.6, 0.1, 2.8]} color={trim} />
    <Panel position={[0, 0.08, 0]} scale={[3.6, 0.16, 2.8]} color={shellDark} />
    <Panel position={[0, 1.45, -1.36]} scale={[3.42, 2.7, 0.08]} color={interior} />
    <Panel position={[-1.1, 1.45, 1.4]} scale={[1.3, 2.55, 0.08]} color="#93a5af" />
    <Panel position={[1.1, 1.45, 1.4]} scale={[1.3, 2.55, 0.08]} color="#93a5af" />
    <Panel position={[0, 2.68, 1.4]} scale={[0.92, 0.1, 0.08]} color="#93a5af" />
    <Panel position={[0, 1.38, 1.43]} scale={[0.88, 2.42, 0.055]} color="#8bc7d7" transparent opacity={0.22} />
    <Panel position={[0.35, 1.42, 1.5]} scale={[0.055, 1.5, 0.06]} color="#dce8eb" />
    <group position={[0.95, 2.32, 1.5]}>
      <Panel position={[0, 0, 0]} scale={[0.9, 0.62, 0.22]} color="#637987" />
      <Fan position={[0, 0, 0.14]} />
    </group>
  </>;
}

export function RefrigerationEquipmentModel({ equipment, shelves, position, selection, onSelect }: {
  equipment: RefrigerationEquipment;
  shelves: readonly RefrigerationShelf[];
  position: Position;
  selection?: Selection;
  onSelect: (selection: Selection) => void;
}) {
  const selected = selection?.equipmentId === equipment.equipmentId;
  return <group name={`equipment:${equipment.equipmentId}`} position={position}
    userData={{ category: equipment.category, equipmentId: equipment.equipmentId }}
    onClick={(event: ThreeEvent<MouseEvent>) => {
      event.stopPropagation();
      if (event.delta < 5) onSelect({ equipmentId: equipment.equipmentId });
    }}>
    {equipment.category === "FREEZER" ? <FreezerHousing />
      : equipment.category === "REFRIGERATOR" ? <RefrigeratorHousing /> : <ColdRoomHousing />}
    <ShelfMeshes equipment={equipment} shelves={shelves}
      selected={selected ? selection?.shelfId : undefined}
      onSelect={(shelfId) => onSelect({ equipmentId: equipment.equipmentId, shelfId })} />
    {selected && <Panel position={[0, 0.025, 0]} scale={[categorySize[equipment.category][0] + 0.2, 0.035,
      categorySize[equipment.category][2] + 0.2]} color={selectedColor} />}
  </group>;
}

function CameraRig({ equipment, positions, selectedEquipmentId, resetToken }: {
  equipment: readonly RefrigerationEquipment[];
  positions: readonly Position[];
  selectedEquipmentId?: string;
  resetToken: number;
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);

  useLayoutEffect(() => {
    if (!(camera instanceof PerspectiveCamera) || !controls.current || !equipment.length) return;
    const selectedIndex = equipment.findIndex((row) => row.equipmentId === selectedEquipmentId);
    const bounds = new Box3();
    const start = new Vector3();
    const end = new Vector3();
    equipment.forEach((row, index) => {
      if (selectedIndex >= 0 && index !== selectedIndex) return;
      const position = positions[index];
      if (!position) return;
      const size = categorySize[row.category];
      start.set(position[0] - size[0] / 2, 0, position[2] - size[2] / 2);
      end.set(position[0] + size[0] / 2, size[1], position[2] + size[2] / 2);
      bounds.expandByPoint(start).expandByPoint(end);
    });
    const sphere = bounds.getBoundingSphere(new Sphere());
    const radius = Math.max(1.3, sphere.radius);
    controls.current.target.copy(sphere.center);
    camera.position.copy(sphere.center).add(new Vector3(1.5, 1.05, 1.75).normalize().multiplyScalar(radius * 2.65));
    camera.near = Math.max(0.02, radius / 100);
    camera.far = Math.max(100, radius * 20);
    camera.updateProjectionMatrix();
    controls.current.minDistance = radius * 0.55;
    controls.current.maxDistance = radius * 8;
    controls.current.update();
    invalidate();
  }, [camera, equipment, invalidate, positions, resetToken, selectedEquipmentId]);

  return <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.16}
    minPolarAngle={0.05} maxPolarAngle={Math.PI / 2 - 0.025} screenSpacePanning />;
}

function ContextGuard({ onFailure }: { onFailure: (reason: GraphicsFailure) => void }) {
  const canvas = useThree((state) => state.gl.domElement);
  useEffect(() => {
    const lost = (event: Event) => {
      event.preventDefault();
      console.error("[Refrigeration 3D] WebGL context lost.");
      onFailure("context");
    };
    canvas.addEventListener("webglcontextlost", lost);
    return () => canvas.removeEventListener("webglcontextlost", lost);
  }, [canvas, onFailure]);
  return null;
}

class GraphicsBoundary extends Component<{
  children: ReactNode;
  onFailure: (reason: GraphicsFailure) => void;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    console.error("[Refrigeration 3D] Scene rendering failed.", error);
    this.props.onFailure("scene");
  }
  render() { return this.state.failed ? null : this.props.children; }
}

function FailureSignal({ onFailure }: { onFailure: (reason: GraphicsFailure) => void }) {
  useEffect(() => {
    console.error("[Refrigeration 3D] WebGL2 initialization is unavailable.");
    onFailure("initialization");
  }, [onFailure]);
  return <div className="grid h-full place-content-center text-sm text-slate-300" role="status">Checking 3D graphics…</div>;
}

export function hasRefrigerationWebGLSupport() {
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch (error) {
    console.error("[Refrigeration 3D] WebGL2 capability check failed.", error);
    return false;
  }
}

export function RefrigerationThreeView({ tenantId, siteId, operatingMode, telemetry, onGraphicsFailure }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection>();
  const [resetToken, setResetToken] = useState(0);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [graphicsAvailable] = useState(hasRefrigerationWebGLSupport);
  const positions = useMemo(() => refrigerationEquipmentPositions(telemetry.equipment.length), [telemetry.equipment.length]);

  const selectedEquipment = telemetry.equipment.find((row) => row.equipmentId === selection?.equipmentId);
  const selectedShelves = selectedEquipment ? telemetry.shelves[selectedEquipment.equipmentId.toLowerCase()] ?? [] : [];
  const selectedShelf = selectedShelves.find((row) => row.shelfId === selection?.shelfId);

  useEffect(() => setSelection(undefined), [tenantId, siteId, operatingMode]);
  useEffect(() => {
    if (!selection) return;
    const equipment = telemetry.equipment.find((row) => row.equipmentId === selection.equipmentId);
    const shelves = equipment ? telemetry.shelves[equipment.equipmentId.toLowerCase()] ?? [] : [];
    if (!equipment || selection.shelfId && !shelves.some((row) => row.shelfId === selection.shelfId)) setSelection(undefined);
  }, [selection, telemetry.equipment, telemetry.shelves]);

  useEffect(() => {
    const update = () => setNativeFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [expanded]);

  const fail = useCallback((_reason: GraphicsFailure) => onGraphicsFailure(), [onGraphicsFailure]);

  async function toggleFullscreen() {
    if (expanded) { setExpanded(false); return; }
    if (nativeFullscreen) { await document.exitFullscreen().catch(() => undefined); return; }
    try {
      if (document.fullscreenEnabled && container.current?.requestFullscreen) {
        await container.current.requestFullscreen();
        return;
      }
    } catch {
      // Use an in-page viewport when native fullscreen is unavailable.
    }
    setExpanded(true);
  }

  const fullscreen = nativeFullscreen || expanded;
  return <div ref={container}
    className={`overflow-hidden border border-white/10 bg-slate-950 shadow-[0_18px_60px_rgba(0,0,0,0.35)] ${expanded ? "fixed inset-0 z-[100]" : "rounded-2xl"}`}>
    <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-slate-900/95 p-3">
      <div className="mr-auto min-w-0">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Refrigeration digital twin</p>
        <p className="truncate text-sm text-slate-300">Representative industrial equipment · configured shelves</p>
      </div>
      <select aria-label="Select refrigeration equipment" value={selection?.equipmentId ?? ""}
        onChange={(event) => setSelection(event.target.value ? { equipmentId: event.target.value } : undefined)}
        className="max-w-60 rounded-lg border border-white/20 bg-slate-950 px-2 py-1.5 text-sm text-slate-100">
        <option value="">All equipment</option>
        {telemetry.equipment.map((row) => <option key={row.equipmentId} value={row.equipmentId}>{row.displayName}</option>)}
      </select>
      <BmsButton type="button" size="sm" variant="secondary" onClick={() => setResetToken((value) => value + 1)}>
        <RotateCcw className="h-4 w-4" /> Reset camera
      </BmsButton>
      <BmsButton type="button" size="sm" variant="secondary" onClick={() => void toggleFullscreen()}>
        {fullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
        {fullscreen ? "Exit full screen" : "Full screen"}
      </BmsButton>
    </div>
    <div className={fullscreen ? "flex h-[calc(100dvh-4.5rem)] min-h-0 flex-col lg:flex-row" : "flex min-h-0 flex-col lg:flex-row"}>
      <div className={fullscreen ? "relative min-h-80 flex-1" : "relative h-[clamp(24rem,62dvh,48rem)] min-w-0 flex-1"}
        aria-label="Interactive 3D refrigeration equipment">
        {!graphicsAvailable ? <FailureSignal onFailure={fail} /> : <GraphicsBoundary onFailure={fail}>
          <Canvas shadows dpr={[1, 1.5]} frameloop="demand" camera={{ fov: 42, position: [7, 5, 8] }}
            fallback={<span>3D graphics require WebGL2 support.</span>} onPointerMissed={() => setSelection(undefined)}>
            <color attach="background" args={["#07111d"]} />
            <fog attach="fog" args={["#07111d", 14, 38]} />
            <ambientLight intensity={0.65} color="#c7dcf2" />
            <hemisphereLight args={["#dff5ff", "#263a49", 1.35]} />
            <directionalLight position={[7, 11, 8]} intensity={2.7} color="#fff4df" castShadow
              shadow-mapSize={[1024, 1024]} shadow-camera-near={0.1} shadow-camera-far={45} />
            <directionalLight position={[-8, 5, -6]} intensity={1.1} color="#78bfee" />
            <mesh rotation-x={-Math.PI / 2} position={[0, -0.02, 0]} receiveShadow>
              <planeGeometry args={[80, 80]} />
              <meshStandardMaterial color="#101f2b" roughness={0.92} metalness={0.08} />
            </mesh>
            {telemetry.equipment.map((equipment, index) => <RefrigerationEquipmentModel key={equipment.equipmentId}
              equipment={equipment} shelves={telemetry.shelves[equipment.equipmentId.toLowerCase()] ?? []}
              position={positions[index] ?? [0, 0, 0]} selection={selection} onSelect={setSelection} />)}
            <CameraRig equipment={telemetry.equipment} positions={positions}
              selectedEquipmentId={selection?.equipmentId} resetToken={resetToken} />
            <ContextGuard onFailure={fail} />
          </Canvas>
        </GraphicsBoundary>}
      </div>
      <aside className="max-h-72 overflow-y-auto border-t border-white/10 bg-slate-900/95 p-4 lg:max-h-none lg:w-80 lg:border-l lg:border-t-0"
        aria-label="3D selection details">
        {selectedEquipment ? <div className="space-y-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-semibold text-white">{selectedEquipment.displayName}</h3>
              <BmsBadge>{categoryLabel[selectedEquipment.category]}</BmsBadge>
            </div>
            <p className="mt-1 text-xs text-slate-400">Representative model · {selectedEquipment.lifecycleStatus.toLowerCase()}</p>
          </div>
          <section aria-label={`${selectedEquipment.displayName} 3D shelves`}>
            <h4 className="text-sm font-semibold text-slate-200">Configured shelves</h4>
            {selectedShelves.length ? <div className="mt-2 grid gap-2">{selectedShelves.map((shelf) => <button
              key={shelf.shelfId} type="button" aria-pressed={selectedShelf?.shelfId === shelf.shelfId}
              onClick={() => setSelection({ equipmentId: selectedEquipment.equipmentId, shelfId: shelf.shelfId })}
              className={`rounded-lg border px-3 py-2 text-left text-sm transition ${selectedShelf?.shelfId === shelf.shelfId
                ? "border-cyan-300/60 bg-cyan-400/15 text-cyan-100" : "border-white/10 bg-white/5 text-slate-200 hover:bg-white/10"}`}>
              <span className="block font-medium">{shelf.displayName}</span>
              <span className="text-xs text-slate-400">{shelf.lifecycleStatus.toLowerCase()}</span>
            </button>)}</div> : <p className="mt-2 text-sm text-slate-400">No configured shelves.</p>}
          </section>
          {selectedShelf && <p className="rounded-lg border border-cyan-300/20 bg-cyan-400/10 p-3 text-sm text-cyan-100">
            Selected shelf: <strong>{selectedShelf.displayName}</strong>
          </p>}
        </div> : <div className="grid min-h-40 place-content-center text-center">
          <p className="font-medium text-slate-200">Select equipment</p>
          <p className="mt-1 text-sm text-slate-400">Choose a model or use the equipment selector to inspect its configured shelves.</p>
        </div>}
      </aside>
    </div>
    <p className="border-t border-white/10 bg-slate-900 px-3 py-2 text-xs text-slate-400">
      Drag to rotate · scroll or pinch to zoom · right-drag or two-finger drag to pan
    </p>
  </div>;
}
