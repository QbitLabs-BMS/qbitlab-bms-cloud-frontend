import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from "react";

import { BmsButton } from "@/components/UI";
import {
  alignedOpeningOptions, automaticOpeningOptions, calibrateScale, elementNeedsReview, geometryEditIssue,
  hasOpeningClickSupport, isSimpleSourcePolygon, joinGeometryWalls, moveGeometryWall, openingAnchors,
  openingPlacementModes, proposeGeometryOpening, reopenGeometryReview, snapWallPoint, sourceDistance,
  type BuildingScene, type GeometryDocument, type OpeningClick, type OpeningLayer, type OpeningPlacementMode,
  type SnapGuide, type SourcePoint,
} from "./geometry";
import {
  applyGeometryRepairs, diagnoseGeometry, mountedWallEditIssue, previewGeometryRepairs, stageEndpoint, wallEdges,
  type RepairIssue, type StagedRepair, type WallEdge,
} from "./geometryRepair";
import FloorPlanModelReviewPanel from "./FloorPlanModelReviewPanel";
import { pointInSourceImage } from "./sourcePlanImage";
import RegisteredPlan, { FITTED_PLAN_VIEW, MAX_PLAN_ZOOM, type PlanView } from "./RegisteredPlan";
import { useFloorPlanImage } from "./useFloorPlanModel";

const layers = ["walls", "rooms", "doors", "windows"] as const;
type Layer = typeof layers[number];
type Selection = { layer: Layer; id: string; roomKey?: string } |
  { layer: "buildingBoundary"; id?: undefined; roomKey?: undefined };
const boundarySelection: Selection = { layer: "buildingBoundary" };
type OpeningProposal = { base: GeometryDocument; next: GeometryDocument; opening: GeometryDocument["doors"][number] };
type OpeningPick = {
  kind: "opening";
  layer: OpeningLayer;
  mode: OpeningPlacementMode | "automatic";
  firstClick?: OpeningClick & { base: GeometryDocument };
  automaticOptions?: { base: GeometryDocument; proposals: Omit<OpeningProposal, "base">[]; selected: number };
  start?: ReturnType<typeof openingAnchors>;
  id: string;
  reassign?: boolean;
  startWall?: string;
  endWall?: string;
  removeWallId?: string;
  manualEndpoints?: boolean;
  endpointPair?: string;
  proposal?: OpeningProposal;
};
const placementLabels: Record<OpeningPlacementMode, string> = {
  ALIGNED_GAP: "Fill an existing opening",
  CORNER_GAP: "Opening near a corner",
  WALL_CUT: "Insert into an existing wall",
};
type Pick =
  | { kind: "wall"; start?: SourcePoint; thicknessPx?: number; proposal?: { base: GeometryDocument; wall: Wall } }
  | OpeningPick
  | { kind: "join"; wallId: string }
  | { kind: "outline"; layer: "buildingBoundary" | "rooms"; points: SourcePoint[] }
  | { kind: "move"; index: number; proposal?: { base: GeometryDocument; next: GeometryDocument; wall: Wall } }
  | { kind: "insert"; index: number }
  | { kind: "scale"; first?: SourcePoint };
type Wall = GeometryDocument["walls"][number];
type Room = GeometryDocument["rooms"][number];
type WallDrag = {
  pointer: number;
  overlay: SVGSVGElement;
  origin: SourcePoint;
  original: Wall;
  part: "wall" | "start" | "end";
  preview?: { wall: Wall; guide?: SnapGuide; edit: { next?: GeometryDocument; issue?: string } };
};

const layerNames = { walls: "Wall", doors: "Door", windows: "Window", rooms: "Room", buildingBoundary: "Building boundary" };
const fieldClass = "min-w-0 w-full rounded-lg border border-white/20 bg-slate-950 px-2 py-1.5 text-slate-100";
const labelClass = "grid min-w-0 gap-1 text-sm text-slate-200";
const describePoint = (point: SourcePoint) => point.map((value) => Number(value.toFixed(3))).join(", ");

function elementName(layer: Selection["layer"], index: number, id?: string) {
  return layer === "buildingBoundary" ? layerNames.buildingBoundary : `${layerNames[layer]} ${index + 1} (${id})`;
}

function elementKey(layer: Selection["layer"], id?: string) {
  return JSON.stringify([layer, id ?? null]);
}

function pointList(points: SourcePoint[]) {
  return points.map(([x, y]) => `${x},${y}`).join(" ");
}

function endpointPairKey({ start, end }: GeometryDocument["doors"][number]) {
  return pointList([start, end]);
}

function wallView(wall: Wall, source: GeometryDocument["source"], zoom: number): PlanView {
  const [a, b] = [wall.start, wall.end];
  const span = Math.max(Math.abs(a[0] - b[0]) / source.width, Math.abs(a[1] - b[1]) / source.height);
  return {
    zoom: Math.max(1, Math.min(MAX_PLAN_ZOOM, Math.max(2, zoom), 0.8 / span)),
    center: [(a[0] + b[0]) / (2 * source.width), (a[1] + b[1]) / (2 * source.height)],
  };
}

export function geometryIssueGuidance(issue: RepairIssue) {
  if (issue.type === "missing") return "Check the source drawing here. Use Add wall if a wall is drawn, or Add door or Add window if the gap is an opening.";
  if (issue.type === "opening") return "Select the door or window and use Reassign opening to choose its position and supporting walls.";
  if (issue.type === "boundary" && issue.severity === "error") return "Trace the outside of the building on the drawing. Keep the outline inside the image and avoid crossing lines.";
  if (issue.repair) return "Compare the proposed change with the source drawing before applying it.";
  if (issue.severity === "error") return "Check this part of the drawing, or undo the change that caused the error.";
}

function openingRejection(issue: string, openingId: string) {
  const detail = issue.replace(`${openingId}: `, "").replace(`Opening ${openingId}`, "This opening");
  if (/obstructed|would block/i.test(issue)) return `${detail} Check the blocking wall against the drawing and correct it if needed.`;
  if (/overlaps/i.test(issue)) return `${detail} Reassign the existing opening or choose a clear span.`;
  if (/corner gap requires/i.test(issue)) return `${detail} Choose the end of the wall that continues the gap and the point directly across on the wall that turns the corner.`;
  if (/aligned gap requires/i.test(issue)) return `${detail} Choose facing wall ends that run in the same direction.`;
  if (/span of at least/i.test(issue)) return `${detail} Click farther apart.`;
  return detail;
}

function EndpointRepairFields({ wall, walls, initialEdge, source, onStage }: {
  wall: Wall;
  walls: readonly Wall[];
  initialEdge?: WallEdge;
  source: GeometryDocument["source"];
  onStage: (edge: WallEdge, point: SourcePoint, target?: { wall: Wall; edge: WallEdge }) => void;
}) {
  const [edge, setEdge] = useState<WallEdge>(initialEdge ?? "start");
  const [targetKey, setTarget] = useState("");
  const targets = walls.filter(({ id }) => id !== wall.id)
    .flatMap((wall) => wallEdges.map((edge) => ({ wall, edge, key: JSON.stringify([wall.id, edge]) })));
  const snap = targets.find(({ key }) => key === targetKey);
  return (
    <form aria-label="Wall endpoint coordinates" className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const x = fields.get("x");
      const y = fields.get("y");
      if (x !== "" && y !== "" && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) {
        onStage(edge, [Number(x), Number(y)]);
      }
    }}>
      <label className={labelClass}>Endpoint on {wall.id}
        <select className={fieldClass} value={edge} onChange={(event) => setEdge(event.target.value as WallEdge)}>
          {wallEdges.map((item) => <option key={item} value={item}>{item === "start" ? "Start" : "End"}</option>)}
        </select>
      </label>
      <label className={labelClass}>Endpoint X (px)
        <input key={`x-${edge}`} name="x" className={fieldClass} type="number" required step="any" min={0}
          max={source.width} defaultValue={wall[edge][0]} />
      </label>
      <label className={labelClass}>Endpoint Y (px)
        <input key={`y-${edge}`} name="y" className={fieldClass} type="number" required step="any" min={0}
          max={source.height} defaultValue={wall[edge][1]} />
      </label>
      <BmsButton type="submit" size="sm" variant="secondary">Stage coordinates</BmsButton>
      <label className={labelClass}>Snap target endpoint
        <select className={fieldClass} value={targetKey} onChange={(event) => setTarget(event.target.value)}>
          <option value="">Choose an endpoint</option>
          {targets.map(({ wall, edge, key }) =>
            <option key={key} value={key}>{wall.id} {edge} ({wall[edge].join(", ")})</option>)}
        </select>
      </label>
      <BmsButton type="button" size="sm" variant="secondary" disabled={!snap}
        onClick={() => { if (snap) onStage(edge, snap.wall[snap.edge], snap); }}>Stage endpoint snap</BmsButton>
    </form>
  );
}

const noMountedWalls: readonly string[] = [];

