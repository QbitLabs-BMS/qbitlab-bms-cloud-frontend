import { useState, type FormEvent, type ReactNode } from "react";

import {
  dimensionFields, isStaleWall, mountingSide, placementSize, snapToWall, wallFitMessage, wallMountIssue,
  type MountingSide, type ProjectedEquipment,
} from "@/components/Equipment/equipmentPlacement";
import { BmsButton } from "@/components/UI";
import type { EquipmentMountingMode, FloorPlanPlacement } from "../types/floorplan.types";
import type { BuildingScene, FloorPlanDraft } from "./geometry";

export type EquipmentTool = "move" | "rotate" | "elevation" | "wall";

export type EquipmentEditing = {
  disabled: boolean;
  draftIds: readonly string[];
  onChange: (placement: FloorPlanPlacement) => void;
  onPlace?: (itemId: string, x: number, y: number, sourceRevision: number) => boolean;
  onSave: (itemId: string, locked: boolean) => void;
  onUnlock: (itemId: string) => void;
  onDiscard: (itemId: string) => void;
  feedback: ReactNode;
  associations?: boolean;
};

const fieldClass = "w-full rounded-md border border-white/20 bg-slate-950 px-2 py-1.5 text-slate-100 disabled:opacity-60";
const dimensionLabels = ["Width (m)", "Height (m)", "Depth (m)"] as const;

