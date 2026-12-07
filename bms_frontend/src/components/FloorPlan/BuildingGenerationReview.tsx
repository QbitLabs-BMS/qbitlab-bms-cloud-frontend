import { useState, type FormEvent } from "react";
import {
  buildingError, buildingsApi, hasNewerModelRevision, type BuildingDraft, type BuildingGeneration, type BuildingScope,
  type Drawing, type DrawingImport, type GenerationFloor, type Level, type PixelRectangle, type PlacementDecision, type PublishedSnapshot,
} from "@/api/buildings";
import type { HvacDto } from "@/api/bms";
import BuildingAssembly, { type LoadedFloor } from "./Model/BuildingAssembly";
import { DrawingDiagnostics } from "./BuildingSetup";
import { actionClass, drawingFileAccept, drawingFilesIssue, fieldClass, recognitionLimits } from "./FloorPlanUploadValidation";
import RegisteredPlan, { FITTED_PLAN_VIEW } from "./Model/RegisteredPlan";
import { DrawingRegionPicker, useOriginalRaster } from "./DrawingRegions";
import { pointInSourceImage } from "./Model/sourcePlanImage";
import type { FloorPlanDraft, SourcePoint } from "./Model/geometry";
import type { FloorPlanPlacement } from "./types/floorplan.types";

export type DraftRead = {
  draft: BuildingDraft;
  floors: LoadedFloor[];
  failures: string[];
};

