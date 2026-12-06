import BuildingRoomSensor from "../BuildingRoomSensor";
import { BmsApi, type HvacDto } from "@/api/bms";
import { HvacFaultApi } from "@/api/hvacFaults";
import HvacCommandPanel from "@/components/Hvac/HvacCommandPanel";
import { equipmentTelemetry, useSiteHvacTelemetry, type HvacOperationalState } from "@/hooks/useSiteHvacTelemetry";
import { equipmentLabels, equipmentSubtype, type EquipmentSubtype } from "@/utils/hvacEquipment";
import { canonicalProtocol } from "@/utils/hvacProtocol";
import { hasNavigationRole } from "@/utils/siteNavigation";
import EquipmentDetails from "@/components/Equipment/EquipmentDetails";
import EquipmentModel from "@/components/Equipment/EquipmentModel";
import {
  equipmentDimensions, isAlignedPlacement, isStaleWall, mountingSide, normalizedDegrees, placementSize, projectEquipment,
  snapToWall, wallFitMessage, wallMountIssue, worldToPlacement,
  type EquipmentLayer, type ProjectedEquipment,
} from "@/components/Equipment/equipmentPlacement";
import { Html, OrbitControls, TransformControls } from "@react-three/drei";
import { createRoot, events, extend, useFrame, useThree, type RootStore, type ThreeEvent } from "@react-three/fiber";
import { Box, Layers, Maximize, Minimize, RotateCcw, Square } from "lucide-react";
import {
  Component,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import * as THREE from "three";
import { Box3, Object3D, PerspectiveCamera, Vector3, WebGLRenderer, type Group, type InstancedMesh } from "three";

import { BmsButton } from "@/components/UI";
import type { FloorPlanPlacement } from "../types/floorplan.types";
import EquipmentPlacementEditor, { type EquipmentEditing, type EquipmentTool } from "./EquipmentPlacementEditor";
import type { BuildingScene, FloorPlanDraft, ModelBox, PlanPoint } from "./geometry";

extend({
  BoxGeometry: THREE.BoxGeometry, Color: THREE.Color, CylinderGeometry: THREE.CylinderGeometry,
  DirectionalLight: THREE.DirectionalLight, Group: THREE.Group, HemisphereLight: THREE.HemisphereLight,
  InstancedMesh: THREE.InstancedMesh, Mesh: THREE.Mesh, MeshStandardMaterial: THREE.MeshStandardMaterial,
  PlaneGeometry: THREE.PlaneGeometry, ShaderMaterial: THREE.ShaderMaterial,
});

type CameraView = "top" | "isometric";
type CameraPreset = { view: CameraView };

function ModelBoxes({
  boxes,
  color,
  opacity = 1,
  renderOrder = 0,
  onClick,
}: {
  boxes: readonly ModelBox[];
  color: string;
  opacity?: number;
  renderOrder?: number;
  onClick?: (event: ThreeEvent<MouseEvent>) => void;
}) {
  const meshRef = useRef<InstancedMesh>(null);
  const invalidate = useThree((state) => state.invalidate);

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const transform = new Object3D();
    boxes.forEach(({ position, size, rotationY }, index) => {
      transform.position.set(...position);
      transform.scale.set(...size);
      transform.rotation.y = rotationY;
      transform.updateMatrix();
      mesh.setMatrixAt(index, transform.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [boxes, invalidate]);

  if (boxes.length === 0) return null;

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, boxes.length]} renderOrder={renderOrder} onClick={onClick}>
      <boxGeometry />
      <meshStandardMaterial
        color={color}
        roughness={0.8}
        opacity={opacity}
        transparent={opacity < 1}
        depthWrite={opacity === 1}
      />
    </instancedMesh>
  );
}

function SceneMesh({ positions, color, roughness = 0.8, opacity = 1, renderOrder = 0, floor = false, onClick }: {
  positions: readonly number[];
  color: string;
  roughness?: number;
  floor?: boolean;
  opacity?: number;
  renderOrder?: number;
  onClick?: (event: ThreeEvent<MouseEvent>) => void;
}) {
  const geometry = useMemo(() => {
    const result = new THREE.BufferGeometry();
    result.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    result.computeVertexNormals();
    return result;
  }, [positions]);
  // The geometry is supplied as a primitive and owned by this component.
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh renderOrder={renderOrder} onClick={onClick} receiveShadow={floor} castShadow={!floor && opacity === 1}>
      <primitive object={geometry} attach="geometry" />
      {/* Three compiles separate shaders for opaque and transparent materials. */}
      <meshStandardMaterial key={opacity < 1 ? "transparent" : "opaque"}
        color={color} roughness={roughness} opacity={opacity} transparent={opacity < 1}
        depthWrite={opacity === 1} />
    </mesh>
  );
}

export type ViewerFloor = {
  id: string;
  label: string;
  estimated?: boolean;
  modelRevisionId?: string;
  scene: BuildingScene;
  equipment: readonly ProjectedEquipment[];
  position: [number, number, number];
  rotation: number;
  placementIssues?: string[];
  staleEquipment?: ReadonlySet<string>;
};

export function floorPlacementCoordinates(floor: Pick<ViewerFloor, "scene" | "position" | "rotation">, world: Vector3) {
  const inverse = new THREE.Matrix4().makeRotationY(floor.rotation).setPosition(...floor.position).invert();
  const local = world.clone().applyMatrix4(inverse);
  return worldToPlacement(floor.scene, local.x, local.z);
}

