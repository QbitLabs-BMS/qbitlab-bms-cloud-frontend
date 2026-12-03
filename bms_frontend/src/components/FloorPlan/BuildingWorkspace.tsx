import { useEffect, useRef, useState, type FormEvent } from "react";
import { buildingError, buildingsApi, levelTypes, type Building, type BuildingModel, type BuildingScope,
  type Drawing, type Level, type LevelRequest } from "@/api/buildings";
import type { HvacDto } from "@/api/bms";
import DrawingRegions from "./DrawingRegions";
import FloorPlanUploadValidation, { actionClass, fieldClass } from "./FloorPlanUploadValidation";
import BuildingAssembly from "./Model/BuildingAssembly";
import PlacementMove from "./PlacementMove";

type Panel = "levels" | "individual" | "drawings" | "model" | "move";
const statusLabels = { MISSING: "Missing floor plan", UNPUBLISHED: "Unpublished", STALE: "Stale", PUBLISHED: "Published" };
const levelLabels = { GROUND: "Ground", UPPER: "Upper", BASEMENT: "Basement", ROOF: "Roof", TERRACE: "Terrace" };

export default function BuildingWorkspace({ scope, administrator, selectedPlanId, hvacs, onOpenFloor }: {
  scope: BuildingScope;
  administrator: boolean;
  selectedPlanId: string | null;
  hvacs: readonly HvacDto[];
  onOpenFloor: (id: string) => void;
}) {
  const { tenantId, siteId } = scope;
  const [buildings, setBuildings] = useState<Building[]>();
  const [buildingId, setBuildingId] = useState("");
  const [panel, setPanel] = useState<Panel>("levels");
  const [buildingForm, setBuildingForm] = useState<"new" | "rename">();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const selected = buildings?.find(building => building.buildingId === buildingId);

  useEffect(() => {
    const controller = new AbortController();
    const request = ++generation.current;
    void buildingsApi.list({ tenantId, siteId }, controller.signal).then(items => {
      if (controller.signal.aborted || request !== generation.current) return;
      setBuildings(items);
      setError("");
      setBuildingId(current => items.some(item => item.buildingId === current) ? current :
        items.find(item => item.levels.some(level => level.floorPlanId === selectedPlanId))?.buildingId ??
        items[0]?.buildingId ?? "");
    }).catch(error => {
      if (!controller.signal.aborted && request === generation.current) setError(buildingError(error, "Could not load buildings."));
    });
    return () => controller.abort();
  }, [reload, selectedPlanId, siteId, tenantId]);

  function updateBuilding(next: Building) {
    setBuildings(items => (items ?? []).some(item => item.buildingId === next.buildingId)
      ? (items ?? []).map(item => item.buildingId === next.buildingId ? next : item) : [...(items ?? []), next]);
  }

  return (
    <section className="space-y-4 rounded-2xl border border-white/15 bg-slate-900 p-4 text-slate-100" aria-label="Buildings and floors">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">Building
          <select aria-label="Building" className={fieldClass} value={buildingId} disabled={!buildings?.length} onChange={event => {
            setBuildingId(event.target.value);
            setPanel("levels");
            setBuildingForm(undefined);
          }}>
            <option value="">Choose a building</option>
            {buildings?.map(item => <option key={item.buildingId} value={item.buildingId}>{item.name}{item.virtual ? " · Legacy floor plan" : ""}</option>)}
          </select>
        </label>
        {administrator && <>
          <button type="button" className={actionClass} onClick={() => setBuildingForm("new")}>Register building</button>
          {selected && !selected.virtual && <button type="button" className={actionClass}
            onClick={() => setBuildingForm("rename")}>Rename building</button>}
        </>}
        <button type="button" className={actionClass} onClick={() => setReload(value => value + 1)}>Refresh buildings</button>
      </div>
      {!buildings && !error && <p role="status">Loading buildings…</p>}
      {error && <p role="alert">{error}</p>}
      {buildings?.length === 0 && !buildingForm && <p>No buildings or legacy floor plans are available for this site.</p>}
      {administrator && buildingForm &&
        <BuildingNameForm key={`${buildingForm}/${buildingId}`} scope={scope} selected={buildingForm === "rename" ? selected : undefined}
          onCancel={() => setBuildingForm(undefined)} onSaved={item => {
            updateBuilding(item);
            setBuildingId(item.buildingId);
            setBuildingForm(undefined);
            setPanel("levels");
          }} />}
      {selected && (
        <SelectedBuilding key={selected.buildingId} building={selected} scope={scope} administrator={administrator}
          panel={panel} onPanel={setPanel} onOpenFloor={onOpenFloor} hvacs={hvacs}
          reload={reload} onRefreshList={() => setReload(value => value + 1)}
          legacyBuildings={(buildings ?? []).filter(item => item.virtual)}
          onBuilding={updateBuilding} />
      )}
    </section>
  );
}

