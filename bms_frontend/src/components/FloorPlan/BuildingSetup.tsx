import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  buildingsApi, buildingError, levelTypes, type Building, type BuildingGeneration, type BuildingScope,
  type Drawing, type DrawingCandidate, type DrawingDiagnostic, type DrawingImport, type GenerationInput,
  type LevelRequest, type PixelRectangle,
} from "@/api/buildings";
import { floorPlanModelApi } from "@/api/floorPlanModel";
import { DrawingRegionPicker } from "./DrawingRegions";
import { actionClass, drawingFileAccept, drawingFilesIssue, fieldClass, recognitionLimits } from "./FloorPlanUploadValidation";
import { originalSourceRaster } from "./Model/sourcePlanImage";

export function DrawingDiagnostics({ items }: { items: DrawingDiagnostic[] }) {
  if (!items.length) return null;
  return <ul className="space-y-1 text-sm text-amber-200">
    {items.map((item, index) => <li key={`${item.code}/${index}`}>
      <strong>{item.severity === "ACTION_REQUIRED" ? "Action required" : item.severity === "INFO" ? "Note" : "Advisory"}</strong>
      {" · "}{item.explanation || item.evidence}{item.action && <> {item.action}</>}
    </li>)}
  </ul>;
}

const levelLabels = { GROUND: "Ground", UPPER: "Upper floor", BASEMENT: "Basement", ROOF: "Rooftop", TERRACE: "Terrace" };
type FloorRow = {
  key: string; candidate: DrawingCandidate; region?: PixelRectangle; target: string;
  name: string; type: LevelRequest["levelType"]; number: number; elevation: number; height: number; confirmed: boolean;
};

function replacementKey(scope: BuildingScope, operationId: string) {
  return `building-drawing-replacements:${scope.tenantId}/${scope.siteId}/${operationId}`;
}

