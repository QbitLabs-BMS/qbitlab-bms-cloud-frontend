import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { Html, OrbitControls } from "@react-three/drei";
import { Box3, PerspectiveCamera, Sphere, Vector3, type Camera, type Object3D } from "three";
import { Crosshair, Maximize, Minimize, RotateCcw } from "lucide-react";

import { sensorCapabilities, type RefrigerationDoorType, type RefrigerationEquipment, type RefrigerationPhysicalModel, type RefrigerationShelf, type RefrigerationStorageKind, type SensorCapability } from "@/api/refrigeration";
import type { RefrigerationLiveChannel, RefrigerationTelemetrySnapshot } from "@/hooks/useSiteRefrigerationTelemetry";
import { BmsBadge, BmsButton } from "@/components/UI";
import { alarmPresentation, type AlarmPresentation } from "./alarmPresentation";

type Props = { tenantId: string; siteId: string; operatingMode: "PRODUCTION" | "DEMO"; telemetry: RefrigerationTelemetrySnapshot; onGraphicsFailure: () => void };
type Selection = { equipmentId: string; shelfId?: string };
type Position = [number, number, number];
type GraphicsFailure = "initialization" | "scene" | "context";
export type RefrigerationInspectionMode = "exterior" | "cutaway" | "exploded";
export type RefrigerationCameraPreset = "perspective" | "front" | "top" | "side";
export type ResolvedEquipmentGeometry = {
  physicalModel: RefrigerationPhysicalModel; doorType: RefrigerationDoorType; doorCount: number; size: Position;
  representativeConstruction: boolean; representativeDimensions: boolean; representativeDoors: boolean;
};
export type StoragePlacement = {
  shelf: RefrigerationShelf; kind: RefrigerationStorageKind; position: Position; size: Position; label: string;
  rackGroup?: string; representativeKind: boolean; fullWidthShelf?: boolean;
};

const categoryLabel = { FREEZER: "Freezer", REFRIGERATOR: "Refrigerator", COLD_ROOM: "Cold room" } as const;
const modelLabel: Record<RefrigerationPhysicalModel, string> = {
  UPRIGHT_CABINET: "Upright cabinet", CHEST: "Chest", WALK_IN_ROOM: "Walk-in room",
};
const storageLabel: Record<RefrigerationStorageKind, string> = {
  SHELF: "Shelf", BASKET: "Basket", COMPARTMENT: "Compartment", RACK: "Rack",
};
const representativeSize: Record<RefrigerationPhysicalModel, Position> = {
  UPRIGHT_CABINET: [1.35, 2.25, 0.82], CHEST: [1.85, 0.95, 0.9], WALK_IN_ROOM: [3.8, 2.7, 3.2],
};
const shell = "#718492";
const shellDark = "#20313f";
const trim = "#c2d0d6";
const interior = "#dbe5e9";
const storageColor = "#8ea8b4";
const inactiveStorageColor = "#5b6d78";
const selectedSurface = "#4f46e5";
const selectedOutline = "#f0abfc";
const LABEL_BUDGET = 8;
const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value));
const eligibleShelves = (shelves: readonly RefrigerationShelf[]) => shelves.filter((row) => row.lifecycleStatus !== "DECOMMISSIONED");
const lower = (value: string | null | undefined) => value?.toLowerCase() ?? "";
const cabinetReadings: SensorCapability[] = ["TEMPERATURE", "HUMIDITY", "DOOR_STATE"];
const refrigerantReadings: SensorCapability[] = ["REFRIGERANT_PRESSURE", "REFRIGERANT_LEVEL", "REFRIGERANT_LEAK_STATE"];
const machineryReadings: SensorCapability[] = ["COMPRESSOR_TEMPERATURE", "COMPRESSOR_RUNNING_STATE", "COMPRESSOR_CURRENT", "POWER_SUPPLY_STATE", "DEFROST_STATE"];
type EquipmentLive = {
  cabinet: RefrigerationLiveChannel[];
  byShelf: ReadonlyMap<string, RefrigerationLiveChannel[]>;
  now: number;
  connected: boolean;
  showDetails: boolean;
  equipmentAlarm?: AlarmPresentation;
  shelfAlarms?: ReadonlyMap<string, AlarmPresentation>;
};
const shelfReadings: SensorCapability[] = ["TEMPERATURE", "HUMIDITY"];
const diagnosticReadings: SensorCapability[] = ["BATTERY_LEVEL", "COMMUNICATION_HEALTH"];

function scopedChannels(telemetry: RefrigerationTelemetrySnapshot, tenantId: string, siteId: string, operatingMode: Props["operatingMode"], equipmentId?: string, shelfId?: string) {
  return telemetry.channels.filter((channel) => {
    const row = channel.measurement;
    return row && lower(row.tenantId) === lower(tenantId) && lower(row.siteId) === lower(siteId) && row.operatingMode === operatingMode
      && lower(row.equipmentId) === lower(equipmentId) && lower(row.shelfId) === lower(shelfId);
  });
}

function latest(channels: RefrigerationLiveChannel[], capability: SensorCapability) {
  return channels.filter((channel) => channel.capabilityCode === capability).reduce<RefrigerationLiveChannel | undefined>((best, channel) => {
    if (!channel.measurement) return best;
    if (!best?.measurement) return channel;
    const delta = Date.parse(channel.measurement.observedAt) - Date.parse(best.measurement.observedAt);
    return delta > 0 || (delta === 0 && channel.measurement.eventId.localeCompare(best.measurement.eventId) > 0) ? channel : best;
  }, undefined);
}

function readingValue(channel: RefrigerationLiveChannel | undefined) {
  const row = channel?.measurement;
  if (!row || row.quality !== "VALID") return "Unavailable";
  if (row.numericValue !== null && Number.isFinite(row.numericValue)) return `${row.numericValue}${row.unit ? ` ${row.unit}` : ""}`;
  if (row.booleanValue === null) return "Unavailable";
  switch (channel?.capabilityCode) {
    case "DOOR_STATE": return row.booleanValue ? "Open" : "Closed";
    case "REFRIGERANT_LEAK_STATE": return row.booleanValue ? "Leak detected" : "No leak detected";
    case "COMPRESSOR_RUNNING_STATE": return row.booleanValue ? "Running" : "Stopped";
    case "POWER_SUPPLY_STATE": return row.booleanValue ? "Power available" : "Power unavailable";
    case "DEFROST_STATE": return row.booleanValue ? "Defrost active" : "Defrost inactive";
    case "COMMUNICATION_HEALTH": return row.booleanValue ? "Healthy" : "Communication fault";
    default: return row.booleanValue ? "True" : "False";
  }
}

function readingEvidence(channels: RefrigerationLiveChannel[], capability: SensorCapability) {
  const channel = latest(channels, capability);
  const row = channel?.measurement;
  const lastReceivedAt = channels.filter((item) => item.capabilityCode === capability && item.lastReceivedAt)
    .map((item) => item.lastReceivedAt!).sort().at(-1);
  const historical = Boolean(row && lastReceivedAt && Date.parse(lastReceivedAt) > Date.parse(row.receivedAt));
  return { channel, row, lastReceivedAt, historical, value: readingValue(channel) };
}