export default function EquipmentPlacementEditor({ item, editing, scene, published, tool, onTool, onClose }: {
  item: ProjectedEquipment;
  editing: EquipmentEditing;
  scene: BuildingScene;
  published?: FloorPlanDraft;
  tool: EquipmentTool;
  onTool: (tool: EquipmentTool) => void;
  onClose: () => void;
}) {
  const { placement, subtype, size } = item;
  const [proportional, setProportional] = useState(false);
  const [notice, setNotice] = useState("");
  const dirty = editing.draftIds.includes(item.id);
  const stale = isStaleWall(placement, published);
  const wall = !stale && published?.geometry.walls.find((wall) => wall.id === placement.wallId);
  const side = wall && published ? mountingSide(placement, published, wall) : 1;
  const awaitingWall = placement.mountingMode === "WALL" && !wall;
  const canElevate = placement.mountingMode !== "FLOOR" && placement.mountingMode !== "CEILING";
  const pendingMountIssue = dirty && wall && published && wallMountIssue(placement, published, wall, side, size, item.position[1]);
  const canManipulate = !editing.disabled && !placement.locked && !awaitingWall;

  function change(next: FloorPlanPlacement, nextSide: MountingSide = side) {
    setNotice("");
    const nextSize = placementSize(next, subtype);
    if (next.mountingMode === "CEILING" || next.mountingMode == null && subtype === "CEILING_CASSETTE" &&
        (next.mountingElevationMeters == null || nextSize[1] !== size[1])) {
      const elevation = (scene.ceilingHeight ?? 0) - nextSize[1];
      if (elevation < 0) {
        setNotice("Equipment height exceeds the model’s ceiling height.");
        return false;
      }
      next = { ...next, mountingElevationMeters: elevation };
    }
    if (next.mountingMode === "WALL" && wall && published) {
      const elevation = next.mountingElevationMeters ?? item.position[1];
      if (nextSide !== side || nextSize[0] !== size[0] || nextSize[2] !== size[2] ||
          next.x !== placement.x || next.y !== placement.y) {
        const snapped = snapToWall(next, published, wall, nextSide, nextSize, elevation);
        if (!snapped) {
          setNotice(wallFitMessage);
          return false;
        }
        next = snapped;
      }
      const issue = wallMountIssue(next, published, wall, nextSide, nextSize, elevation);
      if (issue) {
        setNotice(issue);
        return false;
      }
    }
    editing.onChange(next);
    return true;
  }

  function applyPosition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManipulate) return;
    const fields = new FormData(event.currentTarget);
    const coordinate = (name: string) => {
      const value = fields.get(name);
      return typeof value === "string" && value.trim() ? Number(value) : NaN;
    };
    const x = coordinate("x"), y = coordinate("y");
    const rotation = placement.mountingMode === "WALL" ? placement.rotationDegrees : coordinate("rotation");
    if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 100) ||
        (placement.mountingMode !== "WALL" && (rotation == null || !Number.isFinite(rotation) || rotation < 0 || rotation >= 360))) {
      setNotice("Enter coordinates from 0 to 100% and a rotation from 0° up to 360°.");
      return;
    }
    if (change({ ...placement, x, y, rotationDegrees: rotation })) onTool("move");
  }

  function changeMount(mode: EquipmentMountingMode | null) {
    const next = { ...placement, mountingMode: mode, wallId: null, wallModelRevisionId: null, wallReferenceStatus: null };
    if (mode === "WALL") {
      change({ ...next, mountingElevationMeters: item.position[1] });
      onTool("wall");
    } else if (change({ ...next, mountingElevationMeters: mode === "FLOOR" ? 0 : null })) {
      onTool("move");
    }
  }

  function resize(index: number, value: number) {
    if (value <= 0 || value > 100) {
      setNotice("Enter a dimension above 0 and at most 100 m.");
      return;
    }
    if (!proportional) {
      change({ ...placement, [dimensionFields[index]]: value });
      return;
    }
    const ratio = value / size[index];
    const dimensions = size.map((dimension, axis) => axis === index ? value : dimension * ratio);
    if (dimensions.some((dimension) => dimension <= 0 || dimension > 100)) {
      setNotice("Proportional resizing would put a dimension outside the allowed range.");
      return;
    }
    change({ ...placement, widthMeters: dimensions[0], heightMeters: dimensions[1], depthMeters: dimensions[2] });
  }

  function toolButton(value: EquipmentTool, label: string, disabled: boolean) {
    return <BmsButton type="button" size="sm" variant="secondary" aria-pressed={tool === value}
      disabled={disabled} onClick={() => { setNotice(""); onTool(value); }}>{label}</BmsButton>;
  }

  return (
    <section aria-label="Equipment placement editor"
      className="space-y-3 rounded-xl border border-white/15 bg-slate-950 p-3 text-sm text-slate-100">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-semibold">{item.name}</h3>
          <p className="text-xs text-slate-300">{placement.locked ? "Locked" : dirty ? "Unsaved edits" : "Unlocked"}</p>
        </div>
        <button type="button" className="px-2 text-lg" aria-label="Close equipment editor" onClick={onClose}>×</button>
      </header>
      {stale && <p role="status" className="text-amber-200">Stale wall reference. The saved position is shown. Select a wall on this revision to rebind it.</p>}
      <form key={JSON.stringify([placement.x, placement.y, placement.rotationDegrees, placement.mountingMode])}
        aria-label="Numeric equipment position" onSubmit={applyPosition}>
        <fieldset disabled={!canManipulate} className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <label className="min-w-0 text-xs">X (% from left)
              <input className={fieldClass} name="x" type="number" required min={0} max={100} step="any" defaultValue={placement.x} />
            </label>
            <label className="min-w-0 text-xs">Y (% from top)
              <input className={fieldClass} name="y" type="number" required min={0} max={100} step="any" defaultValue={placement.y} />
            </label>
            <label className="min-w-0 text-xs">Rotation (°)
              <input className={fieldClass} name="rotation" type="number" required min={0} max={360} step="any"
                disabled={placement.mountingMode === "WALL"} defaultValue={placement.rotationDegrees ?? 0} />
            </label>
          </div>
          <BmsButton type="submit" size="sm" variant="secondary">Apply position</BmsButton>
        </fieldset>
      </form>
      <fieldset disabled={placement.locked || editing.disabled} className="space-y-2">
        <div className="grid grid-cols-3 gap-2">
          {dimensionFields.map((field, index) => (
            <label className="min-w-0 text-xs" key={field}>{dimensionLabels[index]}
              <input className={fieldClass} type="number" min={0} max={100} step="any"
                value={Number(size[index].toPrecision(10))}
                onChange={(event) => resize(index, event.target.valueAsNumber || 0)} />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={proportional} onChange={(event) => setProportional(event.target.checked)} /> Proportional
          </label>
          <BmsButton type="button" size="sm" variant="secondary"
            disabled={dimensionFields.every((field) => placement[field] == null)}
            onClick={() => change({ ...placement, widthMeters: null, heightMeters: null, depthMeters: null })}>Reset dimensions</BmsButton>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs">Mounting
            <select className={fieldClass} aria-label="Mounting" value={placement.mountingMode ?? ""}
              onChange={(event) => changeMount((event.target.value || null) as EquipmentMountingMode | null)}>
              <option value="">Subtype default</option>
              <option value="FLOOR">Floor</option>
              {published && <option value="WALL">Wall</option>}
              {published && <option value="CEILING">Ceiling</option>}
            </select>
          </label>
          <label className="text-xs">Base elevation (m)
            <input className={fieldClass} type="number" min={0} max={100} step="any" disabled={!canElevate}
              value={Number(item.position[1].toPrecision(10))} onChange={(event) => {
                const elevation = event.target.valueAsNumber;
                if (elevation >= 0 && elevation <= 100) change({ ...placement, mountingElevationMeters: elevation });
              }} />
          </label>
          {placement.mountingMode === "WALL" && (
            <>
              <label className="text-xs">Mounting side
                <select className={fieldClass} aria-label="Mounting side" disabled={!wall} value={side}
                  onChange={(event) => change(placement, event.target.value === "1" ? 1 : -1)}>
                  <option value={1}>Right of wall direction</option>
                  <option value={-1}>Left of wall direction</option>
                </select>
              </label>
              {wall && <p className="self-end truncate text-xs text-slate-300" title={wall.id}>Wall {wall.id}</p>}
            </>
          )}
        </div>
        {editing.associations && <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs">Room
            <select className={fieldClass} value={placement.roomId ?? ""}
              onChange={event => editing.onChange({ ...placement, roomId: event.target.value || null })}>
              <option value="">No room association</option>
              {published?.geometry.rooms.map(room => <option key={room.id} value={room.id}>Room {room.id}</option>)}
            </select>
          </label>
          <label className="text-xs">Zone
            <input className={fieldClass} value={placement.zoneId ?? ""} maxLength={255}
              onChange={event => editing.onChange({ ...placement, zoneId: event.target.value || null })} />
          </label>
        </div>}
        <div className="flex flex-wrap gap-1.5" aria-label="Equipment transform">
          {toolButton("move", "Move", !canManipulate)}
          {toolButton("rotate", "Rotate", !canManipulate || placement.mountingMode === "WALL")}
          {toolButton("elevation", "Elevation", !canManipulate || !canElevate)}
          {placement.mountingMode === "WALL" && toolButton("wall", "Select wall", false)}
        </div>
        {tool === "wall" && placement.mountingMode === "WALL" && <p className="text-xs text-cyan-200">Click a wall surface in the 3D model.</p>}
      </fieldset>
      {(notice || pendingMountIssue) && <p role="status" className="text-amber-200">{notice || pendingMountIssue}</p>}
      <div className="flex flex-wrap gap-1.5">
        {placement.locked ? (
          <BmsButton type="button" size="sm" disabled={editing.disabled} onClick={() => editing.onUnlock(item.id)}>Unlock</BmsButton>
        ) : (
          <>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!canManipulate || !dirty || !!pendingMountIssue}
              onClick={() => editing.onSave(item.id, false)}>Save</BmsButton>
            <BmsButton type="button" size="sm" disabled={!canManipulate || !!pendingMountIssue}
              onClick={() => editing.onSave(item.id, true)}>Save and Lock</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={editing.disabled || !dirty}
              onClick={() => { setNotice(""); onTool("move"); editing.onDiscard(item.id); }}>Discard</BmsButton>
          </>
        )}
      </div>
    </section>
  );
}
