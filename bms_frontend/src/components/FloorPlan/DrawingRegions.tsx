import { useEffect, useState, type MouseEvent } from "react";
import { buildingError, buildingsApi, type Building, type BuildingScope, type Drawing, type PixelRectangle } from "@/api/buildings";
import { actionClass, fieldClass, recognitionLimits } from "./FloorPlanUploadValidation";
import RegisteredPlan, { FITTED_PLAN_VIEW } from "./Model/RegisteredPlan";
import { originalSourceRaster, pointInSourceImage } from "./Model/sourcePlanImage";
import type { SourcePoint } from "./Model/geometry";

export function useOriginalRaster(scope: BuildingScope, id: string, hash: string) {
  const { tenantId, siteId } = scope;
  const key = JSON.stringify([tenantId, siteId, id, hash]);
  const [read, setRead] = useState<{ key: string; raster?: Blob; width?: number; height?: number; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const blob = await buildingsApi.original({ tenantId, siteId }, id, controller.signal);
        const raster = await originalSourceRaster(blob, hash);
        if (controller.signal.aborted) return;
        const image = await createImageBitmap(raster);
        const { width, height } = image;
        image.close();
        if (!controller.signal.aborted) setRead({ key, raster, width, height });
      } catch (error) {
        if (!controller.signal.aborted) setRead({ key, error: buildingError(error, "Could not verify the original image.") });
      }
    })();
    return () => controller.abort();
  }, [hash, id, key, siteId, tenantId]);
  return read?.key === key ? read : undefined;
}

function overlap(a: PixelRectangle, b: PixelRectangle) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function checkRegion(rect: PixelRectangle, width: number, height: number, drawing: Drawing) {
  const { x, y, width: w, height: h } = rect;
  if (![x, y, w, h].every(Number.isSafeInteger) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > width || y + h > height) {
    return "Select a rectangle entirely within the image with a positive width and height.";
  }
  if (Math.max(w, h) > recognitionLimits.side || w * h > recognitionLimits.pixels) {
    return "The crop must fit within 5,000 pixels per side and 12 million pixels total.";
  }
  if (drawing.regions.some(region => overlap(rect, region))) return "This rectangle overlaps an existing confirmed region.";
}

const fields = [["x", "Left"], ["y", "Top"], ["width", "Width"], ["height", "Height"]] as const;