// Colors describe reported evidence, not an equipment alarm or temperature setpoint.
function readingColor(capability: SensorCapability, channels: RefrigerationLiveChannel[], connected: boolean) {
  const { row, historical, value } = readingEvidence(channels, capability);
  if (!row || value === "Unavailable") return "#94a3b8";
  if (historical || !connected) return "#fbbf24";
  if (capability === "REFRIGERANT_LEAK_STATE") return row.booleanValue ? "#fb7185" : "#4ade80";
  if (capability === "POWER_SUPPLY_STATE" || capability === "COMMUNICATION_HEALTH") {
    return row.booleanValue ? "#4ade80" : "#fb7185";
  }
  if (capability === "DOOR_STATE") return row.booleanValue ? "#fbbf24" : "#4ade80";
  return "#67e8f9";
}

function freshReading(channels: RefrigerationLiveChannel[], connected: boolean) {
  return connected && channels.some((channel) => {
    const { row, historical, value } = readingEvidence(channels, channel.capabilityCode);
    return row && !historical && value !== "Unavailable";
  });
}

function LiveReading({ capability, channels, now, connected, compact = false }: {
  capability: SensorCapability; channels: RefrigerationLiveChannel[]; now: number; connected: boolean; compact?: boolean;
}) {
  const { row, lastReceivedAt, historical, value } = readingEvidence(channels, capability);
  const color = readingColor(capability, channels, connected);
  const age = row ? Math.max(0, Math.floor((now - Date.parse(row.observedAt)) / 1000)) : undefined;
  const evidence = row ? `${historical || !connected ? "Historical last-valid" : "Latest reported"} · ${row.quality} · age ${age}s` : "No measurement";
  return <div className={compact ? "min-w-0 leading-tight" : "border-b border-white/5 pb-1.5 leading-tight last:border-0 last:pb-0"} title={row
    ? `${evidence}; observed ${row.observedAt}; received ${row.receivedAt}; last received ${lastReceivedAt ?? row.receivedAt}`
    : evidence}>
    <div className={compact ? "flex flex-col gap-0.5" : "flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5"}>
      <dt className="text-[11px] font-medium text-slate-300">{sensorCapabilities[capability].label}</dt>
      <dd className="flex items-center gap-1.5 whitespace-nowrap text-sm font-bold tabular-nums" style={{ color }}>
        <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color, boxShadow: `0 0 8px ${color}` }} />
        {value}
      </dd>
    </div>
    {row && <p className="mt-0.5 whitespace-nowrap text-[10px] text-slate-400">{historical || !connected ? "Historical · " : ""}{row.quality} · age {age}s</p>}
  </div>;
}

// Project the cabinet footprint onto the screen and put detail labels beyond its silhouette.
// This uses screen pixels, rather than a fixed world X offset which overlaps shelves when orbiting.
export function refrigerationCalloutPosition(side: "left" | "right", dimensions: Position) {
  const point = new Vector3();
  return (anchor: Object3D, camera: Camera, size: { width: number; height: number }): [number, number] => {
    const [width, height, depth] = dimensions;
    let left = Infinity;
    let right = -Infinity;
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      point.set(x * width / 2, y * height / 2, z * depth / 2).applyMatrix4(anchor.matrixWorld).project(camera);
      const pixelX = (point.x + 1) * size.width / 2;
      if (Number.isFinite(pixelX)) {
        left = Math.min(left, pixelX);
        right = Math.max(right, pixelX);
      }
    }
    point.setFromMatrixPosition(anchor.matrixWorld).project(camera);
    const centerX = Number.isFinite(point.x) ? (point.x + 1) * size.width / 2 : size.width / 2;
    const centerY = Number.isFinite(point.y) ? (1 - point.y) * size.height / 2 : size.height / 2;
    // The width matches the 224px instrument label. On smaller canvases leave the middle open as far as possible.
    const half = Math.min(112, size.width * 0.21);
    const margin = half + 12;
    const gap = 28;
    const desired = side === "left" ? (Number.isFinite(left) ? left : centerX) - gap - half
      : (Number.isFinite(right) ? right : centerX) + gap + half;
    return [clamp(desired, margin, Math.max(margin, size.width - margin)), clamp(centerY, size.height * 0.29, size.height * 0.71)];
  };
}

function ModelReadings({ label, title, capabilities, channels, live, position, selected = false, compact = false, side, dimensions, alarm }: {
  label: string; title: string; capabilities: SensorCapability[]; channels: RefrigerationLiveChannel[];
  live: EquipmentLive; position: Position; selected?: boolean; compact?: boolean;
  side?: "left" | "right"; dimensions?: Position; alarm?: AlarmPresentation;
}) {
  const calculatePosition = useMemo(() => side && dimensions ? refrigerationCalloutPosition(side, dimensions) : undefined, [side, dimensions]);
  return <Html center position={position} calculatePosition={calculatePosition} style={{ pointerEvents: "none" }}>
    <section aria-label={label} className={`relative rounded-lg border bg-slate-950/95 shadow-[0_8px_24px_rgba(0,0,0,0.42)] ${side ? "w-56 max-w-[42vw] px-3 py-2.5" : "w-max max-w-[90vw] px-2.5 py-1.5"} ${selected ? "border-fuchsia-300/90" : "border-cyan-400/45"}`}>
      {side && <span aria-hidden="true" className={`absolute top-1/2 h-px w-6 bg-cyan-400/70 ${side === "left" ? "left-full" : "right-full"}`} />}
      <p className="mb-1 truncate text-xs font-semibold tracking-wide text-cyan-100" title={title}>{title}</p>
      {alarm && <p className="text-[10px] font-semibold" style={{ color: alarm.color }}>
        {alarm.severity ?? "Unknown"} · {alarm.availability ?? "UNAVAILABLE"}</p>}
      <dl className={compact ? "flex items-start gap-x-4" : "space-y-1.5"}>{capabilities.map((capability) => <LiveReading key={capability}
        capability={capability} channels={channels} now={live.now} connected={live.connected} compact={compact} />)}</dl>
    </section>
  </Html>;
}

export function resolveEquipmentGeometry(equipment: RefrigerationEquipment): ResolvedEquipmentGeometry {
  const configuration = equipment.physicalConfiguration;
  const physicalModel = configuration?.physicalModel ?? "UPRIGHT_CABINET";
  const fallback = representativeSize[physicalModel];
  const defaultDoor: RefrigerationDoorType = physicalModel === "CHEST" ? "TOP_LID" : "SOLID";
  return {
    physicalModel,
    doorType: configuration?.doorType ?? defaultDoor,
    doorCount: configuration?.doorCount ?? 1,
    size: [configuration?.widthMm == null ? fallback[0] : configuration.widthMm / 1000,
      configuration?.heightMm == null ? fallback[1] : configuration.heightMm / 1000,
      configuration?.depthMm == null ? fallback[2] : configuration.depthMm / 1000],
    representativeConstruction: configuration?.physicalModel == null,
    representativeDimensions: configuration?.widthMm == null || configuration?.heightMm == null || configuration?.depthMm == null,
    representativeDoors: configuration?.doorType == null || configuration?.doorCount == null,
  };
}

