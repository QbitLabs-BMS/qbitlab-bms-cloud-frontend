import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent } from "react";
import { buildingError, buildingsApi, hasNewerModelRevision, levelTypes, type Building, type BuildingModel, type BuildingScope,
  type Level, type LevelRequest, type BuildingGeneration, type DraftPlacement, type PublishedSnapshot } from "@/api/buildings";
import { floorPlanModelApi } from "@/api/floorPlanModel";
import type { HvacDto } from "@/api/bms";
import { actionClass, fieldClass } from "./FloorPlanUploadValidation";
import BuildingAssembly, { snapshotFloors, type LoadedFloor } from "./Model/BuildingAssembly";
import { decodeFloorPlanDraft } from "./Model/geometry";
import BuildingSetup, { pendingReplacements } from "./BuildingSetup";
import BuildingGenerationReview, { type DraftRead } from "./BuildingGenerationReview";
import BuildingEquipmentConfiguration from "./BuildingEquipmentConfiguration";
import FloorPlanModelPanel, { buildingCorrectionScope } from "./Model/FloorPlanModelPanel";
import { hasDraftCorrections } from "./Model/useFloorPlanModel";

const statusLabels = { MISSING: "Missing floor plan", UNPUBLISHED: "Unpublished", STALE: "Stale", PUBLISHED: "Published" };
const levelLabels = { GROUND: "Ground", UPPER: "Upper", BASEMENT: "Basement", ROOF: "Roof", TERRACE: "Terrace" };

type Section = "setup" | "equipment" | "live" | "advanced";
const sections: { key: Section; label: string }[] = [
  { key: "setup", label: "Building Setup" }, { key: "equipment", label: "Equipment Configuration" },
  { key: "live", label: "Live Building View" }, { key: "advanced", label: "Advanced Settings" },
];

export default function BuildingWorkspace({ scope, administrator, selectedPlanId, hvacs, onOpenFloor, initialSection }: {
  scope: BuildingScope;
  administrator: boolean;
  selectedPlanId: string | null;
  initialSection?: "setup" | "live";
  hvacs: readonly HvacDto[];
  onOpenFloor: (id: string, edit?: boolean) => void;
}) {
  const { tenantId, siteId } = scope;
  const [buildings, setBuildings] = useState<Building[]>();
  const [buildingId, setBuildingId] = useState("");
  const [section, setSection] = useState<Section>(initialSection ?? (administrator ? "setup" : "live"));
  const [registering, setRegistering] = useState(false);
  const [buildingForm, setBuildingForm] = useState<"rename">();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [pendingRepairs, setPendingRepairs] = useState(false);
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

  async function selectImported(id: string) {
    const building = await buildingsApi.get(scope, id);
    generation.current++;
    updateBuilding(building);
    setBuildingId(building.buildingId);
    setRegistering(false);
    setSection("setup");
    return building;
  }

  return (
    <section className="space-y-4 rounded-2xl border border-white/15 bg-slate-900 p-4 text-slate-100" aria-label="Buildings and floors">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">Building
          <select aria-label="Building" className={fieldClass} value={registering ? "" : buildingId} disabled={pendingRepairs || !buildings?.length} onChange={event => {
            setRegistering(false);
            setBuildingId(event.target.value);
            setBuildingForm(undefined);
          }}>
            <option value="">Choose a building</option>
            {buildings?.map(item => <option key={item.buildingId} value={item.buildingId}>{item.name}{item.virtual ? " · Legacy floor plan" : ""}</option>)}
          </select>
        </label>
        {administrator && <button type="button" className={actionClass} disabled={pendingRepairs} onClick={() => {
          setRegistering(true); setBuildingForm(undefined); setSection("setup");
        }}>Register building with drawings</button>}
        <button type="button" className={actionClass} disabled={pendingRepairs} onClick={() => setReload(value => value + 1)}>Refresh buildings</button>
      </div>
      {!buildings && !error && <p role="status">Loading buildings…</p>}
      {error && <p role="alert">{error}</p>}
      <nav aria-label="Building workspace" className="flex flex-wrap gap-2">
        {sections.filter(item => administrator || item.key === "live").map(item => <button type="button"
          key={item.key} className={actionClass} aria-pressed={section === item.key} disabled={pendingRepairs && section !== item.key}
          onClick={() => { setSection(item.key); if (item.key !== "setup") setRegistering(false); }}>{item.label}</button>)}
      </nav>
      {administrator && section === "setup" && (registering || !selected && !!buildings) &&
        <BuildingSetup key="new-building" scope={scope} onBuilding={selectImported} onGenerated={() => undefined} />}
      {!administrator && buildings?.length === 0 && <p>No buildings or floor plans are available for this site.</p>}
      {selected && !registering && <WorkspaceBuilding key={JSON.stringify([tenantId, siteId, selected.buildingId])} building={selected} scope={scope}
        administrator={administrator} section={section} onSection={setSection} hvacs={hvacs} onOpenFloor={onOpenFloor}
        pendingRepairs={pendingRepairs} onPendingRepairs={setPendingRepairs}
        reload={reload} onRefresh={() => setReload(value => value + 1)} onBuilding={updateBuilding}
        advanced={section === "advanced" && administrator ? <>
          {!selected.virtual && <button type="button" className={actionClass}
            onClick={() => setBuildingForm("rename")}>Rename building</button>}
          {buildingForm && <BuildingNameForm key={buildingId} scope={scope} selected={selected}
            onCancel={() => setBuildingForm(undefined)} onSaved={item => { updateBuilding(item); setBuildingForm(undefined); }} />}
          <details className="space-y-3">
            <summary className="cursor-pointer">Existing floor settings</summary>
            <SelectedBuilding building={selected} scope={scope} administrator={administrator}
              onOpenFloor={id => onOpenFloor(id, selected.virtual)} reload={reload} onRefreshList={() => setReload(value => value + 1)}
              legacyBuildings={(buildings ?? []).filter(item => item.virtual)} onBuilding={updateBuilding} />
          </details>
        </> : undefined} />}

    </section>
  );
}