function BuildingNameForm({ scope, selected, onCancel, onSaved }: {
  scope: BuildingScope;
  selected?: Building;
  onCancel: () => void;
  onSaved: (building: Building) => void;
}) {
  const [name, setName] = useState(selected?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      onSaved(await buildingsApi.save(scope, selected?.buildingId ?? null, name.trim()));
    } catch (failure) {
      setError(buildingError(failure, "Could not save the building. Refresh before retrying."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} className="space-y-2">
      <label className="grid w-fit gap-1">Building name
        <input className={fieldClass} value={name} maxLength={255} required disabled={busy} onChange={event => setName(event.target.value)} />
      </label>
      <div className="flex gap-2">
        <button className={actionClass} disabled={busy || !name.trim()}>{selected ? "Save building name" : "Create building"}</button>
        <button type="button" className={actionClass} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function SelectedBuilding({ building, scope, administrator, panel, onPanel, onOpenFloor, hvacs, reload, onRefreshList,
  legacyBuildings, onBuilding }: {
  building: Building;
  scope: BuildingScope;
  administrator: boolean;
  panel: Panel;
  onPanel: (panel: Panel) => void;
  onOpenFloor: (id: string) => void;
  hvacs: readonly HvacDto[];
  reload: number;
  onRefreshList: () => void;
  legacyBuildings: Building[];
  onBuilding: (building: Building) => void;
}) {
  const { tenantId, siteId } = scope;
  const id = building.buildingId;
  const write = administrator && !building.virtual;
  const [model, setModel] = useState<BuildingModel>();
  const [drawings, setDrawings] = useState<Drawing[]>();
  const [error, setError] = useState("");
  const [modelError, setModelError] = useState("");
  const [drawingError, setDrawingError] = useState("");
  const [levelForm, setLevelForm] = useState<Level | "new">();
  const [levelId, setLevelId] = useState("");
  const [drawingId, setDrawingId] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const drawingRevision = useRef(0);
  const level = building.levels.find(item => item.levelId === levelId);
  const drawing = drawings?.find(item => item.drawingId === drawingId);

  useEffect(() => {
    const controller = new AbortController();
    const request = ++revision.current;
    setModel(undefined);
    setModelError("");
    void buildingsApi.model({ tenantId, siteId }, id, controller.signal).then(response => {
      if (request === revision.current && !controller.signal.aborted) setModel(response);
    }).catch(error => {
      if (request === revision.current && !controller.signal.aborted) setModelError(buildingError(error, "Could not load building model status."));
    });
    return () => controller.abort();
  }, [id, reload, siteId, tenantId]);

  useEffect(() => {
    if (panel !== "drawings" || !write) return;
    const controller = new AbortController();
    const request = ++drawingRevision.current;
    void buildingsApi.drawings({ tenantId, siteId }, id, controller.signal).then(items => {
      if (controller.signal.aborted || drawingRevision.current !== request) return;
      setDrawings(items);
      setDrawingError("");
      setDrawingId(current => items.some(item => item.drawingId === current) ? current : items[0]?.drawingId ?? "");
    }).catch(error => {
      if (!controller.signal.aborted && drawingRevision.current === request) setDrawingError(buildingError(error, "Could not load combined drawings."));
    });
    return () => controller.abort();
  }, [id, panel, reload, siteId, tenantId, write]);

  async function refresh(includeDrawings = false) {
    try {
      const [next, nextModel, nextDrawings] = await Promise.all([
        buildingsApi.get(scope, id), buildingsApi.model(scope, id),
        includeDrawings ? buildingsApi.drawings(scope, id) : undefined,
      ]);
      revision.current++;
      onBuilding(next);
      setModel(nextModel);
      setModelError("");
      setError("");
      if (nextDrawings) {
        drawingRevision.current++;
        setDrawings(nextDrawings);
        setDrawingError("");
      }
      return true;
    } catch (failure) {
      setError(buildingError(failure, "Could not refresh the building. Use Refresh buildings to try again."));
      return false;
    }
  }

  function open(next: Panel, floor?: Level) {
    setLevelForm(undefined);
    setLevelId(floor?.levelId ?? "");
    setError("");
    onPanel(next);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" aria-label="Building views">
        <button type="button" className={actionClass} aria-pressed={panel === "levels"} onClick={() => open("levels")}>Floors</button>
        {!building.virtual && <button type="button" className={actionClass} aria-pressed={panel === "model"} onClick={() => open("model")}>Building 3D</button>}
        {write && <>
          <button type="button" className={actionClass} aria-pressed={panel === "drawings"} onClick={() => open("drawings")}>Combined drawings</button>
          <button type="button" className={actionClass} onClick={() => {
            open("levels");
            setLevelForm("new");
          }}>Add level</button>
        </>}
      </div>
      {error && <p role="alert">{error}</p>}
      {modelError && <p role="alert">{modelError}</p>}
      {panel === "model" && model && <BuildingAssembly scope={scope} levels={model.levels} hvacs={hvacs} onReturn={() => open("levels")} />}
      {panel === "model" && !model && !modelError && <p role="status">Loading building model status…</p>}
      {panel === "levels" && <>
        {!building.levels.length && <p>Add a level to link or upload a floor plan.</p>}
        <ul className="space-y-2" aria-label="Building levels">
          {building.levels.map(floor => {
            const entry = model?.levels.find(item => item.level.levelId === floor.levelId);
            return (
              <li key={floor.levelId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/15 px-3 py-2">
                <div>
                  <p className="font-semibold">{floor.name}</p>
                  <p className="text-sm text-slate-300">{levelLabels[floor.levelType]} · Level {floor.levelNumber} · {floor.elevationMeters} m</p>
                  <p className="text-sm text-slate-300">{entry ? statusLabels[entry.modelStatus] : floor.floorPlanId ? "Model status unavailable" : statusLabels.MISSING}
                    {entry?.modelStatus === "PUBLISHED" && ` · ${entry.level.alignmentStatus === "CALIBRATED" ? "Calibrated" : "Estimated"} alignment`}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {floor.floorPlanId && <button type="button" className={actionClass} onClick={() => onOpenFloor(floor.floorPlanId!)}>Open {floor.name}</button>}
                  {write && <>
                    <button type="button" className={actionClass} onClick={() => setLevelForm(floor)}>Edit {floor.name}</button>
                    {floor.floorPlanId ? entry && model && model.levels.some(item => item.level.floorPlanId && item.level.levelId !== floor.levelId) &&
                      <button type="button" className={actionClass} onClick={() => open("move", floor)}>Move equipment from {floor.name}</button>
                      : <button type="button" className={actionClass} onClick={() => open("individual", floor)}>Upload to {floor.name}</button>}
                  </>}
                </div>
              </li>
            );
          })}
        </ul>
        {write && levelForm && <LevelForm key={levelForm === "new" ? "new" : levelForm.levelId} building={building}
          scope={scope} model={model} level={levelForm === "new" ? undefined : levelForm} legacyBuildings={legacyBuildings} busy={busy}
          onCancel={() => setLevelForm(undefined)} onSave={async (request, id) => {
            setBusy(true);
            try {
              const saved = await buildingsApi.saveLevel(scope, building.buildingId, id, request);
              onBuilding({ ...building, levels: [...building.levels.filter(item => item.levelId !== saved.levelId), saved]
                .sort((a, b) => a.levelNumber - b.levelNumber) });
              setLevelForm(undefined);
              await refresh();
              onRefreshList();
            } finally {
              setBusy(false);
            }
          }} />}
      </>}
      {panel === "individual" && write && level && (
        <div className="space-y-3">
          <h3 className="font-semibold">Upload floor plan for {level.name}</h3>
          {level.floorPlanId ? <button type="button" className={actionClass} onClick={() => onOpenFloor(level.floorPlanId!)}>Open {level.name}</button>
            : <FloorPlanUploadValidation key={level.levelId} onUpload={async (name, file) => {
              const uploaded = await buildingsApi.uploadLevel(scope, id, level.levelId, name, file);
              onBuilding({ ...building, levels: building.levels.map(item => item.levelId === level.levelId
                ? { ...item, floorPlanId: uploaded.floorPlanId } : item) });
              await refresh();
              return "Floor plan uploaded.";
            }} />}
        </div>
      )}
      {panel === "drawings" && write && (
        <div className="space-y-4">
          <FloorPlanUploadValidation combined onUpload={async (name, file) => {
            const uploaded = await buildingsApi.uploadDrawing(scope, id, name, file);
            const refreshed = await refresh(true);
            if (refreshed) setDrawingId(uploaded.floorPlanId);
            return refreshed ? "Drawing uploaded. Select and confirm its floor regions below." : "Drawing uploaded. Refresh to select its floor regions.";
          }} />
          {drawingError && <p role="alert">{drawingError}</p>}
          {!drawings && !drawingError && <p role="status">Loading combined drawings…</p>}
          {drawings && drawings.length > 0 && <label className="grid w-fit gap-1">Original drawing
            <select aria-label="Original drawing" className={fieldClass} value={drawingId} onChange={event => setDrawingId(event.target.value)}>
              {drawings.map(item => <option key={item.drawingId} value={item.drawingId}>{item.name}</option>)}
            </select>
          </label>}
          {drawing && <DrawingRegions key={drawing.drawingId} scope={scope} building={building} drawing={drawing}
            onRefresh={() => refresh(true)} />}
        </div>
      )}
      {panel === "move" && write && model && level && (() => {
        const source = model.levels.find(item => item.level.levelId === levelId);
        return source?.level.floorPlanId
          ? <PlacementMove key={levelId} source={source} levels={model.levels} hvacs={hvacs} scope={scope} /> : null;
      })()}
    </div>
  );
}

const numberFields = [
  ["levelNumber", "Level order", 1], ["elevationMeters", "Elevation (m)", "any"],
  ["floorToFloorHeightMeters", "Floor-to-floor height (m)", "any"],
  ["defaultWallHeightMeters", "Default wall height (m)", "any", 1, 10],
  ["offsetXMeters", "Horizontal X offset (m)", "any"], ["offsetYMeters", "Horizontal Y offset (m)", "any"],
  ["orientationDegrees", "Counterclockwise orientation (°)", "any", 0],
] as const;

function LevelForm({ building, scope, model, level, legacyBuildings, onSave, onCancel, busy }: {
  building: Building;
  scope: BuildingScope;
  model?: BuildingModel;
  level?: Level;
  legacyBuildings: Building[];
  onSave: (request: LevelRequest, id: string | null) => Promise<void>;
  onCancel: () => void;
  busy: boolean;
}) {
  const [type, setType] = useState<LevelRequest["levelType"]>(level?.levelType ?? (building.levels.length ? "UPPER" : "GROUND"));
  const [calibrated, setCalibrated] = useState(level?.alignmentStatus === "CALIBRATED");
  const [linked, setLinked] = useState(level?.floorPlanId ?? "");
  const [error, setError] = useState("");
  const defaultNumber = building.levels.length ? Math.max(...building.levels.map(floor => floor.levelNumber)) + 1 : 0;
  const nextElevation = building.levels.length
    ? Math.max(...building.levels.map(floor => floor.elevationMeters + floor.floorToFloorHeightMeters)) : 0;
  const defaults = level ?? {
    levelNumber: defaultNumber, elevationMeters: nextElevation, floorToFloorHeightMeters: 3.2, defaultWallHeightMeters: 3,
    offsetXMeters: 0, offsetYMeters: 0, orientationDegrees: 0,
  };

  const [wallHeight, setWallHeight] = useState(String(defaults.defaultWallHeightMeters));
  const [readingHeight, setReadingHeight] = useState(false);
  const [heightHint, setHeightHint] = useState("");
  const { tenantId, siteId } = scope;
  const virtualId = legacyBuildings.find(item => item.levels.some(plan => plan.floorPlanId === linked))?.buildingId;

  useEffect(() => {
    if (!virtualId) return;
    const controller = new AbortController();
    setReadingHeight(true);
    setHeightHint("");
    void buildingsApi.model({ tenantId, siteId }, virtualId, controller.signal).then(response => {
      if (controller.signal.aborted) return;
      const height = response.levels[0]?.publishedWallHeightMeters;
      if (height != null) setWallHeight(String(height));
    }).catch(() => {
      if (!controller.signal.aborted) setHeightHint("Check the existing model’s published wall height before saving.");
    }).finally(() => {
      if (!controller.signal.aborted) setReadingHeight(false);
    });
    return () => controller.abort();
  }, [siteId, tenantId, virtualId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || readingHeight) return;
    const data = new FormData(event.currentTarget);
    const text = (field: string) => String(data.get(field) ?? "").trim();
    const number = (field: string) => Number(text(field));
    const request: LevelRequest = {
      levelKey: text("levelKey"), name: text("name"), levelType: type, levelNumber: number("levelNumber"),
      elevationMeters: number("elevationMeters"), floorToFloorHeightMeters: number("floorToFloorHeightMeters"),
      defaultWallHeightMeters: number("defaultWallHeightMeters"), offsetXMeters: number("offsetXMeters"),
      offsetYMeters: number("offsetYMeters"), orientationDegrees: number("orientationDegrees"),
      alignmentStatus: calibrated ? "CALIBRATED" : "ESTIMATED", alignmentConfirmed: calibrated && data.has("confirmAlignment"),
      floorPlanId: linked || null,
    };
    if (!request.name || !numberFields.every(([key]) => text(key) && Number.isFinite(request[key])) ||
      !Number.isSafeInteger(request.levelNumber) || request.orientationDegrees >= 360 || request.floorToFloorHeightMeters <= 0 ||
      (calibrated && !request.alignmentConfirmed)) {
      setError("Enter a valid order, positive floor-to-floor height and orientation below 360°. Confirm calibrated alignment before saving.");
      return;
    }
    try {
      setError("");
      await onSave(request, level?.levelId ?? null);
    } catch (failure) {
      setError(buildingError(failure, "The floor could not be saved. Refresh and check the existing assignment and level order."));
    }
  }

  return (
    <form className="space-y-3 rounded-lg border border-white/15 p-3" onSubmit={submit}>
      <h3 className="font-semibold">{level ? `Edit ${level.name}` : "Add level"}</h3>
      <fieldset disabled={busy} className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <label className="grid gap-1">Level name <input className={fieldClass} name="name" defaultValue={level?.name} maxLength={255} required /></label>
          <label className="grid gap-1">Level key <input className={fieldClass} name="levelKey" defaultValue={level?.levelKey ?? `L${defaultNumber}`}
            pattern="[A-Za-z0-9_\-]{1,80}" title="Letters, digits, underscores or hyphens" required /></label>
          <label className="grid gap-1">Level type
            <select aria-label="Level type" className={fieldClass} value={type} onChange={event => setType(event.target.value as typeof type)}>
              {levelTypes.map(value => <option key={value} value={value}>{levelLabels[value]}</option>)}
            </select>
          </label>
          {numberFields.map(([name, label, step, min, max]) => <label className="grid gap-1" key={name}>{label}
            {name === "defaultWallHeightMeters"
              ? <input className={fieldClass} name={name} type="number" step={step} min={min} max={max}
                  readOnly={readingHeight} value={wallHeight} onChange={event => setWallHeight(event.target.value)} required />
              : <input className={fieldClass} name={name} type="number" step={step} min={min} max={max} defaultValue={defaults[name]} required />}
          </label>)}
          <label className="grid gap-1">Existing floor plan
            <select aria-label="Existing floor plan" className={fieldClass} value={linked} onChange={event => {
              setLinked(event.target.value);
              setCalibrated(false);
              setReadingHeight(false);
              setHeightHint("");
              setWallHeight(String(defaults.defaultWallHeightMeters));
            }}>
              <option value="">No floor plan</option>
              {level?.floorPlanId && <option value={level.floorPlanId}>Keep current floor plan</option>}
              {legacyBuildings.flatMap(item => item.levels).filter(item => item.floorPlanId && item.floorPlanId !== level?.floorPlanId)
                .map(item => <option key={item.levelId} value={item.floorPlanId!}>{item.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Alignment
            <select className={fieldClass} value={calibrated ? "CALIBRATED" : "ESTIMATED"}
              onChange={event => setCalibrated(event.target.value === "CALIBRATED")}>
              <option value="ESTIMATED">Estimated</option><option value="CALIBRATED" disabled={!linked}>Calibrated</option>
            </select>
          </label>
        </div>
        {calibrated && <label className="flex items-start gap-2">
          <input type="checkbox" name="confirmAlignment" required />
          I checked the published floor scale, orientation and offsets against the building reference.
        </label>}
        {model?.levels.find(item => item.level.levelId === level?.levelId)?.publishedWallHeightMeters != null &&
          <p>Default wall height must match the current published geometry.</p>}
        {heightHint && <p className="text-amber-200">{heightHint}</p>}
        <div className="flex gap-2">
          <button className={actionClass} disabled={readingHeight}>Save level</button>
          <button type="button" className={actionClass} onClick={onCancel}>Cancel</button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