function storageSort(left: RefrigerationShelf, right: RefrigerationShelf) {
  return (left.storageConfiguration?.rackGroup ?? "").localeCompare(right.storageConfiguration?.rackGroup ?? "", undefined, { numeric: true })
    || (left.storageConfiguration?.storagePosition ?? "").localeCompare(right.storageConfiguration?.storagePosition ?? "", undefined, { numeric: true })
    || left.displayName.localeCompare(right.displayName, undefined, { numeric: true }) || left.shelfId.localeCompare(right.shelfId);
}

export function resolveStorageLayout(equipment: RefrigerationEquipment, shelves: readonly RefrigerationShelf[]): StoragePlacement[] {
  const geometry = resolveEquipmentGeometry(equipment);
  const [width, height, depth] = geometry.size;
  const sorted = [...eligibleShelves(shelves)].sort(storageSort);
  const count = sorted.length;
  if (!count) return [];
  const make = (shelf: RefrigerationShelf, position: Position, size: Position, fullWidthShelf = false): StoragePlacement => ({
    shelf, kind: shelf.storageConfiguration?.storageKind ?? "SHELF", position, size,
    label: shelf.storageConfiguration?.storagePosition ?? shelf.displayName,
    rackGroup: shelf.storageConfiguration?.rackGroup ?? undefined,
    representativeKind: shelf.storageConfiguration?.storageKind == null,
    fullWidthShelf,
  });
  if (geometry.physicalModel === "CHEST") {
    const columns = Math.max(1, Math.ceil(Math.sqrt(count * Math.max(width / Math.max(depth, 0.001), 0.25))));
    const rows = Math.ceil(count / columns);
    const cellWidth = width * 0.82 / columns;
    const cellDepth = depth * 0.72 / rows;
    return sorted.map((shelf, index) => make(shelf, [
      -width * 0.41 + cellWidth * (index % columns + 0.5), height * 0.48,
      -depth * 0.36 + cellDepth * (Math.floor(index / columns) + 0.5),
    ], [cellWidth * 0.88, height * 0.48, cellDepth * 0.86]));
  }
  if (geometry.physicalModel === "WALK_IN_ROOM") {
    const groups: RefrigerationShelf[][] = [];
    for (const shelf of sorted) {
      const key = shelf.storageConfiguration?.rackGroup ?? `__${shelf.shelfId}`;
      const previous = groups.at(-1);
      const previousKey = previous?.[0]?.storageConfiguration?.rackGroup ?? (previous ? `__${previous[0].shelfId}` : undefined);
      if (!previous || key !== previousKey) groups.push([shelf]); else previous.push(shelf);
    }
    const result: StoragePlacement[] = [];
    groups.forEach((group, groupIndex) => {
      const wall = groupIndex % 3;
      const bay = Math.floor(groupIndex / 3);
      const tiers = Math.max(1, Math.ceil(Math.sqrt(group.length)));
      const columns = Math.ceil(group.length / tiers);
      group.forEach((shelf, index) => {
        const tier = index % tiers;
        const column = Math.floor(index / tiers);
        const storageHeight = height * 0.72 / tiers;
        const alongWidth = width * 0.72 / columns;
        const alongDepth = depth * 0.62 / columns;
        if (wall === 0) result.push(make(shelf, [
          -width * 0.36 + alongWidth * (column + 0.5), storageHeight * (tier + 0.5) + height * 0.08,
          -depth * 0.39 + Math.min(bay, 2) * depth * 0.04,
        ], [alongWidth * 0.82, storageHeight * 0.76, depth * 0.18]));
        else {
          const side = wall === 1 ? -1 : 1;
          result.push(make(shelf, [
            side * (width * 0.39 - Math.min(bay, 2) * width * 0.035), storageHeight * (tier + 0.5) + height * 0.08,
            -depth * 0.31 + alongDepth * (column + 0.5),
          ], [width * 0.18, storageHeight * 0.76, alongDepth * 0.82]));
        }
      });
    });
    return result;
  }
  const standardShelves = sorted.filter((shelf) => !shelf.storageConfiguration?.rackGroup
    && (shelf.storageConfiguration?.storageKind == null || shelf.storageConfiguration.storageKind === "SHELF"));
  const specialStorage = sorted.filter((shelf) => !standardShelves.includes(shelf));
  const result: StoragePlacement[] = [];
  if (standardShelves.length) {
    const lower = specialStorage.length ? height * 0.43 : height * 0.13;
    const upper = height * 0.88;
    const step = (upper - lower) / Math.max(standardShelves.length, 1);
    const shelfThickness = clamp(Math.min(width, depth) * 0.035, 0.012, 0.04);
    standardShelves.forEach((shelf, index) => result.push(make(shelf, [0, lower + step * (index + 0.5), depth * 0.01],
      [width * 0.82, shelfThickness, depth * 0.72], true)));
  }
  if (specialStorage.length) {
    const zoneBottom = height * 0.1;
    const zoneTop = standardShelves.length ? height * 0.36 : height * 0.89;
    const zoneHeight = zoneTop - zoneBottom;
    const columns = Math.max(1, Math.ceil(Math.sqrt(specialStorage.length * Math.max(width / Math.max(zoneHeight, 0.001), 0.2))));
    const rows = Math.ceil(specialStorage.length / columns);
    const cellWidth = width * 0.76 / columns;
    const cellHeight = zoneHeight / rows;
    specialStorage.forEach((shelf, index) => result.push(make(shelf, [
      -width * 0.38 + cellWidth * (index % columns + 0.5), zoneBottom + cellHeight * (Math.floor(index / columns) + 0.5), depth * 0.02,
    ], [cellWidth * 0.88, cellHeight * 0.72, depth * 0.68])));
  }
  return result;
}

export function refrigerationEquipmentPositions(equipmentOrCount: readonly RefrigerationEquipment[] | number): Position[] {
  if (typeof equipmentOrCount === "number") {
    const columns = Math.max(1, Math.ceil(Math.sqrt(equipmentOrCount)));
    return Array.from({ length: equipmentOrCount }, (_, index) => [(index % columns) * 5.2, 0, Math.floor(index / columns) * 4.6]);
  }
  const equipment = equipmentOrCount;
  if (!equipment.length) return [];
  const columns = Math.max(1, Math.ceil(Math.sqrt(equipment.length)));
  const rows = Math.ceil(equipment.length / columns);
  const columnWidths = Array.from({ length: columns }, () => 0);
  const rowDepths = Array.from({ length: rows }, () => 0);
  equipment.forEach((row, index) => {
    const size = resolveEquipmentGeometry(row).size;
    columnWidths[index % columns] = Math.max(columnWidths[index % columns], size[0]);
    rowDepths[Math.floor(index / columns)] = Math.max(rowDepths[Math.floor(index / columns)], size[2]);
  });
  const gapX = clamp(Math.max(...columnWidths) * 0.25, 0.8, 4);
  const gapZ = clamp(Math.max(...rowDepths) * 0.25, 0.8, 4);
  return equipment.map((_, index) => [
    columnWidths.slice(0, index % columns).reduce((sum, value) => sum + value, 0) + index % columns * gapX, 0,
    rowDepths.slice(0, Math.floor(index / columns)).reduce((sum, value) => sum + value, 0) + Math.floor(index / columns) * gapZ,
  ]);
}