export default function DrawingRegions({ scope, building, drawing, onRefresh }: {
  scope: BuildingScope;
  building: Building;
  drawing: Drawing;
  onRefresh: () => Promise<boolean>;
}) {
  const original = useOriginalRaster(scope, drawing.drawingId, drawing.sourceSha256);
  const [view, setView] = useState(FITTED_PLAN_VIEW);
  const [panning, setPanning] = useState(false);
  const [sourceRevision, setSourceRevision] = useState(drawing.sourceRevision);
  const [corner, setCorner] = useState<SourcePoint>();
  const [rect, setRect] = useState<PixelRectangle>();
  const [levelId, setLevelId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const available = building.levels.filter(level => !level.floorPlanId);

  if (original?.error) return <p role="alert">{original.error}</p>;
  if (!original?.raster || !original.width || !original.height) return <p role="status">Verifying original drawing…</p>;
  const { width, height } = original;
  const issue = rect && checkRegion(rect, width, height, drawing);
  const sourceChanged = sourceRevision !== drawing.sourceRevision;
  const canSubmit = !sourceChanged && !!rect && !issue && confirmed && available.some(level => level.levelId === levelId) && !needsRefresh && !busy;

  function pick(event: MouseEvent<HTMLImageElement>) {
    if (busy || panning) return;
    const point = pointInSourceImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), width, height);
    if (!point) return;
    setConfirmed(false);
    if (!corner || sourceChanged) {
      setSourceRevision(drawing.sourceRevision);
      setCorner(point);
      setRect(undefined);
      return;
    }
    const x = Math.floor(Math.min(corner[0], point[0]));
    const y = Math.floor(Math.min(corner[1], point[1]));
    setRect({ x, y, width: Math.ceil(Math.max(corner[0], point[0])) - x, height: Math.ceil(Math.max(corner[1], point[1])) - y });
    setCorner(undefined);
  }

  async function refresh() {
    const refreshed = await onRefresh();
    setNeedsRefresh(!refreshed);
    return refreshed;
  }

  async function submit() {
    if (!rect || !canSubmit) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      await buildingsApi.confirmRegion(scope, building.buildingId, drawing.drawingId, rect, levelId, drawing.sourceRevision);
      const refreshed = await refresh();
      setRect(undefined);
      setLevelId("");
      setConfirmed(false);
      setFeedback({ text: refreshed ? "Region confirmed. Open the linked floor to review its geometry." : "Region confirmed. Refresh before selecting another region.", error: !refreshed });
    } catch (error) {
      const refreshed = await refresh();
      const status = typeof error === "object" && error && "status" in error ? error.status : undefined;
      setConfirmed(false);
      setFeedback({ text: status === 409
        ? `${buildingError(error, "The drawing or floor changed.")} ${refreshed ? "Review the refreshed regions and floor before confirming again." : "Refresh the drawing before retrying."}`
        : buildingError(error, "The crop result is uncertain. Check the confirmed regions before retrying."), error: true });
    } finally {
      setBusy(false);
    }
  }

  function clearSelection() {
    setSourceRevision(drawing.sourceRevision);
    setCorner(undefined);
    setRect(undefined);
    setConfirmed(false);
  }

  const box = (rectangle: PixelRectangle) => ({
    left: `${rectangle.x / width * 100}%`, top: `${rectangle.y / height * 100}%`,
    width: `${rectangle.width / width * 100}%`, height: `${rectangle.height / height * 100}%`,
  });

  return (
    <section className="space-y-3" aria-label="Floor regions">
      <p>Pick two opposite corners to mark a floor. Scroll to zoom at the pointer. Hold Space or turn on Pan to move the drawing.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={actionClass} aria-pressed={panning} onClick={() => setPanning(value => !value)}>Pan</button>
        <button type="button" className={actionClass} onClick={() => setView(FITTED_PLAN_VIEW)}>Fit drawing</button>
        <button type="button" className={actionClass} disabled={busy || (!corner && !rect)} onClick={clearSelection}>Clear selection</button>
      </div>
      {sourceChanged && <p role="alert">The original source changed. Clear the old rectangle and select a region on the current drawing.</p>}
      <RegisteredPlan key={drawing.sourceRevision} resolvedImageUrl={null} imageLoadError={null} verifiedRaster={original.raster}
        source={{ width, height, sha256: drawing.sourceSha256 }} viewportLabel="Drawing viewport"
        viewport={{ view, opacity: 1, panning, canNavigate: () => true, onViewChange: setView }} onPick={pick}>
        {ready => ready && (
          <div className="pointer-events-none absolute inset-0">
            {drawing.regions.filter(region => region.parentSourceRevision === drawing.sourceRevision &&
              region.parentSourceSha256.toLowerCase() === drawing.sourceSha256.toLowerCase()).map(region => {
              const name = building.levels.find(level => level.floorPlanId === region.floorPlanId)?.name ?? "Confirmed region";
              return <div key={region.floorPlanId} aria-label={`Confirmed region for ${name}`}
                className="absolute border-2 border-emerald-500 bg-emerald-400/20 text-xs" style={box(region)}>
                <span className="bg-slate-950 px-1 text-white">{name}</span>
              </div>;
            })}
            {rect && !sourceChanged && <div aria-label="Selected region" className={`absolute border-2 ${issue ? "border-rose-500 bg-rose-500/20" : "border-cyan-500 bg-cyan-500/20"}`} style={box(rect)} />}
            {corner && !sourceChanged && <div className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-400"
              style={{ left: `${corner[0] / width * 100}%`, top: `${corner[1] / height * 100}%` }} />}
          </div>
        )}
      </RegisteredPlan>
      {drawing.regions.length > 0 && <ul aria-label="Confirmed regions" className="list-disc ps-5">
        {drawing.regions.map(region => <li key={region.floorPlanId}>
          {building.levels.find(level => level.floorPlanId === region.floorPlanId)?.name ?? "Unassigned crop"} · {region.x}, {region.y} · {region.width} × {region.height} px
          {region.parentSourceRevision !== drawing.sourceRevision && " · Previous source revision"}
        </li>)}
      </ul>}
      <fieldset disabled={busy || sourceChanged} className="space-y-2">
        <legend className="font-semibold">Source pixels</legend>
        <div className="flex flex-wrap gap-2">
          {fields.map(([key, label]) => <label className="grid gap-1" key={key}>{label}
            <input className={`${fieldClass} w-24`} type="number" min={key === "width" || key === "height" ? 1 : 0} step="1"
              value={rect?.[key] ?? ""} onChange={event => {
                const value = event.target.valueAsNumber;
                setRect({ x: 0, y: 0, width: 1, height: 1, ...rect, [key]: Number.isNaN(value) ? 0 : value });
                setCorner(undefined);
                setConfirmed(false);
              }} />
          </label>)}
        </div>
        {issue && <p className="text-rose-300" role="alert">{issue}</p>}
        {corner && <p role="status">First corner selected. Pick the opposite corner.</p>}
        <label className="grid w-fit gap-1">Assign region to floor
          <select aria-label="Assign region to floor" className={fieldClass} value={levelId} onChange={event => {
            setLevelId(event.target.value);
            setConfirmed(false);
          }}>
            <option value="">Choose an empty level</option>
            {available.map(level => <option key={level.levelId} value={level.levelId}>{level.name}</option>)}
          </select>
        </label>
        {!available.length && <p>Add an empty level before confirming another crop.</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={confirmed} disabled={!rect || !!issue || !levelId || needsRefresh}
            onChange={event => setConfirmed(event.target.checked)} />
          I confirm this rectangle contains the selected floor.
        </label>
        <button type="button" className={actionClass} disabled={!canSubmit} onClick={() => void submit()}>
          {busy ? "Confirming…" : "Confirm floor region"}
        </button>
      </fieldset>
      {needsRefresh && <button type="button" className={actionClass} disabled={busy} onClick={() => void refresh()}>Refresh drawing and levels</button>}
      {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    </section>
  );
}

export function DrawingRegionPicker({ scope, drawing, region, onChange, disabled }: {
  scope: BuildingScope;
  drawing: Drawing;
  region?: PixelRectangle;
  onChange: (region: PixelRectangle) => void;
  disabled?: boolean;
}) {
  const original = useOriginalRaster(scope, drawing.drawingId, drawing.sourceSha256);
  const [corner, setCorner] = useState<SourcePoint>();
  const [view, setView] = useState(FITTED_PLAN_VIEW);
  if (original?.error) return <p role="alert">{original.error}</p>;
  if (!original?.raster || !original.width || !original.height) return <p role="status">Loading drawing…</p>;
  const { width, height, raster } = original;
  function pick(event: MouseEvent<HTMLImageElement>) {
    if (disabled) return;
    const point = pointInSourceImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), width, height);
    if (!point) return;
    if (!corner) {
      setCorner(point);
      return;
    }
    const x = Math.floor(Math.min(corner[0], point[0]));
    const y = Math.floor(Math.min(corner[1], point[1]));
    onChange({ x, y, width: Math.ceil(Math.max(corner[0], point[0])) - x,
      height: Math.ceil(Math.max(corner[1], point[1])) - y });
    setCorner(undefined);
  }
  return <div className="space-y-1">
    <p className="text-sm">{corner ? "Select the opposite corner." : "Select two opposite corners to change the highlighted floor."}</p>
    <RegisteredPlan resolvedImageUrl={null} imageLoadError={null} source={{ width, height, sha256: drawing.sourceSha256 }}
      verifiedRaster={raster} viewportLabel="Drawing region" onPick={pick}
      viewport={{ view, opacity: 1, panning: false, canNavigate: () => !disabled, onViewChange: setView }}>
      {ready => ready && region && <div className="pointer-events-none absolute border-2 border-cyan-400 bg-cyan-400/15"
        style={{ left: `${100 * region.x / width}%`, top: `${100 * region.y / height}%`,
          width: `${100 * region.width / width}%`, height: `${100 * region.height / height}%` }} />}
    </RegisteredPlan>
    {region && checkRegion(region, width, height, { ...drawing, regions: [] }) &&
      <p role="alert">Select a region within the drawing and no larger than 5,000 pixels per side or 12 million pixels total.</p>}
  </div>;
}