function localBounds(scene: BuildingScene, equipment: readonly ProjectedEquipment[]) {
  const bounds = new Box3();
  function include(positions: readonly number[]) {
    for (let index = 0; index < positions.length; index += 3) {
      point.fromArray(positions, index);
      bounds.expandByPoint(point);
    }
  }
  const point = new Vector3();
  if (scene.wallMesh) include(scene.wallMesh.positions);
  scene.floorMesh?.forEach(({ positions }) => include(positions));
  for (const box of [...scene.frames, ...scene.glazing, ...equipment.map((item) => ({
    ...item, position: [item.position[0], item.position[1] + item.size[1] / 2, item.position[2]] as ModelBox["position"],
  }))]) {
    const [x, y, z] = box.position, [width, height, depth] = box.size;
    const cos = Math.abs(Math.cos(box.rotationY)), sin = Math.abs(Math.sin(box.rotationY));
    const dx = (cos * width + sin * depth) / 2, dz = (sin * width + cos * depth) / 2;
    bounds.expandByPoint(point.set(x - dx, y - height / 2, z - dz));
    bounds.expandByPoint(point.set(x + dx, y + height / 2, z + dz));
  }
  if (bounds.isEmpty()) {
    const center = new Vector3(...scene.bounds.center);
    const radius = new Vector3().setScalar(scene.bounds.radius);
    bounds.set(center.clone().sub(radius), center.add(radius));
  }
  return bounds;
}

function visibleBounds(floors: readonly ViewerFloor[]) {
  const bounds = new Box3();
  for (const floor of floors) {
    const matrix = new THREE.Matrix4().makeRotationY(floor.rotation).setPosition(...floor.position);
    bounds.union(localBounds(floor.scene, floor.equipment).applyMatrix4(matrix));
  }
  return bounds.getBoundingSphere(new THREE.Sphere());
}

function CameraNavigation({ bounds, preset, fitKey }: {
  bounds: THREE.Sphere;
  preset: CameraPreset;
  fitKey: BuildingScene | readonly ViewerFloor[];
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const fit = useRef<{ key: typeof fitKey; preset: CameraPreset } | null>(null);
  const viewportWidth = useThree((state) => state.size.width);
  const viewportHeight = useThree((state) => state.size.height);
  const invalidate = useThree((state) => state.invalidate);

  const updateClipping = useCallback(() => {
    const camera = controls.current?.object;
    if (!(camera instanceof PerspectiveCamera)) return;
    const radius = Math.max(0.01, bounds.radius);
    const direction = camera.getWorldDirection(new Vector3());
    const distance = direction.dot(new Vector3().subVectors(bounds.center, camera.position));
    camera.near = Math.max(radius / 10_000, (distance - radius) * 0.25);
    camera.far = Math.max(radius * 4, distance + radius * 2);
    camera.updateProjectionMatrix();
  }, [bounds]);

  useLayoutEffect(() => {
    const orbit = controls.current;
    const camera = orbit?.object;
    if (!orbit || !(camera instanceof PerspectiveCamera) || !viewportWidth || !viewportHeight) return;
    if (fit.current?.key === fitKey && fit.current?.preset === preset) {
      updateClipping();
      invalidate();
      return;
    }
    fit.current = { key: fitKey, preset };
    const halfFov = Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.min(1, viewportWidth / viewportHeight));
    const distance = 1.12 * Math.max(0.01, bounds.radius) / Math.sin(halfFov);
    const direction = preset.view === "top" ? new Vector3(0, 1, 0.001) : new Vector3(1, 1, 1);

    orbit.target.copy(bounds.center);
    camera.position.copy(orbit.target).add(direction.normalize().multiplyScalar(distance));
    orbit.minDistance = Math.max(bounds.radius / 100, 0.001);
    orbit.maxDistance = distance * 6;
    orbit.update();
    updateClipping();
    invalidate();
  }, [bounds, fitKey, invalidate, preset, updateClipping, viewportWidth, viewportHeight]);

  return <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.19} screenSpacePanning
    onChange={updateClipping} minPolarAngle={0.001} maxPolarAngle={Math.PI / 2 - 0.025} />;
}

type GraphicsFailure = "initialization" | "scene" | "context";

class SceneBoundary extends Component<{ onFailure: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure(); }
  render() { return this.state.failed ? null : this.props.children; }
}

function DrawScene({ onFailure }: { onFailure: (reason: GraphicsFailure) => void }) {
  const failed = useRef(false);
  useFrame(({ gl, scene, camera }) => {
    if (failed.current) return;
    try {
      if (gl.getContext().isContextLost()) {
        failed.current = true;
        onFailure("context");
      } else gl.render(scene, camera);
    } catch {
      failed.current = true;
      onFailure("scene");
    }
  }, 1);
  return null;
}