function Panel({ position, scale, color = shell, transparent = false, opacity = 1, emissive, renderOrder = 0, glow = false }: {
  position: Position; scale: Position; color?: string; transparent?: boolean; opacity?: number; emissive?: string; renderOrder?: number; glow?: boolean;
}) {
  return <mesh position={position} scale={scale} castShadow receiveShadow renderOrder={renderOrder}><boxGeometry />
    <meshStandardMaterial color={color} roughness={transparent ? 0.16 : 0.52} metalness={transparent ? 0.08 : 0.28}
      transparent={transparent} opacity={opacity} depthWrite={!transparent} emissive={emissive ?? "#000000"}
      emissiveIntensity={emissive ? (glow ? 1.8 : 0.4) : 0} toneMapped={!glow} />
  </mesh>;
}

function SelectionOutline({ size }: { size: Position }) {
  return <mesh scale={[size[0] * 1.045, size[1] * 1.08, size[2] * 1.045]}><boxGeometry />
    <meshBasicMaterial color={selectedOutline} wireframe toneMapped={false} /></mesh>;
}

function Fan({ position, radius }: { position: Position; radius: number }) {
  return <group position={position} rotation-x={Math.PI / 2}><mesh castShadow>
    <cylinderGeometry args={[radius, radius, radius * 0.2, 20]} /><meshStandardMaterial color="#17232d" roughness={0.72} metalness={0.38} />
  </mesh>{[0, 1, 2, 3, 4].map((blade) => <group key={blade} rotation-y={blade * Math.PI * 2 / 5}>
    <Panel position={[radius * 0.5, radius * 0.16, 0]} scale={[radius * 0.8, radius * 0.1, radius * 0.28]} color="#738996" />
  </group>)}</group>;
}

function Doors({ geometry, mode, thickness, open }: { geometry: ResolvedEquipmentGeometry; mode: RefrigerationInspectionMode; thickness: number; open?: boolean }) {
  const [width, height, depth] = geometry.size;
  if (mode === "cutaway") return null;
  const exploded = mode === "exploded";
  const transparent = geometry.doorType === "GLASS" || exploded;
  const opacity = exploded ? 0.2 : geometry.doorType === "GLASS" ? 0.3 : 1;
  const color = geometry.doorType === "GLASS" ? "#7bc4da" : geometry.doorType === "SOLID" ? shell : "#91b8c4";
  if (geometry.doorType === "TOP_LID") {
    const panelWidth = width * 0.94 / geometry.doorCount;
    return <>{Array.from({ length: geometry.doorCount }, (_, index) => <Panel key={index}
      position={[-width * 0.47 + panelWidth * (index + 0.5), height + (exploded ? height * 0.18 : thickness) + (open ? height * 0.16 : 0), open ? -depth * 0.18 : 0]}
      scale={[panelWidth * 0.96, thickness, depth * 0.94]} color={color} transparent={transparent} opacity={opacity} />)}</>;
  }
  const panelStep = width * 0.9 / geometry.doorCount;
  const panelWidth = panelStep * (geometry.doorType === "SLIDING" ? 1.08 : 1);
  return <>{Array.from({ length: geometry.doorCount }, (_, index) => <group key={index}
    position-x={open && geometry.doorType === "SLIDING" ? panelStep * 0.5 : 0}
    position-z={open && geometry.doorType !== "SLIDING" ? depth * 0.3 : 0}>
    <Panel position={[-width * 0.45 + panelStep * (index + 0.5), height * 0.52,
      depth * 0.5 + thickness * (geometry.doorType === "SLIDING" ? index % 2 + 1 : 1) + (exploded ? depth * 0.3 : 0)]}
      scale={[panelWidth * 0.97, height * 0.88, thickness]} color={color} transparent={transparent} opacity={opacity}
      renderOrder={geometry.doorType === "GLASS" ? 2 : 0} />
    <Panel position={[-width * 0.45 + panelStep * (index + 0.78), height * 0.52, depth * 0.5 + thickness * 2.4 + (exploded ? depth * 0.3 : 0)]}
      scale={[Math.min(thickness * 0.45, panelWidth * 0.08), height * 0.28, thickness * 0.7]} color={trim} />
  </group>)}</>;
}

function EquipmentHousing({ geometry, mode, doorOpen }: { geometry: ResolvedEquipmentGeometry; mode: RefrigerationInspectionMode; doorOpen?: boolean }) {
  const [width, height, depth] = geometry.size;
  const minimum = Math.min(width, height, depth);
  const thickness = clamp(minimum * 0.045, minimum * 0.008, Math.max(minimum * 0.12, 0.0001));
  const faded = mode === "exploded";
  const panel = (position: Position, scale: Position, color = shell) => <Panel position={position} scale={scale} color={color} transparent={faded} opacity={faded ? 0.28 : 1} />;
  if (geometry.physicalModel === "CHEST") return <>
    {panel([-width / 2 + thickness / 2, height / 2, 0], [thickness, height, depth])}
    {panel([width / 2 - thickness / 2, height / 2, 0], [thickness, height, depth])}
    {panel([0, height / 2, -depth / 2 + thickness / 2], [width, height, thickness])}
    {panel([0, thickness / 2, 0], [width, thickness, depth], shellDark)}
    {panel([0, height * 0.44, depth / 2 - thickness / 2], [width * 0.96, height * 0.76, thickness], "#526978")}
    {panel([0, height * 0.88, 0], [width, thickness * 1.6, depth], trim)}
    <Doors geometry={geometry} mode={mode} thickness={thickness} open={doorOpen} />
  </>;
  if (geometry.physicalModel === "WALK_IN_ROOM") {
    const fanRadius = Math.max(Math.min(width, height) * 0.085, thickness * 2);
    return <>
      {panel([-width / 2 + thickness / 2, height / 2, 0], [thickness, height, depth], "#899aa4")}
      {mode === "exterior" && panel([width / 2 - thickness / 2, height / 2, 0], [thickness, height, depth], "#899aa4")}
      {panel([0, height - thickness / 2, 0], [width, thickness, depth], trim)}
      {panel([0, thickness / 2, 0], [width, thickness, depth], shellDark)}
      {panel([0, height / 2, -depth / 2 + thickness / 2], [width, height, thickness], interior)}
      <group position={[width * 0.27, height * 0.82, -depth * 0.43]}><Panel position={[0, 0, 0]} scale={[fanRadius * 3.8, fanRadius * 2.5, thickness * 3]} color="#607784" />
        <Fan position={[0, 0, thickness * 2]} radius={fanRadius} /></group>
      <Doors geometry={geometry} mode={mode} thickness={thickness} open={doorOpen} />
    </>;
  }
  return <>
    {panel([-width / 2 + thickness / 2, height / 2, 0], [thickness, height, depth])}
    {panel([width / 2 - thickness / 2, height / 2, 0], [thickness, height, depth])}
    {panel([0, height - thickness / 2, 0], [width, thickness, depth], trim)}
    {panel([0, thickness / 2, 0], [width, thickness, depth], shellDark)}
    {panel([0, height / 2, -depth / 2 + thickness / 2], [width, height, thickness], interior)}
    {panel([0, height * 0.08, depth / 2 + thickness], [width * 0.84, height * 0.1, thickness * 1.5], shellDark)}
    <Doors geometry={geometry} mode={mode} thickness={thickness} open={doorOpen} />
  </>;
}

