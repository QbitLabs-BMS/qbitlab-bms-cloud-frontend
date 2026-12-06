import { useState, type FormEvent } from "react";
import {
  buildingError, buildingsApi, type BuildingDraft, type BuildingGeneration, type BuildingScope,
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

export default function BuildingGenerationReview({ scope, result, hvacs, published, busy, onChange, onPublished, onEquipment }: {
  scope: BuildingScope;
  result: DraftRead;
  hvacs: readonly HvacDto[];
  published?: PublishedSnapshot;
  busy: boolean;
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
  const [confirmedVersion, setConfirmedVersion] = useState<number>();
  const disabled = busy || working;
  const decisions = decisionRead?.version === generation.draftVersion ? decisionRead.items : [];
  const required = draft.placements.filter(item => item.decisionRequired);
  const calibrated = floors.length === generation.total && floors.every(floor => floor.draft.geometry.scale.calibrated);
  const hasModelFindings = generation.floors.some(floor => floor.diagnostics.some(item =>
    item.severity === "ACTION_REQUIRED" && item.code !== "MISSING_SCALE"));
  const activeBaseline = generation.activationVersion === generation.baseActivationVersion;
  const canPublish = generation.complete && calibrated && activeBaseline &&
    required.every(item => decisions.some(decision => decision.itemId === item.itemId && decision.itemType === item.itemType));

  async function run(action: () => Promise<BuildingGeneration | void>) {
    if (disabled) return;
    setWorking(true);
    setError("");
    try {
      const next = await action();
      if (next) onChange(next);
    } catch (failure) {
      setError(buildingError(failure, "The draft could not be updated. Refresh it before retrying."));
    } finally { setWorking(false); }
  }

  return <section className="space-y-4" aria-label="Building generation and review">
    <h3 className="text-lg font-semibold">Building draft and review</h3>
    <p role="status">{generation.completed} of {generation.total} floors ready · {generation.state.toLowerCase()}</p>
    <progress aria-label="Ready floors" value={generation.completed} max={Math.max(1, generation.total)} />
    {!activeBaseline && <p role="alert">The operational building changed after this draft was started. Start a new draft before publishing.</p>}
    {!!floors.length && <BuildingAssembly scope={scope} levels={draft.model.levels} hvacs={hvacs} supplied={result} draftPreview />}
    <div className="space-y-2">
      {generation.floors.map(floor => {
        const level = draft.model.levels.find(entry => entry.level.levelId === floor.levelId)?.level;
        const model = floors.find(entry => entry.entry.level.levelId === floor.levelId)?.draft;
        return <details className="rounded-lg border border-white/15 p-3" key={floor.levelId}>
          <summary className="cursor-pointer font-semibold">
            {level?.name ?? "Floor"} · {floor.state.toLowerCase()}{model && !model.geometry.scale.calibrated ? " · Measure scale" : ""}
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
      {!!floors.length && <button className={actionClass} type="button" onClick={onEquipment}>Configure draft equipment</button>}
      {required.length > 0 && <section className="space-y-2" aria-label="Existing equipment review">
        <h4 className="font-semibold">Verify equipment on replacement floors</h4>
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
                setConfirmedVersion(undefined);
                setDecisionRead({ version: generation.draftVersion, items: [
                  ...decisions.filter(prior => prior.itemId !== value.itemId || prior.itemType !== value.itemType), value,
                ] });
              }} /> : <p>Load the published placement and ready draft floor to review this item.</p>}
          </div>;
        })}
      </section>}
      <div className="space-y-2 rounded-lg border border-white/15 p-3">
        {!calibrated && <p>Measure the scale on each floor before publication.</p>}
        {hasModelFindings && <p>Review the findings marked Action required. The server checks whether they prevent publication.</p>}
        <label className="flex items-start gap-2"><input type="checkbox" checked={confirmedVersion === generation.draftVersion}
          disabled={!canPublish || disabled} onChange={event => setConfirmedVersion(event.target.checked ? generation.draftVersion : undefined)} />
          I reviewed the full building draft, floor alignment and equipment placements.
        </label>
        <button type="button" className={actionClass} disabled={disabled || !canPublish || confirmedVersion !== generation.draftVersion}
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
  return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    const { levelId: _levelId, floorPlanId: _floorPlanId, ...request } = value;
    onSave({ ...request, alignmentStatus: confirmed ? "CALIBRATED" : "ESTIMATED",
      expectedDraftVersion: generation.draftVersion, alignmentConfirmed: confirmed });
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
      <label className="flex items-center gap-2"><input type="checkbox" checked={confirmed && calibrated} disabled={!calibrated}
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
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (points.length !== 2) return;
    onSave({ expectedRevisionNo: model.revisionNo, x1: points[0][0], y1: points[0][1], x2: points[1][0], y2: points[1][1],
      knownDistanceMeters: Number(new FormData(event.currentTarget).get("distance")) });
  }
  return <form className="space-y-2" onSubmit={submit}>
    <p>Select the two ends of a distance you know, such as a dimension marked on the drawing.</p>
    <RegisteredPlan resolvedImageUrl={null} imageLoadError={original?.error ?? null} source={source} verifiedRaster={original?.raster}
      fallback={<p role="status">Loading drawing for measurement…</p>}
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
    <label className="grid w-fit gap-1">Known distance (m)
      <input name="distance" type="number" min={0.001} step="any" className={fieldClass} required disabled={disabled} />
    </label>
    <button className={actionClass} disabled={disabled || points.length !== 2}>Save scale</button>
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
  const valid = !!region && !!candidate && region.width > 0 && region.height > 0 && region.x >= 0 && region.y >= 0 &&
    region.x + region.width <= candidate.width && region.y + region.height <= candidate.height &&
    Math.max(region.width, region.height) <= recognitionLimits.side && region.width * region.height <= recognitionLimits.pixels;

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
      if (preview && !valid) return;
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
        <button className={actionClass} disabled={!file || (preview ? !valid : /\.pdf$/i.test(file.name))}>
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