function SceneCanvas({ children, onFailure }: { children: ReactNode; onFailure: (reason: GraphicsFailure) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const redraw = useRef<() => void>(undefined);
  const content = useRef(children);
  useLayoutEffect(() => {
    content.current = children;
    redraw.current?.();
  }, [children]);

  useEffect(() => {
    const element = canvas.current, host = container.current;
    if (!element || !host) return;

    let disposed = false;
    let failed = false;
    let renderer: WebGLRenderer | undefined;
    let root: ReturnType<typeof createRoot<HTMLCanvasElement>> | undefined;
    let store: RootStore | undefined;
    function fail(reason: GraphicsFailure) {
      if (disposed || failed) return;
      failed = true;
      onFailure(reason);
    }
    const onContextLost = (event: Event) => {
      event.preventDefault();
      fail("context");
    };
    element.addEventListener("webglcontextlost", onContextLost);

    const size = () => {
      const { width, height, top, left } = host.getBoundingClientRect();
      return { width, height, top, left };
    };
    function resize() {
      const { width, height, top, left } = size();
      if (width > 0 && height > 0) store?.getState().setSize(width, height, top, left);
    }

    async function initialize() {
      if (disposed || root || failed || !element || size().width <= 0 || size().height <= 0) return;
      try {
        const context = element.getContext("webgl2", { antialias: true, alpha: true, powerPreference: "high-performance" });
        if (!context) {
          fail("initialization");
          return;
        }
        renderer = new WebGLRenderer({ canvas: element, context, antialias: true, alpha: true, powerPreference: "high-performance" });
        root = createRoot(element);
        await root.configure({ gl: renderer, events, size: size(), frameloop: "demand", shadows: "percentage", dpr: [1, 1.5], camera: { fov: 42 } });
      } catch {
        fail("initialization");
        return;
      }
      if (disposed || failed) return;
      const configured = root;
      redraw.current = () => {
        store = configured.render(
          <SceneBoundary onFailure={() => fail("scene")}>
            {content.current}
            <DrawScene onFailure={fail} />
          </SceneBoundary>,
        );
      };
      redraw.current();
      resize();
    }

    const observer = new ResizeObserver(() => {
      if (root) resize();
      else void initialize();
    });
    observer.observe(host);
    return () => {
      disposed = true;
      redraw.current = undefined;
      observer.disconnect();
      element.removeEventListener("webglcontextlost", onContextLost);
      store?.getState().events.disconnect?.();
      root?.unmount();
      renderer?.dispose();
    };
  }, [onFailure]);

  return <div ref={container} className="absolute inset-0 overflow-hidden">
    <canvas ref={canvas} className="block h-full w-full touch-none" />
  </div>;
}

function EditableEquipment({ item, tool, onCommit }: {
  item: ProjectedEquipment;
  tool: Exclude<EquipmentTool, "wall">;
  onCommit: (object: Group) => void;
}) {
  const [target, setTarget] = useState<Group | null>(null);
  const orbit = useThree((state) => state.controls);
  const gizmo = useRef<ComponentRef<typeof TransformControls>>(null);
  const attachGizmo = useCallback((controls: ComponentRef<typeof TransformControls> | null) => {
    if (!controls) return;
    gizmo.current = controls;
    return () => {
      gizmo.current = null;
      // Drei's primitive owns document listeners and React Three Fiber leaves disposal to the caller.
      queueMicrotask(() => {
        if (gizmo.current === controls) return;
        if (orbit && "enabled" in orbit) orbit.enabled = true;
        controls.dispose();
      });
    };
  }, [orbit]);
  return (
    <>
      <group ref={setTarget} position={item.position} rotation-y={item.rotationY}>
        <EquipmentModel item={{ ...item, position: [0, 0, 0], rotationY: 0 }} selected onSelect={() => undefined} />
      </group>
      {target && <TransformControls ref={attachGizmo} object={target} mode={tool === "rotate" ? "rotate" : "translate"}
        showX={tool === "move"} showY={tool !== "move"} showZ={tool === "move"}
        onMouseUp={() => onCommit(target)} />}
    </>
  );
}

type OperationalScope = { tenantId: string; siteId: string };
type ViewerProps = {
  scene: BuildingScene;
  floors?: readonly ViewerFloor[];
  alignmentPreview?: boolean;
  equipment?: EquipmentLayer;
  published?: FloorPlanDraft;
  editing?: EquipmentEditing;
  operationalScope?: OperationalScope;
  onReturnToPlan?: () => void;
  roomBuilding?: { id: string; administrator: boolean; hvacs: readonly HvacDto[] };
};

export default function BuildingModelViewer(props: ViewerProps) {
  const { operationalScope } = props;
  return <ScopedBuildingModelViewer key={JSON.stringify([operationalScope?.tenantId, operationalScope?.siteId])} {...props} />;
}

const controlClass = "min-w-0 max-w-full rounded-lg border border-white/20 bg-slate-950 px-2 py-1 text-sm text-slate-100";
const states: readonly HvacOperationalState[] = ["Running", "Stopped", "Faulted", "Offline", "Stale", "Unknown"];

function Daylight({ bounds }: { bounds: THREE.Sphere }) {
  const target = useMemo(() => new Object3D(), []);
  const radius = Math.max(bounds.radius, 1);
  return <>
    <primitive object={target} position={bounds.center} />
    <hemisphereLight args={["#eaf4ff", "#697480", 2.1]} />
    <directionalLight position={bounds.center.clone().add(new Vector3(0.75, 1.5, 0.65).multiplyScalar(radius))}
      target={target} intensity={2.25} color="#fff5e6" castShadow shadow-mapSize={[1024, 1024]}
      shadow-camera-left={-radius} shadow-camera-right={radius} shadow-camera-top={radius} shadow-camera-bottom={-radius}
      shadow-camera-near={0.01} shadow-camera-far={4 * radius} shadow-normalBias={0.015} />
    <directionalLight position={bounds.center.clone().add(new Vector3(-radius, radius, -radius))} intensity={0.55} color="#d9e5ff" />
  </>;
}

function roomLabelPosition(positions: readonly number[]): [number, number, number] {
  let largest = -1;
  let anchor: [number, number, number] = [0, 0.1, 0];
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, , az, bx, , bz, cx, , cz] = positions.slice(i, i + 9);
    const area = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az));
    if (area <= largest) continue;
    largest = area;
    anchor = [(ax + bx + cx) / 3, 0.1, (az + bz + cz) / 3];
  }
  return anchor;
}

function insideRoom(x: number, z: number, outline: readonly PlanPoint[]) {
  let inside = false;
  for (let i = 0, previous = outline.length - 1; i < outline.length; previous = i++) {
    const [ax, az] = outline[previous];
    const [bx, bz] = outline[i];
    if ((az > z) !== (bz > z) && x < ax + (z - az) * (bx - ax) / (bz - az)) inside = !inside;
  }
  return inside;
}

function useOpenAlarmCounts(scope: OperationalScope | undefined, authorized: boolean) {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>();
  const tenantId = scope?.tenantId;
  const siteId = scope?.siteId;
  useEffect(() => {
    if (!authorized || !tenantId || !siteId) return;
    const filter = { tenantId, siteId, status: "OPEN" as const };
    let disposed = false;
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const alarms = await HvacFaultApi.listFaultAlarms(filter);
        if (disposed) return;
        const seen = new Set<string>();
        const byEquipment = new Map<string, number>();
        for (const alarm of alarms) {
          if (alarm.status !== "OPEN" || alarm.tenantId !== tenantId || alarm.siteId !== siteId || seen.has(alarm.id)) continue;
          seen.add(alarm.id);
          byEquipment.set(alarm.hvacId, (byEquipment.get(alarm.hvacId) ?? 0) + 1);
        }
        setCounts(byEquipment);
      } catch {
        if (!disposed) setCounts(undefined);
      } finally {
        pending = false;
      }
    }
    void refresh();
    const interval = window.setInterval(refresh, 30_000);
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [tenantId, siteId, authorized]);
  return authorized ? counts : undefined;
}