function StorageShape({ placement, selected }: { placement: StoragePlacement; selected: boolean }) {
  const [width, height, depth] = placement.size;
  const color = selected ? selectedSurface : placement.shelf.lifecycleStatus === "ACTIVE" ? storageColor : inactiveStorageColor;
  const thin = placement.fullWidthShelf ? height : Math.max(Math.min(width, height, depth) * 0.06, 0.00005);
  return <>
    {placement.kind === "SHELF" && <><Panel position={[0, 0, 0]} scale={[width, thin, depth]} color={color} emissive={selected ? selectedSurface : undefined} />
      <Panel position={[0, thin * 1.2, depth / 2]} scale={[width, thin * 1.8, thin]} color={selected ? selectedOutline : trim} /></>}
    {placement.kind === "BASKET" && <><Panel position={[0, -height * 0.34, 0]} scale={[width, thin, depth]} color={color} emissive={selected ? selectedSurface : undefined} />
      <Panel position={[-width / 2, 0, 0]} scale={[thin, height * 0.68, depth]} color={color} /><Panel position={[width / 2, 0, 0]} scale={[thin, height * 0.68, depth]} color={color} />
      <Panel position={[0, 0, -depth / 2]} scale={[width, height * 0.68, thin]} color={color} /></>}
    {placement.kind === "COMPARTMENT" && <><Panel position={[0, 0, 0]} scale={[width, height * 0.82, depth]} color={color} transparent opacity={selected ? 0.82 : 0.62} emissive={selected ? selectedSurface : undefined} />
      <Panel position={[0, 0, depth / 2]} scale={[thin, height * 0.72, thin]} color={selected ? selectedOutline : trim} /></>}
    {placement.kind === "RACK" && <><Panel position={[0, -height * 0.34, 0]} scale={[width, thin, depth]} color={color} emissive={selected ? selectedSurface : undefined} />
      {([-1, 1] as const).flatMap((x) => ([-1, 1] as const).map((z) => <Panel key={`${x}:${z}`} position={[x * width / 2, 0, z * depth / 2]} scale={[thin, height, thin]} color={color} />))}
      <Panel position={[0, height * 0.05, 0]} scale={[width, thin, depth]} color={color} /></>}
    {selected && <SelectionOutline size={placement.size} />}
  </>;
}

function StorageIllumination({ placement, color, clearance }: {
  placement: StoragePlacement; color: string; clearance: number;
}) {
  const [width, height, depth] = placement.size;
  const surface = placement.fullWidthShelf ? height / 2 : placement.kind === "SHELF" ? height * 0.03 : -height * 0.3;
  const span = Math.max(clearance - surface, 0.001);
  const overhead = surface + span * 0.88;
  const radius = Math.max(span * 1.35, depth * 0.85, width * 0.65);
  const intensity = radius * radius * 14;
  const available = color !== "#64748b";
  return <group name="storage-illumination">
    <pointLight name="compartment-light-left" position={[-width * 0.24, overhead, depth * 0.12]}
      color={color} intensity={available ? intensity : intensity * 0.12} distance={radius} decay={2} />
    <pointLight name="compartment-light-right" position={[width * 0.24, overhead, depth * 0.12]}
      color={color} intensity={available ? intensity : intensity * 0.12} distance={radius} decay={2} />
  </group>;
}

function StorageMeshes({ equipment, shelves, selected, mode, live, onSelect }: {
  equipment: RefrigerationEquipment; shelves: readonly RefrigerationShelf[]; selected?: string; mode: RefrigerationInspectionMode;
  live?: EquipmentLive; onSelect: (shelfId: string) => void;
}) {
  const placements = useMemo(() => resolveStorageLayout(equipment, shelves), [equipment, shelves]);
  const geometry = resolveEquipmentGeometry(equipment);
  if (mode === "exterior" && geometry.doorType !== "GLASS") return null;
  return <>{placements.map((placement, index) => {
    const isSelected = selected === placement.shelf.shelfId;
    const offset: Position = mode === "exploded" ? [placement.position[0] * 0.22,
      (index - (placements.length - 1) / 2) * Math.max(geometry.size[1] * 0.035, 0.015), geometry.size[2] * (0.48 + index % 3 * 0.09)] : [0, 0, 0];
    const showLive = Boolean(live?.showDetails);
    const showLabel = (mode !== "exterior" || showLive) && (isSelected || placements.length <= LABEL_BUDGET
      || index % Math.ceil(placements.length / LABEL_BUDGET) === 0);
    const channels = live?.byShelf.get(lower(placement.shelf.shelfId)) ?? [];
    const [, height, depth] = placement.size;
    const lightColor = live?.shelfAlarms?.get(lower(placement.shelf.shelfId))?.color ?? "#64748b";
    // Find the underside of the next overlapping storage tier, not slab thickness.
    const above = placements.filter((other) => other.position[1] > placement.position[1]
      && Math.abs(other.position[0] - placement.position[0]) < (other.size[0] + placement.size[0]) / 2
      && Math.abs(other.position[2] - placement.position[2]) < (other.size[2] + placement.size[2]) / 2);
    const ceiling = Math.min(geometry.size[1] * 0.95, ...above.map((other) => other.position[1] - other.size[1] / 2));
    const clearance = placement.fullWidthShelf
      ? Math.max(height, ceiling - placement.position[1])
      : Math.max(height * 0.5, Math.min(ceiling - placement.position[1], height * 0.65));
    return <group key={placement.shelf.shelfId} name={`shelf:${placement.shelf.shelfId}`}
      position={[placement.position[0] + offset[0], placement.position[1] + offset[1], placement.position[2] + offset[2]]}
      userData={{ shelfId: placement.shelf.shelfId, stableKey: placement.shelf.shelfId, storageKind: placement.kind, rackGroup: placement.rackGroup, storagePosition: placement.label }}
      onClick={(event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); if (event.delta < 5) onSelect(placement.shelf.shelfId); }}>
      <StorageShape placement={placement} selected={isSelected} />
      {live?.showDetails && (isSelected || index < LABEL_BUDGET) && <StorageIllumination placement={placement} color={lightColor}
        clearance={clearance} />}
      {showLabel && live?.showDetails ? <ModelReadings label={`${equipment.displayName} storage ${placement.label} live measurements`}
        title={placement.label + (placement.rackGroup ? ` · Rack ${placement.rackGroup}` : "")}
        alarm={live.shelfAlarms?.get(lower(placement.shelf.shelfId))}
        capabilities={shelfReadings} channels={channels} live={live} selected={isSelected} compact
        position={[0, Math.max(height * 0.62, geometry.size[1] * 0.018), depth * 0.58]} />
        : showLabel && <Html center position={[0, Math.max(placement.size[1] * 0.62, 0.035), placement.size[2] * 0.54]}
        distanceFactor={2.25} style={{ pointerEvents: "none" }}>
        <div className={`max-w-28 truncate whitespace-nowrap rounded border px-1.5 py-0.5 text-[9px] font-semibold leading-none shadow-md backdrop-blur-sm ${isSelected
          ? "border-fuchsia-200 bg-indigo-950/95 text-fuchsia-100" : "border-white/20 bg-slate-950/80 text-slate-100"}`}>
          {placement.label}{placement.rackGroup ? ` · Rack ${placement.rackGroup}` : ""}
        </div></Html>}
    </group>;
  })}</>;
}

