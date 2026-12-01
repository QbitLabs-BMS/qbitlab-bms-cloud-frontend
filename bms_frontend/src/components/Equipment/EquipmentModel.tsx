import { useLayoutEffect, useRef } from "react";
import { Box3, Group, Matrix4, Mesh, Object3D, Vector3 } from "three";
import { Html } from "@react-three/drei";
import type { EquipmentSubtype } from "@/utils/hvacEquipment";
import type { ProjectedEquipment } from "./equipmentPlacement";

type Triple = [number, number, number];
const panel = "#525f68";
const shell = "#bac4c8";
const vent = "#273640";
const accent = "#74d1e4";

function Panel({ at, size, color = panel }: { at: Triple; size: Triple; color?: string }) {
  return (
    <mesh position={at}>
      <boxGeometry args={size} />
      <meshStandardMaterial color={color} roughness={0.7} />
    </mesh>
  );
}

function Louvres({ width = 0.8, y = 0.45, z = 0.51 }: { width?: number; y?: number; z?: number }) {
  return (
    <>
      <Panel at={[0, y, z]} size={[width, 0.44, 0.025]} color={vent} />
      {[0.68, 0.82, 0.96, 1.1, 1.24].map((row) =>
        <Panel key={row} at={[0, y * row, z + 0.013]} size={[width * 0.94, 0.031, 0.025]} />)}
    </>
  );
}

function FanAssembly({ face = "front" }: { face?: "front" | "top" }) {
  const top = face === "top";
  return (
    <group position={top ? [0.27, 1.015, 0] : [-0.16, 0.51, 0.51]} rotation-x={top ? 0 : Math.PI / 2}>
      <mesh>
        <cylinderGeometry args={[0.29, 0.29, 0.035, 20]} />
        <meshStandardMaterial color={vent} />
      </mesh>
      <group name="fan-rotor" position-y={0.027}>
        {[0, 1, 2].map((blade) => (
          <group key={blade} rotation-y={blade * Math.PI * 2 / 3}>
            <Panel at={[0.12, 0, 0]} size={[0.23, 0.025, 0.08]} />
          </group>
        ))}
        <Panel at={[0, 0, 0]} size={[0.11, 0.04, 0.11]} color={shell} />
      </group>
    </group>
  );
}

