import EquipmentDetails from "@/components/Equipment/EquipmentDetails";
import EquipmentModel from "@/components/Equipment/EquipmentModel";
import {
  isStaleWall, mountingSide, normalizedDegrees, projectEquipment, snapToWall, wallFitMessage, wallMountIssue, worldToPlacement,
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
import type { BuildingScene, FloorPlanDraft, ModelBox } from "./geometry";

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

function SceneMesh({ positions, color, roughness = 0.8, opacity = 1, renderOrder = 0, onClick }: {
  positions: readonly number[];
  color: string;
  roughness?: number;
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
    <mesh renderOrder={renderOrder} onClick={onClick}>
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
  scene: BuildingScene;
  equipment: readonly ProjectedEquipment[];
  position: [number, number, number];
  rotation: number;
};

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

  return <OrbitControls ref={controls} makeDefault enableDamping={false} screenSpacePanning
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
        await root.configure({ gl: renderer, events, size: size(), frameloop: "demand", dpr: [1, 1.5], camera: { fov: 42 } });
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

export default function BuildingModelViewer({ scene, floors, alignmentPreview = false, equipment, published, editing, onReturnToPlan }: {
  scene: BuildingScene;
  floors?: readonly ViewerFloor[];
  alignmentPreview?: boolean;
  equipment?: EquipmentLayer;
  published?: FloorPlanDraft;
  editing?: EquipmentEditing;
  onReturnToPlan: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  // SceneCanvas mounts its Three scene after this viewport has been attached.
  const floorLabels = useRef<HTMLDivElement>(null!);
  const [preset, setPreset] = useState<CameraPreset>({ view: alignmentPreview ? "top" : "isometric" });
  const [transparent, setTransparent] = useState(alignmentPreview);
  const [failure, setFailure] = useState<GraphicsFailure>();
  const onGraphicsFailure = useCallback((reason: GraphicsFailure) => setFailure(reason), []);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const fullscreen = nativeFullscreen || expanded;
  const [selectedId, setSelectedId] = useState("");
  const [tool, setTool] = useState<EquipmentTool>("move");
  const [wallPickError, setWallPickError] = useState("");
  const renderFloors = useMemo<readonly ViewerFloor[]>(() => floors ?? [{
    id: "single-floor", label: "", scene, equipment: projectEquipment(scene, equipment),
    position: [0, 0, 0], rotation: 0,
  }], [equipment, floors, scene]);
  const equipmentItems = renderFloors.flatMap(floor => floor.equipment);
  const bounds = useMemo(() => visibleBounds(renderFloors), [renderFloors]);
  const selection = equipmentItems.find((item) => item.id === selectedId);
  const mount = selection?.placement.mountingMode;
  const stale = selection && isStaleWall(selection.placement, published);
  const canEdit = scene === published?.scene && !!editing && !!published && !!selection && !editing.disabled && !selection.placement.locked;
  const canPickWall = canEdit && tool === "wall" && mount === "WALL";
  const canTransform = canEdit && tool !== "wall" && !stale &&
    (mount !== "WALL" || !!selection?.placement.wallId && tool !== "rotate") &&
    (tool !== "elevation" || mount !== "FLOOR" && mount !== "CEILING");

  function chooseTool(next: EquipmentTool) {
    setTool(next);
    setWallPickError("");
  }

  function selectEquipment(id: string) {
    if (id === selectedId) return;
    setSelectedId(id);
    chooseTool("move");
  }

  function pickWall(event: ThreeEvent<MouseEvent>) {
    if (!canPickWall || !published || !selection || !editing || event.delta >= 5) return;
    event.stopPropagation();
    const face = event.faceIndex == null ? undefined : scene.wallMesh?.faces[event.faceIndex];
    const wall = face && published.geometry.walls.find(({ id }) => id === face.wallId);
    const coordinates = worldToPlacement(scene, event.point.x, event.point.z);
    if (!face || !wall || !coordinates) {
      setWallPickError("Select an exposed side of a mounting wall.");
      return;
    }
    const next = snapToWall({ ...selection.placement, ...coordinates, mountingElevationMeters: selection.position[1] },
      published, wall, face.side, selection.size);
    if (!next) {
      setWallPickError(wallFitMessage);
      return;
    }
    editing.onChange(next);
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
        <BmsButton type="button" variant="secondary" onClick={onReturnToPlan}>Return to 2D plan</BmsButton>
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
        {equipmentItems.length > 0 && (
          <select aria-label="Select equipment" value={selection?.id ?? ""}
            onChange={(event) => selectEquipment(event.target.value)}
            className="min-w-0 max-w-full rounded-lg border border-white/20 bg-slate-950 px-2 py-1 text-sm text-slate-100">
            <option value="">Select equipment</option>
            {equipmentItems.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        )}
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => void toggleFullscreen()}>
          {fullscreen ? <Minimize size={16} aria-hidden /> : <Maximize size={16} aria-hidden />}
          {fullscreen ? "Exit full screen" : "Full screen"}
        </BmsButton>
      </div>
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
              <color attach="background" args={["#0b1423"]} />
              <hemisphereLight args={["#ecf6ff", "#475569", 2.2]} />
              <directionalLight position={[6, 11, 5]} intensity={2.0} color="#eff6ff" />
              {renderFloors.map((floor, floorIndex) => {
                const layer = <>
                  {floor.scene.floorMesh?.map((surface, index) => (
                    <SceneMesh key={`${index}:${surface.id}`} positions={surface.positions}
                      color={alignmentPreview ? ["#5288b5", "#439e91", "#aa8554", "#936cad"][floorIndex % 4]
                        : surface.room ? "#526a83" : "#33465e"}
                      opacity={alignmentPreview ? 0.45 : 1} roughness={0.92} />
                  ))}
                  {floor.scene.wallMesh && <SceneMesh positions={floor.scene.wallMesh.positions} color="#a5bcd0"
                    opacity={transparent ? 0.23 : 1} renderOrder={2} onClick={canPickWall ? pickWall : undefined} />}
                  <ModelBoxes boxes={floor.scene.frames} color="#64748b" />
                  <ModelBoxes boxes={floor.scene.glazing} color="#64cef5" opacity={0.42} renderOrder={1} />
                  {floor.equipment.map(item => item.id === selectedId && canTransform
                    ? <EditableEquipment key={item.id} item={item} tool={tool} onCommit={commitTransform} />
                    : <EquipmentModel key={item.id} item={item} selected={item.id === selectedId}
                        onSelect={() => selectEquipment(item.id)} />)}
                  {floor.label && <Html portal={floorLabels} zIndexRange={[4, 1]} position={[floor.scene.bounds.center[0], floor.scene.bounds.center[1] * 2 + 0.2, floor.scene.bounds.center[2]]}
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
          {selection && !failure && !editing && (
            <div role="region" aria-label="Equipment information"
              className="absolute bottom-2 left-2 max-h-[75%] w-72 max-w-[calc(100%-1rem)] overflow-y-auto rounded-xl border border-white/20 bg-slate-950/95 p-3">
              <button type="button" className="float-right ml-2 text-lg leading-none text-slate-200" aria-label="Close equipment information"
                onClick={() => selectEquipment("")}>×</button>
              <EquipmentDetails hvac={selection.hvac} name={selection.name} />
              <p className="mt-2 text-xs text-slate-300">
                {selection.size.map((dimension) => Number(dimension.toPrecision(4))).join(" × ")} m (width × height × depth)
                {mount && ` · ${mount.toLowerCase()} mounted`}
              </p>
            </div>
          )}
        </div>
        {selection && editing && published && !failure && (
          <aside className="max-h-[45dvh] space-y-2 overflow-y-auto border-white/10 bg-slate-900 p-2 lg:max-h-none lg:w-80 lg:shrink-0 lg:border-l">
            <EquipmentPlacementEditor key={selection.id} item={selection} published={published} editing={editing}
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
