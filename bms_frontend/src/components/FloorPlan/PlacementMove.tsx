import { useEffect, useState } from "react";
import { BmsApi, type HvacDto } from "@/api/bms";
import { buildingError, type BuildingScope, type PublishedLevel } from "@/api/buildings";
import { floorPlanModelApi } from "@/api/floorPlanModel";
import { equipmentDimensions, mountingSide, placementSize, snapToWall } from "@/components/Equipment/equipmentPlacement";
import { equipmentSubtype } from "@/utils/hvacEquipment";
import { useHvacLifecycleRefresh } from "@/utils/hvacLifecycle";
import { placementVisualFields, type EquipmentMountingMode, type FloorPlanPlacement, type UpsertFloorPlanPlacementRequest } from "./types/floorplan.types";
import { useOriginalRaster } from "./DrawingRegions";
import { actionClass, fieldClass } from "./FloorPlanUploadValidation";
import { matchesPublishedLevel } from "./Model/BuildingAssembly";
import type { FloorPlanDraft, SourcePoint } from "./Model/geometry";
import RegisteredPlan, { FITTED_PLAN_VIEW } from "./Model/RegisteredPlan";
import { pointInSourceImage } from "./Model/sourcePlanImage";

export default function PlacementMove({ scope, source, levels, hvacs }: {
  scope: BuildingScope;
  source: PublishedLevel;
  levels: PublishedLevel[];
  hvacs: readonly HvacDto[];
}) {
  const { tenantId, siteId } = scope;
  const sourceId = source.level.floorPlanId!;
  const [placements, setPlacements] = useState<FloorPlanPlacement[]>();
  const [itemId, setItemId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState("");
  const [moved, setMoved] = useState("");
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const targets = levels.filter(({ level, sourceRevision, sourceSha256 }) =>
    level.floorPlanId && level.floorPlanId !== sourceId && sourceRevision && sourceSha256);
  const visible = placements?.filter(item => hvacs.some(hvac =>
    hvac.hvacId === item.itemId && hvac.lifecycleStatus !== "DECOMMISSIONED"));
  const selected = visible?.find(item => item.itemId === itemId);
  const target = targets.find(item => item.level.levelId === targetId);

  useHvacLifecycleRefresh(() => setReload(value => value + 1), tenantId, siteId);
  useEffect(() => {
    let active = true;
    void BmsApi.getFloorPlanPlacements(tenantId, siteId, sourceId, true).then(items => {
      if (active) {
        setPlacements(items);
        setError("");
      }
    }).catch(() => {
      if (active) setError("Could not read the source placements.");
    });
    return () => { active = false; };
  }, [reload, siteId, sourceId, tenantId]);

  return (
    <section className="space-y-3 rounded-lg border border-white/15 p-3" aria-label="Move equipment between floors">
      <h3 className="font-semibold">Move equipment from {source.level.name}</h3>
      {error && <p role="alert">{error}</p>}
      {moved && <p role="status">{moved}</p>}
      {!placements && !error && <p role="status">Loading equipment…</p>}
      {visible?.length === 0 && <p>No operational equipment is placed on this floor.</p>}
      <div className="flex flex-wrap gap-2">
        <label className="grid gap-1">Equipment to move
          <select aria-label="Equipment to move" className={fieldClass} disabled={busy} value={itemId} onChange={event => { setItemId(event.target.value); setMoved(""); }}>
            <option value="">Select equipment</option>
            {visible?.map(item => <option key={item.itemId} value={item.itemId}>{item.itemName}{item.locked ? " · Locked" : ""}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Target floor
          <select aria-label="Target floor" className={fieldClass} disabled={busy} value={targetId} onChange={event => setTargetId(event.target.value)}>
            <option value="">Select target floor</option>
            {targets.map(entry => <option key={entry.level.levelId} value={entry.level.levelId}>{entry.level.name}</option>)}
          </select>
        </label>
      </div>
      {selected?.locked && <p>Unlock this placement in its floor editor before moving it.</p>}
      {selected && !selected.locked && target &&
        <TargetPlacement key={JSON.stringify([selected.itemId, targetId, target.sourceRevision, target.publishedRevisionId])}
          scope={scope} target={target} sourceId={sourceId} item={selected}
          hvac={hvacs.find(hvac => hvac.hvacId === selected.itemId)!} onBusy={setBusy}
          onReconciled={(items, message) => {
            setPlacements(items);
            if (message) { setMoved(message); setItemId(""); }
          }} />}
    </section>
  );
}

function TargetPlacement({ scope, target, sourceId, item, hvac, onBusy, onReconciled }: {
  scope: BuildingScope;
  target: PublishedLevel;
  sourceId: string;
  item: FloorPlanPlacement;
  hvac: HvacDto;
  onBusy: (value: boolean) => void;
  onReconciled: (placements: FloorPlanPlacement[], message?: string) => void;
}) {
  const { tenantId, siteId } = scope;
  const targetId = target.level.floorPlanId!;
  const revision = target.sourceRevision!;
  const hash = target.sourceSha256!;
  const original = useOriginalRaster(scope, targetId, hash);
  const [draft, setDraft] = useState<FloorPlanDraft>();
  const [draftError, setDraftError] = useState("");
  const [point, setPoint] = useState<SourcePoint>();
  const [wallId, setWallId] = useState("");
  const [view, setView] = useState(FITTED_PLAN_VIEW);
  const [panning, setPanning] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const subtype = equipmentSubtype(hvac);
  const size = placementSize(item, subtype);
  const [mode, setMode] = useState<EquipmentMountingMode | "">(
    item.mountingMode ?? (subtype === "CEILING_CASSETTE" ? "CEILING" : ""));
  const [elevation, setElevation] = useState(item.mountingElevationMeters ?? equipmentDimensions[subtype].elevation);

  useEffect(() => {
    if (target.modelStatus !== "PUBLISHED") return;
    const controller = new AbortController();
    void floorPlanModelApi.getPublishedRevision({ tenantId, siteId, floorPlanId: targetId }, controller.signal, revision).then(model => {
      if (controller.signal.aborted) return;
      if (matchesPublishedLevel(model, target)) setDraft(model);
      else setDraftError("The target’s published model changed. Refresh the building before using its walls.");
    }).catch(() => {
      if (!controller.signal.aborted) setDraftError("Could not verify the target’s published model.");
    });
    return () => controller.abort();
  }, [revision, siteId, target, targetId, tenantId]);

  if (original?.error) return <p role="alert">{original.error}</p>;
  if (!original?.raster || !original.width || !original.height) return <p role="status">Verifying target floor image…</p>;
  const { width, height } = original;
  const verifiedCeiling = draft?.scene.ceilingHeight;
  const ceiling = verifiedCeiling ?? target.level.defaultWallHeightMeters;
  const mounting = mode === "FLOOR" ? 0 : mode === "CEILING" ? ceiling - size[1] : elevation;
  const wall = draft?.geometry.walls.find(value => value.id === wallId);
  const mayFit = Number.isFinite(mounting) && mounting >= 0 && mounting <= 100 &&
    mounting + size[1] <= ceiling + 0.00001;
  let position: FloorPlanPlacement | undefined = point && mayFit ? {
    ...item, x: point[0] * 100 / width, y: point[1] * 100 / height,
    coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: revision, locked: false,
    mountingMode: mode || null, mountingElevationMeters: mounting,
    wallId: null, wallModelRevisionId: null,
  } : undefined;
  if (mode === "WALL") {
    position = position && draft && wall
      ? snapToWall(position, draft, wall, mountingSide(position, draft, wall), size, mounting)
      : undefined;
  }
  const canSubmit = !!position && confirmed && !busy && !blocked;

  async function reconcile() {
    const [source, destination] = await Promise.all([
      BmsApi.getFloorPlanPlacements(tenantId, siteId, sourceId, true),
      BmsApi.getFloorPlanPlacements(tenantId, siteId, targetId, true),
    ]);
    const found = destination.find(value => value.itemId === item.itemId);
    const remains = source.some(value => value.itemId === item.itemId);
    return { source, found, remains };
  }

  async function submit() {
    if (!position || !canSubmit) return;
    const placement: UpsertFloorPlanPlacementRequest = { ...position, alignmentConfirmed: true };
    setBusy(true);
    onBusy(true);
    setFeedback(undefined);
    let requestError: unknown;
    try {
      const saved = await BmsApi.moveFloorPlanPlacement(tenantId, siteId, sourceId, targetId, placement);
      if (saved?.itemId !== item.itemId) throw new Error("The move response could not be verified.");
    } catch (error) {
      requestError = error;
    }
    try {
      const { found, remains, source } = await reconcile();
      const matches = found && found.alignmentStatus === "CURRENT_SOURCE" && found.sourceRevision === revision &&
        found.coordinateFrame === placement.coordinateFrame && found.locked === placement.locked &&
        Math.abs(found.x - placement.x) < 0.000001 && Math.abs(found.y - placement.y) < 0.000001 &&
        placementVisualFields.every(field => (found[field] ?? null) === (placement[field] ?? null));
      if (!remains && matches) {
        onReconciled(source, `Equipment moved to ${target.level.name}.`);
      } else {
        const message = "The latest placements differ from the requested move. Refresh the building and review both floors.";
        onReconciled(source, remains ? undefined : message);
        setConfirmed(false);
        setBlocked(!remains || !!found);
        setFeedback({ text: remains && !found
          ? `${buildingError(requestError, "The move was not applied.")} The original placement is still on the source floor.`
          : message, error: true });
      }
    } catch {
      setBlocked(true);
      setFeedback({ text: "The move outcome could not be verified. Reopen this panel and review both floors before retrying.", error: true });
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p>Pick the new equipment position on the verified target floor.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={actionClass} aria-pressed={panning} onClick={() => setPanning(value => !value)}>Pan target floor</button>
        <button type="button" className={actionClass} onClick={() => setView(FITTED_PLAN_VIEW)}>Fit target floor</button>
      </div>
      <RegisteredPlan resolvedImageUrl={null} imageLoadError={null} verifiedRaster={original.raster}
        source={{ width, height, sha256: hash }} viewportLabel="Target floor viewport"
        viewport={{ view, panning, opacity: 1, canNavigate: () => true, onViewChange: setView }}
        onPick={event => {
          if (busy || blocked || panning) return;
          const picked = pointInSourceImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), width, height);
          if (picked) setPoint(picked);
          setConfirmed(false);
        }}>
        {ready => ready && (
          <svg viewBox={`0 0 ${width} ${height}`} className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
            {mode === "WALL" && wall && <line x1={wall.start[0]} y1={wall.start[1]} x2={wall.end[0]} y2={wall.end[1]}
              stroke="#22d3ee" strokeWidth={3} vectorEffect="non-scaling-stroke" />}
            {point && <circle cx={position ? position.x * width / 100 : point[0]} cy={position ? position.y * height / 100 : point[1]}
              r={Math.max(width, height) / 100} fill={position ? "#22d3ee" : "#f43f5e"} stroke="#0f172a" vectorEffect="non-scaling-stroke" />}
          </svg>
        )}
      </RegisteredPlan>
      <fieldset disabled={busy || blocked} className="space-y-2">
        <legend className="font-semibold">Target mounting</legend>
        <div className="flex flex-wrap gap-2">
          <label className="grid gap-1">Mounting mode
            <select className={fieldClass} value={mode} onChange={event => {
              setMode(event.target.value as typeof mode);
              setConfirmed(false);
            }}>
              <option value="">Equipment default</option><option value="FLOOR">Floor</option>
              <option value="CEILING">Ceiling</option><option value="WALL" disabled={!draft}>Wall</option>
            </select>
          </label>
          <label className="grid gap-1">Mounting elevation above floor (m)
            <input type="number" min="0" max="100" step="any" className={fieldClass} value={Number.isFinite(mounting) ? mounting : ""}
              readOnly={mode === "FLOOR" || mode === "CEILING"}
              onChange={event => { setElevation(event.target.valueAsNumber); setConfirmed(false); }} />
          </label>
          {mode === "WALL" && <label className="grid gap-1">Target wall
            <select className={fieldClass} value={wallId} onChange={event => { setWallId(event.target.value); setConfirmed(false); }}>
              <option value="">Choose a wall</option>
              {draft?.geometry.walls.map(value => <option key={value.id} value={value.id}>{value.id}</option>)}
            </select>
          </label>}
        </div>
        {draftError && <p className="text-amber-200">{draftError}</p>}
        {mode === "WALL" && !draft && <p>Wall mounting requires a verified published target model.</p>}
        {mode === "CEILING" && verifiedCeiling == null && <p>Ceiling elevation is estimated from the level’s configured default wall height.</p>}
        {point && !position && <p role="alert">Check mounting height and choose a target wall and position where the equipment fits.</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={confirmed} disabled={!position} onChange={event => setConfirmed(event.target.checked)} />
          I confirm the equipment position and mounting on the target floor.
        </label>
        <button type="button" className={actionClass} onClick={() => void submit()} disabled={!canSubmit}>
          {busy ? "Moving equipment…" : "Move equipment"}
        </button>
      </fieldset>
      {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    </div>
  );
}
