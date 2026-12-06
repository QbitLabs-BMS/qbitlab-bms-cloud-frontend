import { useEffect, useMemo, useState } from "react";
import { BmsApi, type HvacDto } from "@/api/bms";
import { type BuildingScope, type DraftLevel, type PublishedLevel, type PublishedSnapshot } from "@/api/buildings";
import { floorPlanModelApi } from "@/api/floorPlanModel";
import { isAlignedPlacement, isStaleWall, projectEquipment } from "@/components/Equipment/equipmentPlacement";
import { actionClass, fieldClass } from "../FloorPlanUploadValidation";
import BuildingModelViewer, { type ViewerFloor } from "./BuildingModelViewer";
import { decodeFloorPlanDraft, type FloorPlanDraft } from "./geometry";
import type { FloorPlanPlacement } from "../types/floorplan.types";
import { useHvacLifecycleRefresh } from "@/utils/hvacLifecycle";

type ModelLevel = PublishedLevel | DraftLevel;
export type LoadedFloor = { entry: ModelLevel; draft: FloorPlanDraft; placements: FloorPlanPlacement[] };
type Read = { scope: string; levels: ModelLevel[]; floors: LoadedFloor[]; failures: string[] };

export function matchesPublishedLevel(draft: FloorPlanDraft, entry: PublishedLevel) {
  return draft.revisionId.toLowerCase() === entry.publishedRevisionId?.toLowerCase() &&
    draft.revisionNo === entry.publishedRevisionNo && draft.sourceRevision === entry.sourceRevision &&
    draft.sourceSha256.toLowerCase() === entry.sourceSha256?.toLowerCase() &&
    draft.geometry.wallHeightMeters === entry.publishedWallHeightMeters;
}

export function snapshotFloors(snapshot: PublishedSnapshot) {
  const floors: LoadedFloor[] = [];
  const failures: string[] = [];
  for (const entry of snapshot.model.levels.filter(level => level.modelStatus === "PUBLISHED")) {
    try {
      const floor = snapshot.floors.find(item => item.levelId === entry.level.levelId);
      if (!floor) throw new Error("Missing published floor");
      const draft = decodeFloorPlanDraft({ geometry: floor.geometry, revisionId: floor.modelRevisionId,
        revisionNo: entry.publishedRevisionNo, sourceRevision: entry.sourceRevision, sourceSha256: entry.sourceSha256 });
      if (!matchesPublishedLevel(draft, entry)) throw new Error("Published revision changed");
      floors.push({ entry, draft, placements: floor.placements });
    } catch {
      failures.push(entry.level.name);
    }
  }
  return { floors, failures };
}