function EquipmentActions({ scope, asset, canCommand }: { scope: OperationalScope; asset: HvacDto; canCommand: boolean }) {
  const [open, setOpen] = useState(false);
  const [edge, setEdge] = useState<string>();
  const [error, setError] = useState(false);
  const { tenantId, siteId } = scope;
  const { hvacId } = asset;
  const commandRole = hasNavigationRole("ROOT_ADMIN", "ADMIN", "BMS_ADMIN", "SITE_MANAGER", "TECHNICIAN");
  const canOpen = Boolean(commandRole && canCommand && asset.lifecycleStatus === "ACTIVE" &&
    asset.externalDeviceId && canonicalProtocol(asset.protocol));
  useEffect(() => {
    if (!open || !canOpen) return;
    let cancelled = false;
    void BmsApi.getReadableSiteEdgeAssignment(tenantId, siteId).then(assignment => {
      if (cancelled) return;
      if (assignment.tenantId === tenantId && assignment.siteId === siteId && assignment.edgeControllerId?.trim()) {
        setEdge(assignment.edgeControllerId);
      } else setError(true);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [canOpen, open, siteId, tenantId]);
  const base = `/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}`;
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-3 text-xs">
      {hasNavigationRole("ADMIN", "BMS_ADMIN", "TECHNICIAN") && <a className="text-cyan-200 underline"
        href={`/user${base}/hvacs?hvacId=${encodeURIComponent(hvacId)}`}>HVAC details &amp; maintenance</a>}
      {hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER", "TECHNICIAN") && <a className="text-cyan-200 underline"
        href={`${base}/hvacs/${encodeURIComponent(hvacId)}/fault-alarms`}>Fault alarms</a>}
      {canOpen && <BmsButton type="button" size="sm" variant="secondary" aria-expanded={open}
        onClick={() => { setEdge(undefined); setError(false); setOpen(value => !value); }}>{open ? "Close commands" : "Open commands"}</BmsButton>}
      {commandRole && !canOpen && <span>Commands require a current placement and device mapping.</span>}
    </div>
    {open && canOpen && (error ? <p role="alert">The site Edge assignment is unavailable.</p>
      : edge ? <HvacCommandPanel tenantId={tenantId} siteId={siteId} edgeControllerId={edge} selectedHvac={asset} />
        : <p role="status">Checking the site Edge assignment…</p>)}
  </div>;
}

function ScopedBuildingModelViewer({ scene, floors, alignmentPreview = false, equipment, published, editing,
  operationalScope, onReturnToPlan, roomBuilding }: ViewerProps) {
  const container = useRef<HTMLDivElement>(null);
  // SceneCanvas mounts its Three scene after this viewport has been attached.
  const floorLabels = useRef<HTMLDivElement>(null!);
  const [preset, setPreset] = useState<CameraPreset>({ view: alignmentPreview ? "top" : "isometric" });
  const [transparent, setTransparent] = useState(alignmentPreview);
  const [cutaway, setCutaway] = useState(false);
  const [roomKey, setRoomKey] = useState("");
  const [roomEquipmentOnly, setRoomEquipmentOnly] = useState(false);
  const [zone, setZone] = useState("");
  const [search, setSearch] = useState("");
  const [subtype, setSubtype] = useState("");
  const [status, setStatus] = useState("");
  const [motion, setMotion] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  const telemetry = useSiteHvacTelemetry(operationalScope?.tenantId, operationalScope?.siteId);
  const canReadAlarms = !!operationalScope && !telemetry.blocked &&
    hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER", "TECHNICIAN");
  const alarmCounts = useOpenAlarmCounts(operationalScope, canReadAlarms);

  useEffect(() => {
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function change() { setReducedMotion(preference?.matches ?? false); }
    preference?.addEventListener("change", change);
    return () => preference?.removeEventListener("change", change);
  }, []);
  const [failure, setFailure] = useState<GraphicsFailure>();
  const onGraphicsFailure = useCallback((reason: GraphicsFailure) => setFailure(reason), []);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const fullscreen = nativeFullscreen || expanded;
  const [selectedId, setSelectedId] = useState("");
  const [pendingPlacement, setPendingPlacement] = useState<{ id: string; scene: BuildingScene }>();
  const [tool, setTool] = useState<EquipmentTool>("move");
  const [wallPickError, setWallPickError] = useState("");
  const renderFloors = useMemo<readonly ViewerFloor[]>(() => floors ?? [{
    id: "single-floor", label: "", scene, equipment: projectEquipment(scene, equipment),
    position: [0, 0, 0], rotation: 0,
  }], [equipment, floors, scene]);
  const allEquipment = useMemo(() => renderFloors.flatMap(floor => floor.equipment), [renderFloors]);
  const liveById = useMemo(() => new Map(allEquipment.map(item => [item.id, equipmentTelemetry(telemetry, item.id)])),
    [allEquipment, telemetry]);
  function equipmentSummary(items: readonly ProjectedEquipment[]) {
    const { faults, reporting, alarms } = items.reduce((total, item) => {
      const status = liveById.get(item.id);
      if (status?.fault !== undefined) total.reporting += 1;
      if (status?.state === "Faulted") total.faults += 1;
      total.alarms += alarmCounts?.get(item.id) ?? 0;
      return total;
    }, { faults: 0, reporting: 0, alarms: 0 });
    const alarmText = alarmCounts ? ` · ${alarms} open ${alarms === 1 ? "alarm" : "alarms"}` : canReadAlarms ? " · Alarm count unavailable" : "";
    return `${items.length} placed · ${reporting > 0 ? `${faults} live faults (${reporting} reporting)` : "No fresh fault data"}${alarmText}`;
  }
  const rooms = useMemo(() => renderFloors.flatMap(floor => {
    const outlines = new Map(floor.scene.rooms.map(room => [room.id, room.outline]));
    return (floor.scene.floorMesh ?? []).flatMap(surface => {
      const outline = surface.room ? outlines.get(surface.id) : undefined;
      return outline ? [{
        key: JSON.stringify([floor.id, surface.id]), floorId: floor.id, roomId: surface.id,
        modelRevisionId: floor.modelRevisionId, outline,
        name: `Room ${surface.id}`, floor: floor.label, anchor: roomLabelPosition(surface.positions),
      }] : [];
    });
  }), [renderFloors]);
  const selectedRoom = rooms.find(room => room.key === roomKey);
  const roomItems = useMemo(() => {
    if (!selectedRoom || !roomEquipmentOnly) return undefined;
    const floor = renderFloors.find(item => item.id === selectedRoom.floorId);
    return new Set(floor?.equipment.filter(({ placement, position: [x, , z] }) => placement.roomId
      ? placement.roomId === selectedRoom.roomId : insideRoom(x, z, selectedRoom.outline)).map(item => item.id));
  }, [renderFloors, roomEquipmentOnly, selectedRoom]);
  const inventoryById = useMemo(() => new Map(telemetry.inventory.map(asset => [asset.hvacId, asset])), [telemetry.inventory]);
  const zones = [...new Set(allEquipment.flatMap(item => {
    const label = item.placement.zoneId || inventoryById.get(item.id)?.zone;
    return label ? [label] : [];
  }))].sort();
  const equipmentItems = allEquipment.filter(item =>
    (!roomItems || roomItems.has(item.id)) &&
    (!zone || !zones.includes(zone) || (item.placement.zoneId || inventoryById.get(item.id)?.zone) === zone) &&
    (!subtype || item.subtype === subtype) && (!status || liveById.get(item.id)?.state === status) &&
    (!search || `${item.name} ${item.hvac.externalDeviceId ?? ""}`.toLowerCase().includes(search.trim().toLowerCase())));
  const visibleEquipment = new Set(equipmentItems.map(item => item.id));
  const bounds = useMemo(() => visibleBounds(renderFloors), [renderFloors]);
  const selection = equipmentItems.find((item) => item.id === selectedId);
  const mount = selection?.placement.mountingMode;
  const editingFloor = !floors ? renderFloors[0] : undefined;
  const wallModel = scene === published?.scene ? published : undefined;
  const placementsById = new Map(equipment?.placements.map(item => [item.itemId, item]));
  const available = editingFloor && editing?.onPlace && editingFloor.scene.floorMesh?.length
    ? equipment?.hvacs.filter(asset => {
      if (asset.lifecycleStatus === "DECOMMISSIONED") return false;
      const current = placementsById.get(asset.hvacId);
      return !current || !!wallModel && current.mountingMode === "WALL" && !current.locked &&
        !isAlignedPlacement(current, wallModel.sourceRevision);
    }) ?? []
    : [];
  const placementTarget = pendingPlacement?.scene === scene && !editing?.disabled
    ? available.find(asset => asset.hvacId === pendingPlacement.id) : undefined;
  const wallToRealign = placementTarget && placementsById.get(placementTarget.hvacId);
  const selectedFloor = selection ? renderFloors.find(floor => floor.equipment.includes(selection)) : undefined;
  const stale = selection && (selectedFloor?.staleEquipment?.has(selection.id) || isStaleWall(selection.placement, published));
  const live = selection && liveById.get(selection.id);
  const installed = selection ? inventoryById.get(selection.id) : undefined;
  const mapped = selection ? telemetry.rows.find(row => row.hvacId === selection.id) : undefined;
  const commandAsset = !stale && installed && mapped && telemetry.mappedIds.has(installed.hvacId) && mapped.lifecycleStatus === "ACTIVE" && mapped.externalDeviceId &&
    (installed.externalDeviceId || installed.deviceId || mapped.externalDeviceId).trim().toLowerCase() ===
      mapped.externalDeviceId.trim().toLowerCase()
    ? { ...installed, lifecycleStatus: mapped.lifecycleStatus, protocol: mapped.protocol ?? undefined,
      externalDeviceId: mapped.externalDeviceId } : undefined;
  const canEditSelection = !!editingFloor && !!editing && !!selection &&
    (!!wallModel || mount !== "WALL" && mount !== "CEILING");
  const canEdit = canEditSelection && !editing.disabled && !selection.placement.locked;
  const canPickWall = !!wallModel && (!!wallToRealign || canEdit && tool === "wall" && mount === "WALL");
  const canTransform = canEdit && tool !== "wall" && !stale &&
    (mount !== "WALL" || !!selection?.placement.wallId && tool !== "rotate") &&
    (tool !== "elevation" || mount !== "FLOOR" && mount !== "CEILING");

  function chooseTool(next: EquipmentTool) {
    setTool(next);
    setWallPickError("");
  }

  const selectEquipment = useCallback((id: string) => {
    setPendingPlacement(undefined);
    if (id === selectedId) return;
    setSelectedId(id);
    setTool("move");
    setWallPickError("");
  }, [selectedId]);

  function placeOnFloor(event: ThreeEvent<MouseEvent>, floor: ViewerFloor, itemId: string) {
    if (!floor.scene.source || event.delta >= 5) return;
    event.stopPropagation();
    const coordinates = floorPlacementCoordinates(floor, event.point);
    if (!coordinates || !editing?.onPlace?.(itemId, coordinates.x, coordinates.y, floor.scene.source.revision)) return;
    selectEquipment(itemId);
  }

  function pickWall(event: ThreeEvent<MouseEvent>, floor: ViewerFloor) {
    const placement = wallToRealign ?? selection?.placement;
    if (!canPickWall || !wallModel || !placement || !editing || event.delta >= 5) return;
    event.stopPropagation();
    const face = event.faceIndex == null ? undefined : floor.scene.wallMesh?.faces[event.faceIndex];
    const wall = face && wallModel.geometry.walls.find(({ id }) => id === face.wallId);
    const coordinates = floorPlacementCoordinates(floor, event.point);
    if (!face || !wall || !coordinates) {
      setWallPickError("Select an exposed side of a mounting wall.");
      return;
    }
    const subtype = equipmentSubtype(placementTarget ?? selection?.hvac);
    const elevation = selection?.position[1] ?? placement.mountingElevationMeters ?? equipmentDimensions[subtype].elevation;
    const next = snapToWall({
      ...placement, ...coordinates, mountingElevationMeters: elevation,
      coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: wallModel.sourceRevision, alignmentStatus: "CURRENT_SOURCE",
    }, wallModel, wall, face.side, placementSize(placement, subtype));
    if (!next) {
      setWallPickError(wallFitMessage);
      return;
    }
    editing.onChange(next);
    selectEquipment(next.itemId);
    chooseTool("move");
  }

  function commitTransform(object: Group) {
    if (!selection || !editing) return;
    const { placement, size, position, rotationY } = selection;
    const { x, y, z } = object.position;
    const rotation = 2 * Math.atan2(object.quaternion.y, object.quaternion.w);
    object.position.set(...position);
    object.rotation.set(0, rotationY, 0);
    if (!canTransform) return;

    let next: FloorPlanPlacement | undefined;
    if (tool === "rotate" && normalizedDegrees(-rotation * 180 / Math.PI) !== (placement.rotationDegrees ?? 0)) {
      next = { ...placement, rotationDegrees: normalizedDegrees(-rotation * 180 / Math.PI) };
    } else if (tool === "elevation" && y !== position[1]) {
      next = { ...placement, mountingElevationMeters: Math.min(100, Math.max(0, y)) };
    } else if (tool === "move" && (x !== position[0] || z !== position[2])) {
      const coordinates = worldToPlacement(scene, x, z);
      if (!coordinates) return;
      const wall = mount === "WALL" && published?.geometry.walls.find((wall) => wall.id === placement.wallId);
      next = wall && published
        ? snapToWall({ ...placement, ...coordinates }, published, wall, mountingSide(placement, published, wall), size, position[1])
        : { ...placement, x: Math.min(100, Math.max(0, coordinates.x)), y: Math.min(100, Math.max(0, coordinates.y)) };
    }
    const boundWall = published && mount === "WALL" && published.geometry.walls.find(({ id }) => id === placement.wallId);
    const rejectedMove = tool === "move" && !next && (x !== position[0] || z !== position[2]);
    const elevation = next?.mountingElevationMeters ?? position[1];
    if (boundWall && published && (rejectedMove ||
        next && wallMountIssue(next, published, boundWall, mountingSide(next, published, boundWall), size, elevation))) {
      setWallPickError(wallFitMessage);
      return;
    }
    setWallPickError("");
    if (next) editing.onChange(next);
  }

  useEffect(() => {
    const updateFullscreen = () => setNativeFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [expanded]);

  async function toggleFullscreen() {
    if (expanded) {
      setExpanded(false);
      return;
    }
    if (nativeFullscreen) {
      await document.exitFullscreen().catch(() => undefined);
      return;
    }
    try {
      if (document.fullscreenEnabled && container.current?.requestFullscreen) {
        await container.current.requestFullscreen();
        return;
      }
    } catch {
      // Fall back to filling the viewport when the browser declines native full screen.
    }
    setExpanded(true);
  }

  const unavailable = (
    <div className="grid h-full place-content-center gap-4 px-4 text-center" role="alert">
      <p className="text-sm text-slate-200">
        {failure === "context" ? "The 3D graphics connection was lost."
          : failure === "scene" ? "The 3D scene could not be rendered." : "3D graphics could not initialize on this device."}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <BmsButton type="button" onClick={() => setFailure(undefined)}>Retry 3D</BmsButton>
        {onReturnToPlan && <BmsButton type="button" variant="secondary" onClick={onReturnToPlan}>Return to 2D plan</BmsButton>}
      </div>
    </div>
  );

  return (
    <div
      ref={container}
      className={`flex min-h-0 flex-col overflow-hidden border border-white/10 bg-slate-950 ${expanded ? "fixed inset-0 z-[100]" : "rounded-2xl"}`}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-slate-900 p-2 sm:p-3" aria-label="3D navigation">
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => setPreset({ view: "isometric" })}>
          <RotateCcw size={16} aria-hidden /> Reset camera
        </BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => setPreset({ view: "top" })}>
          <Square size={16} aria-hidden /> Top-down
        </BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => setPreset({ view: "isometric" })}>
          <Box size={16} aria-hidden /> Isometric
        </BmsButton>
        <BmsButton
          type="button"
          size="sm"
          variant="secondary"
          aria-pressed={transparent}
          onClick={() => setTransparent((value) => !value)}
        >
          <Layers size={16} aria-hidden /> Transparent walls
        </BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" aria-pressed={cutaway}
          disabled={canPickWall} onClick={() => setCutaway(value => !value)}>Cutaway</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => setPreset(value => ({ ...value }))}>
          Fit to model
        </BmsButton>
        {rooms.length > 0 && <select aria-label="Select room" className={controlClass} value={selectedRoom?.key ?? ""}
          onChange={event => setRoomKey(event.target.value)}>
          <option value="">Select room</option>
          {rooms.map(room => <option key={room.key} value={room.key}>{room.name}{room.floor && ` · ${room.floor}`}</option>)}
        </select>}
        {available.length > 0 && <select aria-label="Equipment to place" className={controlClass}
          value={placementTarget?.hvacId ?? ""} disabled={editing?.disabled}
          onChange={event => {
            selectEquipment("");
            setPendingPlacement(event.target.value ? { id: event.target.value, scene } : undefined);
          }}>
          <option value="">Place equipment</option>
          {available.map(asset => <option key={asset.hvacId} value={asset.hvacId}>
            {placementsById.has(asset.hvacId) ? "Rebind wall · " : ""}{asset.hvacName ?? asset.name ?? asset.hvacId}
          </option>)}
        </select>}
        {allEquipment.length > 0 && (
          <select aria-label="Select equipment" value={selection?.id ?? ""}
            onChange={(event) => selectEquipment(event.target.value)}
            className={controlClass}>
            <option value="">Select equipment</option>
            {equipmentItems.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        )}
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => void toggleFullscreen()}>
          {fullscreen ? <Minimize size={16} aria-hidden /> : <Maximize size={16} aria-hidden />}
          {fullscreen ? "Exit full screen" : "Full screen"}
        </BmsButton>
      </div>
      {operationalScope && roomBuilding && selectedRoom?.modelRevisionId && <BuildingRoomSensor
        key={JSON.stringify([roomBuilding.id, selectedRoom.key, selectedRoom.modelRevisionId])}
        scope={operationalScope} buildingId={roomBuilding.id} levelId={selectedRoom.floorId}
        roomId={selectedRoom.roomId} modelRevisionId={selectedRoom.modelRevisionId}
        administrator={roomBuilding.administrator} hvacs={roomBuilding.hvacs} />}
      {operationalScope && <div className="space-y-2 border-b border-white/10 bg-slate-900 px-3 py-2 text-sm text-slate-200">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="font-medium">{floors && renderFloors.length > 1 ? "Building" : renderFloors[0]?.label || "Floor"} · {equipmentSummary(allEquipment)}</span>
          {telemetry.blocked ? <span role="alert">HVAC authorization required.</span>
            : telemetry.loading ? <span role="status">Loading HVAC telemetry…</span>
            : telemetry.error ? <span role="status">HVAC data unavailable.</span>
            : telemetry.connection !== "connected" ? <span role="status">
              {telemetry.connection === "disconnected" ? "Telemetry offline" : "Waiting for live telemetry"}
            </span> : null}
          {canReadAlarms && <a className="text-cyan-200 underline"
              href={`/tenants/${encodeURIComponent(operationalScope.tenantId)}/sites/${encodeURIComponent(operationalScope.siteId)}/fault-alarms`}>Site fault alarms</a>}
        </div>
        {allEquipment.length > 0 ? <div className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Search equipment" className={controlClass} placeholder="Search equipment"
            value={search} onChange={event => { setSearch(event.target.value); selectEquipment(""); }} />
          <select aria-label="Equipment type" className={controlClass} value={subtype}
            onChange={event => { setSubtype(event.target.value); selectEquipment(""); }}>
            <option value="">All equipment types</option>
            {[...new Set(allEquipment.map(item => item.subtype))].map((type: EquipmentSubtype) =>
              <option key={type} value={type}>{equipmentLabels[type]}</option>)}
          </select>
          <select aria-label="Operational state" className={controlClass} value={status}
            onChange={event => { setStatus(event.target.value); selectEquipment(""); }}>
            <option value="">All operational states</option>
            {states.map(state => <option key={state}>{state}</option>)}
          </select>
          {zones.length > 0 && <select aria-label="Equipment zone" className={controlClass} value={zones.includes(zone) ? zone : ""}
            onChange={event => { setZone(event.target.value); selectEquipment(""); }}>
            <option value="">All equipment zones</option>
            {zones.map(label => <option key={label}>{label}</option>)}
          </select>}
          {selectedRoom && <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={roomEquipmentOnly}
              onChange={event => { setRoomEquipmentOnly(event.target.checked); selectEquipment(""); }} /> Inside selected room
          </label>}
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={motion && !reducedMotion} disabled={reducedMotion}
              onChange={event => setMotion(event.target.checked)} /> Animate selected equipment
          </label>
          {!equipmentItems.length && <span role="status">No equipment matches these filters.</span>}
        </div> : <p>No equipment is placed on the visible floors.</p>}
        {renderFloors.some(floor => floor.placementIssues?.length) && <details>
          <summary className="cursor-pointer text-amber-200">Equipment placement needs review</summary>
          <ul className="mt-2 list-disc pl-5">
            {renderFloors.flatMap(floor => floor.placementIssues?.map(issue =>
              <li key={`${floor.id}:${issue}`}>{floor.label && `${floor.label} · `}{issue}</li>) ?? [])}
          </ul>
        </details>}
        {allEquipment.length > 0 && <details>
          <summary className="cursor-pointer">Status legend</summary>
          <p className="mt-1 text-xs text-slate-300">Running and Stopped use reported operating state. Faulted requires a reported fault. Offline indicates a reported outage or disconnected feed, Stale indicates expired readings, and Unknown indicates missing state.</p>
        </details>}
        {renderFloors.length > 1 && <details>
          <summary className="cursor-pointer">Floor equipment summary</summary>
          <ul className="mt-2 space-y-1">{renderFloors.map(floor => <li key={floor.id}>
            {floor.label} · {equipmentSummary(floor.equipment)}
          </li>)}</ul>
        </details>}
      </div>}
      {placementTarget && <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm text-cyan-100">
        <span role="status">{wallToRealign ? "Select a wall surface to rebind" : "Click the floor surface to place"} {placementTarget.hvacName ?? placementTarget.name ?? placementTarget.hvacId}.</span>
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => setPendingPlacement(undefined)}>Cancel placement</BmsButton>
      </div>}
      {(editing?.feedback || wallPickError) && <div className="space-y-1 px-3 py-2">
        {editing?.feedback}
        {wallPickError && <p role="status" className="text-sm text-amber-200">{wallPickError}</p>}
      </div>}
      <div className={fullscreen ? "flex min-h-0 flex-1 flex-col lg:flex-row" : "flex flex-col lg:flex-row"}>
        <div
          className={fullscreen ? "relative min-h-0 flex-1" : "relative h-[clamp(19rem,60dvh,46rem)] min-w-0 lg:flex-1"}
          ref={floorLabels}
          aria-label="Interactive 3D building model"
        >
          {failure ? unavailable : (
            <SceneCanvas onFailure={onGraphicsFailure}>
              <color attach="background" args={["#101c29"]} />
              <Daylight bounds={bounds} />
              {renderFloors.map((floor, floorIndex) => {
                const layer = <>
                  {floor.scene.floorMesh?.map((surface, index) => (
                    <SceneMesh key={`${index}:${surface.id}`} positions={surface.positions}
                      color={selectedRoom?.key === JSON.stringify([floor.id, surface.id]) && surface.room ? "#156d81"
                        : alignmentPreview ? ["#5288b5", "#439e91", "#aa8554", "#936cad"][floorIndex % 4]
                        : surface.room ? (index % 2 ? "#899ca8" : "#778e9f") : "#526577"}
                      opacity={alignmentPreview ? 0.45 : 1} roughness={0.91} floor
                      onClick={placementTarget && !wallToRealign && floor === editingFloor ? event => placeOnFloor(event, floor, placementTarget.hvacId)
                        : surface.room && !canPickWall ? event => {
                        if (event.delta >= 5) return;
                        event.stopPropagation();
                        setRoomKey(JSON.stringify([floor.id, surface.id]));
                      } : undefined} />
                  ))}
                  {(!cutaway || canPickWall) && <>
                    {floor.scene.wallMesh && <SceneMesh positions={floor.scene.wallMesh.positions} color="#c3ccd1"
                      opacity={transparent && !canPickWall ? 0.19 : 1} renderOrder={2} onClick={canPickWall ? event => pickWall(event, floor) : undefined} />}
                    <ModelBoxes boxes={floor.scene.frames} color="#586775" />
                    <ModelBoxes boxes={floor.scene.glazing} color="#8cd7ea" opacity={0.38} renderOrder={1} />
                  </>}
                  {selectedRoom?.floorId === floor.id && <Html portal={floorLabels} position={selectedRoom.anchor} center zIndexRange={[4, 2]}
                    style={{ pointerEvents: "none", whiteSpace: "nowrap" }}>
                    <span className="rounded bg-slate-950/95 px-2 py-1 text-xs text-cyan-100">{selectedRoom.name}</span>
                  </Html>}
                  {floor.equipment.filter(item => visibleEquipment.has(item.id)).map(item => item.id === selectedId && canTransform
                    ? <EditableEquipment key={item.id} item={item} tool={tool} onCommit={commitTransform} />
                    : <EquipmentModel key={item.id} item={item} selected={item.id === selectedId}
                        state={operationalScope ? liveById.get(item.id)?.state : undefined}
                        fanSpeed={motion && !reducedMotion && item.id === selectedId &&
                          !(floor.staleEquipment?.has(item.id) || stale) ? liveById.get(item.id)?.fanSpeed : undefined}
                        temperature={item.id === selectedId ? liveById.get(item.id)?.temperature : undefined}
                        labelPortal={floorLabels} onSelect={selectEquipment} />)}
                  {floor.label && (!selectedRoom || selectedRoom.floorId !== floor.id) && <Html portal={floorLabels} zIndexRange={[4, 1]} position={[floor.scene.bounds.center[0], floor.scene.bounds.center[1] * 2 + 0.2, floor.scene.bounds.center[2]]}
                    center style={{ pointerEvents: "none", whiteSpace: "nowrap" }}>
                    <span className="rounded bg-slate-950/90 px-2 py-1 text-xs text-white">{floor.label}{floor.estimated && " · Estimated"}</span>
                  </Html>}
                </>;
                return floors
                  ? <group key={floor.id} name={floor.label} position={floor.position} rotation-y={floor.rotation}>{layer}</group>
                  : <Fragment key={floor.id}>{layer}</Fragment>;
              })}
              <CameraNavigation bounds={bounds} preset={preset} fitKey={floors ?? scene} />
            </SceneCanvas>
          )}
        </div>
        {selection && !failure && !canEditSelection && (
            <div role="region" aria-label="Equipment information"
              className="max-h-[40dvh] space-y-2 overflow-y-auto border-white/15 bg-slate-900 p-3 lg:max-h-[60dvh] lg:w-80 lg:shrink-0 lg:border-l">
              <button type="button" className="float-right ml-2 text-lg leading-none text-slate-200" aria-label="Close equipment information"
                onClick={() => selectEquipment("")}>×</button>
              <EquipmentDetails hvac={selection.hvac} name={selection.name} live={live} operational={!!operationalScope}
                location={selectedFloor?.label} zone={installed?.zone} stale={stale} />
              <p className="mt-2 text-xs text-slate-300">
                {selection.size.map((dimension) => Number(dimension.toPrecision(4))).join(" × ")} m (width × height × depth)
                {mount && ` · ${mount.toLowerCase()} mounted`}
              </p>
              {installed && operationalScope && !telemetry.blocked && <EquipmentActions
                key={JSON.stringify([selection.id, commandAsset?.externalDeviceId, commandAsset?.protocol])}
                scope={operationalScope} asset={commandAsset ?? installed} canCommand={!!commandAsset} />}
            </div>
          )}
        {canEditSelection && editing && selection && !failure && (
          <aside className="max-h-[45dvh] space-y-2 overflow-y-auto border-white/10 bg-slate-900 p-2 lg:max-h-none lg:w-80 lg:shrink-0 lg:border-l">
            <EquipmentPlacementEditor key={selection.id} item={selection} scene={scene} published={wallModel} editing={editing}
              tool={tool} onTool={chooseTool} onClose={() => selectEquipment("")} />
            <details className="rounded-lg border border-white/10 p-2 text-xs text-slate-200">
              <summary className="cursor-pointer">Equipment information</summary>
              <EquipmentDetails hvac={selection.hvac} name={selection.name} />
            </details>
          </aside>
        )}
      </div>
      <p className="border-t border-white/10 px-3 py-2 text-xs text-slate-300">
        Drag to orbit. Scroll or pinch to zoom. Right-drag or drag with two fingers to pan.
      </p>
    </div>
  );
}