export function pendingReplacements(scope: BuildingScope, operationId: string): FloorRow[] {
  const data = localStorage.getItem(replacementKey(scope, operationId));
  if (!data) return [];
  try {
    const rows: unknown = JSON.parse(data);
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

function rememberReplacements(scope: BuildingScope, operationId: string, rows: FloorRow[]) {
  const key = replacementKey(scope, operationId);
  if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
  else localStorage.removeItem(key);
}

function suggestedRows(batch: DrawingImport, building?: Building): FloorRow[] {
  const next = Math.max(-1, ...(building?.levels.map(level => level.levelNumber) ?? [])) + 1;
  const top = Math.max(0, ...(building?.levels.map(level => level.elevationMeters + level.floorToFloorHeightMeters) ?? []));
  let elevation = top;
  return batch.candidates.map((candidate, index) => {
    const number = next + index;
    const height = candidate.suggestedFloorToFloorHeightMeters;
    const name = candidate.suggestedLevelName ?? (number === 0 ? "Ground Floor" : `Floor ${number}`);
    const row: FloorRow = { key: crypto.randomUUID(), candidate, region: candidate.region ?? undefined, target: "",
      name, type: number === 0 ? "GROUND" : "UPPER", number, height, elevation, confirmed: false };
    elevation += height;
    return row;
  });
}

function validRegion(row: FloorRow): row is FloorRow & { region: PixelRectangle } {
  const { region, candidate } = row;
  return !!region && region.x >= 0 && region.y >= 0 && region.width > 0 && region.height > 0 &&
    region.x + region.width <= candidate.width && region.y + region.height <= candidate.height &&
    Math.max(region.width, region.height) <= recognitionLimits.side && region.width * region.height <= recognitionLimits.pixels;
}

function levelRequest(row: FloorRow): LevelRequest {
  return { levelKey: `L${row.number}`, name: row.name.trim(), levelType: row.type, levelNumber: row.number,
    elevationMeters: row.elevation, floorToFloorHeightMeters: row.height, defaultWallHeightMeters: Math.max(1, Math.min(row.height, 3)),
    offsetXMeters: 0, offsetYMeters: 0, orientationDegrees: 0, alignmentStatus: "ESTIMATED",
    alignmentConfirmed: false, floorPlanId: null };
}

export default function BuildingSetup({ scope, building, onBuilding, onGenerated, resumeGeneration }: {
  scope: BuildingScope;
  building?: Building;
  onBuilding: (id: string) => Promise<Building>;
  onGenerated: (value: BuildingGeneration) => void;
  resumeGeneration?: BuildingGeneration;
}) {
  const { tenantId, siteId } = scope;
  const buildingId = building?.buildingId;
  const [batch, setBatch] = useState<DrawingImport>();
  const [rows, setRows] = useState<FloorRow[]>([]);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [recoveries, setRecoveries] = useState<Record<string, File>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [started, setStarted] = useState(resumeGeneration);
  const [replacementRows, setReplacementRows] = useState(() =>
    resumeGeneration ? pendingReplacements(scope, resumeGeneration.operationId) : []);
  const [regionKey, setRegionKey] = useState("");
  const idempotency = useRef<{ signature: string; key: string }>(undefined);
  const buildingRef = useRef(building);
  buildingRef.current = building;

  function batchKey(id: string) { return `building-drawing-import:${tenantId}/${siteId}/${id}`; }

  useEffect(() => {
    if (!buildingId) return;
    const controller = new AbortController();
    const id = localStorage.getItem(`building-drawing-import:${tenantId}/${siteId}/${buildingId}`);
    if (resumeGeneration) {
      void buildingsApi.drawings({ tenantId, siteId }, buildingId, controller.signal).then(sources => {
        if (!controller.signal.aborted) setDrawings(sources);
      }).catch(failure => {
        if (!controller.signal.aborted) setError(buildingError(failure, "Could not reload the replacement drawings."));
      });
      return () => controller.abort();
    }
    if (!id) return;
    void Promise.all([
      buildingsApi.importBatch({ tenantId, siteId }, id, controller.signal),
      buildingsApi.drawings({ tenantId, siteId }, buildingId, controller.signal),
    ]).then(([result, sources]) => {
      if (controller.signal.aborted || result.buildingId.toLowerCase() !== buildingId.toLowerCase()) return;
      setBatch(result);
      setDrawings(sources);
      setRows(suggestedRows(result, buildingRef.current));
    }).catch(failure => {
      if (!controller.signal.aborted) setError(buildingError(failure, "Could not resume the drawing import."));
    });
    return () => controller.abort();
  }, [buildingId, resumeGeneration, siteId, tenantId]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const issue = drawingFilesIssue(files);
    if (issue) { setError(issue); return; }
    const name = String(new FormData(form).get("buildingName") ?? "").trim();
    if (!buildingId && !name) return;
    setBusy(true);
    setError("");
    try {
      const result = await buildingsApi.import(scope, buildingId ? { buildingId } : { buildingName: name }, files);
      localStorage.setItem(batchKey(result.buildingId), result.batchId);
      if (!buildingId) {
        await onBuilding(result.buildingId);
      } else {
        setBatch(result);
        setRows(suggestedRows(result, building));
        setDrawings(await buildingsApi.drawings(scope, result.buildingId));
        setFiles([]);
        form.reset();
      }
    } catch (failure) {
      setError(buildingError(failure, "Could not upload the drawings."));
    } finally { setBusy(false); }
  }

  async function recover(fileId: string, retry: boolean) {
    if (!batch || !recoveries[fileId]) return;
    const file = recoveries[fileId];
    const issue = drawingFilesIssue([file]);
    if (issue) { setError(issue); return; }
    setBusy(true);
    setError("");
    try {
      await buildingsApi.recoverImport(scope, batch.batchId, fileId, file, retry);
      const [result, sources] = await Promise.all([
        buildingsApi.importBatch(scope, batch.batchId), buildingsApi.drawings(scope, batch.buildingId),
      ]);
      const oldFile = batch.files.find(file => file.fileId === fileId);
      const oldIds = new Set(oldFile?.candidates.map(item => item.drawingId));
      const retainedRows = rows.filter(row => !oldIds.has(row.candidate.drawingId));
      const newCandidates = result.files.find(file => file.fileId === fileId)?.candidates ?? [];
      const added = suggestedRows({ ...result, candidates: newCandidates }, building);
      const nextNumber = Math.max(-1, ...(building?.levels.map(level => level.levelNumber) ?? []),
        ...retainedRows.map(row => row.number)) + 1;
      const nextElevation = Math.max(0, ...(building?.levels.map(level => level.elevationMeters + level.floorToFloorHeightMeters) ?? []),
        ...retainedRows.map(row => row.elevation + row.height));
      let elevation = nextElevation;
      setRows([...retainedRows, ...added.map((row, index) => {
        const next = { ...row, number: nextNumber + index, elevation };
        if (row.candidate.suggestedLevelName == null) next.name = next.number === 0 ? "Ground Floor" : `Floor ${next.number}`;
        next.type = next.number === 0 ? "GROUND" : "UPPER";
        elevation += row.height;
        return next;
      })]);
      setBatch(result);
      setDrawings(sources);
    } catch (failure) {
      setError(buildingError(failure, "Could not recover this drawing. Reload the import before retrying."));
    } finally { setBusy(false); }
  }

  function changeRow(key: string, patch: Partial<FloorRow>) {
    setRows(current => current.map(row => row.key === key ? { ...row, ...patch, confirmed: patch.confirmed ?? false } : row));
  }

  async function applyReplacements(operation: BuildingGeneration, remaining: FloorRow[]) {
    let progress = operation;
    let queue = remaining;
    for (const row of remaining) {
      const drawing = drawings.find(item => item.drawingId === row.candidate.drawingId);
      if (!drawing || !validRegion(row)) throw new Error("Refresh the replacement drawing and confirm its floor area.");
      const original = await buildingsApi.original(scope, drawing.drawingId);
      const raster = await originalSourceRaster(original, drawing.sourceSha256);
      const extension = raster.type === "image/jpeg" ? "jpg" : "png";
      progress = await buildingsApi.replaceFloor(scope, operation.buildingId, operation.operationId, row.target,
        new File([original], `floor-drawing.${extension}`, { type: raster.type }), row.region);
      setStarted(progress);
      queue = queue.filter(item => item.key !== row.key);
      rememberReplacements(scope, operation.operationId, queue);
      setReplacementRows(queue);
    }
    onGenerated(progress);
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!building || busy) return;
    setBusy(true);
    setError("");
    try {
      if (started) { await applyReplacements(started, replacementRows); return; }
      const targets = rows.filter(row => row.target).map(row => row.target);
      const numbers = [...building.levels.map(level => level.levelNumber), ...rows.filter(row => !row.target).map(row => row.number)];
      if (new Set(targets).size !== targets.length || new Set(numbers).size !== numbers.length) {
        throw new Error("Each confirmed floor must have its own level number or existing level.");
      }
      if (rows.some(row => !row.confirmed || !validRegion(row) || (!row.target && (!row.name.trim() ||
        !Number.isInteger(row.number) || !Number.isFinite(row.elevation) || !(row.height > 0))))) {
        throw new Error("Check each floor’s name, height and drawing region, then confirm it.");
      }
      const occupied = building.levels.filter(level => level.floorPlanId);
      const missing = building.levels.find(level => !level.floorPlanId && !targets.includes(level.levelId));
      if (missing) throw new Error(`Assign a drawing to ${missing.name} before generating.`);
      const prior = await Promise.all(occupied.map(async level => {
        const source = await floorPlanModelApi.getSource({ ...scope, floorPlanId: level.floorPlanId! }, new AbortController().signal);
        return { levelId: level.levelId, floorPlanId: level.floorPlanId!, sourceRevision: source.geometrySource.revision,
          sourceSha256: source.geometrySource.sha256 };
      }));
      const newFloors: GenerationInput[] = rows.filter(row => !occupied.some(level => level.levelId === row.target)).map(row => {
        const drawing = drawings.find(item => item.drawingId === row.candidate.drawingId);
        if (!drawing || !validRegion(row)) throw new Error("The drawing changed. Reload and confirm the floor again.");
        return { levelId: row.target || undefined, newLevel: row.target ? undefined : levelRequest(row),
          drawingId: drawing.drawingId, region: row.region, sourceRevision: drawing.sourceRevision,
          sourceSha256: drawing.sourceSha256 };
      });
      const floors = [...prior, ...newFloors];
      if (!floors.length || floors.length > 100) throw new Error("A generation must include between 1 and 100 floors.");
      const signature = JSON.stringify(floors);
      if (idempotency.current?.signature !== signature) idempotency.current = { signature, key: crypto.randomUUID() };
      const operation = await buildingsApi.generate(scope, building.buildingId, idempotency.current.key, floors);
      const replacements = rows.filter(row => occupied.some(level => level.levelId === row.target));
      rememberReplacements(scope, operation.operationId, replacements);
      setStarted(operation);
      setReplacementRows(replacements);
      await applyReplacements(operation, replacements);
    } catch (failure) {
      setError(buildingError(failure, "Could not start or finish staging this generation."));
    } finally { setBusy(false); }
  }

  if (resumeGeneration) return <section className="space-y-2" aria-label="Resume drawing replacements">
    <p>{replacementRows.length} drawing replacements still need to be staged for this draft.</p>
    <form onSubmit={generate}>
      <button className={actionClass} disabled={busy || !drawings.length}>Resume drawing replacements</button>
    </form>
    {busy && <p role="status">Staging replacement drawings…</p>}
    {error && <p role="alert">{error}</p>}
  </section>;

  return <section aria-label="Building setup" className="space-y-4">
    <form onSubmit={upload} className="flex flex-wrap items-end gap-3">
      {!building && <label className="grid gap-1">Building name
        <input className={fieldClass} name="buildingName" maxLength={255} required disabled={busy} />
      </label>}
      <label className="grid gap-1">Floor drawings (PNG, JPEG or PDF)
        <input className={fieldClass} type="file" accept={drawingFileAccept} multiple required disabled={busy || !!started}
          onChange={event => setFiles(Array.from(event.target.files ?? []))} />
      </label>
      <button className={actionClass} disabled={busy || !files.length || !!started}>{building ? "Upload drawings" : "Register and upload"}</button>
    </form>
    {batch && <ul aria-label="Drawing import results" className="space-y-2">
      {batch.files.map(file => <li key={file.fileId} className="rounded-lg border border-white/15 p-3">
        <p>{file.filename} · {file.state.toLowerCase()}</p>
        <DrawingDiagnostics items={file.diagnostics} />
        {file.state !== "IMPORTED" && <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="grid gap-1">Drawing to retry or replace
            <input type="file" accept={drawingFileAccept} className={fieldClass} disabled={busy}
              onChange={event => {
                const selected = event.target.files?.[0];
                if (selected) setRecoveries(current => ({ ...current, [file.fileId]: selected }));
              }} />
          </label>
          <button type="button" className={actionClass} disabled={busy || !recoveries[file.fileId]}
            onClick={() => void recover(file.fileId, true)}>Retry file</button>
          <button type="button" className={actionClass} disabled={busy || !recoveries[file.fileId]}
            onClick={() => void recover(file.fileId, false)}>Replace file</button>
        </div>}
      </li>)}
    </ul>}
    {building && <form onSubmit={generate} className="space-y-3">
      {!!rows.length && <h3 className="font-semibold">Confirm suggested floors</h3>}
      <fieldset disabled={busy || !!started} className="space-y-3">
        {rows.map((row, index) => {
          const drawing = drawings.find(item => item.drawingId === row.candidate.drawingId);
          return <div key={row.key} className="space-y-2 rounded-lg border border-white/15 p-3">
            <p className="font-medium">{row.candidate.filename} · Page {row.candidate.pageNumber} · {row.candidate.confidence.toLowerCase()}</p>
            <DrawingDiagnostics items={row.candidate.diagnostics} />
            <label className="grid w-fit gap-1">Floor assignment
              <select className={fieldClass} value={row.target} onChange={event => changeRow(row.key, { target: event.target.value })}>
                <option value="">Add a new floor</option>
                {building.levels.map(level => <option key={level.levelId} value={level.levelId}>
                  {level.name}{level.floorPlanId ? " · Replace drawing in draft" : ""}
                </option>)}
              </select>
            </label>
            {!row.target && <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              <label className="grid gap-1">Floor name<input className={fieldClass} required maxLength={255} value={row.name}
                onChange={event => changeRow(row.key, { name: event.target.value })} /></label>
              <label className="grid gap-1">Floor type<select className={fieldClass} value={row.type}
                onChange={event => changeRow(row.key, { type: event.target.value as FloorRow["type"] })}>
                {levelTypes.map(type => <option key={type} value={type}>{levelLabels[type]}</option>)}
              </select></label>
              {([["number", "Level number", 1], ["elevation", "Elevation (m)", "any"], ["height", "Floor height (m)", "any"]] as const)
                .map(([field, label, step]) => <label key={field} className="grid gap-1">{label}
                  <input className={fieldClass} type="number" required step={step} value={Number.isNaN(row[field]) ? "" : row[field]}
                    min={field === "height" ? 0.1 : undefined}
                    onChange={event => changeRow(row.key, { [field]: event.target.valueAsNumber })} />
                </label>)}
            </div>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={actionClass} onClick={() => setRegionKey(key => key === row.key ? "" : row.key)}>
                {regionKey === row.key ? "Close drawing" : "Check drawing area"}
              </button>
              <button type="button" className={actionClass} onClick={() => {
                const number = Math.max(row.number, ...building.levels.map(level => level.levelNumber), ...rows.map(item => item.number)) + 1;
                setRows(current => [...current.slice(0, index + 1), { ...row, key: crypto.randomUUID(), target: "", number,
                  name: `Floor ${number}`, type: "UPPER", elevation: row.elevation + row.height, confirmed: false }, ...current.slice(index + 1)]);
              }}>Repeat or split this drawing</button>
              <button type="button" className={actionClass} onClick={() => setRows(current => current.filter(item => item.key !== row.key))}>
                Skip suggestion
              </button>
            </div>
            {regionKey === row.key && drawing && <DrawingRegionPicker key={drawing.drawingId} scope={scope} drawing={drawing}
              region={row.region} disabled={busy} onChange={region => changeRow(row.key, { region })} />}
            <label className="flex items-center gap-2"><input type="checkbox" checked={row.confirmed} disabled={!validRegion(row)}
              onChange={event => changeRow(row.key, { confirmed: event.target.checked })} /> Confirm floor and drawing area</label>
          </div>;
        })}
      </fieldset>
      {(rows.length > 0 || building.levels.some(level => level.floorPlanId)) && <button className={actionClass}
        disabled={busy || (!started && rows.some(row => !row.confirmed))}>
        {started ? "Resume staging replacement floors" : "Generate building draft"}
      </button>}
      {started && <button type="button" className={actionClass} disabled={busy}
        onClick={() => onGenerated(started)}>Open current draft</button>}
    </form>}
    {busy && <p role="status">Working on building setup…</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
