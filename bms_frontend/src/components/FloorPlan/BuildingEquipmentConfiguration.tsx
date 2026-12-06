import { useEffect, useState } from "react";
import { buildingError, buildingsApi, type BuildingEquipment, type BuildingGeneration, type BuildingScope, type DraftPlacement } from "@/api/buildings";
import type { HvacDto } from "@/api/bms";
import type { RegisteredFloorPlanSource } from "@/api/floorPlanModel";
import { floorPlanModelApi } from "@/api/floorPlanModel";
import FloorPlanCanvas from "./Pages/FloorPlanCanvas";
import BuildingModelViewer from "./Model/BuildingModelViewer";
import type { LoadedFloor } from "./Model/BuildingAssembly";
import type { EquipmentEditing } from "./Model/EquipmentPlacementEditor";
import { actionClass, fieldClass } from "./FloorPlanUploadValidation";
import type { FloorPlanPlacement } from "./types/floorplan.types";

export default function BuildingEquipmentConfiguration({ scope, generation, floors, hvacs, staged, pending, onChange, onReview }: {
  scope: BuildingScope;
  generation: BuildingGeneration;
  floors: LoadedFloor[];
  hvacs: readonly HvacDto[];
  staged: DraftPlacement[];
  pending: boolean;
  onChange: () => void;
  onReview: () => void;
}) {
  const [levelId, setLevelId] = useState("");
  const floor = floors.find(item => item.entry.level.levelId === levelId) ?? floors[0];
  if (!floor) return <p>Equipment can be configured as soon as a floor model is ready.</p>;
  return <section className="space-y-3" aria-label="Equipment configuration">
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1">Floor to configure
        <select className={fieldClass} value={floor.entry.level.levelId} onChange={event => setLevelId(event.target.value)}>
          {floors.map(({ entry }) => <option key={entry.level.levelId} value={entry.level.levelId}>{entry.level.name}</option>)}
        </select>
      </label>
      <button className={actionClass} type="button" onClick={onReview}>Review building draft</button>
    </div>
    <FloorEquipment key={`${floor.entry.level.levelId}/${floor.draft.revisionId}`} scope={scope} generation={generation}
      floor={floor} hvacs={hvacs} staged={staged} pending={pending} onChange={onChange} />
  </section>;
}