export default function BuildingAssembly({ scope, levels, hvacs, onReturn, supplied, buildingId, administrator = false, draftPreview = false, onRefresh }: {
  scope: BuildingScope;
  levels: ModelLevel[];
  hvacs: readonly HvacDto[];
  onReturn?: () => void;
  onRefresh?: () => void;
  supplied?: { floors: LoadedFloor[]; failures: string[] };
  buildingId?: string;
  administrator?: boolean;
  draftPreview?: boolean;
}) {
  const { tenantId, siteId } = scope;
  const scopeKey = JSON.stringify([tenantId, siteId]);
  const [result, setRead] = useState<Read>();
  const legacyRead = !supplied && !draftPreview;
  const { floors: suppliedFloors, failures: suppliedFailures } = supplied ?? {};
  const suppliedRead = useMemo(() => suppliedFloors && suppliedFailures
    ? { scope: scopeKey, levels, floors: suppliedFloors, failures: suppliedFailures } : undefined,
  [levels, scopeKey, suppliedFailures, suppliedFloors]);
  const read = suppliedRead ?? (legacyRead && result?.scope === scopeKey && result.levels === levels ? result : undefined);
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState("");
  const [mode, setMode] = useState<"assembled" | "exploded" | "alignment">("assembled");

  const [spacing, setSpacing] = useState(1);

  useHvacLifecycleRefresh(() => onRefresh ? onRefresh() : setRefresh(value => value + 1), tenantId, siteId);

  useEffect(() => {
    if (!legacyRead) return;
    const controller = new AbortController();
    async function load(entry: PublishedLevel): Promise<LoadedFloor> {
      const { floorPlanId } = entry.level;
      if (!floorPlanId || entry.sourceRevision == null) throw new Error("Missing published floor reference.");
      const [draft, placements] = await Promise.all([
        floorPlanModelApi.getPublishedRevision({ tenantId, siteId, floorPlanId }, controller.signal, entry.sourceRevision),
        BmsApi.getFloorPlanPlacements(tenantId, siteId, floorPlanId, true),
      ]);
      if (!matchesPublishedLevel(draft, entry)) throw new Error("Published model changed.");
      return { entry, draft, placements };
    }
    const published = levels.filter((entry): entry is PublishedLevel => entry.modelStatus === "PUBLISHED" && !!entry.modelUrl);
    setRead(undefined);
    void Promise.allSettled(published.map(load)).then(results => {
      if (controller.signal.aborted) return;
      const next: Read = { scope: scopeKey, levels, floors: [], failures: [] };
      results.forEach((result, index) => {
        if (result.status === "fulfilled") next.floors.push(result.value);
        else next.failures.push(published[index].level.name);
      });
      setRead(next);
    });
    return () => controller.abort();
  }, [legacyRead, levels, refresh, scopeKey, siteId, tenantId]);

  const floors = useMemo(() => {
    const rendered: ViewerFloor[] = [];
    const ordered = [...(read?.floors ?? [])].sort((a, b) =>
      a.entry.level.elevationMeters - b.entry.level.elevationMeters || a.entry.level.levelNumber - b.entry.level.levelNumber);
    const counts = new Map<string, number>();
    for (const { placements } of ordered) {
      for (const { itemId } of placements) counts.set(itemId, (counts.get(itemId) ?? 0) + 1);
    }
    const scopedHvacs = hvacs.filter(hvac => (!hvac.tenantId || hvac.tenantId === tenantId) &&
      (!hvac.siteId || hvac.siteId === siteId) && hvac.lifecycleStatus !== "DECOMMISSIONED");
    const inventory = new Set(scopedHvacs.map(hvac => hvac.hvacId));
    const gap = Math.max(2, ...ordered.map(floor => floor.draft.geometry.wallHeightMeters));
    ordered.forEach(({ entry, draft, placements }, index) => {
      const level = entry.level;
      const equipment = projectEquipment(draft.scene, {
        placements: placements.filter(item => counts.get(item.itemId) === 1), hvacs: scopedHvacs,
      });
      const placementIssues = placements.filter(item => inventory.has(item.itemId)).flatMap(item => {
        const reason = (counts.get(item.itemId) ?? 0) > 1 ? "Conflicting floor placements"
          : !isAlignedPlacement(item, draft.sourceRevision) ? "Placement needs source alignment"
          : isStaleWall(item, draft) ? "Wall binding needs rebind" : undefined;
        return reason ? [`${item.itemName}: ${reason}`] : [];
      });
      if (selection && selection !== level.levelId) return;
      rendered.push({
        id: level.levelId,
        label: level.name,
        estimated: level.alignmentStatus === "ESTIMATED" || draft.scene.estimatedScale,
        scene: draft.scene,
        modelRevisionId: draft.revisionId,
        equipment,
        placementIssues: [...new Set(placementIssues)],
        staleEquipment: new Set(equipment.filter(item => isStaleWall(item.placement, draft)).map(item => item.id)),
        position: [level.offsetXMeters, level.elevationMeters + (mode === "exploded" && !selection ? index * gap * spacing : 0), -level.offsetYMeters],
        rotation: level.orientationDegrees * Math.PI / 180,
      });
    });
    return rendered;
  }, [hvacs, mode, read, selection, siteId, spacing, tenantId]);

  const partial = read?.floors.some(({ entry, draft }) =>
    entry.level.alignmentStatus === "ESTIMATED" || draft.scene.estimatedScale);
  return (
    <section className="space-y-3" aria-label="Building model">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">Visible floors
          <select aria-label="Visible floors" className={fieldClass} value={selection} onChange={event => {
            setSelection(event.target.value);
            setMode("assembled");
          }}>
            <option value="">All Floors</option>
            {levels.map(({ level, modelStatus }) => <option key={level.levelId} value={level.levelId}>
              {level.name}{modelStatus !== "PUBLISHED" ? ` · ${modelStatus.toLowerCase()}` : ""}
            </option>)}
          </select>
        </label>
        <button type="button" className={actionClass} disabled={!!selection} aria-pressed={mode === "exploded"}
          onClick={() => setMode(value => value === "exploded" ? "assembled" : "exploded")}>Exploded view</button>
        <button type="button" className={actionClass} disabled={!!selection} aria-pressed={mode === "alignment"}
          onClick={() => setMode(value => value === "alignment" ? "assembled" : "alignment")}>Alignment preview</button>
        {onReturn && <button type="button" className={actionClass} onClick={onReturn}>View floor plans in 2D</button>}
      </div>
      {partial && <p className="text-amber-200">Estimated alignment. Floors without calibrated scale have independent preview proportions. Calibrate their scale and confirm their offsets before using this view for physical alignment.</p>}
      {mode === "exploded" && <label className="flex flex-wrap items-center gap-2 text-sm">
        Exploded floor spacing
        <input type="range" min="0.25" max="3" step="0.25" value={spacing}
          onChange={event => setSpacing(event.target.valueAsNumber)} />
        <output>{spacing}×</output>
      </label>}
      {!read && <p role="status">Loading floor models…</p>}
      {!!read?.failures.length && <p role="alert">Could not verify {read.failures.join(", ")}. Reopen the building model to check for updated revisions.</p>}
      {read && floors.length === 0 && <p role="status">No floor model is available for this selection.</p>}
      {floors.length > 0 && <BuildingModelViewer key={mode === "alignment" ? "alignment" : "building"}
        scene={floors[0].scene} floors={floors} operationalScope={draftPreview ? undefined : { tenantId, siteId }}
        roomBuilding={!draftPreview && buildingId ? { id: buildingId, administrator, hvacs } : undefined}
        alignmentPreview={mode === "alignment"} onReturnToPlan={onReturn} />}
    </section>
  );
}