function EquipmentHousing({ subtype }: { subtype: EquipmentSubtype }) {
  switch (subtype) {
    case "AIR_HANDLING_UNIT":
      return <>
        <Panel at={[0, 0.5, 0]} size={[1, 0.88, 1]} color={shell} />
        {[-0.32, 0, 0.32].map((x, index) => <group key={x}>
          <Panel at={[x, 0.52, 0.5]} size={[0.29, 0.72, 0.04]} color={index === 1 ? "#8ba5ae" : panel} />
          <Panel at={[x + 0.09, 0.52, 0.53]} size={[0.022, 0.18, 0.02]} color={accent} />
        </group>)}
        <Panel at={[0, 0.04, 0]} size={[1, 0.08, 1]} />
        <Panel at={[-0.32, 0.98, 0]} size={[0.24, 0.13, 0.65]} />
      </>;
    case "WALL_MOUNTED_AC":
      return <>
        <Panel at={[0, 0.53, 0]} size={[1, 0.9, 0.88]} color="#e8ece8" />
        <Panel at={[0, 0.68, 0.455]} size={[0.96, 0.49, 0.09]} color="#f5f4ee" />
        <Panel at={[0, 0.2, 0.42]} size={[0.88, 0.18, 0.18]} color={vent} />
        <Panel at={[0, 0.2, 0.516]} size={[0.85, 0.036, 0.016]} color={shell} />
        <Panel at={[0.36, 0.67, 0.507]} size={[0.04, 0.052, 0.014]} color={accent} />
      </>;
    case "CEILING_CASSETTE":
      return <>
        <Panel at={[0, 0.5, 0]} size={[0.85, 1, 0.85]} />
        <Panel at={[0, 0.09, 0]} size={[1, 0.19, 1]} color="#e8ece8" />
        <Panel at={[0, 0.065, 0]} size={[0.55, 0.21, 0.55]} color="#85949b" />
        {Array.from({ length: 4 }, (_, side) => (
          <group key={side} rotation-y={side * Math.PI / 2}>
            <Panel at={[0, 0.074, 0.39]} size={[0.57, 0.19, 0.07]} color={vent} />
          </group>
        ))}
      </>;
    case "OUTDOOR_CONDENSER":
      return <>
        <Panel at={[0, 0.53, 0]} size={[1, 0.88, 1]} color={shell} />
        <FanAssembly />
        <group position-x={0.29}><Louvres width={0.26} /></group>
        {[-0.35, 0.35].map((x) => <Panel key={x} at={[x, 0.05, 0]} size={[0.13, 0.1, 0.89]} />)}
      </>;
    case "FAN_COIL_UNIT":
      return <>
        <Panel at={[0, 0.46, 0]} size={[0.86, 0.85, 0.96]} color={shell} />
        <Louvres width={0.72} z={0.49} />
        <Panel at={[0, 0.94, 0]} size={[0.8, 0.12, 0.55]} />
        {[-0.18, 0.18].map((z) => <Panel key={z} at={[0.46, 0.32, z]} size={[0.13, 0.09, 0.09]} color="#ad704c" />)}
      </>;
    case "PACKAGED_UNIT":
      return <>
        <Panel at={[0, 0.51, 0]} size={[1, 0.96, 1]} color={shell} />
        <Panel at={[0, 0.045, 0]} size={[1.025, 0.09, 1.025]} />
        <Panel at={[-0.25, 0.54, 0.51]} size={[0.42, 0.71, 0.035]} />
        <Panel at={[-0.1, 0.54, 0.54]} size={[0.025, 0.16, 0.02]} color={accent} />
        <group position-x={0.25}><Louvres width={0.42} /></group>
        <FanAssembly face="top" />
      </>;
    case "GENERIC":
      return <>
        <Panel at={[0, 0.5, 0]} size={[1, 1, 1]} color="#8da4af" />
        <Panel at={[0, 0.57, 0.51]} size={[0.64, 0.48, 0.035]} />
        <Panel at={[0, 0.57, 0.532]} size={[0.37, 0.08, 0.015]} color={accent} />
      </>;
  }
}

const housingBounds = new Map<EquipmentSubtype, Box3>();

function measureHousing(group: Group) {
  const bounds = new Box3();
  const box = new Box3();
  function visit(object: Object3D, parent: Matrix4) {
    object.updateMatrix();
    const matrix = new Matrix4().multiplyMatrices(parent, object.matrix);
    if (object instanceof Mesh) {
      object.geometry.computeBoundingBox();
      if (object.geometry.boundingBox) bounds.union(box.copy(object.geometry.boundingBox).applyMatrix4(matrix));
    }
    object.children.forEach((child) => visit(child, matrix));
  }
  group.children.forEach((child) => visit(child, new Matrix4()));
  return bounds;
}

function FittedHousing({ subtype }: { subtype: EquipmentSubtype }) {
  const housing = useRef<Group>(null);
  useLayoutEffect(() => {
    const group = housing.current;
    if (!group) return;
    let bounds = housingBounds.get(subtype);
    if (!bounds) {
      bounds = measureHousing(group);
      housingBounds.set(subtype, bounds);
    }
    const size = bounds.getSize(new Vector3());
    const center = bounds.getCenter(new Vector3());
    group.scale.set(1 / size.x, 1 / size.y, 1 / size.z);
    group.position.set(-center.x / size.x, -bounds.min.y / size.y, -center.z / size.z);
    group.updateMatrix();
  }, [subtype]);
  return <group ref={housing}><EquipmentHousing subtype={subtype} /></group>;
}

export default function EquipmentModel({ item, selected, onSelect }: {
  item: ProjectedEquipment;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <group name={`equipment:${item.id}`} position={item.position} rotation-y={item.rotationY}
      onClick={(event) => { event.stopPropagation(); if (event.delta < 5) onSelect(); }}>
      <group scale={item.size}>
        <FittedHousing subtype={item.subtype} />
      </group>
      {selected && <Html position={[0, item.size[1] + 0.12, 0]} center style={{ pointerEvents: "none" }}>
        <span className="whitespace-nowrap rounded-md bg-slate-950/90 px-2 py-1 text-xs text-white">{item.name}</span>
      </Html>}
    </group>
  );
}
