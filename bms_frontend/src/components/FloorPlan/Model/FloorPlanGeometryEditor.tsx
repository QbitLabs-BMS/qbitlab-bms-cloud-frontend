import { useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";

import { BmsButton } from "@/components/UI";
import {
  calibrateScale, disconnectedWallEndpoints, elementNeedsReview, geometryEditIssue, isSimpleSourcePolygon,
  joinGeometryWalls, placeGeometryOpening, reopenGeometryReview, snapWallPoint, sourceDistance,
  type BuildingScene, type GeometryDocument, type OpeningLayer, type SnapGuide, type SourcePoint,
} from "./geometry";
import { applyGeometryRepairs, diagnoseGeometry, type RepairIssue } from "./geometryRepair";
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
type Pick =
  | { kind: "wall"; start?: SourcePoint }
  | { kind: "opening"; layer: OpeningLayer; start?: SourcePoint; openingId?: string; proposal?: OpeningProposal }
  | { kind: "join"; wallId: string }
  | { kind: "outline"; layer: "buildingBoundary" | "rooms"; points: SourcePoint[] }
  | { kind: "move" | "insert"; index: number }
  | { kind: "scale"; first?: SourcePoint };
type Wall = GeometryDocument["walls"][number];
type Room = GeometryDocument["rooms"][number];
type WallDrag = {
  pointer: number;
  origin: SourcePoint;
  original: Wall;
  part: "wall" | "start" | "end";
  preview?: { wall: Wall; guide?: SnapGuide };
};

const layerNames = { walls: "Wall", doors: "Door", windows: "Window", rooms: "Room", buildingBoundary: "Building boundary" };
const fieldClass = "min-w-0 w-full rounded-lg border border-white/20 bg-slate-950 px-2 py-1.5 text-slate-100";
const labelClass = "grid min-w-0 gap-1 text-sm text-slate-200";

function elementName(layer: Selection["layer"], index: number, id?: string) {
  return layer === "buildingBoundary" ? layerNames.buildingBoundary : `${layerNames[layer]} ${index + 1} (${id})`;
}

function elementKey(layer: Selection["layer"], id?: string) {
  return JSON.stringify([layer, id ?? null]);
}

function pointList(points: SourcePoint[]) {
  return points.map(([x, y]) => `${x},${y}`).join(" ");
}

function wallView(wall: Wall, source: GeometryDocument["source"], zoom: number): PlanView {
  const [a, b] = [wall.start, wall.end];
  const span = Math.max(Math.abs(a[0] - b[0]) / source.width, Math.abs(a[1] - b[1]) / source.height);
  return {
    zoom: Math.max(1, Math.min(MAX_PLAN_ZOOM, Math.max(2, zoom), 0.8 / span)),
    center: [(a[0] + b[0]) / (2 * source.width), (a[1] + b[1]) / (2 * source.height)],
  };
}

export default function FloorPlanGeometryEditor({
  imageUrl, geometry, busy, manual = false, originalImage = manual,
  onChange, onVerification, undo, redo, repairIssues, repairTarget, repairDisabled, repairBaseline,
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
}) {
  const { resolvedImageUrl, imageLoadError, verifiedRaster, verificationError } =
    useFloorPlanImage(imageUrl, originalImage ? geometry.source.sha256 : undefined);
  const [verified, setVerified] = useState(false);
  const [target, setSelection] = useState<Selection>(() => {
    const wall = geometry.walls.find(({ id }) => id === repairTarget?.wallId);
    return wall ? { layer: "walls", id: wall.id } : boundarySelection;
  });
  const [duplicateRooms] = useState(() => ({ keys: new WeakMap<Room, string>(), next: 0 }));
  const [showRepairs, setShowRepairs] = useState(!!repairTarget);
  const [focusedIssue, setFocusedIssue] = useState(repairTarget?.issueId);
  const [repairSelection, setRepairSelection] = useState<{ document: GeometryDocument; ids: ReadonlySet<string> }>();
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
  const visualWall = dragPreview?.wall ?? selectedWall;
  const disconnected = useMemo(() => disconnectedWallEndpoints(geometry), [geometry]);
  const openingLayer = selection.layer === "doors" || selection.layer === "windows" ? selection.layer : undefined;
  const selectedOpening = openingLayer ? geometry[openingLayer][targetIndex] : undefined;
  const surface = selection.layer === "buildingBoundary" ? buildingBoundary :
    selection.layer === "rooms" ? rooms[targetIndex] : undefined;
  const selected = selectedWall ?? selectedOpening ?? surface;
  const wallUsed = !!selectedWall && [...doors, ...windows].some((opening) => opening.wallRefs.includes(selectedWall.id));
  const issues = useMemo(() => repairIssues ?? diagnoseGeometry(geometry), [geometry, repairIssues]);
  const focusedIndex = issues.findIndex(({ id }) => id === focusedIssue);
  const issueIndex = Math.max(0, focusedIndex);
  const activeIssue = issues[issueIndex];
  const safeIssues = issues.filter((issue) => issue.repair);
  const highlightedWallIds = showRepairs ? activeIssue?.wallIds ?? [] : [];
  const selectedIds = repairSelection?.document === geometry ? repairSelection.ids : undefined;
  const repairPreview = showRepairs ? safeIssues.flatMap((issue) => (issue.repair ?? []).map((change) => ({
    ...change, key: JSON.stringify([issue.id, change.before.id]), selected: selectedIds?.has(issue.id),
  }))) : [];
  const retainedDuplicates = showRepairs ? safeIssues.filter(({ type }) => type === "duplicate").flatMap(({ wallIds, repair }) =>
    walls.filter(({ id }) => wallIds.includes(id) && !repair?.some(({ before }) => before.id === id))) : [];
  const canApplyRepair = !disabled && !repairDisabled && !pick && !dragPreview;

  function focusIssue(issue?: RepairIssue) {
    setFocusedIssue(issue?.id);
    const wall = walls.find(({ id }) => issue?.wallIds.includes(id));
    setSelection(wall ? { layer: "walls", id: wall.id } : boundarySelection);
    if (wall) setPlanView((view) => wallView(wall, source, view.zoom));
  }

  function toggleRepair(id: string, checked: boolean) {
    const ids = new Set(selectedIds);
    if (checked) ids.add(id);
    else ids.delete(id);
    setRepairSelection({ document: geometry, ids });
  }

  function applyRepairs(batch: readonly RepairIssue[]) {
    if (!canApplyRepair) return;
    const result = applyGeometryRepairs(geometry, batch, repairBaseline);
    if (!result.geometry) {
      setProblem(result.error ?? "The repairs could not be applied.");
      return;
    }
    setProblem("");
    setReviewSelection(new Set());
    setRepairSelection(undefined);
    const id = batch[0]?.repair?.find(({ after }) => after)?.after?.id ?? batch[0]?.wallIds[0];
    const wall = result.geometry.walls.find((wall) => wall.id === id);
    setSelection(wall ? { layer: "walls", id: wall.id } : boundarySelection);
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
    const issue = geometryEditIssue(geometry, next, manual);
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

  function startWallDrag(event: PointerEvent<SVGElement>, original: Wall, part: WallDrag["part"]) {
    if (disabled || panning || pick || event.button !== 0 || drag.current) return;
    const overlay = event.currentTarget.ownerSVGElement;
    const origin = overlay && pointInSourceImage(event.clientX, event.clientY, overlay.getBoundingClientRect(), source.width, source.height);
    if (!overlay || !origin) return;
    event.preventDefault();
    select({ layer: "walls", id: original.id });
    drag.current = { pointer: event.pointerId, original, origin, part };
    overlay.setPointerCapture(event.pointerId);
  }

  function trackPointer(event: PointerEvent<SVGSVGElement>) {
    if (disabled || panning) return;
    const point = sourcePoint(event);
    const tolerance = snapTolerance(event.currentTarget);
    const gesture = drag.current;
    if (!gesture) {
      if (pick?.kind === "wall" || pick?.kind === "opening") setDrawingPoint(point);
      setDrawingGuide(point && pick?.kind === "wall" && snapping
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
    gesture.preview = { wall, guide };
    setDragPreview(gesture.preview);
  }

  function endWallDrag(event: PointerEvent<SVGSVGElement>, commit: boolean) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    if (commit) trackPointer(event);
    drag.current = null;
    setDragPreview(undefined);
    if (!commit || disabled || !gesture.preview || !sourcePoint(event)) return;
    const { wall } = gesture.preview;
    if (sourceDistance(wall.start, gesture.original.start) < 0.001 &&
        sourceDistance(wall.end, gesture.original.end) < 0.001) return;
    change({ ...geometry, walls: walls.map((candidate) => candidate.id === wall.id ? wall : candidate) });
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

  function editOpening(next: GeometryDocument["doors"][number]) {
    if (!openingLayer) return false;
    return change({ ...geometry, [openingLayer]: geometry[openingLayer].map((opening) =>
      opening.id === selection.id ? next : opening) });
  }

  function editPolygon(polygon: SourcePoint[]) {
    if (!isSimpleSourcePolygon(polygon)) {
      setProblem("The outline must enclose an area and its edges must not cross or overlap.");
      return;
    }
    change(selection.layer === "buildingBoundary" ? { ...geometry, buildingBoundary: { ...buildingBoundary, polygon } } :
      { ...geometry, rooms: rooms.map((room, index) => index === targetIndex ? keepRoomKey(room, { ...room, polygon }) : room) });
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
      ? change({ ...geometry, buildingBoundary: surface })
      : change({ ...geometry, rooms: [...rooms, { ...surface, id }] });
    if (saved) {
      setSelection(id === undefined ? boundarySelection : { layer: "rooms", id });
      cancelPick();
    }
  }

  function place(event: MouseEvent<SVGSVGElement>) {
    if (!pick || disabled || panning || pick.kind === "join") return;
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
      const snapped = (snapping && snapWallPoint(walls, point, snapTolerance(event.currentTarget), pick.start)) || undefined;
      const endpoint = snapped?.point ?? point;
      if (!pick.start) {
        setPick({ kind: "wall", start: endpoint });
        return;
      }
      const start = pick.start;
      const id = crypto.randomUUID();
      if (change({ ...geometry, walls: [...walls, {
        id, start, end: endpoint, thicknessPx: 4, uncertain: true, manualReview: true,
      }] })) {
        setSelection({ layer: "walls", id });
        cancelPick();
      }
      return;
    }
    if (pick.kind === "opening") {
      if (!pick.start) {
        setPick({ ...pick, start: point });
        return;
      }
      const result = placeGeometryOpening(geometry, pick.layer, pick.start, point, snapTolerance(event.currentTarget),
        () => crypto.randomUUID(), pick.openingId ?? crypto.randomUUID(), !!pick.openingId);
      setProblem(result.issue ?? "");
      setPick({ ...pick, proposal: result.next ? { base: geometry, next: result.next, opening: result.opening } : undefined });
      return;
    }
    if (targetIndex < 0) {
      cancelPick();
      setProblem("The editing target is no longer available. Select an element before editing its points.");
      return;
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
        if (!change({ ...geometry, walls: walls.map((wall) =>
          wall.id === selectedWall.id ? { ...wall, start, end } : wall) })) return;
      } else if (selectedOpening) {
        if (!editOpening({ ...selectedOpening, start, end, widthPx })) return;
      }
      setPick(undefined);
    }
  }

  function begin(next: Pick) {
    setPick(next);
    setJoin(undefined);
    setPanning(false);
    setDrawingGuide(undefined);
    setDrawingPoint(null);
    setProblem("");
  }

  function cancelPick() {
    setPick(undefined);
    setJoin(undefined);
    setDrawingGuide(undefined);
    setDrawingPoint(null);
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
    if (!join || !change(join.next)) return;
    setSelection({ layer: "walls", id: join.merged.id });
    cancelPick();
  }

  function removeElement() {
    const { layer } = selection;
    if (layer === "buildingBoundary" || !window.confirm(`Remove ${activeName} from this draft?`)) return;
    change({ ...geometry, [layer]: geometry[layer].filter((_, index) => index !== targetIndex) });
  }

  function restoreHistory(action?: () => void) {
    if (!action) return;
    cancelPick();
    setReviewSelection(new Set());
    setRepairSelection(undefined);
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
    { label: "boundary", elements: [{ key: elementKey("buildingBoundary"), label: layerNames.buildingBoundary }] },
    ...layers.map((layer) => ({
      label: layer,
      elements: geometry[layer].map((item, index) => ({
        key: layer === "rooms" ? roomKeys.get(rooms[index])! : elementKey(layer, item.id),
        label: elementName(layer, index, item.id),
      })),
    })),
  ];
  const pendingPoint = pick?.kind === "wall" || pick?.kind === "opening" ? pick.start : pick?.kind === "scale" ? pick.first : undefined;
  const proposal = pick?.kind === "opening" && pick.proposal?.base === geometry ? pick.proposal : undefined;
  const instruction = pick?.kind === "wall" ? `Select the wall's ${pick.start ? "end" : "start"} point.` :
    pick?.kind === "opening" ? proposal
      ? "Check the two snapped edges, then confirm the opening placement."
      : `Click the ${pick.start ? "second" : "first"} edge of the opening on a wall run or across an existing gap.` :
    pick?.kind === "join" ? join ? "Dashed green shows the joined wall. Confirm to apply." : "Click a compatible wall fragment to preview the join." :
    pick?.kind === "scale" ? `Select the ${pick.first ? "second" : "first"} calibration point.` :
    pick?.kind === "outline" ? "Click each vertex in order, then select Finish outline." :
    pick ? "Select the new position on the plan." : "";
  const coordinateLabel = (index: number) => surface ? `Vertex ${index + 1}` : index === 0 ? "Start" : "End";
  const radius = Math.max(source.width, source.height) / (175 * zoom);
  const guide = dragPreview?.guide ?? drawingGuide;

  return (
    <section aria-label="Geometry editor" className="space-y-3 rounded-2xl border border-white/10 bg-slate-900 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <h2 className="font-semibold text-slate-100">Geometry editor</h2>
        <p className="text-slate-200">Cyan marks the editing target. Purple outlines mark elements checked for bulk review. Dashed elements require review.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2" aria-label="Plan tools">
        <BmsButton type="button" size="sm" variant="secondary" aria-pressed={!panning && !pick}
          disabled={disabled} onClick={() => { setPanning(false); cancelPick(); setProblem(""); }}>Select / drag</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" aria-pressed={panning}
          disabled={!verified} onClick={() => setPanning((value) => !value)}>Pan</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={!verified || zoom <= 1}
          onClick={() => setPlanView((view) => ({ ...view, zoom: Math.max(1, view.zoom / 1.5) }))}>Zoom out</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={!verified || zoom >= MAX_PLAN_ZOOM}
          onClick={() => setPlanView((view) => ({ ...view, zoom: Math.min(MAX_PLAN_ZOOM, view.zoom * 1.5) }))}>Zoom in</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={!verified || fitted}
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
        <BmsButton type="button" size="sm" variant="secondary" disabled={disabled || !!dragPreview || !undo}
          onClick={() => restoreHistory(undo)}>Undo</BmsButton>
        <BmsButton type="button" size="sm" variant="secondary" disabled={disabled || !!dragPreview || !redo}
          onClick={() => restoreHistory(redo)}>Redo</BmsButton>
      </div>
      {!!issues.length && <BmsButton type="button" size="sm" variant="secondary" aria-expanded={showRepairs}
        disabled={!verified} onClick={() => {
          if (!showRepairs) focusIssue(activeIssue);
          setShowRepairs((value) => !value);
        }}>Repair Geometry</BmsButton>}
      {showRepairs && verified && <section aria-label="Geometry repairs"
        className="space-y-2 rounded-lg border border-white/15 bg-slate-950 p-3 text-sm text-slate-200">
        <p role="status">{issues.length} unresolved {issues.length === 1 ? "issue" : "issues"} · {safeIssues.length} safe {safeIssues.length === 1 ? "repair" : "repairs"}</p>
        {activeIssue && <div className="flex flex-wrap items-center gap-2">
          <BmsButton type="button" size="sm" variant="secondary" disabled={issueIndex === 0 || !!pick}
            onClick={() => focusIssue(issues[issueIndex - 1])}>Previous issue</BmsButton>
          <BmsButton type="button" size="sm" variant="secondary" disabled={issueIndex === issues.length - 1 || !!pick}
            onClick={() => focusIssue(issues[issueIndex + 1])}>Next issue</BmsButton>
          <span>{issueIndex + 1} of {issues.length}. {activeIssue.message}
            {!activeIssue.repair && " Manual review required."}</span>
        </div>}
        {!!safeIssues.length && <>
          <p>Orange shows current walls. Green shows proposed walls.</p>
          <div className="max-h-36 space-y-1 overflow-auto">
            {safeIssues.map((issue) => <label key={issue.id} className="flex items-center gap-2">
              <input type="checkbox" checked={selectedIds?.has(issue.id) ?? false} disabled={!canApplyRepair}
                onChange={(event) => toggleRepair(issue.id, event.target.checked)} />
              {issue.message}
            </label>)}
          </div>
          <div className="flex flex-wrap gap-2">
            <BmsButton type="button" size="sm" variant="secondary" disabled={!canApplyRepair || !selectedIds?.size}
              onClick={() => applyRepairs(safeIssues.filter(({ id }) => selectedIds?.has(id)))}>Apply Selected Repairs</BmsButton>
            <BmsButton type="button" size="sm" disabled={!canApplyRepair}
              onClick={() => applyRepairs(safeIssues)}>Apply All Safe Repairs</BmsButton>
          </div>
        </>}
      </section>}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)]">
        <RegisteredPlan
          resolvedImageUrl={originalImage ? null : resolvedImageUrl}
          imageLoadError={imageLoadError ?? verificationError}
          verifiedRaster={verifiedRaster}
          source={source}
          onReady={(ready) => { setVerified(ready); onVerification(ready); }}
          viewport={{ view: planView, opacity, panning, canNavigate: () => !drag.current, onViewChange: setPlanView }}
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
              onPointerCancel={(event) => endWallDrag(event, false)}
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
              {walls.map((wall, index) => {
                const rendered = dragPreview?.wall.id === wall.id ? dragPreview.wall : wall;
                const line = pointList([rendered.start, rendered.end]);
                const interactive = !panning && (!pick || pick.kind === "join");
                return <g key={wall.id}>
                  <polyline points={line} fill="none" stroke="#1e40af55" strokeWidth={wall.thicknessPx} pointerEvents="none" />
                  <polyline points={line} fill="none" {...shapeProps("walls", wall)} pointerEvents="none" />
                  {interactive && <polyline aria-label={elementName("walls", index, wall.id)}
                    points={line} fill="none" stroke="transparent" strokeWidth={16} vectorEffect="non-scaling-stroke"
                    className={pick?.kind === "join" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"}
                    onClick={(event) => selectWall(event, wall)}
                    onPointerDown={(event) => startWallDrag(event, wall, "wall")} />}
                </g>;
              })}
              {(["doors", "windows"] as const).map((layer) => geometry[layer].map((opening, index) => {
                const line = pointList([opening.start, opening.end]);
                return <g key={opening.id}>
                  <polyline points={line} fill="none" {...shapeProps(layer, opening)} pointerEvents="none" />
                  {!pick && !panning && <polyline points={line} fill="none" stroke="transparent"
                    aria-label={elementName(layer, index, opening.id)} strokeWidth={14} vectorEffect="non-scaling-stroke"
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
                {repairPreview.map(({ before, after, key, selected }) => <g key={key}>
                  <polyline aria-label={`Current wall ${before.id}`} points={pointList([before.start, before.end])}
                    fill="none" stroke="#fb923c" strokeWidth={6} vectorEffect="non-scaling-stroke" />
                  {after && <polyline aria-label={`Proposed wall ${after.id}`} points={pointList([after.start, after.end])}
                    fill="none" stroke="#4ade80" strokeWidth={selected ? 5 : 3} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />}
                </g>)}
              </g>
              {!dragPreview && disconnected.map(([x, y], index) => (
                <circle key={index} cx={x} cy={y} r={radius * 0.7} fill="#fb923c" pointerEvents="none">
                  <title>Disconnected wall endpoint</title>
                </circle>
              ))}
              {reviewSelection.has(activeKey) && points.length > 1 && (
                <polyline aria-label="Editing target outline" points={pointList(surface ? [...points, points[0]] : points)}
                  fill="none" stroke="#22d3ee" strokeWidth="3" vectorEffect="non-scaling-stroke" pointerEvents="none" />
              )}
              {points.map(([x, y], index) => (
                <g key={index} className={pick || panning ? "pointer-events-none" : undefined}>
                  <circle cx={x} cy={y} r={radius} fill="#083344" stroke="#67e8f9" strokeWidth="2"
                    vectorEffect="non-scaling-stroke" pointerEvents="none" />
                  <circle aria-label={selectedWall ? `Drag ${coordinateLabel(index).toLowerCase()} endpoint` : undefined}
                    cx={x} cy={y} r={radius} fill="transparent" stroke="transparent" strokeWidth="14"
                    vectorEffect="non-scaling-stroke" className={selectedWall ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair"}
                    onPointerDown={selectedWall ? (event) => startWallDrag(event, selectedWall,
                      index === 0 ? "start" : "end") : undefined}
                    onClick={() => { if (!selectedWall && !disabled && !pick) begin({ kind: "move", index }); }} />
                </g>
              ))}
              {join && <polyline aria-label="Joined wall preview" points={pointList([join.merged.start, join.merged.end])}
                fill="none" stroke="#4ade80" strokeWidth={6} strokeDasharray="8 4" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
              {pendingPoint && drawingPoint && !proposal && (pick?.kind === "wall" || pick?.kind === "opening") &&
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
                  <polyline points={pointList([proposal.opening.start, proposal.opening.end])} fill="none" stroke="#4ade80"
                    strokeWidth="4" strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
                  {[proposal.opening.start, proposal.opening.end].map(([x, y], index) => (
                    <circle key={index} aria-label={index === 0 ? "Snapped first edge" : "Snapped second edge"}
                      cx={x} cy={y} r={radius * 1.5} fill="#4ade80" />
                  ))}
                </g>
              )}
              {(!proposal && pendingPoint ? [pendingPoint] : calibration ?? []).map(([x, y], index) => (
                <circle key={index} cx={x} cy={y} r={radius} fill="#f472b6" pointerEvents="none" />
              ))}
            </svg>
          )}
        </RegisteredPlan>
        <fieldset disabled={disabled} className="min-w-0 space-y-3 text-sm disabled:opacity-60 lg:max-h-[70dvh] lg:overflow-y-auto lg:pr-1">
          <div className="flex flex-wrap gap-2">
            <BmsButton type="button" size="sm" variant="secondary" disabled={walls.length >= 2000 || !!pick}
              onClick={() => begin({ kind: "wall" })}>Add wall</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick}
              onClick={() => begin({ kind: "outline", layer: "buildingBoundary", points: [] })}>
              {buildingBoundary.polygon.length ? "Redraw building boundary" : "Draw building boundary"}
            </BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick || rooms.length >= 500}
              onClick={() => begin({ kind: "outline", layer: "rooms", points: [] })}>Add room</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!walls.length || doors.length >= 1000 || !!pick}
              onClick={() => begin({ kind: "opening", layer: "doors" })}>Add door</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!walls.length || windows.length >= 1000 || !!pick}
              onClick={() => begin({ kind: "opening", layer: "windows" })}>Add window</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick}
              onClick={() => { setCalibration(undefined); begin({ kind: "scale" }); }}>Pick calibration points</BmsButton>
            {pick?.kind === "outline" && <BmsButton type="button" size="sm" disabled={pick.points.length < 3}
              onClick={() => finishOutline(pick)}>Finish outline</BmsButton>}
            {pick && <BmsButton type="button" size="sm" variant="secondary" onClick={() => {
              cancelPick();
              setProblem("");
            }}>Cancel point selection</BmsButton>}
            {join && <BmsButton type="button" size="sm" disabled={panning} onClick={applyJoin}>Confirm join</BmsButton>}
            {proposal && pick?.kind === "opening" && <BmsButton type="button" size="sm" disabled={panning}
              onClick={() => {
                if (change(proposal.next)) {
                  setSelection({ layer: pick.layer, id: proposal.opening.id });
                  cancelPick();
                }
              }}>Confirm opening placement</BmsButton>}
          </div>
          {(panning || instruction || guide) && <p role="status" className="text-cyan-200">
            {panning ? "Drag the plan to pan. Select Pan again to resume editing." :
              guide ? `${guide.label} snap${instruction ? ` · ${instruction}` : ""}` : instruction}
          </p>}
          {disconnected.length > 0 && <p className="text-xs text-orange-200">
            {disconnected.length} disconnected wall {disconnected.length === 1 ? "endpoint" : "endpoints"} shown in orange.
          </p>}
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
                <input className={fieldClass} type="number" min={1} max={200} step="any" disabled={!!pick}
                  value={Number.isFinite(selectedWall.thicknessPx) ? selectedWall.thicknessPx : ""}
                  onChange={(event) => {
                    const thicknessPx = event.target.valueAsNumber;
                    change({ ...geometry, walls: walls.map((wall) => wall.id === selectedWall.id ? { ...wall, thicknessPx } : wall) });
                  }} />
              </label>
              <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick || walls.length <= 1}
                onClick={() => begin({ kind: "join", wallId: selectedWall.id })}>Join with another wall</BmsButton>
              {wallUsed && <p className="text-slate-300">Reassign this wall’s door and window references before removing it.</p>}
              {walls.length <= 1 && <p className="text-slate-300">The draft requires at least one wall.</p>}
            </>
          )}
          {selection.layer !== "buildingBoundary" && <BmsButton type="button" size="sm" variant="secondary"
            disabled={!!pick || wallUsed || (!manual && ((selectedWall && walls.length <= 1) ||
              (selection.layer === "rooms" && rooms.length <= 1)))}
            onClick={removeElement}>Remove {activeName}</BmsButton>}
          {selectedOpening && openingLayer && <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick}
            onClick={() => begin({ kind: "opening", layer: openingLayer, openingId: selectedOpening.id })}>Reposition opening</BmsButton>}
          {selectedOpening && selectedOpening.wallRefs.map((wallId, index) => (
            <label key={index} className={labelClass}>
              {index === 0 ? "Start wall" : "End wall"}
              <select className={fieldClass} value={wallId} disabled={!!pick} onChange={(event) => {
                const wallRefs: [string, string] = [...selectedOpening.wallRefs];
                wallRefs[index] = event.target.value;
                editOpening({ ...selectedOpening, wallRefs });
              }}>
                {walls.map((wall, wallIndex) => (
                  <option key={wall.id} value={wall.id} disabled={wall.id === selectedOpening.wallRefs[1 - index]}>
                    {elementName("walls", wallIndex, wall.id)}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className={labelClass}>
            Global wall height (m)
            <input className={fieldClass} type="number" min={1} max={10} step="any" disabled={!!pick}
              value={Number.isFinite(wallHeightMeters) ? wallHeightMeters : ""}
              onChange={(event) => change({ ...geometry, wallHeightMeters: event.target.valueAsNumber })} />
          </label>
          {calibration && (
            <div className="space-y-2">
              <label className={labelClass}>
                Known distance (m) across {sourceDistance(...calibration).toFixed(2)} px
                <input className={fieldClass} type="number" min="0" step="any" value={distance} onChange={(event) => setDistance(event.target.value)} />
              </label>
              <BmsButton type="button" size="sm" disabled={!!pick} onClick={applyScale}>Apply calibration</BmsButton>
            </div>
          )}
          <p className="text-slate-300">{scale.calibrated ? `Scale ${scale.metersPerPixel?.toPrecision(6)} m/px` : "Scale uncalibrated."}</p>
          {problem && <p role="alert" className="text-amber-200">{problem}</p>}
          <div className="max-h-44 space-y-1 overflow-y-auto" aria-label="Element points">
            {points.map(([x, y], index) => (
              <div key={index} className="flex flex-wrap items-center gap-1.5">
                <span className="min-w-24 text-slate-300">{coordinateLabel(index)} ({x.toFixed(1)}, {y.toFixed(1)})</span>
                <button type="button" disabled={!!pick} className="text-cyan-200 underline disabled:opacity-50"
                  aria-label={`Move ${coordinateLabel(index)}`} onClick={() => begin({ kind: "move", index })}>Move</button>
                {surface && (
                  <>
                    <button type="button" disabled={!!pick || points.length >= 1000} className="text-cyan-200 underline disabled:opacity-50"
                      aria-label={`Insert after ${coordinateLabel(index)}`} onClick={() => begin({ kind: "insert", index })}>Insert after</button>
                    <button type="button" disabled={!!pick || points.length <= 3} className="text-rose-200 underline disabled:opacity-50"
                      aria-label={`Remove ${coordinateLabel(index)}`}
                      onClick={() => editPolygon(points.filter((_, position) => position !== index))}>Remove</button>
                  </>
                )}
              </div>
            ))}
          </div>
          {!manual && <FloorPlanModelReviewPanel geometry={geometry} selected={selected} activeName={activeName}
            onConfirmElement={() => confirmElements(new Set([activeKey]))}
            onChange={onChange} picking={!!pick} groups={reviewGroups} selection={reviewSelection}
            onSelect={setReviewSelection} onConfirmSelection={() => {
              confirmElements(reviewSelection);
              setReviewSelection(new Set());
            }} />}
        </fieldset>
      </div>
    </section>
  );
}