export function RefrigerationEquipmentModel({ equipment, shelves, position, selection, mode = "exterior", doorOpen, live, onSelect }: {
  equipment: RefrigerationEquipment; shelves: readonly RefrigerationShelf[]; position: Position; selection?: Selection;
  mode?: RefrigerationInspectionMode; doorOpen?: boolean; live?: EquipmentLive; onSelect: (selection: Selection) => void;
}) {
  const selected = selection?.equipmentId === equipment.equipmentId;
  const geometry = resolveEquipmentGeometry(equipment);
  return <group name={`equipment:${equipment.equipmentId}`} position={position}
    userData={{ category: equipment.category, physicalModel: geometry.physicalModel, equipmentId: equipment.equipmentId,
      representativeConstruction: geometry.representativeConstruction, representativeDimensions: geometry.representativeDimensions }}
    onClick={(event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); if (event.delta < 5) onSelect({ equipmentId: equipment.equipmentId }); }}>
    <EquipmentHousing geometry={geometry} mode={mode} doorOpen={doorOpen} />
    {live && <>
      <ModelReadings label={`${equipment.displayName} live measurements`} title={equipment.displayName}
        capabilities={cabinetReadings} channels={live.cabinet} live={live} compact alarm={live.equipmentAlarm}
        position={[0, geometry.size[1] * 1.10, geometry.size[2] * 0.55]} selected={selected} />
      {live.showDetails && <>
        <ModelReadings label={`${equipment.displayName} refrigerant readings`} title="Refrigerant"
          capabilities={refrigerantReadings} channels={live.cabinet} live={live}
          position={[0, geometry.size[1] * 0.5, 0]} side="left" dimensions={geometry.size} />
        <ModelReadings label={`${equipment.displayName} machinery readings`} title="Compressor and power"
          capabilities={machineryReadings} channels={live.cabinet} live={live}
          position={[0, geometry.size[1] * 0.5, 0]} side="right" dimensions={geometry.size} />
      </>}
    </>}
    <StorageMeshes equipment={equipment} shelves={shelves} mode={mode} live={live} selected={selected ? selection?.shelfId : undefined}
      onSelect={(shelfId) => onSelect({ equipmentId: equipment.equipmentId, shelfId })} />
    {selected && !selection?.shelfId && <Panel position={[0, Math.max(geometry.size[1] * 0.006, 0.0001), 0]}
      scale={[geometry.size[0] * 1.04, Math.max(geometry.size[1] * 0.012, 0.0002), geometry.size[2] * 1.04]} color={selectedOutline} emissive={selectedOutline} />}
  </group>;
}

type CameraCommand = { revision: number; preset: RefrigerationCameraPreset; scope: "all" | "selection" | "storage" };
function CameraRig({ equipment, shelves, positions, selection, command, mode }: {
  equipment: readonly RefrigerationEquipment[]; shelves: Readonly<Record<string, RefrigerationShelf[]>>; positions: readonly Position[];
  selection?: Selection; command: CameraCommand; mode: RefrigerationInspectionMode;
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    if (!(camera instanceof PerspectiveCamera) || !controls.current || !equipment.length) return;
    const selectedIndex = equipment.findIndex((row) => row.equipmentId === selection?.equipmentId);
    const selectedEquipment = selectedIndex >= 0 ? equipment[selectedIndex] : undefined;
    const selectedPosition = selectedIndex >= 0 ? positions[selectedIndex] : undefined;
    const bounds = new Box3();
    const start = new Vector3();
    const end = new Vector3();
    if (command.scope === "storage" && selectedEquipment && selectedPosition && selection?.shelfId) {
      const placements = resolveStorageLayout(selectedEquipment, shelves[selectedEquipment.equipmentId.toLowerCase()] ?? []);
      const placementIndex = placements.findIndex((row) => row.shelf.shelfId === selection.shelfId);
      const placement = placements[placementIndex];
      if (placement) {
        const geometry = resolveEquipmentGeometry(selectedEquipment);
        const explodedOffset = mode === "exploded" ? new Vector3(
          placement.position[0] * 0.22,
          (placementIndex - (placements.length - 1) / 2) * Math.max(geometry.size[1] * 0.035, 0.015),
          geometry.size[2] * (0.48 + placementIndex % 3 * 0.09),
        ) : new Vector3();
        const center = new Vector3(selectedPosition[0] + placement.position[0], placement.position[1], selectedPosition[2] + placement.position[2]).add(explodedOffset);
        start.copy(center).sub(new Vector3(...placement.size).multiplyScalar(0.65));
        end.copy(center).add(new Vector3(...placement.size).multiplyScalar(0.65));
        bounds.expandByPoint(start).expandByPoint(end);
      }
    }
    if (bounds.isEmpty()) equipment.forEach((row, index) => {
      if (command.scope !== "all" && selectedIndex >= 0 && index !== selectedIndex) return;
      const position = positions[index];
      if (!position) return;
      const size = resolveEquipmentGeometry(row).size;
      start.set(position[0] - size[0] / 2, 0, position[2] - size[2] / 2);
      end.set(position[0] + size[0] / 2, size[1] * 1.17, position[2] + size[2] / 2);
      bounds.expandByPoint(start).expandByPoint(end);
    });
    const sphere = bounds.getBoundingSphere(new Sphere());
    const radius = Math.max(0.08, sphere.radius);
    const direction = command.preset === "front" ? new Vector3(0, 0.08, 1) : command.preset === "side" ? new Vector3(1, 0.08, 0)
      : command.preset === "top" ? new Vector3(0.001, 1, 0.001) : new Vector3(0.64, 0.45, 2.25);
    controls.current.target.copy(sphere.center);
    camera.position.copy(sphere.center).add(direction.normalize().multiplyScalar(radius * (command.scope === "storage" ? 3.1 : 3.35)));
    camera.near = Math.max(0.0001, radius / 150);
    camera.far = Math.max(100, radius * 25);
    camera.updateProjectionMatrix();
    controls.current.minDistance = radius * 0.35;
    controls.current.maxDistance = Math.max(radius * 10, 2);
    controls.current.update();
    invalidate();
  }, [camera, command, equipment, invalidate, mode, positions, selection, shelves]);
  return <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.16} minPolarAngle={0.01} maxPolarAngle={Math.PI / 2} screenSpacePanning />;
}