export default function BuildingGenerationReview({ scope, result, hvacs, published, busy, unsavedCorrections,
  pendingReplacements, onChange, onPublished, onEquipment }: {
  scope: BuildingScope;
  result: DraftRead;
  hvacs: readonly HvacDto[];
  published?: PublishedSnapshot;
  busy: boolean;
  unsavedCorrections: boolean;
  pendingReplacements: boolean;
  onChange: (generation: BuildingGeneration) => void;
  onPublished: () => void;
  onEquipment: () => void;
}) {
  const { draft, floors } = result;
  const { generation } = draft;
  const id = generation.buildingId;
  const operation = generation.operationId;
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [decisionRead, setDecisionRead] = useState<{ version: number; items: PlacementDecision[] }>();
  const [confirmedReview, setConfirmedReview] = useState<string>();
  const disabled = busy || working;
  const decisions = decisionRead?.version === generation.draftVersion ? decisionRead.items : [];
  const stagedReview = draft.placements.filter(item => item.status === "STAGED_REVIEW_REQUIRED");
  const required = draft.placements.filter(item => item.decisionRequired && item.status !== "STAGED_REVIEW_REQUIRED");
  const activeBaseline = generation.activationVersion === generation.baseActivationVersion;
  const publicationBlockers = [
    !generation.complete && "Every intended floor needs a ready model.",
    draft.model.levels.length !== generation.total && "This review must cover every registered level.",
    !activeBaseline && "The active publication changed. Restart building review before publishing.",
    pendingReplacements && "Finish staging the floor drawing replacements.",
    unsavedCorrections && "Save or cancel unsaved floor corrections in Advanced Settings.",
    stagedReview.length > 0 && "Resolve staged placements in Equipment Configuration.",
    required.some(item => !decisions.some(decision => decision.itemId === item.itemId && decision.itemType === item.itemType)) &&
      "Confirm the affected operational equipment placements.",
    ...generation.floors.flatMap(floor => {
      const entry = draft.model.levels.find(item => item.level.levelId === floor.levelId)?.level;
      const name = entry?.name ?? "Floor";
      const model = floors.find(item => item.entry.level.levelId === floor.levelId)?.draft;
      const geometry = model?.geometry;
      const knownPublished = published?.floors.some(item => item.levelId === floor.levelId && item.modelRevisionId === model?.revisionId);
      const findings = floor.diagnostics.filter(item => item.severity === "ACTION_REQUIRED" &&
        item.code !== "MISSING_SCALE" && item.code !== "NEWER_MODEL_REVISION");
      return [
        hasNewerModelRevision(floor) && `${name} has a newer saved model. Inspect it and restart building review.`,
        floor.state === "READY" && !model && `${name} could not be loaded for review.`,
        geometry && !geometry.scale.calibrated && `Measure the scale for ${name}.`,
        geometry && entry && Math.abs(geometry.wallHeightMeters - entry.defaultWallHeightMeters) > 0.000001 &&
          `${name} model wall height must match its level.`,
        entry && Math.abs(entry.levelNumber) > 10_000 && `${name} level number exceeds the publication range.`,
        model && !knownPublished && (model.geometryReadOnly || !!model.scene.invalidElementIds?.length) &&
          `Correct invalid geometry for ${name}.`,
        geometry && !knownPublished && (geometry.suitability?.classification !== "architectural_candidate" ||
          !["supported", "reviewable_partial"].includes(String(geometry.suitability.evidenceLevel))) &&
          `Resolve architectural suitability and evidence for ${name}.`,
        ...(!knownPublished ? findings.map(item => `${name} · ${item.evidence || item.explanation} ${item.action}`.trim()) : []),
      ];
    }),
  ].filter((item): item is string => typeof item === "string");
  const reviewKey = JSON.stringify([generation.draftVersion, generation.activationVersion,
    generation.floors.map(({ modelRevisionId, latestModelRevisionId }) => [modelRevisionId, latestModelRevisionId]), publicationBlockers]);
  const canPublish = publicationBlockers.length === 0;

  async function run(action: () => Promise<BuildingGeneration | void>) {
    if (disabled) return;
    setWorking(true);
    setError("");
    try {
      const next = await action();
      if (next) onChange(next);
    } catch (failure) {
      setError(buildingError(failure, "The draft could not be updated. Refresh it before retrying."));
      if (typeof failure === "object" && failure && "status" in failure && failure.status === 409) {
        setConfirmedReview(undefined);
        onChange(generation);
      }
    } finally { setWorking(false); }
  }

  return <section className="space-y-4" aria-label="Building generation and review">
    <h3 className="text-lg font-semibold">Building draft and review</h3>
    <p role="status">{generation.completed} of {generation.total} floors ready · {generation.state.toLowerCase()}</p>
    <progress aria-label="Ready floors" value={generation.completed} max={Math.max(1, generation.total)} />
    <p>Saved building draft {generation.draftVersion} · Active publication {generation.activationVersion || "—"}</p>
    {!!floors.length && <BuildingAssembly scope={scope} levels={draft.model.levels} hvacs={hvacs} supplied={result} draftPreview />}
    <div className="space-y-2">
      {generation.floors.map(floor => {
        const level = draft.model.levels.find(entry => entry.level.levelId === floor.levelId)?.level;
        const model = floors.find(entry => entry.entry.level.levelId === floor.levelId)?.draft;
        return <details className="rounded-lg border border-white/15 p-3" key={floor.levelId}>
          <summary className="cursor-pointer font-semibold">
            {level?.name ?? "Floor"} · {floor.state.toLowerCase()}{model ? ` · Selected revision ${model.revisionNo}` : ""}
          </summary>
          <div className="mt-3 space-y-3">
            <DrawingDiagnostics items={floor.diagnostics.filter(item =>
              item.code !== "ALIGNMENT_ESTIMATED" || level?.alignmentStatus !== "CALIBRATED")} />
            {floor.state === "NOT_REQUESTED" && <p>Recognition has not started for this floor. Refresh the draft to check again.</p>}
            {!!floor.modelRevisionId && !model && <p role="alert">The draft model could not be loaded. Refresh the draft to try again.</p>}
            {generation.state !== "PUBLISHED" && <>
              {level && <DraftAlignment key={`${floor.levelId}/${generation.draftVersion}`} level={level} generation={generation}
                calibrated={!!model?.geometry.scale.calibrated} disabled={disabled}
                onSave={request => void run(() => buildingsApi.align(scope, id, operation, floor.levelId, request))} />}
              {model && <DraftMeasurement key={model.revisionId} scope={scope} floor={floor} model={model} disabled={disabled}
                onSave={measurement => void run(() => buildingsApi.calibrate(scope, id, operation, floor.levelId, measurement))} />}
              {["FAILED", "UNSUITABLE"].includes(floor.state) && <button type="button" className={actionClass} disabled={disabled}
                onClick={() => void run(() => buildingsApi.retryFloor(scope, id, operation, floor.levelId))}>Retry this floor</button>}
              <FloorReplacement scope={scope} buildingId={id} disabled={disabled} onReplace={(...args) =>
                void run(() => buildingsApi.replaceFloor(scope, id, operation, floor.levelId, ...args))} />
            </>}
          </div>
        </details>;
      })}
    </div>
    {generation.state !== "PUBLISHED" && <>
      {!!floors.length && <button className={actionClass} type="button" disabled={disabled} onClick={onEquipment}>Configure draft equipment</button>}
      {stagedReview.length > 0 && <section className="space-y-2" aria-label="Staged equipment requiring review">
        <h4 className="font-semibold">Staged equipment requiring review</h4>
        <ul className="list-inside list-disc">{stagedReview.map(item => {
          const placement = floors.find(floor => floor.entry.level.levelId === item.levelId)?.placements
            .find(placement => placement.itemId === item.itemId && placement.itemType === item.itemType);
          return <li key={`${item.itemType}/${item.itemId}`}>{placement?.itemName ?? item.itemId} · {item.reason}</li>;
        })}</ul>
        <p>Update and save each placement, or discard it in Equipment Configuration.</p>
      </section>}
      {required.length > 0 && <section className="space-y-2" aria-label="Existing equipment review">
        <h4 className="font-semibold">Verify affected operational equipment</h4>
        {required.map(item => {
          const model = floors.find(entry => entry.entry.level.levelId === item.levelId);
          const existing = published?.floors.find(entry => entry.levelId === item.levelId)?.placements
            .find(placement => placement.itemId === item.itemId && placement.itemType === item.itemType);
          const staged = model?.placements.find(placement => placement.itemId === item.itemId);
          const decision = decisions.find(decision => decision.itemId === item.itemId && decision.itemType === item.itemType);
          return <div className="rounded-lg border border-white/15 p-3" key={`${generation.draftVersion}/${item.itemType}/${item.itemId}`}>
            <p>{existing?.itemName ?? staged?.itemName ?? item.itemId} · {item.reason}</p>
            {model && existing ? <ContinuityForm existing={existing} staged={staged} model={model.draft} decision={decision}
              disabled={disabled} onDecision={value => {
                setConfirmedReview(undefined);
                setDecisionRead({ version: generation.draftVersion, items: [
                  ...decisions.filter(prior => prior.itemId !== value.itemId || prior.itemType !== value.itemType), value,
                ] });
              }} /> : <p>Load the published placement and ready draft floor to review this item.</p>}
          </div>;
        })}
      </section>}
      <div className="space-y-2 rounded-lg border border-white/15 p-3">
        {!canPublish && <ul className="list-inside list-disc" aria-label="Publication blockers">
          {[...new Set(publicationBlockers)].map(message => <li key={message}>{message}</li>)}
        </ul>}
        <label className="flex items-start gap-2"><input type="checkbox" checked={canPublish && confirmedReview === reviewKey}
          disabled={!canPublish || disabled} onChange={event => setConfirmedReview(event.target.checked ? reviewKey : undefined)} />
          I reviewed the full building draft, floor alignment and equipment placements.
        </label>
        <button type="button" className={actionClass} disabled={disabled || !canPublish || confirmedReview !== reviewKey}
          onClick={() => void run(async () => {
            try {
              await buildingsApi.publish(scope, id, generation, decisions);
            } catch (failure) {
              const active = await buildingsApi.snapshot(scope, id).catch(() => undefined);
              if (active?.activeOperationId !== operation) throw failure;
            }
            onPublished();
          })}>Publish building</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function DraftAlignment({ level, generation, calibrated, disabled, onSave }: {
  level: Level; generation: BuildingGeneration; calibrated: boolean; disabled: boolean;
  onSave: (request: Parameters<typeof buildingsApi.align>[4]) => void;
}) {
  const [value, setValue] = useState(level);
  const [confirmed, setConfirmed] = useState(level.alignmentStatus === "CALIBRATED");
  const suggestion = generation.alignmentSuggestions.find(item => item.levelId === level.levelId);
  const verifiedAlignment = confirmed && calibrated;
  return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    if (disabled) return;
    const { levelId: _levelId, floorPlanId: _floorPlanId, ...request } = value;
    onSave({ ...request, alignmentStatus: verifiedAlignment ? "CALIBRATED" : "ESTIMATED",
      expectedDraftVersion: generation.draftVersion, alignmentConfirmed: verifiedAlignment });
  }}>
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="font-medium">Floor height and alignment</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {([["elevationMeters", "Elevation (m)"], ["floorToFloorHeightMeters", "Floor height (m)"],
          ["offsetXMeters", "Left/right offset (m)"], ["offsetYMeters", "Forward/back offset (m)"],
          ["orientationDegrees", "Orientation (° counterclockwise)"]] as const).map(([field, label]) =>
          <label key={field} className="grid gap-1">{label}
            <input type="number" step="any" className={fieldClass} required
              min={field === "floorToFloorHeightMeters" ? 0.1 : field === "orientationDegrees" ? 0 : undefined}
              max={field === "orientationDegrees" ? 359.9999 : undefined}
              value={Number.isNaN(value[field]) ? "" : value[field]} onChange={event => {
                setValue({ ...value, [field]: event.target.valueAsNumber }); setConfirmed(false);
              }} />
          </label>)}
      </div>
      {suggestion && <button type="button" className={actionClass} onClick={() => {
        setValue({ ...value, offsetXMeters: suggestion.offsetXMeters, offsetYMeters: suggestion.offsetYMeters,
          orientationDegrees: suggestion.orientationDegrees });
        setConfirmed(false);
      }}>Use suggested alignment · {suggestion.evidence}</button>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={verifiedAlignment} disabled={!calibrated}
        onChange={event => setConfirmed(event.target.checked)} /> I checked these offsets and orientation.</label>
      <button className={actionClass}>Save draft alignment</button>
    </fieldset>
  </form>;
}

function DraftMeasurement({ scope, floor, model, disabled, onSave }: {
  scope: BuildingScope; floor: GenerationFloor; model: FloorPlanDraft; disabled: boolean;
  onSave: (request: Parameters<typeof buildingsApi.calibrate>[4]) => void;
}) {
  const [opened, setOpened] = useState(false);
  const superseded = !!floor.latestModelRevisionId && floor.latestModelRevisionId !== floor.modelRevisionId;
  if (superseded) return <p>Scale can be changed on the latest saved model. Inspect the newer model in Building Setup.</p>;
  if (floor.state !== "READY" || model.geometryReadOnly) return null;
  return <div className="space-y-2">
    <button type="button" className={actionClass} onClick={() => setOpened(value => !value)}>
      {opened ? "Close measurement" : model.geometry.scale.calibrated ? "Change verified scale" : "Measure scale on drawing"}
    </button>
    {opened && <MeasurementForm scope={scope} floor={floor} model={model} disabled={disabled} onSave={onSave} />}
  </div>;
}

function MeasurementForm({ scope, floor, model, disabled, onSave }: Parameters<typeof DraftMeasurement>[0]) {
  const source = model.geometry.source;
  const original = useOriginalRaster(scope, floor.floorPlanId, source.sha256);
  const [points, setPoints] = useState<SourcePoint[]>([]);
  const [view, setView] = useState(FITTED_PLAN_VIEW);
  const [ready, setReady] = useState(false);
  const [distance, setDistance] = useState("");
  const pixels = points.length === 2 ? Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1]) : 0;
  const knownDistanceMeters = Number(distance);
  const valid = ready && !!original?.raster && pixels >= 1 && Number.isFinite(knownDistanceMeters) &&
    knownDistanceMeters > 0 && knownDistanceMeters / pixels <= 10;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !valid) return;
    onSave({ expectedRevisionNo: model.revisionNo, x1: points[0][0], y1: points[0][1], x2: points[1][0], y2: points[1][1],
      knownDistanceMeters });
  }
  return <form className="space-y-2" onSubmit={submit}>
    <p>Select the two ends of a distance you know, such as a dimension marked on the drawing.</p>
    <RegisteredPlan resolvedImageUrl={null} imageLoadError={original?.error ?? null} source={source} verifiedRaster={original?.raster}
      viewportLabel="Scale measurement drawing" onReady={setReady}
      viewport={{ view, opacity: 1, panning: false, canNavigate: () => !disabled, onViewChange: setView }}
      onPick={event => {
        if (disabled) return;
        const point = pointInSourceImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), source.width, source.height);
        if (point) setPoints(current => current.length === 1 ? [current[0], point] : [point]);
      }}>
      {ready => ready && <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={`0 0 ${source.width} ${source.height}`} preserveAspectRatio="none">
        {points.length === 2 && <line x1={points[0][0]} y1={points[0][1]} x2={points[1][0]} y2={points[1][1]}
          stroke="#22d3ee" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        {points.map(([x, y], index) => <circle key={index} cx={x} cy={y} r={Math.max(source.width, source.height) / 150} fill="#22d3ee" />)}
      </svg>}
    </RegisteredPlan>
    <p aria-live="polite">{points.length === 2 ? pixels >= 1 ? "Two measurement points selected." : "Choose points at least one source pixel apart."
      : `Select the ${points.length ? "second" : "first"} measurement point.`}</p>
    {points.length > 0 && <button type="button" className={actionClass} disabled={disabled}
      onClick={() => setPoints([])}>Clear measurement points</button>}
    <label className="grid w-fit gap-1">Known distance (m)
      <input name="distance" type="number" min={0} step="any" className={fieldClass} required disabled={disabled}
        value={distance} onChange={event => setDistance(event.target.value)} />
    </label>
    {pixels >= 1 && knownDistanceMeters / pixels > 10 && <p role="alert">The scale must be at most 10 m per source pixel.</p>}
    <button className={actionClass} disabled={disabled || !valid}>Save scale</button>
  </form>;
}

