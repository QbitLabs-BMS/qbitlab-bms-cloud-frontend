import { useEffect, useMemo, useState } from "react";
import { BmsApi, type HvacDto } from "@/api/bms";
import { type BuildingScope, type PublishedLevel } from "@/api/buildings";
import { floorPlanModelApi } from "@/api/floorPlanModel";
import { projectEquipment } from "@/components/Equipment/equipmentPlacement";
import { actionClass, fieldClass } from "../FloorPlanUploadValidation";
import BuildingModelViewer, { type ViewerFloor } from "./BuildingModelViewer";
import type { FloorPlanDraft } from "./geometry";
import type { FloorPlanPlacement } from "../types/floorplan.types";
import { useHvacLifecycleRefresh } from "@/utils/hvacLifecycle";

type LoadedFloor = { entry: PublishedLevel; draft: FloorPlanDraft; placements: FloorPlanPlacement[] };
type Read = { floors: LoadedFloor[]; failures: string[] };

export function matchesPublishedLevel(draft: FloorPlanDraft, entry: PublishedLevel) {
  return draft.revisionId.toLowerCase() === entry.publishedRevisionId?.toLowerCase() &&
    draft.revisionNo === entry.publishedRevisionNo && draft.sourceRevision === entry.sourceRevision &&
    draft.sourceSha256.toLowerCase() === entry.sourceSha256?.toLowerCase() &&
    draft.geometry.wallHeightMeters === entry.publishedWallHeightMeters;
}

export default function BuildingAssembly({ scope, levels, hvacs, onReturn }: {
  scope: BuildingScope;
  levels: PublishedLevel[];
  hvacs: readonly HvacDto[];
  onReturn: () => void;
}) {
  const { tenantId, siteId } = scope;
  const [read, setRead] = useState<Read>();
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState("");
  const [mode, setMode] = useState<"assembled" | "exploded" | "alignment">("assembled");

  useHvacLifecycleRefresh(() => setRefresh(value => value + 1), tenantId, siteId);

  useEffect(() => {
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
    const published = levels.filter(entry => entry.modelStatus === "PUBLISHED" && entry.modelUrl);
    setRead(undefined);
    void Promise.allSettled(published.map(load)).then(results => {
      if (controller.signal.aborted) return;
      const next: Read = { floors: [], failures: [] };
      results.forEach((result, index) => {
        if (result.status === "fulfilled") next.floors.push(result.value);
        else next.failures.push(published[index].level.name);
      });
      setRead(next);
    });
    return () => controller.abort();
  }, [levels, refresh, siteId, tenantId]);

  const floors = useMemo(() => {
    const rendered: ViewerFloor[] = [];
    const seen = new Set<string>();
    const ordered = [...(read?.floors ?? [])].sort((a, b) =>
      a.entry.level.elevationMeters - b.entry.level.elevationMeters || a.entry.level.levelNumber - b.entry.level.levelNumber);
    const gap = Math.max(2, ...ordered.map(floor => floor.draft.geometry.wallHeightMeters));
    ordered.forEach(({ entry, draft, placements }, index) => {
      const level = entry.level;
      const equipment = projectEquipment(draft.scene, { placements, hvacs }).filter(item => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
      if (selection && selection !== level.levelId) return;
      rendered.push({
        id: level.levelId,
        label: level.name,
        estimated: level.alignmentStatus === "ESTIMATED" || draft.scene.estimatedScale,
        scene: draft.scene,
        equipment,
        position: [level.offsetXMeters, level.elevationMeters + (mode === "exploded" && !selection ? index * gap : 0), -level.offsetYMeters],
        rotation: level.orientationDegrees * Math.PI / 180,
      });
    });
    return rendered;
  }, [hvacs, mode, read, selection]);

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
        <button type="button" className={actionClass} onClick={onReturn}>Back to floor plans</button>
      </div>
      {partial && <p className="text-amber-200">Estimated alignment. Floors without calibrated scale have independent preview proportions. Calibrate their scale and confirm their offsets before using this view for physical alignment.</p>}
      {mode === "exploded" && <p>Exploded spacing is for display only.</p>}
      {!read && <p role="status">Loading published floors…</p>}
      {!!read?.failures.length && <p role="alert">Could not verify {read.failures.join(", ")}. Reopen the building model to check for updated revisions.</p>}
      {read && floors.length === 0 && <p role="status">No verified published model is available for this selection.</p>}
      {floors.length > 0 && <BuildingModelViewer key={mode === "alignment" ? "alignment" : "building"}
        scene={floors[0].scene} floors={floors} alignmentPreview={mode === "alignment"} onReturnToPlan={onReturn} />}
    </section>
  );
}