function WorkspaceBuilding({ building, scope, administrator, section, onSection, hvacs, onOpenFloor, reload, onRefresh, onBuilding, advanced, pendingRepairs, onPendingRepairs }: {
  building: Building; scope: BuildingScope; administrator: boolean; section: Section; onSection: (section: Section) => void;
  hvacs: readonly HvacDto[]; onOpenFloor: (id: string) => void; reload: number; onRefresh: () => void;
  onBuilding: (building: Building) => void; advanced?: React.ReactNode;
  pendingRepairs: boolean; onPendingRepairs: (pending: boolean) => void;
}) {
  const { tenantId, siteId } = scope;
  const id = building.buildingId;
  const manage = administrator && !building.virtual;
  const [snapshot, setSnapshot] = useState<PublishedSnapshot>();
  const [liveError, setLiveError] = useState("");
  const [draftError, setDraftError] = useState("");
  const [operations, setOperations] = useState<BuildingGeneration[]>();
  const [operation, setOperation] = useState("");
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<(DraftRead & { staged: DraftPlacement[]; revision: number })>();
  const [show2D, setShow2D] = useState(false);
  const [published, setPublished] = useState(false);
  const [geometryFloor, setGeometryFloor] = useState("");
  const [rebasing, setRebasing] = useState(false);
  const [rebaseError, setRebaseError] = useState("");
  const [restartPreview, setRestartPreview] = useState<{ key: string; floors: LoadedFloor[] }>();
  const [keepPublished, setKeepPublished] = useState<string[]>([]);
  const restartAttempt = useRef<{ selection: string; idempotencyKey: string }>(undefined);
  const current = read?.draft.generation.operationId === operation ? read : undefined;
  const generation = current?.draft.generation;
  const currentPublication = snapshot?.activationVersion === generation?.activationVersion ? snapshot : undefined;
  const [, refreshGeometryStatus] = useReducer((version: number) => version + 1, 0);
  const unsavedFloors = generation?.floors.filter(({ floorPlanId, levelId }) =>
    hasDraftCorrections(buildingCorrectionScope({ ...scope, floorPlanId }, operation, levelId))) ?? [];
  const pending = current?.revision !== revision || !!draftError;
  const liveFloors = useMemo(() => snapshot && snapshotFloors(snapshot), [snapshot]);
  const newerFloors = generation?.floors.filter(hasNewerModelRevision) ?? [];
  const restartKey = JSON.stringify([operation, generation?.draftVersion,
    newerFloors.map(floor => [floor.levelId, floor.latestModelRevisionId])]);
  const inspectedFloors = restartPreview?.key === restartKey ? restartPreview.floors : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void buildingsApi.snapshot({ tenantId, siteId }, id, controller.signal).then(result => {
      if (!controller.signal.aborted) { setSnapshot(result); setLiveError(""); }
    }).catch(failure => {
      if (!controller.signal.aborted) setLiveError(buildingError(failure, "Could not load the published building."));
    });
    return () => controller.abort();
  }, [generation?.activationVersion, id, reload, siteId, tenantId]);

  useEffect(() => {
    if (!manage) return;
    const controller = new AbortController();
    void buildingsApi.generations({ tenantId, siteId }, id, controller.signal).then(items => {
      if (controller.signal.aborted) return;
      setOperations(items);
      setOperation(current => current || items.find(item => item.state !== "PUBLISHED")?.operationId || "");
    }).catch(failure => {
      if (!controller.signal.aborted) setDraftError(buildingError(failure, "Could not list building drafts."));
    });
    return () => controller.abort();
  }, [id, manage, reload, siteId, tenantId]);

  useEffect(() => {
    if (!manage || !operation) return;
    const controller = new AbortController();
    const scope = { tenantId, siteId };
    let timeout: number;
    let geometryCache = new Map<string, LoadedFloor["draft"]>();
    async function load() {
      try {
        const draft = await buildingsApi.draft(scope, id, operation, controller.signal);
        const [staged, ...models] = await Promise.all([
          buildingsApi.draftPlacements(scope, id, operation, controller.signal),
          ...draft.generation.floors.filter(floor => floor.modelRevisionId).map(async floor => {
            const entry = draft.model.levels.find(item => item.level.levelId === floor.levelId);
            if (!entry) return undefined;
            try {
              const geometry = geometryCache.get(floor.modelRevisionId!) ?? decodeFloorPlanDraft(
                await buildingsApi.draftFloor(scope, id, operation, floor.levelId, controller.signal), floor.sourceRevision);
              if (geometry.revisionId.toLowerCase() !== floor.modelRevisionId?.toLowerCase() ||
                  geometry.sourceSha256.toLowerCase() !== floor.sourceSha256.toLowerCase()) return { failure: entry.level.name };
              return { entry, draft: geometry, placements: [] } satisfies LoadedFloor;
            } catch { return { failure: entry.level.name }; }
          }),
        ] as const);
        if (controller.signal.aborted) return;
        if (staged.some(item => item.draftVersion !== draft.generation.draftVersion)) {
          timeout = window.setTimeout(() => void load(), 1_000);
          return;
        }
        const floors: LoadedFloor[] = [];
        const failures: string[] = [];
        for (const model of models) {
          if (!model) continue;
          if ("failure" in model) { if (model.failure) failures.push(model.failure); }
          else floors.push(model);
        }
        geometryCache = new Map(floors.map(floor => [floor.draft.revisionId, floor.draft]));
        setRead({ draft, floors, failures, staged, revision });
        setDraftError("");
        if (draft.generation.state !== "PUBLISHED" &&
            draft.generation.floors.some(floor => ["QUEUED", "PROCESSING", "DRAFT"].includes(floor.state))) {
          timeout = window.setTimeout(() => void load(), 2500);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        setDraftError(buildingError(failure, "Could not load the building draft."));
        timeout = window.setTimeout(() => void load(), 5000);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [id, manage, operation, revision, siteId, tenantId]);

  const assembled = useMemo(() => {
    if (!current) return undefined;
    return { ...current, floors: current.floors.map(floor => {
      const levelId = floor.entry.level.levelId;
      const active = snapshot?.floors.find(item => item.levelId === levelId);
      const activeLevel = snapshot?.model.levels.find(item => item.level.levelId === levelId);
      const staged = current.staged.filter(item => item.levelId === levelId && item.floorPlanId === floor.entry.level.floorPlanId);
      const retained = (active?.placements ?? []).flatMap(item => {
        if (current.staged.some(({ placement }) => placement.itemId === item.itemId && placement.itemType === item.itemType)) return [];
        const compatible = current.draft.generation.activationVersion === snapshot?.activationVersion &&
          current.draft.placements.some(placement => placement.levelId === levelId && placement.itemId === item.itemId &&
            placement.itemType === item.itemType && placement.status === "COMPATIBLE" && !placement.decisionRequired);
        if (compatible) return [{
          ...item,
          ...(item.coordinateFrame === "SOURCE_IMAGE_PERCENT_V1" ? { sourceRevision: floor.draft.sourceRevision } : {}),
          ...(item.wallId ? { wallModelRevisionId: floor.draft.revisionId, wallReferenceStatus: "CURRENT" as const } : {}),
        }];
        return activeLevel?.level.floorPlanId === floor.entry.level.floorPlanId ? [item] : [];
      });
      return { ...floor, placements: [...retained, ...staged.map(item => item.placement)] };
    }) };
  }, [current, snapshot]);

  const refreshDraft = useCallback(() => setRevision(value => value + 1), []);

  function openGeneration(next: BuildingGeneration) {
    setOperations(items => [next, ...(items ?? []).filter(item => item.operationId !== next.operationId)]);
    setOperation(next.operationId);
    setGeometryFloor("");
    setDraftError("");
    refreshDraft();
    onSection("setup");
    void buildingsApi.get(scope, id).then(onBuilding).catch(() => onRefresh());
  }

  async function inspectNewerFloors() {
    if (!current || pending || rebasing || !newerFloors.length) return;
    setRebasing(true);
    setRebaseError("");
    try {
      const signal = AbortSignal.timeout(12_000);
      const floors = await Promise.all(newerFloors.map(async floor => {
        const plan = { ...scope, floorPlanId: floor.floorPlanId };
        const entry = current.draft.model.levels.find(item => item.level.levelId === floor.levelId);
        const matchesHead = (model: LoadedFloor["draft"] | undefined) => model &&
          model.revisionId === floor.latestModelRevisionId && model.sourceSha256.toLowerCase() === floor.sourceSha256.toLowerCase();
        let draft = await floorPlanModelApi.getDraft(plan, signal, floor.sourceRevision).catch(error => {
          if (typeof error === "object" && error && "status" in error && error.status === 404) return undefined;
          throw error;
        });
        if (!matchesHead(draft)) draft = await floorPlanModelApi.getPublishedRevision(plan, signal, floor.sourceRevision);
        if (!entry || !draft || !matchesHead(draft)) throw new Error("The newer floor revision changed. Refresh the building draft.");
        return { entry, draft, placements: [] };
      }));
      setRestartPreview({ key: restartKey, floors });
      setKeepPublished([]);
    } catch (failure) {
      setRebaseError(buildingError(failure, "Could not inspect the newer floor models."));
    } finally { setRebasing(false); }
  }

  async function restartReview() {
    if (!generation?.complete || pending || rebasing || pendingRepairs || unsavedFloors.length ||
        hasPendingReplacements || (newerFloors.length && !inspectedFloors)) return;
    setRebasing(true);
    setRebaseError("");
    try {
      const floors = generation.floors.map(({ levelId, floorPlanId, sourceRevision, sourceSha256, modelRevisionId, latestModelRevisionId }) => {
        const inspected = inspectedFloors?.find(floor => floor.entry.level.levelId === levelId)?.draft;
        const publishedRevision = currentPublication?.floors.find(floor => floor.levelId === levelId)?.modelRevisionId;
        const selected = inspected && !(keepPublished.includes(levelId) && publishedRevision === modelRevisionId)
          ? inspected.revisionId : modelRevisionId;
        if (!selected) throw new Error("Every floor needs a selected model revision before restarting review.");
        return { levelId, floorPlanId, sourceRevision, sourceSha256, modelRevisionId: selected,
          reviewedHeadRevisionId: latestModelRevisionId && latestModelRevisionId !== modelRevisionId ? latestModelRevisionId : undefined };
      });
      const selection = JSON.stringify([operation, generation.draftVersion, floors]);
      if (restartAttempt.current?.selection !== selection) {
        restartAttempt.current = { selection, idempotencyKey: crypto.randomUUID() };
      }
      openGeneration(await buildingsApi.restart(scope, generation, restartAttempt.current.idempotencyKey, floors));
    } catch (failure) {
      setRebaseError(buildingError(failure, "Could not start a new review with these floor sources."));
      refreshDraft();
    } finally { setRebasing(false); }
  }

  const displayLevels = building.virtual ? building.levels.map(level => ({ level })) :
    snapshot?.model.levels.filter(entry => entry.modelStatus === "PUBLISHED") ?? [];
  const canOpen2D = displayLevels.some(({ level }) => !!level.floorPlanId);
  const canRestartReview = generation && (newerFloors.length > 0 || generation.baseActivationVersion !== generation.activationVersion);
  const draftSelector = operations?.filter(item => item.state !== "PUBLISHED" && (!published || item.operationId !== operation)) ?? [];
  const hasPendingReplacements = !!operation && pendingReplacements(scope, operation).length > 0;
  const editorFloor = assembled?.floors.find(item => item.entry.level.levelId === geometryFloor);
  const editorSelection = generation?.floors.find(floor => floor.levelId === geometryFloor);
  const restartDisabled = pending || rebasing || pendingRepairs || !generation?.complete ||
    unsavedFloors.length > 0 || hasPendingReplacements;

  return <div className="space-y-4">
    {section === "live" && <>
      {published && <p role="status">Building published.</p>}
      {liveError && <p role="alert">{liveError}</p>}
      {!snapshot && !liveError && <p role="status">Loading the published building…</p>}
      {snapshot && liveFloors && !show2D && <BuildingAssembly scope={scope} hvacs={hvacs} levels={snapshot.model.levels}
        supplied={liveFloors} buildingId={snapshot.activeOperationId ? id : undefined} administrator={manage} onRefresh={onRefresh}
        onReturn={canOpen2D ? () => setShow2D(true) : undefined} />}
      {!!displayLevels.length && (show2D || !liveFloors?.floors.length) && <div className="space-y-2">
        {show2D && <button type="button" className={actionClass} onClick={() => setShow2D(false)}>Open interactive 3D</button>}
        <ul aria-label="Published floor drawings" className="flex flex-wrap gap-2">
          {displayLevels.map(({ level }) => level.floorPlanId && <li key={level.levelId}>
            <button type="button" className={actionClass} onClick={() => onOpenFloor(level.floorPlanId!)}>Open {level.name} in 2D</button>
          </li>)}
        </ul>
      </div>}
    </>}
    {section !== "live" && manage && <>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">Building draft
          <select className={fieldClass} value={operation} disabled={rebasing || pendingRepairs} onChange={event => {
            setOperation(event.target.value); setDraftError(""); setGeometryFloor("");
          }}>
            <option value="">Start a new draft</option>
            {draftSelector.map((item, index) => <option key={item.operationId} value={item.operationId}>
              {index === 0 ? "Latest draft" : `Draft ${index + 1}`} · {item.operationId.slice(0, 8)}
            </option>)}
          </select>
        </label>
        {operation && <button type="button" className={actionClass} disabled={pendingRepairs || rebasing}
          onClick={refreshDraft}>Refresh draft</button>}
      </div>
      {draftError && <p role="alert">{draftError}</p>}
      {operation && !current && !draftError && <p role="status">Loading building draft…</p>}
      {section === "setup" && canRestartReview && <div className="space-y-2">
        {newerFloors.length > 0 && !inspectedFloors && <button type="button" className={actionClass}
          disabled={pending || rebasing} onClick={() => void inspectNewerFloors()}>Inspect newer floor models</button>}
        {inspectedFloors && <section className="space-y-2" aria-label="Newer saved floor models">
          {inspectedFloors.map(({ entry, draft }) => {
            const levelId = entry.level.levelId;
            const selected = newerFloors.find(floor => floor.levelId === levelId)?.modelRevisionId;
            const canKeep = !!selected && currentPublication?.floors.some(floor => floor.levelId === levelId && floor.modelRevisionId === selected);
            return <div key={levelId}>
              <p>{entry.level.name} · Newer saved revision {draft.revisionNo}</p>
              {canKeep && <label className="flex items-center gap-2">
                <input type="checkbox" checked={keepPublished.includes(levelId)} disabled={rebasing}
                  onChange={event => setKeepPublished(items => event.target.checked ? [...items, levelId] : items.filter(item => item !== levelId))} />
                Keep the selected published revision for this floor
              </label>}
            </div>;
          })}
          <BuildingAssembly scope={scope} levels={inspectedFloors.map(floor => floor.entry)} hvacs={[]}
            supplied={{ floors: inspectedFloors, failures: [] }} draftPreview />
        </section>}
        <button type="button" className={actionClass} disabled={restartDisabled || (newerFloors.length > 0 && !inspectedFloors)}
          onClick={() => void restartReview()}>Restart building review</button>
        {rebaseError && <p role="alert">{rebaseError}</p>}
      </div>}
    </>}
    {section === "setup" && manage && assembled && hasPendingReplacements && <BuildingSetup
      key={`replacement/${operation}`} scope={scope} building={building} resumeGeneration={assembled.draft.generation}
      onBuilding={async () => building} onGenerated={openGeneration} />}
    {section === "setup" && (manage ? operation ? assembled && <BuildingGenerationReview key={operation} scope={scope}
      result={assembled} hvacs={hvacs} published={currentPublication}
      busy={pending || rebasing} unsavedCorrections={unsavedFloors.length > 0} pendingReplacements={hasPendingReplacements}
      onChange={refreshDraft}
      onEquipment={() => onSection("equipment")} onPublished={() => {
        setOperations(items => items?.filter(item => item.operationId !== operation));
        setOperation("");
        setPublished(true);
        setSnapshot(undefined);
        setShow2D(false);
        onRefresh();
        onSection("live");
      }} /> : <BuildingSetup key={id} scope={scope} building={building} onBuilding={async () => building}
        onGenerated={openGeneration} /> : <p>Register a building to configure and publish a coordinated model.</p>)}
    {section === "equipment" && (manage && assembled ? <BuildingEquipmentConfiguration key={operation} scope={scope}
      generation={assembled.draft.generation} floors={assembled.floors} hvacs={hvacs} staged={assembled.staged}
      placementReview={assembled.draft.placements} pending={pending} onChange={refreshDraft} onReview={() => onSection("setup")} /> : !operation &&
      <p>Generate a building draft to configure equipment.</p>)}
    {section === "advanced" && administrator && <>
      {current && current.floors.length > 0 && <div className="space-y-2">
        <label className="grid w-fit gap-1">Floor to correct
          <select className={fieldClass} value={geometryFloor} disabled={pendingRepairs || rebasing}
            onChange={event => setGeometryFloor(event.target.value)}>
            <option value="">Select a draft floor</option>
            {current.floors.map(item => <option key={item.entry.level.levelId} value={item.entry.level.levelId}>{item.entry.level.name}</option>)}
          </select>
        </label>
        {editorFloor && editorSelection && generation && <FloorPlanModelPanel scope={{ ...scope, floorPlanId: editorSelection.floorPlanId }}
          audience="admin" geometryOnly equipment={{ hvacs, placements: editorFloor.placements }}
          buildingDraft={{ buildingId: id, operationId: operation, levelId: geometryFloor, draftVersion: generation.draftVersion,
            model: editorFloor.draft, published: liveFloors?.floors.find(floor => floor.entry.level.levelId === geometryFloor)?.draft,
            pending: pending || generation.state === "PUBLISHED" || editorSelection.state !== "READY",
            newerRevision: !!editorSelection.latestModelRevisionId && editorSelection.latestModelRevisionId !== editorSelection.modelRevisionId,
            wallHeightMeters: editorFloor.entry.level.defaultWallHeightMeters }}
          onPendingRepairs={onPendingRepairs} onWorkingChange={refreshGeometryStatus}
          onGeometrySaved={refreshDraft} onGeometryRefresh={refreshDraft}>{null}</FloorPlanModelPanel>}
      </div>}
      {advanced}
    </>}
  </div>;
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

function SelectedBuilding({ building, scope, administrator, onOpenFloor, reload, onRefreshList, legacyBuildings, onBuilding }: {
  building: Building;
  scope: BuildingScope;
  administrator: boolean;
  onOpenFloor: (id: string) => void;
  reload: number;
  onRefreshList: () => void;
  legacyBuildings: Building[];
  onBuilding: (building: Building) => void;
}) {
  const { tenantId, siteId } = scope;
  const id = building.buildingId;
  const write = administrator && !building.virtual;
  const [model, setModel] = useState<BuildingModel>();
  const [error, setError] = useState("");
  const [levelForm, setLevelForm] = useState<Level | "new">();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void buildingsApi.model({ tenantId, siteId }, id, controller.signal).then(response => {
      if (!controller.signal.aborted) { setModel(response); setError(""); }
    }).catch(failure => {
      if (!controller.signal.aborted) setError(buildingError(failure, "Could not load building model status."));
    });
    return () => controller.abort();
  }, [id, reload, siteId, tenantId]);

  return <div className="space-y-3">
    {error && <p role="alert">{error}</p>}
    {write && <button type="button" className={actionClass} onClick={() => setLevelForm("new")}>Link an existing floor plan</button>}
    {!!building.levels.length && <ul className="space-y-2" aria-label="Building levels">
      {building.levels.map(floor => {
        const entry = model?.levels.find(item => item.level.levelId === floor.levelId);
        return <li key={floor.levelId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/15 px-3 py-2">
          <div>
            <p className="font-semibold">{floor.name}</p>
            <p className="text-sm text-slate-300">{levelLabels[floor.levelType]} · Level {floor.levelNumber} · {floor.elevationMeters} m</p>
            <p className="text-sm text-slate-300">{entry ? statusLabels[entry.modelStatus] : floor.floorPlanId ? "Model status unavailable" : statusLabels.MISSING}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {floor.floorPlanId && (building.virtual || entry?.modelStatus === "PUBLISHED") &&
              <button type="button" className={actionClass} onClick={() => onOpenFloor(floor.floorPlanId!)}>Open {floor.name}</button>}
            {write && !entry?.publishedRevisionId && <button type="button" className={actionClass}
              onClick={() => setLevelForm(floor)}>Edit {floor.name}</button>}
          </div>
        </li>;
      })}
    </ul>}
    {write && levelForm && <LevelForm key={levelForm === "new" ? "new" : levelForm.levelId} building={building}
      scope={scope} model={model} level={levelForm === "new" ? undefined : levelForm} legacyBuildings={legacyBuildings} busy={busy}
      onCancel={() => setLevelForm(undefined)} onSave={async (request, levelId) => {
        setBusy(true);
        try {
          const saved = await buildingsApi.saveLevel(scope, id, levelId, request);
          onBuilding({ ...building, levels: [...building.levels.filter(item => item.levelId !== saved.levelId), saved]
            .sort((a, b) => a.levelNumber - b.levelNumber) });
          setLevelForm(undefined);
          onRefreshList();
        } finally { setBusy(false); }
      }} />}
  </div>;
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
