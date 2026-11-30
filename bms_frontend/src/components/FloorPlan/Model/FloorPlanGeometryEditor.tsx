import { useEffect, useState, type MouseEvent } from "react";

import { BmsButton } from "@/components/UI";
import { useProtectedImageUrl } from "@/hooks/useProtectedImageUrl";
import {
  calibrateScale, elementNeedsReview, isSimpleSourcePolygon, reopenGeometryReview, sourceDistance,
  type GeometryDocument, type SourcePoint,
} from "./geometry";
import FloorPlanModelReviewPanel from "./FloorPlanModelReviewPanel";
import { pointInSourceImage, verifiedSourceRaster } from "./sourcePlanImage";

const layers = ["walls", "rooms", "doors", "windows"] as const;
type Layer = typeof layers[number];
type Selection = { layer: Layer | "buildingBoundary"; index: number };
type Pick =
  | { kind: "wall"; start?: SourcePoint }
  | { kind: "move" | "insert"; index: number }
  | { kind: "scale"; first?: SourcePoint };

const layerNames = { walls: "Wall", doors: "Door", windows: "Window", rooms: "Room", buildingBoundary: "Building boundary" };
const fieldClass = "min-w-0 w-full rounded-lg border border-white/20 bg-slate-950 px-2 py-1.5 text-slate-100";
const labelClass = "grid min-w-0 gap-1 text-sm text-slate-200";

function readSourceImage(imageUrl: string, sha256: string, signal: AbortSignal) {
  return fetch(imageUrl, { signal }).then(async (response) => {
    if (!response.ok) throw new Error("Could not read the protected floor plan image.");
    return verifiedSourceRaster(await (await response.blob()).text(), sha256);
  });
}