export default function FloorPlanGeometryEditor({
  imageUrl, geometry, busy, manual = false, originalImage = manual,
  onChange, onVerification, undo, redo, repairIssues, repairTarget, repairDisabled, repairBaseline,
  mountedWallIds = noMountedWalls, actions, feedback, onPendingRepairs, buildingReview = false,
}: {
  imageUrl: string;
  geometry: GeometryDocument;
  busy: boolean;
  manual?: boolean;
  originalImage?: boolean;
  onChange: (geometry: GeometryDocument) => void;
  onVerification: (verified: boolean) => void;
  undo?: () => void;
  redo?: () => void;
  repairIssues?: readonly RepairIssue[];
  repairTarget?: { issueId?: string; wallId?: string };
  repairDisabled?: boolean;
  repairBaseline?: BuildingScene;
  mountedWallIds?: readonly string[];
  actions?: ReactNode;
  feedback?: ReactNode;
  onPendingRepairs?: (pending: boolean) => void;
  buildingReview?: boolean;
}) {
  const { resolvedImageUrl, imageLoadError, verifiedRaster, verificationError } =
    useFloorPlanImage(imageUrl, originalImage ? geometry.source.sha256 : undefined);
  const [verified, setVerified] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [propertiesCollapsed, setPropertiesCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [propertiesWidth, setPropertiesWidth] = useState(22);
  const workspace = useRef<HTMLDialogElement>(null);
  const repairPanel = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const dialog = workspace.current;
    if (!expanded || !dialog) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Keep the editor mounted and lift it above the floor-plan card's backdrop filter.
    const modal = typeof dialog.showModal === "function";
    if (modal) {
      dialog.close();
      dialog.showModal();
    }
    function restore(event: KeyboardEvent) {
      if (event.key === "Escape") setExpanded(false);
    }
    if (!modal) window.addEventListener("keydown", restore);
    return () => {
      document.body.style.overflow = overflow;
      if (modal) {
        dialog.close();
        dialog.setAttribute("open", "");
      } else window.removeEventListener("keydown", restore);
    };
  }, [expanded]);
  const [target, setSelection] = useState<Selection>(() => {
    const issue = repairIssues?.find(({ id }) => id === repairTarget?.issueId);
    if (issue?.opening) return issue.opening;
    if (issue?.type === "boundary") return boundarySelection;
    const wall = geometry.walls.find(({ id }) => id === repairTarget?.wallId);
    return wall ? { layer: "walls", id: wall.id } : boundarySelection;
  });
  const [duplicateRooms] = useState(() => ({ keys: new WeakMap<Room, string>(), next: 0 }));
  const [showRepairs, setShowRepairs] = useState(!!repairTarget);
  const [focusedIssue, setFocusedIssue] = useState(repairTarget?.issueId);
  const [repairSelection, setRepairSelection] = useState<{ document: GeometryDocument; ids: ReadonlySet<string> }>();
  const [stagedRepairs, setStagedRepairs] = useState<StagedRepair[]>([]);
  const [confirmation, setConfirmation] = useState<{
    base: GeometryDocument; issues: readonly RepairIssue[]; staged: readonly StagedRepair[]; mounted: readonly string[];
  }>();
  const [reviewSelection, setReviewSelection] = useState<Set<string>>(() => new Set());
  const [pick, setPick] = useState<Pick>();
  const [calibration, setCalibration] = useState<[SourcePoint, SourcePoint]>();
  const [distance, setDistance] = useState("");
  const [problem, setProblem] = useState("");
  const [snapping, setSnapping] = useState(true);
  const [planView, setPlanView] = useState<PlanView>(() => {
    const wall = geometry.walls.find(({ id }) => id === repairTarget?.wallId);
    return wall ? wallView(wall, geometry.source, 1) : FITTED_PLAN_VIEW;
  });
  const { zoom, center } = planView;
  const fitted = zoom === 1 && center[0] === 0.5 && center[1] === 0.5;
  const [opacity, setOpacity] = useState(1);
  const [panning, setPanning] = useState(false);
  const resetNavigation = useRef<() => void>(null);
  const drag = useRef<WallDrag | null>(null);
  const [dragPreview, setDragPreview] = useState<WallDrag["preview"]>();
  const [drawingGuide, setDrawingGuide] = useState<SnapGuide>();
  const [drawingPoint, setDrawingPoint] = useState<SourcePoint | null>(null);
  const [join, setJoin] = useState<ReturnType<typeof joinGeometryWalls>>();
  const { source, walls, doors, windows, rooms, buildingBoundary, scale, wallHeightMeters } = geometry;
  const disabled = busy || !verified;
  // Older drafts can contain duplicate room IDs. Keep their identities local to this editor.
  const roomKeys = useMemo(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { id } of rooms) {
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
    }
    return new Map(rooms.map((room) => {
      let key = duplicateRooms.keys.get(room);
      if (key === undefined && duplicates.has(room.id)) {
        key = JSON.stringify(["rooms", room.id, duplicateRooms.next++]);
        duplicateRooms.keys.set(room, key);
      }
      return [room, key ?? elementKey("rooms", room.id)];
    }));
  }, [duplicateRooms, rooms]);
  const targetKey = target.roomKey ?? elementKey(target.layer, target.id);
  const targetIndex = target.layer === "buildingBoundary" ? 0 :
    target.layer === "rooms" ? rooms.findIndex((room) => roomKeys.get(room) === targetKey) :
      geometry[target.layer].findIndex(({ id }) => id === target.id);
  const selection = targetIndex < 0 ? boundarySelection : target;
  const activeKey = targetIndex < 0 ? elementKey("buildingBoundary") : targetKey;
  const activeName = elementName(selection.layer, targetIndex, selection.id);
  const selectedWall = selection.layer === "walls" ? walls[targetIndex] : undefined;
  const wallProposal = pick?.kind === "move" && pick.proposal?.base === geometry ? pick.proposal : undefined;
  const visualWall = dragPreview?.wall ?? wallProposal?.wall ?? selectedWall;
  const openingLayer = selection.layer === "doors" || selection.layer === "windows" ? selection.layer : undefined;
  const selectedOpening = openingLayer ? geometry[openingLayer][targetIndex] : undefined;
  const surface = selection.layer === "buildingBoundary" ? buildingBoundary :
    selection.layer === "rooms" ? rooms[targetIndex] : undefined;
  const selected = selectedWall ?? selectedOpening ?? surface;
  const wallUsed = !!selectedWall && [...doors, ...windows].some((opening) => opening.wallRefs.includes(selectedWall.id));
  const issues = useMemo(() => repairIssues ?? diagnoseGeometry(geometry, repairBaseline, mountedWallIds),
    [geometry, repairIssues, repairBaseline, mountedWallIds]);
  const focusedIndex = issues.findIndex(({ id }) => id === focusedIssue);
  const issueIndex = Math.max(0, focusedIndex);
  const activeIssue = issues[issueIndex];
  const safeIssues = issues.filter((issue) => issue.repair);
  const highlightedWallIds = showRepairs ? activeIssue?.wallIds ?? [] : [];
  const selectedIds = repairSelection?.document === geometry ? repairSelection.ids : undefined;
  const staleRepairSelection = !!repairSelection?.ids.size && (repairSelection.document !== geometry ||
    [...repairSelection.ids].some((id) => !safeIssues.some((issue) => issue.id === id)));
  const stagedIsStale = staleRepairSelection || stagedRepairs.some(({ base }) => base !== geometry);
  const canApplyRepair = !disabled && !repairDisabled && !pick && !dragPreview;
  const staging = showRepairs && !manual && !repairDisabled;
  const selectedRepairs = useMemo(() => issues.filter(({ id, repair }) => repair && selectedIds?.has(id)), [issues, selectedIds]);
  const previewIssues = confirmation?.issues ?? selectedRepairs;
  const hasBatch = !!(previewIssues.length || stagedRepairs.length);
  const pendingRepairs = hasBatch || stagedIsStale;
  useLayoutEffect(() => {
    onPendingRepairs?.(pendingRepairs);
    return () => onPendingRepairs?.(false);
  }, [onPendingRepairs, pendingRepairs]);
  const batchPreview = useMemo(() => hasBatch
    ? previewGeometryRepairs(geometry, previewIssues, repairBaseline, { staged: stagedRepairs, mountedWallIds })
    : undefined, [geometry, hasBatch, previewIssues, repairBaseline, stagedRepairs, mountedWallIds]);
  const draftPreview = showRepairs && !stagedIsStale ? batchPreview?.draft : undefined;
  const previewWalls = new Map(draftPreview?.walls.map((wall) => [wall.id, wall]));
  const repairPreview = draftPreview ? [
    ...walls.flatMap((before) => {
      const after = previewWalls.get(before.id);
      return after === before ? [] : [{ before, after, key: before.id }];
    }),
    ...draftPreview.walls.filter(({ id }) => !walls.some((wall) => wall.id === id))
      .map((after) => ({ before: undefined, after, key: after.id })),
  ] : showRepairs && !hasBatch ? (activeIssue?.repair ?? []).map((change) => ({ ...change, key: change.before.id })) : [];
  const retainedDuplicates = showRepairs && !hasBatch && activeIssue?.type === "duplicate"
    ? walls.filter(({ id }) => activeIssue.wallIds.includes(id) && !activeIssue.repair?.some(({ before }) => before.id === id)) : [];
  const openingGeometry = staging && pick?.kind === "opening" && pick.reassign && !stagedIsStale
    ? batchPreview?.draft ?? geometry : geometry;
  const alignedChoices = useMemo(() => {
    if (pick?.kind !== "opening" || pick.mode !== "ALIGNED_GAP" || pick.manualEndpoints || !pick.startWall || !pick.endWall) return;
    return alignedOpeningOptions(openingGeometry, pick.layer, pick.startWall, pick.endWall, pick.id,
      pick.reassign, pick.removeWallId, staging && pick.reassign);
  }, [openingGeometry, pick, staging]);

  function focusIssue(issue?: RepairIssue, wallId?: string) {
    setFocusedIssue(issue?.id);
    const preferred = walls.find(({ id }) => id === wallId);
    const wall = preferred ?? (selectedWall && issue?.wallIds.includes(selectedWall.id) ? selectedWall :
      walls.find(({ id }) => issue?.wallIds.includes(id)));
    const opening = issue?.opening;
    setSelection(opening ?? (wall && issue?.type !== "boundary" ? { layer: "walls", id: wall.id } : boundarySelection));
    if (wall) setPlanView((view) => wallView(wall, source, view.zoom));
  }

  const locateRepairTarget = useEffectEvent((target: NonNullable<typeof repairTarget>) => {
    if (pendingRepairs) return;
    cancelGesture();
    setShowRepairs(true);
    focusIssue(issues.find(({ id }) => id === target.issueId), target.wallId);
  });

  useLayoutEffect(() => {
    if (repairTarget) locateRepairTarget(repairTarget);
  }, [repairTarget]);

  function toggleRepair(id: string, checked: boolean) {
    setConfirmation(undefined);
    const ids = new Set(selectedIds);
    if (checked) ids.add(id);
    else ids.delete(id);
    setRepairSelection({ document: geometry, ids });
  }

  function stageRepair(repair: StagedRepair) {
    if (!staging || stagedIsStale) {
      setProblem("Discard the stale repairs before staging a correction.");
      return false;
    }
    setConfirmation(undefined);
    setStagedRepairs((current) => [...current, repair]);
    setProblem("");
    return true;
  }

  function clearRepairs() {
    setConfirmation(undefined);
    setRepairSelection(undefined);
    setStagedRepairs([]);
    setProblem("");
  }

  function reviewRepairs(batch: readonly RepairIssue[]) {
    if (!canApplyRepair || stagedIsStale) return;
    setProblem("");
    setRepairSelection({ document: geometry, ids: new Set(batch.map(({ id }) => id)) });
    setConfirmation({ base: geometry, issues: batch, staged: stagedRepairs, mounted: mountedWallIds });
  }

  function applyRepairs() {
    if (!canApplyRepair || !confirmation) return;
    if (confirmation.base !== geometry || confirmation.staged !== stagedRepairs ||
        confirmation.mounted !== mountedWallIds || confirmation.issues.some((issue) => !issues.includes(issue))) {
      setConfirmation(undefined);
      setProblem("The geometry or repair selection has changed. Review the batch again.");
      return;
    }
    const result = applyGeometryRepairs(geometry, confirmation.issues, repairBaseline, { staged: stagedRepairs, mountedWallIds });
    if (!result.geometry) {
      setProblem(result.error ?? "The repairs could not be applied.");
      return;
    }
    clearRepairs();
    setReviewSelection(new Set());
    onChange(result.geometry);
  }

  const points = surface?.polygon ?? (visualWall ? [visualWall.start, visualWall.end] :
    selectedOpening ? [selectedOpening.start, selectedOpening.end] : []);

  function select(next: Selection) {
    if (disabled || pick) return;
    setSelection(next);
    setProblem("");
  }

  function change(next: GeometryDocument) {
    const issue = mountedWallEditIssue(geometry, next, mountedWallIds) ?? geometryEditIssue(geometry, next, manual);
    if (issue) {
      setProblem(issue);
      return false;
    }
    setProblem("");
    setReviewSelection(new Set());
    const reopened = reopenGeometryReview(geometry, next);
    next.rooms.forEach((room, index) => keepRoomKey(room, reopened.rooms[index]));
    onChange(reopened);
    return true;
  }

  function keepRoomKey(before: Room, after: Room) {
    const key = duplicateRooms.keys.get(before);
    if (key !== undefined) duplicateRooms.keys.set(after, key);
    return after;
  }

  function sourcePoint(event: MouseEvent<SVGSVGElement> | PointerEvent<SVGSVGElement>, overlay = event.currentTarget) {
    return pointInSourceImage(event.clientX, event.clientY, overlay.getBoundingClientRect(), source.width, source.height);
  }

  function snapTolerance(overlay: SVGSVGElement) {
    return 10 * source.width / (overlay.getBoundingClientRect().width || source.width);
  }

  function openingCandidates(operation: OpeningPick, point: SourcePoint, tolerance: number) {
    const support = operation.start ? operation.endWall : operation.startWall;
    const candidates = openingGeometry.walls.filter(({ id }) => id !== operation.removeWallId && (!support || support === id) &&
      (!operation.start || operation.start.some(({ wallId }) => (wallId === id) === (operation.mode === "WALL_CUT"))));
    return openingAnchors(candidates, point, tolerance,
      operation.mode === "ALIGNED_GAP" || operation.mode === "CORNER_GAP" && !!operation.start);
  }

  function startWallDrag(event: PointerEvent<SVGElement>, original: Wall, part: WallDrag["part"]) {
    if (disabled || panning || pick || event.button !== 0 || drag.current) return;
    const overlay = event.currentTarget.ownerSVGElement;
    const origin = overlay && pointInSourceImage(event.clientX, event.clientY, overlay.getBoundingClientRect(), source.width, source.height);
    if (!overlay || !origin) return;
    event.preventDefault();
    select({ layer: "walls", id: original.id });
    if (mountedWallIds.includes(original.id)) {
      setProblem(`Wall ${original.id} supports an equipment placement.`);
      return;
    }
    drag.current = { pointer: event.pointerId, overlay, original, origin, part };
    overlay.setPointerCapture(event.pointerId);
  }

  function trackPointer(event: PointerEvent<SVGSVGElement>) {
    if (disabled || panning) return;
    const point = sourcePoint(event);
    const tolerance = snapTolerance(event.currentTarget);
    const gesture = drag.current;
    if (!gesture) {
      if (pick?.kind === "wall" && !pick.proposal) setDrawingPoint(point);
      if (pick?.kind === "opening" && pick.mode !== "automatic" && !alignedChoices) {
        setDrawingPoint(point ? openingCandidates(pick, point, tolerance)[0]?.point ?? null : null);
      }
      setDrawingGuide(point && pick?.kind === "wall" && !pick.proposal && snapping
        ? snapWallPoint(walls, point, tolerance, pick.start) : undefined);
      return;
    }
    if (gesture.pointer !== event.pointerId || !point) return;
    if (!gesture.preview && sourceDistance(gesture.origin, point) < tolerance * 0.3) return;
    const { original, origin, part } = gesture;
    const peers = snapping ? walls.filter((wall) => wall.id !== original.id) : [];
    let wall: Wall;
    let guide: SnapGuide | undefined;
    if (part === "wall") {
      const translate = (anchor: SourcePoint, delta: SourcePoint): SourcePoint =>
        [anchor[0] + delta[0], anchor[1] + delta[1]];
      const delta: SourcePoint = [point[0] - origin[0], point[1] - origin[1]];
      wall = { ...original, start: translate(original.start, delta), end: translate(original.end, delta) };
      const options = (["start", "end"] as const).flatMap((key) => {
        const snap = snapWallPoint(peers, wall[key], tolerance);
        return snap ? [{ snap, key, distance: sourceDistance(wall[key], snap.point) }] : [];
      });
      const match = options.sort((a, b) => a.distance - b.distance)[0];
      if (match) {
        guide = match.snap;
        const fix: SourcePoint = [guide.point[0] - wall[match.key][0], guide.point[1] - wall[match.key][1]];
        wall = { ...wall, start: translate(wall.start, fix), end: translate(wall.end, fix), [match.key]: guide.point };
      }
    } else {
      if (snapping) guide = snapWallPoint(peers, point, tolerance, original[part === "start" ? "end" : "start"]);
      wall = { ...original, [part]: guide?.point ?? point };
    }
    gesture.preview = { wall, guide, edit: staging ? {} : moveGeometryWall(geometry, wall, manual) };
    setDragPreview(gesture.preview);
  }

  function endWallDrag(event: PointerEvent<SVGSVGElement>, commit: boolean) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    if (commit) trackPointer(event);
    drag.current = null;
    setDragPreview(undefined);
    if (!commit || disabled || panning || !gesture.preview || !sourcePoint(event)) return;
    const { wall, edit } = gesture.preview;
    if (sourceDistance(wall.start, gesture.original.start) < 0.001 &&
        sourceDistance(wall.end, gesture.original.end) < 0.001) return;
    if (staging) stageRepair({ base: geometry, description: `Move wall ${wall.id}`,
      walls: [{ before: gesture.original, after: wall }] });
    else if (edit.next) change(edit.next);
    else setProblem(edit.issue ?? "The wall cannot move with its attached openings.");
  }

  function cancelGesture() {
    const gesture = drag.current;
    drag.current = null;
    setDragPreview(undefined);
    if (gesture?.overlay.hasPointerCapture(gesture.pointer)) gesture.overlay.releasePointerCapture(gesture.pointer);
    cancelPick();
    setPanning(false);
  }

  function confirmElements(keys: ReadonlySet<string>) {
    if (disabled || pick || !keys.size) return;
    let changed = false;
    function confirm<T extends { id?: string; uncertain?: boolean; manualReview?: boolean }>(
      item: T, key: string | undefined,
    ) {
      if (key === undefined || !keys.has(key) || !elementNeedsReview(item)) return item;
      changed = true;
      return { ...item, uncertain: false, manualReview: false };
    }
    const reviewed = {
      ...geometry,
      buildingBoundary: confirm(buildingBoundary, elementKey("buildingBoundary")),
      walls: walls.map((wall) => confirm(wall, elementKey("walls", wall.id))),
      rooms: rooms.map((room) => keepRoomKey(room, confirm(room, roomKeys.get(room)))),
      doors: doors.map((door) => confirm(door, elementKey("doors", door.id))),
      windows: windows.map((window) => confirm(window, elementKey("windows", window.id))),
      reviewConfirmed: false,
    };
    if (changed) onChange(reviewed);
  }

  function editPolygon(polygon: SourcePoint[]) {
    if (!isSimpleSourcePolygon(polygon)) {
      setProblem("The outline must enclose an area and its edges must not cross or overlap.");
      return;
    }
    if (selection.layer === "buildingBoundary") {
      const boundary = { ...buildingBoundary, polygon };
      if (staging) stageRepair({ base: geometry, description: "Edit building boundary", boundary });
      else change({ ...geometry, buildingBoundary: boundary });
    } else change({ ...geometry, rooms: rooms.map((room, index) =>
      index === targetIndex ? keepRoomKey(room, { ...room, polygon }) : room) });
    setPick(undefined);
  }

  function finishOutline(outline: Extract<Pick, { kind: "outline" }>) {
    if (!isSimpleSourcePolygon(outline.points)) {
      setProblem("The outline must enclose an area and its edges must not cross or overlap.");
      return;
    }
    const surface = { polygon: outline.points, uncertain: true, manualReview: true };
    const id = outline.layer === "rooms" ? crypto.randomUUID() : undefined;
    const saved = id === undefined
      ? staging
        ? stageRepair({ base: geometry, description: "Redraw building boundary",
          boundary: { ...buildingBoundary, ...surface } })
        : change({ ...geometry, buildingBoundary: surface })
      : change({ ...geometry, rooms: [...rooms, { ...surface, id }] });
    if (saved) {
      setSelection(id === undefined ? boundarySelection : { layer: "rooms", id });
      cancelPick();
    }
  }

  function placeAutomaticOpening(operation: OpeningPick, event: MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    // Match the overlay's viewBox, including its independent horizontal and vertical scales.
    const scale = [rect.width / source.width, rect.height / source.height] as const;
    const x = (event.clientX - rect.left) / scale[0];
    const y = (event.clientY - rect.top) / scale[1];
    if (x < 0 || x > source.width || y < 0 || y > source.height) return;
    const click: OpeningClick = { point: [x, y], scale };
    if (operation.firstClick?.base !== geometry) {
      if (!hasOpeningClickSupport(walls, click)) {
        setProblem("There is no modeled wall at the first edge. Click the wall or its end where the opening should attach. If the wall is missing, add it first.");
        return;
      }
      setPick({ ...operation, firstClick: { ...click, base: geometry }, automaticOptions: undefined });
      setProblem("");
      return;
    }
    const placed = automaticOpeningOptions(geometry, operation.layer, operation.firstClick, click, operation.id);
    setProblem(placed.issue ? openingRejection(placed.issue, operation.id) : "");
    setPick({
      ...operation, automaticOptions: placed.options && { base: geometry, selected: 0, proposals: placed.options },
    });
  }

  function place(event: MouseEvent<SVGSVGElement>) {
    if (!pick || disabled || panning || pick.kind === "join") return;
    if (pick.kind === "opening" && pick.mode === "automatic") {
      placeAutomaticOpening(pick, event);
      return;
    }
    const point = sourcePoint(event);
    if (!point) return;
    if (pick.kind === "outline") {
      if (pick.points.length < 1000) setPick({ ...pick, points: [...pick.points, point] });
      setProblem("");
      return;
    }
    if (pick.kind === "scale") {
      if (!pick.first) {
        setPick({ kind: "scale", first: point });
      } else if (sourceDistance(pick.first, point) < 1) {
        setProblem("Choose calibration points at least one source pixel apart.");
      } else {
        setCalibration([pick.first, point]);
        setPick(undefined);
      }
      return;
    }
    if (pick.kind === "wall") {
      if (pick.proposal) return;
      const snapped = snapping ? snapWallPoint(walls, point, snapTolerance(event.currentTarget), pick.start) : undefined;
      const endpoint = snapped?.point ?? point;
      if (!pick.start) {
        setPick({ ...pick, start: endpoint });
        setProblem("");
        return;
      }
      if (sourceDistance(pick.start, endpoint) < 1) {
        setProblem("Choose a different point for the end of the wall.");
        return;
      }
      if (pick.thicknessPx !== undefined && !(pick.thicknessPx >= 1 && pick.thicknessPx <= 200)) {
        setProblem("Wall thickness must be between 1 and 200 pixels.");
        return;
      }
      const wall = {
        id: crypto.randomUUID(), start: pick.start, end: endpoint, thicknessPx: pick.thicknessPx ?? 4,
        uncertain: true, manualReview: true,
      };
      setPick({ ...pick, proposal: { base: geometry, wall } });
      setDrawingGuide(undefined);
      setDrawingPoint(null);
      setProblem("");
      return;
    }
    if (pick.kind === "opening") {
      if (pick.mode === "automatic" || alignedChoices) return;
      const candidates = openingCandidates(pick, point, snapTolerance(event.currentTarget));
      if (!candidates.length) {
        setProblem(pick.mode === "WALL_CUT" ? "Click on the wall where this edge of the opening should go."
          : pick.mode === "CORNER_GAP" && !pick.start ? "Click the wall that turns the corner."
            : "Click near the end of a wall beside the gap.");
        return;
      }
      if (!pick.start) {
        setPick({ ...pick, start: candidates });
        setDrawingPoint(null);
        setProblem("");
        return;
      }
      const result = proposeGeometryOpening(openingGeometry, pick.layer, pick.mode, pick.start, candidates,
        pick.id, pick.reassign, pick.removeWallId, staging && pick.reassign);
      setProblem(result.issue ? openingRejection(result.issue, pick.id) : "");
      setPick({ ...pick, proposal: result.next
        ? { base: geometry, next: result.next, opening: result.opening } : undefined });
      return;
    }
    if (targetIndex < 0) {
      cancelPick();
      setProblem("The editing target is no longer available. Select an element before editing its points.");
      return;
    }
    if (staging && pick.kind === "move") {
      const edge = pick.index === 0 ? "start" : "end";
      let repair: StagedRepair | undefined;
      if (selectedWall) repair = stageEndpoint(geometry, selectedWall, edge, point);
      if (openingLayer && selectedOpening) repair = {
        base: geometry, description: `Correct opening ${selectedOpening.id} ${edge}`,
        opening: { layer: openingLayer, before: selectedOpening, edge, point },
      };
      if (selection.layer === "buildingBoundary") repair = {
        base: geometry, description: `Move building boundary vertex ${pick.index + 1}`,
        boundaryVertex: { index: pick.index, point },
      };
      if (repair) {
        if (stageRepair(repair)) cancelPick();
        return;
      }
    }
    if (surface) {
      const polygon = [...surface.polygon];
      polygon.splice(pick.index + (pick.kind === "insert" ? 1 : 0), pick.kind === "insert" ? 0 : 1, point);
      editPolygon(polygon);
    } else if (selectedWall || selectedOpening) {
      const [start, end] = pick.index === 0 ? [point, points[1]] : [points[0], point];
      const widthPx = sourceDistance(start, end);
      if (widthPx < 1) {
        setProblem("The endpoints must be at least one source pixel apart.");
        return;
      }
      if (selectedWall) {
        const wall = { ...selectedWall, start, end };
        const edit = moveGeometryWall(geometry, wall, manual);
        if (!edit.next) {
          if (pick.kind === "move") setPick({ ...pick, proposal: undefined });
          setProblem(edit.issue ?? "The wall cannot move with its attached openings.");
          return;
        }
        if (wallUsed && pick.kind === "move") {
          setPick({ ...pick, proposal: { base: geometry, next: edit.next, wall } });
          setProblem("");
          return;
        }
        if (!change(edit.next)) return;
      } else if (openingLayer && selectedOpening) {
        if (!change({ ...geometry, [openingLayer]: geometry[openingLayer].map((opening) =>
          opening.id === selection.id ? { ...selectedOpening, start, end, widthPx } : opening) })) return;
      }
      setPick(undefined);
    }
  }

  function begin(next: Pick) {
    resetNavigation.current?.();
    setPick(next);
    setConfirmation(undefined);
    setJoin(undefined);
    setPanning(false);
    setDrawingGuide(undefined);
    setDrawingPoint(null);
    setProblem("");
  }

  function addOpening(layer: OpeningLayer) {
    if (pendingRepairs) return;
    setShowRepairs(false);
    begin({ kind: "opening", layer, mode: "automatic", id: crypto.randomUUID() });
  }

  function confirmNewWall() {
    if (pick?.kind !== "wall" || !pick.proposal || pick.proposal.base !== geometry) return;
    const { wall } = pick.proposal;
    const accepted = staging
      ? stageRepair({ base: geometry, description: `Add wall from ${describePoint(wall.start)} to ${describePoint(wall.end)}`, addedWalls: [wall] })
      : change({ ...geometry, walls: [...walls, wall] });
    if (!accepted) return;
    if (!staging) setSelection({ layer: "walls", id: wall.id });
    cancelPick();
  }

  function cancelPick() {
    resetNavigation.current?.();
    setPick(undefined);
    setJoin(undefined);
    setDrawingGuide(undefined);
    setDrawingPoint(null);
    setProblem("");
  }

  function selectWall(event: MouseEvent<SVGElement>, wall: Wall) {
    if (disabled || panning) return;
    if (pick?.kind === "join") {
      const first = walls.find((wall) => wall.id === pick.wallId);
      const overlay = event.currentTarget.ownerSVGElement;
      if (!first || !overlay) return;
      const candidate = joinGeometryWalls(geometry, first, wall, snapTolerance(overlay));
      setJoin(candidate);
      setProblem(candidate ? "" : "Choose a nearby wall in the same line with compatible thickness and no opening between the fragments.");
    } else {
      select({ layer: "walls", id: wall.id });
    }
  }

  function applyJoin() {
    if (!join) return;
    const accepted = staging ? stageRepair({
      base: geometry, description: `Join fragments at wall ${join.merged.id}`,
      walls: walls.filter((wall) => !join.next.walls.includes(wall)).map((before) =>
        ({ before, after: join.next.walls.find(({ id }) => id === before.id) })),
    }) : change(join.next);
    if (!accepted) return;
    setSelection({ layer: "walls", id: join.merged.id });
    cancelPick();
  }

  function removeElement() {
    const { layer } = selection;
    if (staging && selectedWall) {
      stageRepair({ base: geometry, description: `Remove wall ${selectedWall.id}`, walls: [{ before: selectedWall }] });
      return;
    }
    if (layer === "buildingBoundary" || !window.confirm(`Remove ${activeName} from this draft?`)) return;
    change({ ...geometry, [layer]: geometry[layer].filter((_, index) => index !== targetIndex) });
  }

  function restoreHistory(action?: () => void) {
    if (!action || pendingRepairs) return;
    cancelPick();
    setReviewSelection(new Set());
    clearRepairs();
    setCalibration(undefined);
    setProblem("");
    action();
  }

  function applyScale() {
    if (!calibration) return;
    const metresPerPixel = calibrateScale(...calibration, Number(distance));
    if (metresPerPixel === null) {
      setProblem("Enter a positive distance that gives a scale of no more than 10 m per source pixel.");
      return;
    }
    change({ ...geometry, scale: { ...scale, calibrated: true, metersPerPixel: metresPerPixel } });
  }

  function shapeProps(layer: Selection["layer"], item: { id?: string; uncertain?: boolean; manualReview?: boolean },
    key = elementKey(layer, item.id)) {
    const active = key === activeKey;
    const pending = elementNeedsReview(item);
    const selectedForReview = reviewSelection.has(key);
    const color = layer === "doors" ? "#16a34a" : layer === "windows" ? "#7c3aed" : "#2563eb";
    return {
      stroke: selectedForReview ? "#c084fc" : active ? "#22d3ee" : pending ? "#fbbf24" : color,
      strokeWidth: active && selectedForReview ? 7 : active || selectedForReview ? 4 : 2,
      strokeDasharray: pending ? "6 3" : undefined,
      vectorEffect: "non-scaling-stroke" as const,
      className: pick ? "pointer-events-none" : "cursor-pointer",
      onClick: () => {
        if (layer === "buildingBoundary") select(boundarySelection);
        else if (item.id) select({ layer, id: item.id, roomKey: layer === "rooms" ? key : undefined });
      },
    };
  }

  const reviewGroups = [
    { label: "boundary", elements: [{
      key: elementKey("buildingBoundary"), label: layerNames.buildingBoundary, pending: elementNeedsReview(buildingBoundary),
    }] },
    ...layers.map((layer) => ({
      label: layer,
      elements: geometry[layer].map((item, index) => ({
        key: layer === "rooms" ? roomKeys.get(rooms[index])! : elementKey(layer, item.id),
        label: elementName(layer, index, item.id),
        pending: elementNeedsReview(item),
      })),
    })),
  ];
  const automatic = pick?.kind === "opening" && pick.mode === "automatic" ? pick : undefined;
  const firstClick = automatic?.firstClick?.base === geometry ? automatic.firstClick : undefined;
  const automaticChoices = automatic?.automaticOptions?.base === geometry ? automatic.automaticOptions : undefined;
  const pendingPoint = pick?.kind === "wall" ? pick.start
    : pick?.kind === "opening" ? firstClick?.point ?? pick.start?.[0]?.point
    : pick?.kind === "scale" ? pick.first : undefined;
  const options = alignedChoices?.options;
  const chosen = options?.length === 1 ? options[0] :
    pick?.kind === "opening" ? options?.find(({ opening }) => endpointPairKey(opening) === pick.endpointPair) : undefined;
  const proposal = automaticChoices ? { ...automaticChoices.proposals[automaticChoices.selected], base: geometry }
    : alignedChoices ? chosen && { ...chosen, base: geometry } :
    pick?.kind === "opening" && pick.proposal?.base === geometry ? pick.proposal : undefined;
  const newWall = pick?.kind === "wall" && pick.proposal?.base === geometry ? pick.proposal.wall : undefined;
  const staleWallProposal = pick?.kind === "wall" && !!pick.proposal && !newWall;
  const issue = staleWallProposal ? "The draft changed. Cancel and choose the wall ends again."
    : pick?.kind === "opening" && alignedChoices?.issue ? openingRejection(alignedChoices.issue, pick.id)
    : dragPreview?.edit.issue ?? problem;
  const instruction = pick?.kind === "wall" ? newWall
    ? "The dashed green line shows the new wall. Check it against the drawing, then confirm."
    : `Click where the wall should ${pick.start ? "end" : "start"}.` :
    pick?.kind === "opening" ? issue ? "" : proposal
      ? automaticChoices && automaticChoices.proposals.length > 1
        ? "Choose a placement to highlight it on the drawing, then confirm."
        : "The dashed green line shows the opening. Check both edges, then confirm."
      : automatic ? firstClick ? "Click the other edge of the opening." : "Click either edge of the opening."
      : alignedChoices ? options ? "Choose a pair of ends in Placement details to preview the opening." : ""
      : pick.mode === "WALL_CUT" ? pick.start ? "Click the other edge of the opening on the same wall."
        : "Click the first edge of the opening on the wall."
        : pick.mode === "CORNER_GAP" ? pick.start
          ? "Click the nearby wall end across the opening." : "Click the wall that turns the corner, where the opening should start."
          : pick.start ? "Click near the wall end across the gap." : "Click near the wall end on one side of the gap." :
    pick?.kind === "join" ? join ? "Dashed green shows the joined wall. Confirm to apply." : "Click a compatible wall fragment to preview the join." :
    pick?.kind === "scale" ? `Select the ${pick.first ? "second" : "first"} calibration point.` :
    pick?.kind === "outline" ? "Click each vertex in order, then select Finish outline." :
    wallProposal ? "Check the wall and attached openings, then confirm the move." :
    pick ? "Select the new position on the plan." : "";
  const coordinateLabel = (index: number) => surface ? `Vertex ${index + 1}` : index === 0 ? "Start" : "End";
  const radius = Math.max(source.width, source.height) / (175 * zoom);
  const guide = dragPreview?.guide ?? drawingGuide;
  const pointHandles = points.map(([x, y], index) => (
      <g key={index} pointerEvents={pick || panning ? "none" : undefined}>
        <circle cx={x} cy={y} r={radius} fill="#083344" stroke="#67e8f9" strokeWidth="2"
          vectorEffect="non-scaling-stroke" pointerEvents="none" />
        <circle aria-label={selectedWall ? `Drag ${coordinateLabel(index).toLowerCase()} endpoint` : undefined}
          cx={x} cy={y} r={radius} fill="transparent" stroke="transparent" strokeWidth="8"
          vectorEffect="non-scaling-stroke" className={selectedWall ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair"}
          onPointerDown={selectedWall ? (event) => startWallDrag(event, selectedWall,
            index === 0 ? "start" : "end") : undefined}
          onClick={() => {
            if (!selectedWall && !disabled && !pick && (!staging || selection.layer !== "rooms")) begin({ kind: "move", index });
          }} />
      </g>
    ));
  const tools = expanded
    ? "flex min-w-0 max-w-full flex-nowrap items-center gap-2 overflow-x-auto overscroll-x-contain whitespace-nowrap [&>*]:shrink-0 lg:flex-wrap lg:overflow-visible"
    : "flex min-w-0 flex-wrap items-center gap-2";

  return (
    <dialog ref={workspace} open aria-label={expanded ? "Expanded geometry workspace" : undefined}
      onCancel={(event) => { event.preventDefault(); setExpanded(false); }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !(pick || panning || drag.current)) return;
        event.preventDefault();
        event.stopPropagation();
        cancelGesture();
      }}
      className={expanded ? "fixed inset-0 z-[100] m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-slate-900 text-slate-100"
        : "static m-0 w-full max-w-none bg-transparent text-inherit"}>
    <section aria-label="Geometry editor" className={expanded
      ? "flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-hidden bg-slate-900 p-2 sm:p-3"
      : "min-w-0 space-y-3 rounded-2xl border border-white/10 bg-slate-900 p-3 sm:p-4"}>
      <header className="shrink-0 space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <h2 className={`font-semibold text-slate-100 ${expanded ? "hidden sm:block" : ""}`}>Geometry editor</h2>
        <BmsButton type="button" size="sm" variant="secondary" onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Restore editor" : "Expand editor"}
        </BmsButton>
        {expanded && <>
          <span className="lg:hidden">
            <BmsButton type="button" size="sm" variant="secondary" aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((open) => !open)}>{drawerOpen ? "Close properties" : "Properties"}</BmsButton>
          </span>
          <span className="hidden lg:inline-flex">
            <BmsButton type="button" size="sm" variant="secondary" aria-expanded={!propertiesCollapsed}
              onClick={() => setPropertiesCollapsed((collapsed) => !collapsed)}>
              {propertiesCollapsed ? "Show properties" : "Collapse properties"}
            </BmsButton>
          </span>
        </>}
        {actions}
      </div>
      <div className={tools} aria-label="Plan tools">
        <BmsButton type="button" size="sm" variant="secondary" aria-pressed={!panning && !pick}
          disabled={disabled} onClick={cancelGesture}>Select / drag</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" aria-pressed={panning}
          disabled={!verified} onClick={() => {
            if (drag.current) return;
            resetNavigation.current?.();
            setDrawingPoint(null);
            setDrawingGuide(undefined);
            setPanning((value) => !value);
          }}>Pan</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={!verified || !!dragPreview || zoom <= 1}
          onClick={() => setPlanView((view) => ({ ...view, zoom: Math.max(1, view.zoom / 1.5) }))}>Zoom out</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={!verified || !!dragPreview || zoom >= MAX_PLAN_ZOOM}
          onClick={() => setPlanView((view) => ({ ...view, zoom: Math.min(MAX_PLAN_ZOOM, view.zoom * 1.5) }))}>Zoom in</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={!verified || !!dragPreview || fitted}
          onClick={() => setPlanView(FITTED_PLAN_VIEW)}>Fit to screen</BmsButton>
        <label className="flex items-center gap-2 text-xs text-slate-200">
          Image opacity
          <input className="w-20" type="range" min={0} max={1} step={0.05} value={opacity} disabled={!verified}
            onChange={(event) => setOpacity(event.target.valueAsNumber)} />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-200">
          <input type="checkbox" checked={snapping} disabled={disabled}
            onChange={(event) => { setSnapping(event.target.checked); setDrawingGuide(undefined); }} /> Snapping
        </label>
        <BmsButton type="button" size="sm" variant="secondary" disabled={disabled || !!dragPreview || pendingRepairs || !undo}
          onClick={() => restoreHistory(undo)}>Undo</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={disabled || !!dragPreview || pendingRepairs || !redo}
          onClick={() => restoreHistory(redo)}>Redo</BmsButton>
      </div>
      <div className={expanded ? "max-h-[32dvh] space-y-2 overflow-y-auto overscroll-contain" : "space-y-2"}>
          <fieldset disabled={disabled} className="flex min-w-0 flex-wrap gap-2" aria-label="Drawing tools">
            <div className={tools}>
            <BmsButton type="button" size="sm" variant="secondary" disabled={walls.length >= 2000 || !!pick}
              onClick={() => begin({ kind: "wall" })}>Add wall</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick}
              onClick={() => begin({ kind: "outline", layer: "buildingBoundary", points: [] })}>
              {buildingBoundary.polygon.length ? "Redraw building boundary" : "Draw building boundary"}
            </BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={staging || !!pick || rooms.length >= 500}
              onClick={() => begin({ kind: "outline", layer: "rooms", points: [] })}>Add room</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={pendingRepairs || !walls.length || doors.length >= 1000 || !!pick}
              onClick={() => addOpening("doors")}>Add door</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={pendingRepairs || !walls.length || windows.length >= 1000 || !!pick}
              onClick={() => addOpening("windows")}>Add window</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={staging || !!pick}
              onClick={() => { setCalibration(undefined); begin({ kind: "scale" }); }}>Pick calibration points</BmsButton>
            </div>
            {staging && pick?.kind === "wall" && <details className="text-sm text-slate-200">
              <summary className="cursor-pointer">Wall details</summary>
              <label className={labelClass}>New wall thickness (px)
                <input className={fieldClass} type="number" min={1} max={200} step="any"
                  disabled={!!pick.proposal}
                  value={pick.thicknessPx === undefined ? 4 : Number.isFinite(pick.thicknessPx) ? pick.thicknessPx : ""}
                  onChange={(event) => setPick({ ...pick, thicknessPx: event.target.valueAsNumber })} />
              </label>
            </details>}
            {newWall && <BmsButton type="button" size="sm" disabled={panning} onClick={confirmNewWall}>
              {staging ? "Confirm and stage wall" : "Confirm wall"}
            </BmsButton>}
            {pick?.kind === "outline" && <BmsButton type="button" size="sm" disabled={pick.points.length < 3}
              onClick={() => finishOutline(pick)}>Finish outline</BmsButton>}
            {automatic && firstClick && <BmsButton type="button" size="sm" variant="secondary"
              onClick={() => begin({ ...automatic, firstClick: undefined, automaticOptions: undefined })}>Choose both edges again</BmsButton>}
            {pick && <BmsButton type="button" size="sm" variant="secondary" onClick={cancelGesture}>Cancel tool</BmsButton>}
            {join && <BmsButton type="button" size="sm" disabled={panning} onClick={applyJoin}>Confirm join</BmsButton>}
            {wallProposal && <BmsButton type="button" size="sm" disabled={panning}
              onClick={() => { if (change(wallProposal.next)) cancelPick(); }}>Confirm wall move</BmsButton>}
            {proposal && pick?.kind === "opening" && <BmsButton type="button" size="sm" disabled={panning}
              onClick={() => {
                const previous = geometry[pick.layer].find(({ id }) => id === pick.id);
                const removed = walls.find(({ id }) => id === pick.removeWallId);
                const accepted = staging && pick.reassign && previous ? stageRepair({
                  base: geometry, description: `Reassign opening ${previous.id} to ${proposal.opening.wallRefs.join(" + ")}`,
                  opening: { layer: pick.layer, before: previous, after: proposal.opening },
                  walls: removed ? [{ before: removed }] : undefined,
                }) : change(proposal.next);
                if (accepted) {
                  setSelection({ layer: pick.layer, id: proposal.opening.id });
                  cancelPick();
                }
              }}>{pick.removeWallId ? "Confirm reassignment and wall removal" :
                pick.reassign ? "Confirm opening reassignment" : pick.layer === "doors" ? "Confirm door" : "Confirm window"}</BmsButton>}
          </fieldset>
          {(panning || instruction || guide) && <p role="status" className="text-cyan-200">
            {panning ? "Drag the plan to pan. Select Pan again to resume editing." :
              guide ? `${guide.label} snap${instruction ? ` · ${instruction}` : ""}` : instruction}
          </p>}
        {pendingRepairs && <div className="flex flex-wrap items-center gap-2 text-sm text-amber-200">
          <p>Apply or discard the staged repairs before adding an opening, using Undo, or leaving the editor.</p>
          <BmsButton type="button" size="sm" variant="secondary" onClick={() => {
            setDrawerOpen(true);
            setPropertiesCollapsed(false);
            repairPanel.current?.scrollIntoView({ block: "nearest" });
          }}>Show staged repairs</BmsButton>
        </div>}
        {automatic && automaticChoices && automaticChoices.proposals.length > 1 && (
          <fieldset disabled={disabled || panning} className="flex flex-wrap gap-2" aria-label="Choose opening placement">
            {automaticChoices.proposals.map(({ opening }, index) => (
              <BmsButton key={index} type="button" size="sm"
                variant={index === automaticChoices.selected ? "primary" : "secondary"}
                aria-pressed={index === automaticChoices.selected}
                onClick={() => {
                  setProblem("");
                  setPick({ ...automatic, automaticOptions: { ...automaticChoices, selected: index } });
                }}>
                {index + 1}. {placementLabels[opening.placementMode!]} · {opening.wallRefs.map((id) =>
                  `Wall ${walls.findIndex((wall) => wall.id === id) + 1}`).join(" and ")}
              </BmsButton>
            ))}
          </fieldset>
        )}
        {pick?.kind === "opening" && <fieldset disabled={disabled} className="min-w-0">
          <details className="space-y-2 text-sm text-slate-200">
            <summary className="cursor-pointer">Placement details</summary>
            <label className={labelClass}>Placement mode
              <select className={fieldClass} value={pick.mode} onChange={(event) => {
                setDrawingPoint(null);
                setProblem("");
                setPick({ ...pick, mode: event.target.value as OpeningPick["mode"], start: undefined,
                  startWall: undefined, endWall: undefined, proposal: undefined, manualEndpoints: undefined,
                  endpointPair: undefined, firstClick: undefined, automaticOptions: undefined });
              }}>
                {!pick.reassign && <option value="automatic">Automatic placement</option>}
                {openingPlacementModes.map((mode) => <option key={mode} value={mode}>{placementLabels[mode]}</option>)}
              </select>
            </label>
            <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
              {proposal && <p className="break-words">
                Supporting walls {proposal.opening.wallRefs.join(" + ")}
                {pick.removeWallId && ` · Remove ${pick.removeWallId}`}
              </p>}
              {!automatic && [pick.mode === "WALL_CUT" ? "Carrier wall" : pick.mode === "CORNER_GAP" ? "Perpendicular wall" : "First wall",
                ...(pick.mode === "WALL_CUT" ? [] : [pick.mode === "CORNER_GAP" ? "Aligned wall" : "Second wall"])].map((label, index) =>
                <label key={label} className={labelClass}>{label}
                  <select className={fieldClass} value={(index === 0 ? pick.startWall : pick.endWall) ?? ""}
                    onChange={(event) => {
                      const id = event.target.value || undefined;
                      setProblem("");
                      setDrawingPoint(null);
                      setPick({ ...pick, proposal: undefined, endpointPair: undefined,
                        ...(index === 0 ? { startWall: id, start: undefined } : { endWall: id }) });
                    }}>
                    <option value="">Pick on plan</option>
                    {openingGeometry.walls.map((wall, wallIndex) => wall.id !== pick.removeWallId &&
                      <option key={wall.id} value={wall.id}>{elementName("walls", wallIndex, wall.id)}</option>)}
                  </select>
                </label>)}
              {options && options.length > 1 && <label className={labelClass}>Endpoint pair
                <select className={fieldClass} value={pick.endpointPair ?? ""} onChange={(event) =>
                  setPick({ ...pick, endpointPair: event.target.value || undefined })}>
                  <option value="">Choose endpoints</option>
                  {options.map(({ opening }) => {
                    const key = endpointPairKey(opening);
                    return <option key={key} value={key}>({opening.start.join(", ")}) → ({opening.end.join(", ")})</option>;
                  })}
                </select>
              </label>}
              {pick.mode === "ALIGNED_GAP" && pick.startWall && pick.endWall && <BmsButton type="button" size="sm" variant="secondary"
                onClick={() => begin({ ...pick, manualEndpoints: !pick.manualEndpoints, start: undefined, proposal: undefined, endpointPair: undefined })}>
                {pick.manualEndpoints ? "Use selected wall endpoints" : "Pick endpoints on plan"}
              </BmsButton>}
              {pick.reassign && selectedOpening && <label className={labelClass}>Remove old supporting wall
                <select className={fieldClass} value={pick.removeWallId ?? ""} onChange={(event) => {
                  setProblem("");
                  setDrawingPoint(null);
                  setPick({ ...pick, removeWallId: event.target.value || undefined, start: undefined,
                    startWall: undefined, endWall: undefined, proposal: undefined, endpointPair: undefined });
                }}>
                  <option value="">Keep existing walls</option>
                  {selectedOpening.wallRefs.filter((id) => walls.some((wall) => wall.id === id) && !mountedWallIds.includes(id)).map((id) =>
                    <option key={id} value={id}>{elementName("walls", walls.findIndex((wall) => wall.id === id), id)}</option>)}
                </select>
              </label>}
            </div>
          </details>
        </fieldset>}
        {issue && <p role="alert" className="break-words text-sm text-amber-200">{issue}</p>}
        {feedback}
      </div>
      </header>
      <div className={expanded ? `relative grid min-h-0 min-w-0 flex-1 gap-2 ${propertiesCollapsed
        ? "lg:grid-cols-[minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,1fr)_var(--properties-width)]"}`
        : "grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)]"}
        style={{ "--properties-width": `clamp(14rem, ${propertiesWidth}%, 45%)` } as CSSProperties}>
        <RegisteredPlan
          resolvedImageUrl={originalImage ? null : resolvedImageUrl}
          imageLoadError={imageLoadError ?? verificationError}
          verifiedRaster={verifiedRaster}
          source={source}
          fillViewport={expanded}
          onReady={(ready) => { setVerified(ready); onVerification(ready); }}
          viewport={{ view: planView, opacity, panning, canNavigate: () => !drag.current, onViewChange: setPlanView,
            resetNavigationRef: resetNavigation }}
        >
          {verified && (
            <svg
              aria-label="Geometry overlay"
              className={`absolute inset-0 h-full w-full ${pick ? "cursor-crosshair" : ""}`}
              viewBox={`0 0 ${source.width} ${source.height}`}
              preserveAspectRatio="none"
              onClick={place}
              onPointerMove={trackPointer}
              onPointerUp={(event) => endWallDrag(event, true)}
              onPointerCancel={(event) => {
                endWallDrag(event, false);
                setDrawingGuide(undefined);
                setDrawingPoint(null);
              }}
              onLostPointerCapture={(event) => endWallDrag(event, false)}
              onPointerLeave={() => { setDrawingGuide(undefined); setDrawingPoint(null); }}
            >
              {buildingBoundary.polygon.length > 0 && <polygon points={pointList(buildingBoundary.polygon)}
                fill="#22d3ee12" {...shapeProps("buildingBoundary", buildingBoundary)} />}
              {pick?.kind === "outline" && <>
                <polyline points={pointList(pick.points)} stroke="#f472b6" strokeWidth="3" fill="none"
                  vectorEffect="non-scaling-stroke" pointerEvents="none" />
                {pick.points.map(([x, y], index) => (
                  <circle key={index} cx={x} cy={y} r={radius} fill="#f472b6" pointerEvents="none" />
                ))}
              </>}
              {rooms.map((room) => (
                <polygon key={roomKeys.get(room)} points={pointList(room.polygon)} fill="#38bdf819"
                  {...shapeProps("rooms", room, roomKeys.get(room))} />
              ))}
              {!selectedWall && pointHandles}
              {walls.map((wall, index) => {
                const preview = dragPreview?.wall ?? wallProposal?.wall;
                const rendered = preview?.id === wall.id ? preview : wall;
                const line = pointList([rendered.start, rendered.end]);
                const pendingRemoval = proposal && pick?.kind === "opening" && pick.removeWallId === wall.id;
                const interactive = !panning && (!pick || pick.kind === "join");
                return <g key={wall.id}
                  onClick={interactive ? (event) => selectWall(event, wall) : undefined}
                  onPointerDown={interactive ? (event) => startWallDrag(event, wall, "wall") : undefined}>
                  <polyline points={line} fill="none" stroke="#1e40af55" strokeWidth={wall.thicknessPx}
                    pointerEvents={interactive ? "stroke" : "none"} />
                  <polyline points={line} fill="none" {...shapeProps("walls", wall)} pointerEvents="none"
                    {...(pendingRemoval && { "aria-label": `Wall to remove: ${wall.id}`, stroke: "#fb7185", strokeDasharray: "4 3" })} />
                  {interactive && <polyline aria-label={elementName("walls", index, wall.id)}
                    points={line} fill="none" stroke="transparent" strokeWidth={16} vectorEffect="non-scaling-stroke" pointerEvents="stroke"
                    className={pick?.kind === "join" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"} />}
                </g>;
              })}
              {(["doors", "windows"] as const).map((layer) => geometry[layer].map((opening, index) => {
                const preview = (dragPreview?.edit.next ?? wallProposal?.next)?.[layer][index];
                const line = pointList(preview ? [preview.start, preview.end] : [opening.start, opening.end]);
                return <g key={opening.id}>
                  <polyline points={line} fill="none" {...shapeProps(layer, opening)} pointerEvents="none"
                    {...(selectedOpening === opening && { strokeWidth: 6, strokeDasharray: undefined })} />
                  {!pick && !panning && <polyline points={line} fill="none" stroke="transparent"
                    aria-label={elementName(layer, index, opening.id)} strokeWidth={14} vectorEffect="non-scaling-stroke" pointerEvents="stroke"
                    className="cursor-pointer" onClick={() => select({ layer, id: opening.id })} />}
                </g>;
              }))}
              <g pointerEvents="none">
                {walls.filter(({ id }) => highlightedWallIds.includes(id)).map((wall) =>
                  <polyline key={wall.id} aria-label={`Issue wall ${wall.id}`} points={pointList([wall.start, wall.end])}
                    fill="none" stroke="#f59e0b" strokeWidth={9} strokeOpacity={0.65} vectorEffect="non-scaling-stroke" />)}
                {retainedDuplicates.map((wall) => <polyline key={wall.id} aria-label={`Retained wall ${wall.id}`}
                  points={pointList([wall.start, wall.end])} fill="none" stroke="#4ade80" strokeWidth={3}
                  strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />)}
                {repairPreview.map(({ before, after, key }) => <g key={key}>
                  {before && <polyline aria-label={`Current wall ${before.id}`} points={pointList([before.start, before.end])}
                    fill="none" stroke="#fb923c" strokeWidth={6} vectorEffect="non-scaling-stroke" />}
                  {after && <polyline aria-label={`Proposed wall ${after.id}`} points={pointList([after.start, after.end])}
                    fill="none" stroke="#4ade80" strokeWidth={draftPreview ? 5 : 3} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />}
                </g>)}
                {draftPreview && draftPreview.buildingBoundary !== buildingBoundary && <>
                  <polygon aria-label="Current building boundary" points={pointList(buildingBoundary.polygon)}
                    fill="none" stroke="#fb923c" strokeWidth={4} vectorEffect="non-scaling-stroke" />
                  <polygon aria-label="Proposed building boundary" points={pointList(draftPreview.buildingBoundary.polygon)}
                    fill="none" stroke="#4ade80" strokeWidth={4} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
                </>}
                {draftPreview && (["doors", "windows"] as const).flatMap((layer) => draftPreview[layer]
                  .map((after, index) => ({ before: geometry[layer][index], after }))
                  .filter(({ before, after }) => before !== after)
                  .map(({ before, after }) => <g key={elementKey(layer, after.id)}>
                    <polyline aria-label={`Current opening ${before.id}`} points={pointList([before.start, before.end])}
                      fill="none" stroke="#fb923c" strokeWidth={5} vectorEffect="non-scaling-stroke" />
                    <polyline aria-label={`Proposed opening ${after.id}`} points={pointList([after.start, after.end])}
                      fill="none" stroke="#4ade80" strokeWidth={5} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
                  </g>))}
              </g>
              {!pick && !dragPreview && issues.filter(({ type }) => type === "missing").map(({ id, endpoints }) => {
                const ends = endpoints?.flatMap(({ wallId, edge }) => {
                  const wall = walls.find((item) => item.id === wallId);
                  return wall ? [wall[edge]] : [];
                });
                return ends?.length === 2 && <polyline key={id} aria-label="Possible missing wall section" points={pointList(ends)}
                  fill="none" stroke="#fb923c" strokeWidth="4" strokeDasharray="5 4"
                  vectorEffect="non-scaling-stroke" pointerEvents="none" />;
              })}
              {reviewSelection.has(activeKey) && points.length > 1 && (
                <polyline aria-label="Editing target outline" points={pointList(surface ? [...points, points[0]] : points)}
                  fill="none" stroke="#22d3ee" strokeWidth="3" vectorEffect="non-scaling-stroke" pointerEvents="none" />
              )}
              {selectedWall && pointHandles}
              {join && <polyline aria-label="Joined wall preview" points={pointList([join.merged.start, join.merged.end])}
                fill="none" stroke="#4ade80" strokeWidth={6} strokeDasharray="8 4" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
              {newWall && <polyline aria-label="Proposed wall" points={pointList([newWall.start, newWall.end])}
                fill="none" stroke="#4ade80" strokeWidth="5" strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke" pointerEvents="none" />}
              {pendingPoint && drawingPoint && !proposal && !automatic && (pick?.kind === "wall" || pick?.kind === "opening") &&
                <polyline points={pointList([pendingPoint, guide?.point ?? drawingPoint])} fill="none" stroke="#f472b6"
                  strokeWidth={3} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
              {guide && <circle aria-label={`${guide.label} snap`} cx={guide.point[0]} cy={guide.point[1]} r={radius * 1.8}
                fill="none" stroke="#4ade80" strokeWidth="3" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
              {calibration && (
                <polyline points={pointList(calibration)} stroke="#f472b6" strokeWidth="3" fill="none"
                  vectorEffect="non-scaling-stroke" pointerEvents="none" />
              )}
              {proposal && (
                <g aria-label="Snapped opening preview" pointerEvents="none">
                  {automatic && walls.filter(({ id }) => proposal.opening.wallRefs.includes(id)).map((wall) => (
                    <polyline key={wall.id} points={pointList([wall.start, wall.end])} fill="none"
                      stroke="#22d3ee" strokeWidth="3" vectorEffect="non-scaling-stroke" />
                  ))}
                  <polyline points={pointList([proposal.opening.start, proposal.opening.end])} fill="none" stroke="#4ade80"
                    strokeWidth="4" strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
                  {[proposal.opening.start, proposal.opening.end].map(([x, y], index) => (
                    <circle key={index} aria-label={index === 0 ? "Snapped first edge" : "Snapped second edge"}
                      cx={x} cy={y} r={radius * 1.5} fill="#4ade80" />
                  ))}
                </g>
              )}
              {(!proposal && pendingPoint ? [pendingPoint] : calibration ?? []).map(([x, y], index) => (
                <circle key={index} cx={x} cy={y} r={radius} fill="#f472b6" pointerEvents="none"
                  aria-label={firstClick ? "First opening edge" : undefined} />
              ))}
            </svg>
          )}
        </RegisteredPlan>
        <aside aria-label="Geometry properties" className={expanded
          ? `min-h-0 min-w-0 overflow-y-auto overscroll-contain rounded-lg bg-slate-900 p-2
              absolute inset-y-0 right-0 z-10 w-[min(24rem,calc(100%_-_1.5rem))] border border-white/15 lg:static lg:w-auto
              ${drawerOpen ? "block" : "hidden"} ${propertiesCollapsed ? "lg:hidden" : "lg:block"}`
          : "min-w-0 space-y-2 lg:max-h-[70dvh] lg:overflow-y-auto lg:pr-1"}>
          {expanded && <label className="mb-2 hidden text-xs text-slate-200 lg:grid">Properties panel width
            <input type="range" min={16} max={45} value={propertiesWidth}
              onChange={(event) => setPropertiesWidth(event.target.valueAsNumber)} />
          </label>}
      {!manual && <BmsButton type="button" size="sm" variant="secondary" aria-expanded={showRepairs}
        disabled={!verified || !!pick || !!dragPreview || showRepairs && pendingRepairs} onClick={() => {
          if (!showRepairs && !selectedWall && !selectedOpening) focusIssue(activeIssue);
          setConfirmation(undefined);
          setShowRepairs((value) => !value);
        }}>{showRepairs ? "Leave repair mode" : "Repair geometry"}</BmsButton>}
      {showRepairs && (verified || pendingRepairs) && <section ref={repairPanel} aria-label="Geometry repairs"
        className="space-y-2 rounded-lg border border-white/15 bg-slate-950 p-3 text-sm text-slate-200">
        <p role="status">{issues.length} unresolved {issues.length === 1 ? "issue" : "issues"} · {safeIssues.length} safe {safeIssues.length === 1 ? "repair" : "repairs"}</p>
        {activeIssue && <div className="flex flex-wrap items-center gap-2">
          <BmsButton type="button" size="sm" variant="secondary" disabled={issueIndex === 0 || !!pick}
            onClick={() => focusIssue(issues[issueIndex - 1])}>Previous issue</BmsButton>
          <BmsButton type="button" size="sm" variant="secondary" disabled={issueIndex === issues.length - 1 || !!pick}
            onClick={() => focusIssue(issues[issueIndex + 1])}>Next issue</BmsButton>
        </div>}
        {!!issues.length && <ul aria-label="Detected geometry issues" className="max-h-36 space-y-1 overflow-auto">
          {issues.map((issue) => {
            const guidance = geometryIssueGuidance(issue);
            return <li key={issue.id} className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={!!pick || !!dragPreview} aria-current={activeIssue?.id === issue.id ? "true" : undefined}
                className="text-left text-cyan-200 underline" onClick={() => focusIssue(issue)}>{issue.message}</button>
              {issue.repair ? <label className="inline-flex items-center gap-1">
                <input type="checkbox" aria-label={`Select repair: ${issue.message}`}
                  checked={selectedIds?.has(issue.id) ?? false} disabled={!canApplyRepair || stagedIsStale}
                  onChange={(event) => toggleRepair(issue.id, event.target.checked)} /> Select repair
              </label> : <span>Check against the drawing.</span>}
              {activeIssue?.id === issue.id && guidance && <p className="w-full text-slate-300">{guidance}</p>}
            </li>;
          })}
        </ul>}
        {selectedWall && staging && (!mountedWallIds.includes(selectedWall.id) ?
          <fieldset disabled={!canApplyRepair || stagedIsStale}>
            <EndpointRepairFields key={JSON.stringify([selectedWall.id, selectedWall.start, selectedWall.end, activeIssue?.id])}
              wall={selectedWall} walls={walls}
              initialEdge={activeIssue?.endpoints?.find(({ wallId }) => wallId === selectedWall.id)?.edge}
              source={source} onStage={(edge, point, snap) => {
                if (sourceDistance(selectedWall[edge], point) > 0) stageRepair(stageEndpoint(geometry, selectedWall, edge, point, snap));
                else setProblem("Choose a different endpoint position.");
              }} />
          </fieldset> : <p>This wall supports an equipment placement.</p>)}
        {staging && <p>Use Add wall, Redraw building boundary, or Reassign opening to stage a manual correction.</p>}
        {!!stagedRepairs.length && <ul aria-label="Staged corrections" className="max-h-36 space-y-1 overflow-auto">
          {stagedRepairs.map((repair, index) => <li key={index} className="flex flex-wrap items-center gap-2">
            {repair.description}
            <button type="button" disabled={!!pick || !!dragPreview} className="text-rose-200 underline"
              aria-label={`Unstage ${repair.description}`} onClick={() => {
                setConfirmation(undefined);
                setStagedRepairs((current) => current.filter((_, position) => index !== position));
              }}>Unstage</button>
          </li>)}
        </ul>}
        {(repairPreview.length > 0 || draftPreview) && <p>Orange shows current geometry. Green shows proposed geometry.</p>}
        {stagedIsStale ? <p role="alert">The geometry has changed. Discard the staged selection and review the current draft.</p>
          : batchPreview?.error && <p role="alert">{batchPreview.error}</p>}
        {confirmation ? <div role="group" aria-label="Confirm repair batch" className="flex flex-wrap items-center gap-2">
          <span>Apply {confirmation.issues.length + confirmation.staged.length} selected corrections in one undo step?</span>
          <BmsButton type="button" size="sm" disabled={!canApplyRepair || stagedIsStale || !!batchPreview?.error}
            onClick={applyRepairs}>Apply reviewed repairs</BmsButton>
          <BmsButton type="button" size="sm" variant="secondary" onClick={() => setConfirmation(undefined)}>Cancel confirmation</BmsButton>
        </div> : <div className="flex flex-wrap gap-2">
          <BmsButton type="button" size="sm" variant="secondary"
            disabled={!canApplyRepair || stagedIsStale || !hasBatch || !!batchPreview?.error}
            onClick={() => reviewRepairs(selectedRepairs)}>Review staged repairs</BmsButton>
          {!!safeIssues.length && <BmsButton type="button" size="sm" disabled={!canApplyRepair || stagedIsStale}
            onClick={() => reviewRepairs(safeIssues)}>Review all safe repairs</BmsButton>}
          {(stagedIsStale || hasBatch) && <BmsButton type="button" size="sm" variant="secondary"
            disabled={!!pick || !!dragPreview} onClick={clearRepairs}>Discard staged repairs</BmsButton>}
        </div>}
      </section>}
        <fieldset disabled={disabled} className="min-w-0 space-y-3 text-sm disabled:opacity-60">
          <label className={labelClass}>
            Editing target
            <select className={fieldClass} value={activeKey} disabled={!!pick}
              onChange={(event) => {
                const key = event.target.value;
                const [layer, id] = JSON.parse(key) as [Selection["layer"], string | null];
                if (layer === "buildingBoundary") select(boundarySelection);
                else if (id) select({ layer, id, roomKey: layer === "rooms" ? key : undefined });
              }}>
              <option value={elementKey("buildingBoundary")}>Building boundary{elementNeedsReview(buildingBoundary) ? " — review required" : ""}</option>
              {layers.map((layer) => (
                <optgroup key={layer} label={layer}>
                  {geometry[layer].map((item, index) => {
                    const key = layer === "rooms" ? roomKeys.get(rooms[index]) : elementKey(layer, item.id);
                    return <option key={key} value={key}>
                      {elementName(layer, index, item.id)}{elementNeedsReview(item) ? " — review required" : ""}
                    </option>;
                  })}
                </optgroup>
              ))}
            </select>
          </label>
          {selectedWall && (
            <>
              <label className={labelClass}>
                Wall thickness (px)
                <input className={fieldClass} type="number" min={1} max={200} step="any"
                  disabled={staging || !!pick || mountedWallIds.includes(selectedWall.id)}
                  value={Number.isFinite(selectedWall.thicknessPx) ? selectedWall.thicknessPx : ""}
                  onChange={(event) => {
                    const thicknessPx = event.target.valueAsNumber;
                    change({ ...geometry, walls: walls.map((wall) => wall.id === selectedWall.id ? { ...wall, thicknessPx } : wall) });
                  }} />
              </label>
              <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick || wallUsed || walls.length <= 1}
                onClick={() => begin({ kind: "join", wallId: selectedWall.id })}>Join with another wall</BmsButton>
              {wallUsed && <p className="text-slate-300">Reassign this wall’s door and window references before removing it.</p>}
              {walls.length <= 1 && <p className="text-slate-300">The draft requires at least one wall.</p>}
            </>
          )}
          {selection.layer !== "buildingBoundary" && <BmsButton type="button" size="sm" variant="secondary"
            disabled={!!pick || wallUsed || staging && !selectedWall || !!selectedWall && mountedWallIds.includes(selectedWall.id) ||
              (!manual && ((selectedWall && walls.length <= 1) ||
              (selection.layer === "rooms" && rooms.length <= 1)))}
            onClick={removeElement}>Remove {activeName}</BmsButton>}
          {selectedOpening && openingLayer && <>
            <p className="break-words text-slate-200">
              {selectedOpening.placementMode ? placementLabels[selectedOpening.placementMode] : "Legacy gap"} · {selectedOpening.wallRefs.join(" + ")}
            </p>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick}
              onClick={() => {
                begin({ kind: "opening", layer: openingLayer, id: selectedOpening.id, reassign: true,
                  mode: selectedOpening.placementMode ?? "ALIGNED_GAP" });
                setDrawerOpen(false);
              }}>Reassign opening</BmsButton>
          </>}
          <label className={labelClass}>
            Global wall height (m)
            <input className={fieldClass} type="number" min={1} max={10} step="any" disabled={staging || !!pick}
              value={Number.isFinite(wallHeightMeters) ? wallHeightMeters : ""}
              onChange={(event) => change({ ...geometry, wallHeightMeters: event.target.valueAsNumber })} />
          </label>
          {calibration && (
            <div className="space-y-2">
              <label className={labelClass}>
                Known distance (m) across {sourceDistance(...calibration).toFixed(2)} px
                <input className={fieldClass} type="number" min="0" step="any" value={distance} onChange={(event) => setDistance(event.target.value)} />
              </label>
              <BmsButton type="button" size="sm" disabled={staging || !!pick} onClick={applyScale}>Apply calibration</BmsButton>
            </div>
          )}
          <p className="text-slate-300">{scale.calibrated ? `Scale ${scale.metersPerPixel?.toPrecision(6)} m/px` : "Scale uncalibrated."}</p>
          <details className="space-y-2">
            <summary className="cursor-pointer text-slate-200">Point coordinates</summary>
            <div className="max-h-44 space-y-1 overflow-y-auto" aria-label="Element points">
              {points.map(([x, y], index) => (
                <div key={index} className="flex flex-wrap items-center gap-1.5">
                  <span className="min-w-24 text-slate-300">{coordinateLabel(index)} ({x.toFixed(1)}, {y.toFixed(1)})</span>
                  <button type="button" disabled={!!pick || staging && selection.layer === "rooms"}
                    className="text-cyan-200 underline disabled:opacity-50"
                    aria-label={`Move ${coordinateLabel(index)}`} onClick={() => begin({ kind: "move", index })}>Move</button>
                  {surface && (
                    <>
                      <button type="button" disabled={!!pick || points.length >= 1000 || staging && selection.layer === "rooms"}
                        className="text-cyan-200 underline disabled:opacity-50"
                        aria-label={`Insert after ${coordinateLabel(index)}`} onClick={() => begin({ kind: "insert", index })}>Insert after</button>
                      <button type="button" disabled={!!pick || points.length <= 3 || staging && selection.layer === "rooms"}
                        className="text-rose-200 underline disabled:opacity-50"
                        aria-label={`Remove ${coordinateLabel(index)}`}
                        onClick={() => editPolygon(points.filter((_, position) => position !== index))}>Remove</button>
                    </>
                  )}
                </div>
              ))}
            </div>
          </details>
          {!manual && !pendingRepairs && <FloorPlanModelReviewPanel geometry={geometry} selected={selected} activeName={activeName}
            onConfirmElement={() => confirmElements(new Set([activeKey]))}
            buildingReview={buildingReview} onChange={onChange} picking={!!pick}
            groups={reviewGroups} selection={reviewSelection}
            onSelect={setReviewSelection} onConfirmSelection={(keys) => {
              confirmElements(keys);
              setReviewSelection(new Set());
            }} />}
        </fieldset>
        </aside>
      </div>
    </section>
    </dialog>
  );
}