function FloorReplacement({ scope, buildingId, disabled, onReplace }: {
  scope: BuildingScope; buildingId: string; disabled: boolean;
  onReplace: (file: File, region?: PixelRectangle, pageNumber?: number) => void;
}) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ batch: DrawingImport; drawings: Drawing[] }>();
  const [pick, setPick] = useState(0);
  const [region, setRegion] = useState<PixelRectangle>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const candidate = preview?.batch.candidates[pick];
  const drawing = preview?.drawings.find(item => item.drawingId === candidate?.drawingId);
  const valid = !!region && !!candidate && [region.x, region.y, region.width, region.height].every(Number.isSafeInteger) &&
    region.width > 0 && region.height > 0 && region.x >= 0 && region.y >= 0 &&
    region.x + region.width <= candidate.width && region.y + region.height <= candidate.height &&
    Math.max(region.width, region.height) <= recognitionLimits.side && region.width * region.height <= recognitionLimits.pixels;
  const pdf = !!file && /\.pdf$/i.test(file.name);
  const pdfPageSelected = !!candidate && Number.isInteger(candidate.pageNumber) && candidate.pageNumber >= 1;
  const canStage = !!file && (preview ? valid && (!pdf || pdfPageSelected) : !pdf);

  async function inspect() {
    if (!file || working) return;
    const issue = drawingFilesIssue([file]);
    if (issue) { setError(issue); return; }
    setWorking(true);
    setError("");
    try {
      const batch = await buildingsApi.import(scope, { buildingId }, [file]);
      const drawings = batch.candidates.length ? await buildingsApi.drawings(scope, buildingId) : [];
      setPreview({ batch, drawings });
      setPick(0);
      setRegion(batch.candidates[0]?.region ?? undefined);
    } catch (failure) {
      setError(buildingError(failure, "Could not preview the replacement drawing."));
    } finally { setWorking(false); }
  }

  return <details>
    <summary className="cursor-pointer">Replace this floor drawing</summary>
    <form className="mt-2 space-y-2" onSubmit={event => {
      event.preventDefault();
      if (!file || disabled || working) return;
      const issue = drawingFilesIssue([file]);
      if (issue) { setError(issue); return; }
      if (!canStage) {
        setError(pdf ? "Select a PDF page and a valid drawing area before staging." : "Select a valid drawing area before staging.");
        return;
      }
      setError("");
      onReplace(file, region, candidate?.pageNumber);
    }}>
      <fieldset disabled={disabled || working} className="space-y-2">
        <label className="grid w-fit gap-1">Replacement drawing
          <input type="file" accept={drawingFileAccept} required className={fieldClass}
            onChange={event => { setFile(event.target.files?.[0]); setPreview(undefined); setRegion(undefined); setError(""); }} />
        </label>
        <button type="button" className={actionClass} disabled={!file} onClick={() => void inspect()}>Select a page or drawing area</button>
        {working && <p role="status">Preparing drawing preview…</p>}
        {preview && <>
          <DrawingDiagnostics items={preview.batch.diagnostics} />
          {preview.batch.candidates.length > 1 && <label className="grid w-fit gap-1">Page and suggested floor
            <select className={fieldClass} value={pick} onChange={event => {
              const index = Number(event.target.value);
              setPick(index);
              setRegion(preview.batch.candidates[index]?.region ?? undefined);
            }}>
              {preview.batch.candidates.map((item, index) => <option key={index} value={index}>
                Page {item.pageNumber} · {item.suggestedLevelName ?? `Suggestion ${index + 1}`}
              </option>)}
            </select>
          </label>}
          {drawing && <DrawingRegionPicker key={`${drawing.drawingId}/${pick}`} scope={scope} drawing={drawing}
            region={region} onChange={setRegion} disabled={disabled} />}
        </>}
        <button className={actionClass} disabled={!canStage}>
          Stage replacement
        </button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