function FloorEquipment({ scope, generation, floor, hvacs, staged, pending, onChange }: {
  scope: BuildingScope; generation: BuildingGeneration; floor: LoadedFloor; hvacs: readonly HvacDto[];
  staged: DraftPlacement[]; pending: boolean; onChange: () => void;
}) {
  const { tenantId, siteId } = scope;
  const { buildingId, operationId, draftVersion } = generation;
  const { levelId, floorPlanId } = floor.entry.level;
  const { draft } = floor;
  const [mode, setMode] = useState<"2D" | "3D">("3D");
  const [source, setSource] = useState<RegisteredFloorPlanSource>();
  const [sourceError, setSourceError] = useState("");
  const [inventory, setInventory] = useState<BuildingEquipment[]>();
  const [selected, setSelected] = useState("");
  const [edits, setEdits] = useState<FloorPlanPlacement[]>([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const locked = pending || working || generation.state === "PUBLISHED";

  useEffect(() => {
    const controller = new AbortController();
    void buildingsApi.draftEquipment({ tenantId, siteId }, buildingId, operationId, controller.signal).then(result => {
      if (!controller.signal.aborted) setInventory(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(buildingError(failure, "Could not load registered equipment."));
    });
    return () => controller.abort();
  }, [buildingId, draftVersion, operationId, siteId, tenantId]);

  useEffect(() => {
    if (mode !== "2D" || !floorPlanId) return;
    const controller = new AbortController();
    void floorPlanModelApi.getSource({ tenantId, siteId, floorPlanId }, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.geometrySource.revision !== draft.sourceRevision ||
          result.geometrySource.sha256.toLowerCase() !== draft.sourceSha256.toLowerCase()) {
        throw new Error("The floor drawing changed. Refresh the building draft.");
      }
      setSource(result);
      setSourceError("");
    }).catch(failure => {
      if (!controller.signal.aborted) setSourceError(buildingError(failure, "Could not verify the floor drawing."));
    });
    return () => controller.abort();
  }, [draft.sourceRevision, draft.sourceSha256, floorPlanId, mode, siteId, tenantId]);

  const assets = (inventory ?? []).filter(item => item.placementStatus !== "PLACED_ELSEWHERE").flatMap(item => {
    const asset = hvacs.find(asset => asset.hvacId?.toLowerCase() === item.hvacId.toLowerCase());
    if (asset?.lifecycleStatus === "DECOMMISSIONED") return [];
    return [{ ...asset, tenantId, siteId, hvacId: item.hvacId, hvacName: item.name, unitType: item.unitType ?? asset?.unitType } as HvacDto];
  });
  const placements = floor.placements;
  const visible = [...placements.filter(item => !edits.some(edit => edit.itemId === item.itemId)), ...edits];

  function edit(placement: FloorPlanPlacement) {
    setNotice("");
    setEdits(current => [...current.filter(item => item.itemId !== placement.itemId), placement]);
  }

  function place(itemId: string, x: number, y: number, sourceRevision: number) {
    const asset = assets.find(item => item.hvacId === itemId);
    if (!asset || locked || sourceRevision !== draft.sourceRevision || visible.some(item => item.itemId === itemId && item.locked)) return false;
    const previous = visible.find(item => item.itemId === itemId);
    edit({ ...previous, itemId, itemType: "HVAC", itemName: asset.hvacName || asset.name || itemId,
      x, y, locked: false, coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision, alignmentStatus: "CURRENT_SOURCE",
      ...(previous?.wallId ? { wallId: null, wallModelRevisionId: null, mountingMode: null } : {}),
    });
    return true;
  }

  async function mutate(action: () => Promise<unknown>, success: string, itemId: string) {
    if (locked) return;
    setWorking(true);
    setError("");
    setNotice("");
    try {
      await action();
      setEdits(current => current.filter(item => item.itemId !== itemId));
      onChange();
      setNotice(success);
    } catch (failure) {
      setError(buildingError(failure, "Could not save the draft placement. Refresh and retry."));
      if (typeof failure === "object" && failure && "status" in failure && failure.status === 409) onChange();
    } finally { setWorking(false); }
  }

  function save(itemId: string, lockPlacement: boolean) {
    const placement = visible.find(item => item.itemId === itemId);
    if (!placement) return;
    if (placement.coordinateFrame !== "SOURCE_IMAGE_PERCENT_V1" || placement.sourceRevision !== draft.sourceRevision) {
      setError("Place the equipment on the confirmed floor drawing before saving.");
      return;
    }
    return mutate(() => buildingsApi.stagePlacement(scope, buildingId, operationId, levelId, draftVersion,
      { ...placement, locked: lockPlacement, alignmentConfirmed: true }), "Equipment placement saved to the building draft.", itemId);
  }

  const editing: EquipmentEditing = { disabled: locked, associations: true, draftIds: edits.map(item => item.itemId),
    onPlace: place, onChange: edit, onSave: save, onUnlock: itemId => void save(itemId, false),
    onDiscard: itemId => setEdits(current => current.filter(item => item.itemId !== itemId)), feedback: null };

  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <button type="button" className={actionClass} aria-pressed={mode === "3D"} onClick={() => setMode("3D")}>Place in 3D</button>
      <button type="button" className={actionClass} aria-pressed={mode === "2D"} onClick={() => setMode("2D")}>Place on 2D drawing</button>
    </div>
    {!inventory && !error && <p role="status">Loading registered equipment…</p>}
    {inventory && assets.length === 0 && <p>No site equipment is available for placement.</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {mode === "3D" ? <BuildingModelViewer scene={draft.scene} published={draft}
      equipment={{ hvacs: assets, placements: visible }} editing={editing} onReturnToPlan={() => setMode("2D")} /> : <>
      <label className="grid w-fit gap-1">Equipment to place on the drawing
        <select className={fieldClass} value={selected} disabled={locked} onChange={event => setSelected(event.target.value)}>
          <option value="">Select equipment</option>
          {assets.map(item => <option key={item.hvacId} value={item.hvacId}>{item.hvacName ?? item.hvacId}</option>)}
        </select>
      </label>
      {sourceError ? <p role="alert">{sourceError}</p> : !source || !floorPlanId ? <p role="status">Loading verified drawing…</p> :
        <FloorPlanCanvas floorPlanId={floorPlanId} imageUrl={source.originalFileUrl} source={draft.scene.source}
          sourceRegistration="verified" canAlign hvacs={assets} placements={placements} drafts={edits}
          selectedItemId={selected || null} placementControlsDisabled={locked} onPlaceItem={place}
          onMoveItem={(id, x, y) => {
            const item = visible.find(item => item.itemId === id);
            if (item && !item.locked && !item.wallId) edit({ ...item, x, y });
          }}
          onVisualChange={(id, field, value) => {
            const item = visible.find(item => item.itemId === id);
            if (item && !item.locked && !item.wallId) edit({ ...item, [field]: value });
          }}
          onDiscardDraft={editing.onDiscard} onToggleLock={save} onSaveDraft={save} />}
    </>}
    {staged.filter(item => item.levelId === levelId).map(({ placement }) => <div key={placement.itemId}
      className="flex flex-wrap items-center justify-between gap-2">
      <p>{placement.itemName} · Saved to draft</p>
      <button type="button" className={actionClass} disabled={locked} onClick={() => void mutate(
        () => buildingsApi.discardPlacement(scope, buildingId, operationId, placement.itemId, draftVersion),
        "Draft equipment placement discarded.", placement.itemId,
      )}>Discard staged placement</button>
    </div>)}
  </div>;
}