function RegisteredPlan({ imageUrl, source, onReady, children }: {
  imageUrl: string;
  source: GeometryDocument["source"];
  onReady: (ready: boolean) => void;
  children: React.ReactNode;
}) {
  const { resolvedImageUrl, imageLoadError } = useProtectedImageUrl(imageUrl);
  const [image, setImage] = useState<{ url?: string; error?: string }>();
  const [dimensionError, setDimensionError] = useState(false);

  useEffect(() => {
    if (!resolvedImageUrl) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void readSourceImage(resolvedImageUrl, source.sha256, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setImage({ url: objectUrl });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setImage({ error: error instanceof Error ? error.message : "Could not verify the source image." });
      }
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [resolvedImageUrl, source.sha256]);

  const error = imageLoadError || image?.error || (dimensionError && "Image dimensions do not match this draft.");
  return (
    <div className="min-w-0 self-start rounded-xl border border-white/15 bg-slate-950 p-2">
      {error && <p role="alert" className="p-2 text-sm text-amber-200">{error}</p>}
      {!error && !image?.url && <p role="status" className="p-2 text-sm text-slate-300">Verifying original floor plan image…</p>}
      {!error && image?.url && (
        <div className="relative mx-auto" style={{ width: `min(100%, calc(70dvh * ${source.width / source.height}))` }}>
          <img
            src={image.url}
            alt="Original floor plan"
            className="block w-full select-none"
            width={source.width}
            height={source.height}
            draggable={false}
            onLoad={({ currentTarget }) => {
              const matched = currentTarget.naturalWidth === source.width && currentTarget.naturalHeight === source.height;
              setDimensionError(!matched);
              onReady(matched);
            }}
            onError={() => {
              setDimensionError(true);
              onReady(false);
            }}
          />
          {children}
        </div>
      )}
    </div>
  );
}

function elementName(selection: Selection, item: { id?: string }) {
  return selection.layer === "buildingBoundary" ? layerNames.buildingBoundary :
    `${layerNames[selection.layer]} ${selection.index + 1}${item.id ? ` (${item.id})` : ""}`;
}

function reviewKey(layer: Selection["layer"], index: number, id?: string) {
  return JSON.stringify([layer, index, layer === "buildingBoundary" ? undefined : id]);
}

function pointList(points: SourcePoint[]) {
  return points.map(([x, y]) => `${x},${y}`).join(" ");
}

export default function FloorPlanGeometryEditor({ imageUrl, geometry, busy, onChange, onVerification }: {
  imageUrl: string;
  geometry: GeometryDocument;
  busy: boolean;
  onChange: (geometry: GeometryDocument) => void;
  onVerification: (verified: boolean) => void;
}) {
  const [verified, setVerified] = useState(false);
  const [selection, setSelection] = useState<Selection>({ layer: "buildingBoundary", index: 0 });
  const [reviewSelection, setReviewSelection] = useState<Set<string>>(() => new Set());
  const [pick, setPick] = useState<Pick>();
  const [calibration, setCalibration] = useState<[SourcePoint, SourcePoint]>();
  const [distance, setDistance] = useState("");
  const [problem, setProblem] = useState("");
  const { source, walls, doors, windows, rooms, buildingBoundary, scale, wallHeightMeters } = geometry;
  const disabled = busy || !verified;
  const selectedWall = selection.layer === "walls" ? walls[selection.index] : undefined;
  const openingLayer = selection.layer === "doors" || selection.layer === "windows" ? selection.layer : undefined;
  const selectedOpening = openingLayer ? geometry[openingLayer][selection.index] : undefined;
  const surface = selection.layer === "buildingBoundary" ? buildingBoundary :
    selection.layer === "rooms" ? rooms[selection.index] : undefined;
  const selected = selectedWall ?? selectedOpening ?? surface;
  const wallUsed = !!selectedWall && [...doors, ...windows].some((opening) => opening.wallRefs.includes(selectedWall.id));
  const points = surface?.polygon ?? (selectedWall ? [selectedWall.start, selectedWall.end] :
    selectedOpening ? [selectedOpening.start, selectedOpening.end] : []);

  function select(next: Selection) {
    if (disabled || pick) return;
    setSelection(next);
    setProblem("");
  }

  function change(next: GeometryDocument) {
    setProblem("");
    setReviewSelection(new Set());
    onChange(reopenGeometryReview(geometry, next));
  }

  function confirmElements(keys: ReadonlySet<string>) {
    if (disabled || pick || !keys.size) return;
    let changed = false;
    function confirm<T extends { id?: string; uncertain?: boolean; manualReview?: boolean }>(
      item: T, layer: Selection["layer"], index: number,
    ) {
      if (!keys.has(reviewKey(layer, index, item.id)) || !elementNeedsReview(item)) return item;
      changed = true;
      return { ...item, uncertain: false, manualReview: false };
    }
    const reviewed = {
      ...geometry,
      buildingBoundary: confirm(buildingBoundary, "buildingBoundary", 0),
      walls: walls.map((wall, index) => confirm(wall, "walls", index)),
      rooms: rooms.map((room, index) => confirm(room, "rooms", index)),
      doors: doors.map((door, index) => confirm(door, "doors", index)),
      windows: windows.map((window, index) => confirm(window, "windows", index)),
      reviewConfirmed: false,
    };
    if (changed) onChange(reviewed);
  }

  function editOpening(next: GeometryDocument["doors"][number]) {
    if (!openingLayer) return;
    change({ ...geometry, [openingLayer]: geometry[openingLayer].map((opening, index) =>
      index === selection.index ? next : opening) });
  }

  function editPolygon(polygon: SourcePoint[]) {
    if (!isSimpleSourcePolygon(polygon)) {
      setProblem("The outline must enclose an area and its edges must not cross or overlap.");
      return;
    }
    change(selection.layer === "buildingBoundary" ? { ...geometry, buildingBoundary: { ...buildingBoundary, polygon } } :
      { ...geometry, rooms: rooms.map((room, index) => index === selection.index ? { ...room, polygon } : room) });
    setPick(undefined);
  }

  function place(event: MouseEvent<SVGSVGElement>) {
    if (!pick || disabled) return;
    const point = pointInSourceImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), source.width, source.height);
    if (!point) return;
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
      if (!pick.start) {
        setPick({ kind: "wall", start: point });
        return;
      }
      const start = pick.start;
      if (sourceDistance(start, point) < 1) {
        setProblem("A wall must be at least one source pixel long.");
        return;
      }
      change({ ...geometry, walls: [...walls, {
        id: crypto.randomUUID(), start, end: point, thicknessPx: 4, uncertain: true, manualReview: true,
      }] });
      setSelection({ layer: "walls", index: walls.length });
      setPick(undefined);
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
        change({ ...geometry, walls: walls.map((wall, index) =>
          index === selection.index ? { ...wall, start, end } : wall) });
      } else if (selectedOpening) {
        editOpening({ ...selectedOpening, start, end, widthPx });
      }
      setPick(undefined);
    }
  }

  function begin(next: Pick) {
    setPick(next);
    setProblem("");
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

  function shapeProps(layer: Selection["layer"], index: number, item: { id?: string; uncertain?: boolean; manualReview?: boolean }) {
    const active = layer === selection.layer && index === selection.index;
    const pending = elementNeedsReview(item);
    const selectedForReview = reviewSelection.has(reviewKey(layer, index, item.id));
    return {
      stroke: selectedForReview ? "#c084fc" : pending ? "#fbbf24" : active ? "#22d3ee" : "#2563eb",
      strokeWidth: active || selectedForReview ? 4 : 2,
      strokeDasharray: pending ? "6 3" : undefined,
      vectorEffect: "non-scaling-stroke" as const,
      className: pick ? "pointer-events-none" : "cursor-pointer",
      onClick: () => select({ layer, index }),
    };
  }

  const reviewGroups = [
    { label: "boundary", elements: [{ key: reviewKey("buildingBoundary", 0), label: layerNames.buildingBoundary }] },
    ...layers.map((layer) => ({
      label: layer,
      elements: geometry[layer].map((item, index) => ({
        key: reviewKey(layer, index, item.id),
        label: elementName({ layer, index }, item),
      })),
    })),
  ];
  const pendingPoint = pick?.kind === "wall" ? pick.start : pick?.kind === "scale" ? pick.first : undefined;
  const instruction = pick?.kind === "wall" ? `Select the wall's ${pick.start ? "end" : "start"} point.` :
    pick?.kind === "scale" ? `Select the ${pick.first ? "second" : "first"} calibration point.` :
    pick ? "Select the new position on the plan." : "";
  const coordinateLabel = (index: number) => surface ? `Vertex ${index + 1}` : index === 0 ? "Start" : "End";
  const radius = Math.max(source.width, source.height) / 175;

  return (
    <section aria-label="Geometry editor" className="space-y-3 rounded-2xl border border-white/10 bg-slate-900 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <h2 className="font-semibold text-slate-100">Geometry editor</h2>
        <p className="text-slate-200">Dashed elements require review. Purple outlines mark the review selection.</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)]">
        <RegisteredPlan
          imageUrl={imageUrl}
          source={source}
          onReady={(ready) => { setVerified(ready); onVerification(ready); }}
        >
          {verified && (
            <svg
              aria-label="Geometry overlay"
              className={`absolute inset-0 h-full w-full ${pick ? "cursor-crosshair" : ""}`}
              viewBox={`0 0 ${source.width} ${source.height}`}
              preserveAspectRatio="none"
              onClick={place}
            >
              <polygon points={pointList(buildingBoundary.polygon)} fill="#22d3ee12" {...shapeProps("buildingBoundary", 0, buildingBoundary)} />
              {rooms.map((room, index) => (
                <polygon key={index} points={pointList(room.polygon)} fill="#38bdf819" {...shapeProps("rooms", index, room)} />
              ))}
              {(["walls", "doors", "windows"] as const).map((layer) => geometry[layer].map((segment, index) => (
                <g key={`${layer}-${index}`}>
                  {layer === "walls" && (
                    <polyline points={pointList([segment.start, segment.end])} fill="none" stroke="#1e40af55"
                      strokeWidth={walls[index].thicknessPx > 0 ? walls[index].thicknessPx : 1} pointerEvents="none" />
                  )}
                  <polyline points={pointList([segment.start, segment.end])} fill="none" {...shapeProps(layer, index, segment)} />
                </g>
              )))}
              {points.map(([x, y], index) => (
                <circle key={index} cx={x} cy={y} r={radius} fill="#083344" stroke="#67e8f9" strokeWidth="2"
                  vectorEffect="non-scaling-stroke" className={pick ? "pointer-events-none" : "cursor-crosshair"}
                  onClick={() => { if (!disabled && !pick) begin({ kind: "move", index }); }} />
              ))}
              {calibration && (
                <polyline points={pointList(calibration)} stroke="#f472b6" strokeWidth="3" fill="none"
                  vectorEffect="non-scaling-stroke" pointerEvents="none" />
              )}
              {(pendingPoint ? [pendingPoint] : calibration ?? []).map(([x, y], index) => (
                <circle key={index} cx={x} cy={y} r={radius} fill="#f472b6" pointerEvents="none" />
              ))}
            </svg>
          )}
        </RegisteredPlan>
        <fieldset disabled={disabled} className="min-w-0 space-y-3 text-sm disabled:opacity-60">
          <div className="flex flex-wrap gap-2">
            <BmsButton type="button" size="sm" variant="secondary" disabled={walls.length >= 2000 || !!pick}
              onClick={() => begin({ kind: "wall" })}>Add wall</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick}
              onClick={() => { setCalibration(undefined); begin({ kind: "scale" }); }}>Pick calibration points</BmsButton>
            {pick && <BmsButton type="button" size="sm" variant="secondary" onClick={() => {
              setPick(undefined);
              setProblem("");
            }}>Cancel point selection</BmsButton>}
          </div>
          {instruction && <p role="status" className="text-cyan-200">{instruction}</p>}
          <label className={labelClass}>
            Element
            <select className={fieldClass} value={`${selection.layer}:${selection.index}`} disabled={!!pick}
              onChange={(event) => {
                const [layer, index] = event.target.value.split(":");
                select({ layer: layer as Selection["layer"], index: Number(index) });
              }}>
              <option value="buildingBoundary:0">Building boundary{elementNeedsReview(buildingBoundary) ? " — review required" : ""}</option>
              {layers.map((layer) => (
                <optgroup key={layer} label={layer}>
                  {geometry[layer].map((item, index) =>
                    <option key={index} value={`${layer}:${index}`}>
                      {elementName({ layer, index }, item)}{elementNeedsReview(item) ? " — review required" : ""}
                    </option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <FloorPlanModelReviewPanel geometry={geometry} selected={selected}
            onConfirmElement={() => {
              if (selected) {
                const id = selection.layer === "buildingBoundary" ? undefined : geometry[selection.layer][selection.index]?.id;
                confirmElements(new Set([reviewKey(selection.layer, selection.index, id)]));
              }
            }}
            onChange={onChange} picking={!!pick} groups={reviewGroups} selection={reviewSelection}
            onSelect={setReviewSelection} onConfirmSelection={() => {
              confirmElements(reviewSelection);
              setReviewSelection(new Set());
            }} />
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
          {selectedWall && (
            <>
              <label className={labelClass}>
                Wall thickness (px)
                <input className={fieldClass} type="number" min={1} max={200} step="any"
                  value={Number.isFinite(selectedWall.thicknessPx) ? selectedWall.thicknessPx : ""}
                  onChange={(event) => {
                    const thicknessPx = event.target.valueAsNumber;
                    change({ ...geometry, walls: walls.map((wall, index) => index === selection.index ? { ...wall, thicknessPx } : wall) });
                  }} />
              </label>
              <BmsButton type="button" size="sm" variant="secondary" disabled={!!pick || wallUsed || walls.length <= 1}
                onClick={() => {
                  change({ ...geometry, walls: walls.filter((_, index) => index !== selection.index) });
                  setSelection({ layer: "buildingBoundary", index: 0 });
                }}>Remove wall</BmsButton>
              {wallUsed && <p className="text-slate-300">Reassign this wall’s door and window references before removing it.</p>}
              {walls.length <= 1 && <p className="text-slate-300">The draft requires at least one wall.</p>}
            </>
          )}
          {selectedOpening && selectedOpening.wallRefs.map((wallId, index) => (
            <label key={index} className={labelClass}>
              {index === 0 ? "Start wall" : "End wall"}
              <select className={fieldClass} value={wallId} onChange={(event) => {
                const wallRefs: [string, string] = [...selectedOpening.wallRefs];
                wallRefs[index] = event.target.value;
                editOpening({ ...selectedOpening, wallRefs });
              }}>
                {walls.map((wall, wallIndex) => (
                  <option key={wall.id} value={wall.id} disabled={wall.id === selectedOpening.wallRefs[1 - index]}>
                    {elementName({ layer: "walls", index: wallIndex }, wall)}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className={labelClass}>
            Global wall height (m)
            <input className={fieldClass} type="number" min={1} max={10} step="any"
              value={Number.isFinite(wallHeightMeters) ? wallHeightMeters : ""}
              onChange={(event) => change({ ...geometry, wallHeightMeters: event.target.valueAsNumber })} />
          </label>
          {calibration && (
            <div className="space-y-2">
              <label className={labelClass}>
                Known distance (m) across {sourceDistance(...calibration).toFixed(2)} px
                <input className={fieldClass} type="number" min="0" step="any" value={distance} onChange={(event) => setDistance(event.target.value)} />
              </label>
              <BmsButton type="button" size="sm" onClick={applyScale}>Apply calibration</BmsButton>
            </div>
          )}
          <p className="text-slate-300">{scale.calibrated ? `Scale ${scale.metersPerPixel?.toPrecision(6)} m/px` : "Scale uncalibrated."}</p>
          {problem && <p role="alert" className="text-amber-200">{problem}</p>}
        </fieldset>
      </div>
    </section>
  );
}