function ContinuityForm({ existing, staged, model, decision, disabled, onDecision }: {
  existing: FloorPlanPlacement; staged?: FloorPlanPlacement; model: FloorPlanDraft; decision?: PlacementDecision;
  disabled: boolean; onDecision: (decision: PlacementDecision) => void;
}) {
  const initial = decision ?? staged ?? existing;
  return <form className="mt-2 space-y-2"
    onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const wallId = String(data.get("wallId") ?? "") || null;
      onDecision({ itemId: existing.itemId, itemType: existing.itemType, action: wallId ? "REBIND_WALL" : "CONFIRM_POSITION",
        x: Number(data.get("x")), y: Number(data.get("y")), wallId, roomId: String(data.get("roomId") ?? "") || null,
        zoneId: String(data.get("zoneId") ?? "").trim() || null });
    }}>
    <fieldset disabled={disabled || !!decision} className="grid gap-2 sm:grid-cols-3">
      <label className="grid gap-1">X (% from left)<input name="x" type="number" min={0} max={100} step="any"
        className={fieldClass} defaultValue={initial.x} required /></label>
      <label className="grid gap-1">Y (% from top)<input name="y" type="number" min={0} max={100} step="any"
        className={fieldClass} defaultValue={initial.y} required /></label>
      {(existing.wallId || staged?.wallId) && <label className="grid gap-1">Replacement wall
        <select name="wallId" className={fieldClass} required={!!existing.wallId} defaultValue={staged?.wallId ?? ""}>
          <option value="">Select wall</option>
          {model.geometry.walls.map(wall => <option key={wall.id} value={wall.id}>Wall {wall.id}</option>)}
        </select>
      </label>}
      <label className="grid gap-1">Room
        <select name="roomId" className={fieldClass} required={!!existing.roomId} defaultValue={initial.roomId ?? ""}>
          <option value="">Select room</option>
          {model.geometry.rooms.map(room => <option key={room.id} value={room.id}>Room {room.id}</option>)}
        </select>
      </label>
      <label className="grid gap-1">Zone<input name="zoneId" className={fieldClass} maxLength={255}
        defaultValue={initial.zoneId ?? ""} required={!!existing.zoneId} /></label>
      <button className={actionClass}>Confirm equipment position</button>
    </fieldset>
    {decision && <p role="status">Position confirmed for this draft version.</p>}
  </form>;
}