function ContextGuard({ onFailure }: { onFailure: (reason: GraphicsFailure) => void }) {
  const canvas = useThree((state) => state.gl.domElement);
  useEffect(() => {
    const lost = (event: Event) => { event.preventDefault(); console.error("[Refrigeration 3D] WebGL context lost."); onFailure("context"); };
    canvas.addEventListener("webglcontextlost", lost);
    return () => canvas.removeEventListener("webglcontextlost", lost);
  }, [canvas, onFailure]);
  return null;
}
class GraphicsBoundary extends Component<{ children: ReactNode; onFailure: (reason: GraphicsFailure) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error("[Refrigeration 3D] Scene rendering failed.", error); this.props.onFailure("scene"); }
  render() { return this.state.failed ? null : this.props.children; }
}
function FailureSignal({ onFailure }: { onFailure: (reason: GraphicsFailure) => void }) {
  useEffect(() => { console.error("[Refrigeration 3D] WebGL2 initialization is unavailable."); onFailure("initialization"); }, [onFailure]);
  return <div className="grid h-full place-content-center text-sm text-slate-300" role="status">Checking 3D graphics…</div>;
}
export function hasRefrigerationWebGLSupport() {
  try {
    const context = document.createElement("canvas").getContext("webgl2");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch (error) { console.error("[Refrigeration 3D] WebGL2 capability check failed.", error); return false; }
}

export function RefrigerationThreeView({ tenantId, siteId, operatingMode, telemetry, onGraphicsFailure }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection>();
  const [mode, setMode] = useState<RefrigerationInspectionMode>("exterior");
  const [cameraCommand, setCameraCommand] = useState<CameraCommand>({ revision: 0, preset: "perspective", scope: "all" });
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [graphicsAvailable] = useState(hasRefrigerationWebGLSupport);
  const positions = useMemo(() => refrigerationEquipmentPositions(telemetry.equipment), [telemetry.equipment]);
  const selectedEquipment = telemetry.equipment.find((row) => row.equipmentId === selection?.equipmentId);
  const selectedShelves = selectedEquipment ? eligibleShelves(telemetry.shelves[selectedEquipment.equipmentId.toLowerCase()] ?? []) : [];
  const selectedShelf = selectedShelves.find((row) => row.shelfId === selection?.shelfId);
  const selectedGeometry = selectedEquipment ? resolveEquipmentGeometry(selectedEquipment) : undefined;

  const diagnosticChannels = telemetry.channels.filter((channel) => diagnosticReadings.includes(channel.capabilityCode)
    && (!channel.measurement || (lower(channel.measurement.tenantId) === lower(tenantId)
      && lower(channel.measurement.siteId) === lower(siteId) && channel.measurement.operatingMode === operatingMode
      && channel.measurement.equipmentId === null && channel.measurement.shelfId === null)));
  const inspectedEquipment = selectedEquipment ?? (telemetry.equipment.length === 1 ? telemetry.equipment[0] : undefined);
  const reducedLabels = Boolean(inspectedEquipment && (mode !== "exterior" || resolveEquipmentGeometry(inspectedEquipment).doorType === "GLASS")
    && eligibleShelves(telemetry.shelves[lower(inspectedEquipment.equipmentId)] ?? []).length > LABEL_BUDGET);

  useEffect(() => {
    setSelection(undefined); setMode("exterior");
    setCameraCommand((current) => ({ revision: current.revision + 1, preset: "perspective", scope: "all" }));
  }, [tenantId, siteId, operatingMode]);
  useEffect(() => {
    if (!selection) return;
    const equipment = telemetry.equipment.find((row) => row.equipmentId === selection.equipmentId);
    if (!equipment) { setSelection(undefined); return; }
    const shelves = eligibleShelves(telemetry.shelves[equipment.equipmentId.toLowerCase()] ?? []);
    if (selection.shelfId && !shelves.some((row) => row.shelfId === selection.shelfId)) setSelection({ equipmentId: equipment.equipmentId });
  }, [selection, telemetry.equipment, telemetry.shelves]);
  useEffect(() => {
    const update = () => setNativeFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", update); return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close);
  }, [expanded]);

  const fail = useCallback((_reason: GraphicsFailure) => onGraphicsFailure(), [onGraphicsFailure]);
  const selectStorage = (equipmentId: string, shelfId: string) => { setSelection({ equipmentId, shelfId }); if (mode === "exterior") setMode("cutaway"); };
  const commandCamera = (preset: RefrigerationCameraPreset, scope: CameraCommand["scope"] = "selection") => {
    setCameraCommand((current) => ({ revision: current.revision + 1, preset, scope }));
  };
  async function toggleFullscreen() {
    if (expanded) { setExpanded(false); return; }
    if (nativeFullscreen) { await document.exitFullscreen().catch(() => undefined); return; }
    try { if (document.fullscreenEnabled && container.current?.requestFullscreen) { await container.current.requestFullscreen(); return; } } catch { /* Use in-page fullscreen. */ }
    setExpanded(true);
  }
  const fullscreen = nativeFullscreen || expanded;
  return <div ref={container} className={`overflow-hidden border border-white/10 bg-slate-950 shadow-[0_18px_60px_rgba(0,0,0,0.35)] ${expanded ? "fixed inset-0 z-[100]" : "rounded-2xl"}`}>
    <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-slate-900/95 p-3">
      <div className="mr-auto min-w-0"><p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Refrigeration digital twin</p>
        <p className="truncate text-sm text-slate-300">Recorded construction where available · representative storage placement</p></div>
      <select aria-label="Select refrigeration equipment" value={selection?.equipmentId ?? ""}
        onChange={(event) => setSelection(event.target.value ? { equipmentId: event.target.value } : undefined)}
        className="max-w-60 rounded-lg border border-white/20 bg-slate-950 px-2 py-1.5 text-sm text-slate-100">
        <option value="">All equipment</option>{telemetry.equipment.map((row) => <option key={row.equipmentId} value={row.equipmentId}>{row.displayName}</option>)}
      </select>
      <div role="group" aria-label="3D inspection mode" className="flex rounded-lg border border-white/10 bg-slate-950 p-0.5">
        {(["exterior", "cutaway", "exploded"] as const).map((value) => <BmsButton key={value} type="button" size="sm" variant={mode === value ? "primary" : "ghost"}
          aria-pressed={mode === value} onClick={() => setMode(value)}>{value[0].toUpperCase() + value.slice(1)}</BmsButton>)}
      </div>
      <BmsButton type="button" size="sm" variant="secondary" onClick={() => commandCamera("perspective", "all")}><RotateCcw className="h-4 w-4" /> Reset camera</BmsButton>
      <BmsButton type="button" size="sm" variant="secondary" onClick={() => void toggleFullscreen()}>
        {fullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}{fullscreen ? "Exit full screen" : "Full screen"}
      </BmsButton>
    </div>
    <div className="flex flex-wrap gap-2 border-b border-white/10 bg-slate-900/80 px-3 py-2" role="group" aria-label="3D camera presets">
      {(["front", "top", "side", "perspective"] as const).map((preset) => <BmsButton key={preset} type="button" size="sm"
        variant={cameraCommand.preset === preset && cameraCommand.scope !== "storage" ? "primary" : "ghost"} onClick={() => commandCamera(preset)}>
        {preset[0].toUpperCase() + preset.slice(1)}</BmsButton>)}
      <BmsButton type="button" size="sm" variant="secondary" disabled={!selectedShelf} onClick={() => commandCamera("perspective", "storage")}>
        <Crosshair className="h-4 w-4" /> Focus selected</BmsButton>
    </div>
    <div className={fullscreen ? "flex h-[calc(100dvh-10rem)] min-h-0 flex-col" : "flex min-h-0 flex-col"}>
      <div className={fullscreen ? "relative min-h-80 flex-1" : "relative h-[clamp(28rem,72dvh,54rem)] min-h-[28rem] min-w-0 w-full shrink-0"} aria-label="Interactive 3D refrigeration equipment">
        {!graphicsAvailable ? <FailureSignal onFailure={fail} /> : <GraphicsBoundary onFailure={fail}>
          <Canvas shadows dpr={[1, 1.5]} frameloop="demand" camera={{ fov: 42, position: [7, 5, 8] }} fallback={<span>3D graphics require WebGL2 support.</span>}
            onPointerMissed={() => setSelection(undefined)}>
            <color attach="background" args={["#07111d"]} /><fog attach="fog" args={["#07111d", 14, 80]} />
            <ambientLight intensity={0.25} color="#c7dcf2" /><hemisphereLight args={["#dff5ff", "#263a49", 0.65]} />
            <directionalLight position={[7, 11, 8]} intensity={1.6} color="#fff4df" castShadow shadow-mapSize={[1024, 1024]} shadow-camera-near={0.1} shadow-camera-far={100} />
            <directionalLight position={[-8, 5, -6]} intensity={0.55} color="#78bfee" />
            <mesh rotation-x={-Math.PI / 2} position={[0, -0.02, 0]} receiveShadow><planeGeometry args={[200, 200]} />
              <meshStandardMaterial color="#101f2b" roughness={0.92} metalness={0.08} /></mesh>
            <gridHelper args={[200, 200, "#29465b", "#1b3142"]} position={[0, -0.01, 0]} />
            {telemetry.equipment.map((equipment, index) => {
              const shelves = telemetry.shelves[lower(equipment.equipmentId)] ?? [];
              const cabinet = scopedChannels(telemetry, tenantId, siteId, operatingMode, equipment.equipmentId);
              const showDetails = telemetry.equipment.length === 1 || selection?.equipmentId === equipment.equipmentId;
              const live: EquipmentLive = {
                cabinet, showDetails, now: telemetry.now, connected: telemetry.connection === "connected",
                equipmentAlarm: alarmPresentation(telemetry.alarmPolicies, telemetry.alarmStatuses, "EQUIPMENT",
                  equipment.equipmentId, freshReading(cabinet, telemetry.connection === "connected")),
                shelfAlarms: new Map(eligibleShelves(shelves).map((shelf) => {
                  const channels = scopedChannels(telemetry, tenantId, siteId, operatingMode, equipment.equipmentId, shelf.shelfId);
                  return [lower(shelf.shelfId), alarmPresentation(telemetry.alarmPolicies, telemetry.alarmStatuses,
                    "SHELF", shelf.shelfId, freshReading(channels, telemetry.connection === "connected"))] as const;
                })),
                byShelf: new Map(eligibleShelves(shelves).map((shelf) =>
                  [lower(shelf.shelfId), scopedChannels(telemetry, tenantId, siteId, operatingMode, equipment.equipmentId, shelf.shelfId)] as const)),
              };
              return <RefrigerationEquipmentModel key={equipment.equipmentId} equipment={equipment}
                shelves={shelves} position={positions[index] ?? [0, 0, 0]} selection={selection} mode={mode} live={live}
                doorOpen={readingValue(latest(cabinet, "DOOR_STATE")) === "Open"}
                onSelect={(next) => next.shelfId ? selectStorage(next.equipmentId, next.shelfId) : setSelection(next)} />;
            })}
            <CameraRig equipment={telemetry.equipment} shelves={telemetry.shelves} positions={positions} selection={selection} command={cameraCommand} mode={mode} />
            <ContextGuard onFailure={fail} />
          </Canvas>
        </GraphicsBoundary>}
      </div>
    </div>
    {selectedEquipment && selectedGeometry && <section aria-label="3D selection details" className="border-t border-white/10 bg-slate-900 px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-white">{selectedEquipment.displayName}</h3>
        <BmsBadge>{categoryLabel[selectedEquipment.category]}</BmsBadge>
        <span className="text-xs text-slate-300">{modelLabel[selectedGeometry.physicalModel]} · {selectedGeometry.size.map((value) => `${Math.round(value * 1000)} mm`).join(" × ")}</span>
        <details className="text-xs text-slate-300"><summary className="cursor-pointer">Construction details</summary>
          <p>{selectedGeometry.representativeConstruction ? "Representative construction" : "Recorded construction"} · {selectedGeometry.representativeDimensions ? "Representative/partial dimensions" : "Recorded dimensions"} · Representative storage layout</p>
          <p>{selectedGeometry.doorCount} × {selectedGeometry.doorType.toLowerCase().replace("_", " ")}{selectedGeometry.representativeDoors ? " (representative door detail)" : ""}</p>
        </details>
      </div>
      <section aria-label={`${selectedEquipment.displayName} 3D storage`} className="mt-1 flex flex-wrap items-center gap-1.5">
        <h4 className="text-xs font-medium text-slate-300">Configured storage:</h4>
        {selectedShelves.length ? selectedShelves.map((shelf) => {
          const configuration = shelf.storageConfiguration; const kind = configuration?.storageKind ?? "SHELF";
          return <button key={shelf.shelfId} type="button" aria-pressed={selectedShelf?.shelfId === shelf.shelfId}
            onClick={() => selectStorage(selectedEquipment.equipmentId, shelf.shelfId)}
            title={`${storageLabel[kind]}${configuration?.rackGroup ? ` · Rack ${configuration.rackGroup}` : ""}${configuration?.storageKind == null ? " · representative kind" : ""}`}
            className={`rounded border px-2 py-1 text-xs ${selectedShelf?.shelfId === shelf.shelfId
              ? "border-fuchsia-300 bg-indigo-500/25 text-fuchsia-50" : "border-white/15 text-slate-200 hover:bg-white/10"}`}>
            {configuration?.storagePosition ?? shelf.displayName}
          </button>;
        }) : <span className="text-xs text-slate-400">No eligible configured storage.</span>}
        {selectedShelf && <span className="text-xs text-fuchsia-200">Selected storage: <strong>{selectedShelf.storageConfiguration?.storagePosition ?? selectedShelf.displayName}</strong></span>}
      </section>
    </section>}
    {diagnosticChannels.length > 0 && <details className="border-t border-white/10 bg-slate-900 px-3 py-2">
      <summary className="cursor-pointer text-xs font-medium text-slate-300">Sensor diagnostics</summary>
      <section aria-label="3D sensor diagnostics" className="mt-2 flex flex-wrap gap-4">
        {diagnosticChannels.map((channel) => <div key={channel.channelId}>
          <p className="text-xs text-slate-400">Sensor {channel.sensorId}</p><dl><LiveReading capability={channel.capabilityCode}
            channels={[channel]} now={telemetry.now} connected={telemetry.connection === "connected"} /></dl>
        </div>)}
      </section>
    </details>}
    {reducedLabels && <p className="border-t border-white/10 bg-slate-900 px-3 py-1 text-xs text-amber-200">Some floating labels are hidden for readability. Select equipment or a storage position to inspect it.</p>}
    <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-white/10 bg-slate-900 px-3 py-2 text-[11px] text-slate-300">
      <span className="text-cyan-300">● Reported reading</span><span className="text-emerald-300">● Reported normal state (power, leak, door, communication)</span>
      <span className="text-rose-300">● Reported fault state</span><span className="text-amber-300">● Open door / historical or disconnected reading</span>
      <span className="text-slate-400">● Unavailable</span><span>Temperature colors indicate data availability only; limits not configured.</span>
    </div>
    <p className="border-t border-white/10 bg-slate-900 px-3 py-2 text-xs text-slate-400">Drag to rotate · scroll or pinch to zoom · right-drag or two-finger drag to pan</p>
  </div>;
}
