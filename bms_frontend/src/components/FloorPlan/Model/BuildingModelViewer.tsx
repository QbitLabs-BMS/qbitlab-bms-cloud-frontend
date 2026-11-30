import EquipmentDetails from "@/components/Equipment/EquipmentDetails";
import EquipmentModel from "@/components/Equipment/EquipmentModel";
import { projectEquipment, type EquipmentLayer } from "@/components/Equipment/equipmentPlacement";
import { OrbitControls } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { Box, Layers, Maximize, Minimize, RotateCcw, Square } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import { Object3D, PerspectiveCamera, Shape, Vector3, type InstancedMesh } from "three";

import { BmsButton } from "@/components/UI";
import type { BuildingScene, ModelBox, ModelSurface } from "./geometry";

type CameraView = "top" | "isometric";
type CameraPreset = { view: CameraView };

function ModelBoxes({
  boxes,
  color,
  opacity = 1,
  renderOrder = 0,
}: {
  boxes: readonly ModelBox[];
  color: string;
  opacity?: number;
  renderOrder?: number;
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
    <instancedMesh ref={meshRef} args={[undefined, undefined, boxes.length]} renderOrder={renderOrder}>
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

function Surface({ surface, elevation, color }: {
  surface: ModelSurface;
  elevation: number;
  color: string;
}) {
  const shape = useMemo(() => {
    const result = new Shape();
    surface.outline.forEach(([x, z], index) => {
      if (index === 0) result.moveTo(x, -z);
      else result.lineTo(x, -z);
    });
    result.closePath();
    return result;
  }, [surface]);

  return (
    <mesh rotation-x={-Math.PI / 2} position-y={elevation}>
      <shapeGeometry args={[shape]} />
      <meshStandardMaterial color={color} roughness={0.92} />
    </mesh>
  );
}

function CameraNavigation({ bounds, preset }: {
  bounds: BuildingScene["bounds"];
  preset: CameraPreset;
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const viewportWidth = useThree((state) => state.size.width);
  const viewportHeight = useThree((state) => state.size.height);
  const invalidate = useThree((state) => state.invalidate);
  const fitAspect = viewportWidth > 0 && viewportHeight > 0
    ? Math.min(1, viewportWidth / viewportHeight)
    : 0;

  useLayoutEffect(() => {
    const orbit = controls.current;
    const camera = orbit?.object;
    if (!orbit || !(camera instanceof PerspectiveCamera) || fitAspect === 0) return;

    const verticalHalfFov = camera.fov * Math.PI / 360;
    const halfFov = Math.atan(Math.tan(verticalHalfFov) * fitAspect);
    const distance = 1.16 * bounds.radius / Math.sin(halfFov);
    const direction = preset.view === "top"
      ? new Vector3(0, 1, 0.001)
      : new Vector3(1, 1, 1);

    orbit.target.set(...bounds.center);
    camera.position.copy(orbit.target).add(direction.normalize().multiplyScalar(distance));
    camera.near = bounds.radius / 1000;
    camera.far = distance * 6;
    camera.updateProjectionMatrix();
    orbit.minDistance = bounds.radius / 12;
    orbit.maxDistance = distance * 3;
    orbit.update();
    invalidate();
  }, [bounds, fitAspect, invalidate, preset]);

  return (
    <OrbitControls
      ref={controls}
      enableDamping={false}
      screenSpacePanning
      minPolarAngle={0.001}
      maxPolarAngle={Math.PI / 2 - 0.025}
    />
  );
}

function ContextLoss({ onLoss }: { onLoss: () => void }) {
  const canvas = useThree((state) => state.gl.domElement);
  useEffect(() => {
    canvas.addEventListener("webglcontextlost", onLoss);
    return () => canvas.removeEventListener("webglcontextlost", onLoss);
  }, [canvas, onLoss]);
  return null;
}

export default function BuildingModelViewer({ scene, equipment, onReturnToPlan }: {
  scene: BuildingScene;
  equipment?: EquipmentLayer;
  onReturnToPlan: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [preset, setPreset] = useState<CameraPreset>({ view: "isometric" });
  const [transparent, setTransparent] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const fullscreen = nativeFullscreen || expanded;
  const [selectedId, setSelectedId] = useState("");
  const equipmentItems = useMemo(() => projectEquipment(scene, equipment), [scene, equipment]);
  const selection = equipmentItems.find((item) => item.id === selectedId);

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
        {contextLost ? "The 3D graphics connection was lost." : "3D graphics are unavailable on this device."}
      </p>
      <BmsButton type="button" variant="secondary" onClick={onReturnToPlan}>Return to 2D plan</BmsButton>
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
            onChange={(event) => setSelectedId(event.target.value)}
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
      <div
        className={fullscreen ? "relative min-h-0 flex-1" : "relative h-[clamp(19rem,60dvh,46rem)]"}
        aria-label="Interactive 3D building model"
      >
        {contextLost ? unavailable : (
          <Canvas
            frameloop="demand"
            dpr={[1, 1.5]}
            camera={{ fov: 42 }}
            fallback={unavailable}
            style={{ touchAction: "none" }}
          >
            <color attach="background" args={["#0b1423"]} />
            <hemisphereLight args={["#ecf6ff", "#475569", 2.2]} />
            <directionalLight position={[6, 11, 5]} intensity={2.0} color="#eff6ff" />
            {scene.floor && <Surface surface={scene.floor} elevation={0} color="#33465e" />}
            {scene.rooms.map((room, index) => (
              <Surface key={`${index}:${room.id}`} surface={room} elevation={0.001} color="#526a83" />
            ))}
            <ModelBoxes boxes={scene.walls} color="#a5bcd0" opacity={transparent ? 0.23 : 1} renderOrder={2} />
            <ModelBoxes boxes={scene.frames} color="#64748b" />
            <ModelBoxes boxes={scene.glazing} color="#64cef5" opacity={0.42} renderOrder={1} />
            {equipmentItems.map((item) => <EquipmentModel key={item.id} item={item}
              selected={item.id === selectedId} onSelect={() => setSelectedId(item.id)} />)}
            <CameraNavigation bounds={scene.bounds} preset={preset} />
            <ContextLoss onLoss={() => setContextLost(true)} />
          </Canvas>
        )}
        {selection && !contextLost && (
          <div role="region" aria-label="Equipment information"
            className="absolute bottom-2 left-2 max-h-[75%] w-72 max-w-[calc(100%-1rem)] overflow-y-auto rounded-xl border border-white/20 bg-slate-950/95 p-3">
            <button type="button" className="float-right ml-2 text-lg leading-none text-slate-200" aria-label="Close equipment information"
              onClick={() => setSelectedId("")}>×</button>
            <EquipmentDetails hvac={selection.hvac} name={selection.name} />
          </div>
        )}
      </div>
      <p className="border-t border-white/10 px-3 py-2 text-xs text-slate-300">
        Drag to orbit. Scroll or pinch to zoom. Right-drag or drag with two fingers to pan.
      </p>
    </div>
  );
}
