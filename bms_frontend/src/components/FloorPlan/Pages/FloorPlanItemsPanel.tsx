import EquipmentIcon from "@/components/Equipment/EquipmentIcon";
import { equipmentSubtype } from "@/utils/hvacEquipment";
import { isAlignedPlacement } from "@/components/Equipment/equipmentPlacement";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  Trash2,
  Unlock,
} from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";

import type { HvacDto } from "@/api/bms";
import { BmsButton, BmsCard } from "@/components/UI";
import { isFailedHvac } from "@/utils/hvac.utils";

import type { FloorPlanPlacement } from "../types/floorplan.types";

export const floorPlanEquipmentDragType = "application/x-qbit-floor-plan-equipment";

type Props = {
  hvacs: HvacDto[];
  placements: FloorPlanPlacement[];
  floorPlanId: string;
  sourceRevision?: number;
  onAlignItem?: (itemId: string) => void;
  canRecoverStale: boolean;
  draftItemIds: string[];
  selectedItemId: string | null;
  onSelectItem: (itemId: string | null) => void;
  onToggleLock: (itemId: string, locked: boolean) => Promise<void> | void;
  onRemoveItem: (itemId: string) => Promise<void> | void;
};

export default function FloorPlanItemsPanel({
  hvacs,
  floorPlanId,
  placements, sourceRevision, onAlignItem, canRecoverStale, draftItemIds,
  selectedItemId,
  onSelectItem,
  onToggleLock,
  onRemoveItem,
}: Props) {
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);

  const placedIds = useMemo(
    () => new Set(placements.map((placement) => placement.itemId)),
    [placements]
  );

  const hvacMap = useMemo(
    () => new Map(hvacs.map((hvac) => [hvac.hvacId ?? hvac.externalDeviceId ?? "", hvac])),
    [hvacs]
  );

  const unplacedHvacs = useMemo(
    () =>
      hvacs.filter(
        (hvac) => !placedIds.has(hvac.hvacId ?? hvac.externalDeviceId ?? "")
      ),
    [hvacs, placedIds]
  );

  function startDrag(event: DragEvent<HTMLElement>, itemId: string) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(floorPlanEquipmentDragType, JSON.stringify([floorPlanId, itemId]));
  }

  async function handleToggleLock(itemId: string, currentlyLocked: boolean) {
    try {
      setSavingItemId(itemId);
      await onToggleLock(itemId, !currentlyLocked);
    } finally {
      setSavingItemId(null);
    }
  }

  async function handleRemove(itemId: string) {
    try {
      setDeletingItemId(itemId);
      await onRemoveItem(itemId);
    } finally {
      setDeletingItemId(null);
    }
  }

  return (
    <BmsCard variant="section" className="space-y-5 p-5">
      <div className="border-b border-white/10 pb-4">
        <p className="text-xs font-semibold uppercase tracking-[0.22em] text-cyan-200/80">
          Floor plan devices
        </p>

        <h3 className="mt-1 text-xl font-semibold text-white">Site HVACs</h3>

        <p className="mt-2 text-sm text-slate-400">
          Total: {hvacs.length} | Placed: {placements.length} | Unplaced:{" "}
          {unplacedHvacs.length}
        </p>
      </div>

      <section>
        <h4 className="mb-3 text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
          Unplaced HVACs
        </h4>

        <div className="space-y-3">
          {unplacedHvacs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-white/4 p-4 text-sm text-slate-400">
              All HVACs are already placed.
            </div>
          ) : (
            unplacedHvacs.map((hvac) => {
              const hvacId = hvac.hvacId ?? hvac.externalDeviceId ?? "";
              const hvacName = hvac.hvacName ?? hvac.name ?? "Unnamed HVAC";
              const active = selectedItemId === hvacId;
              const failed = isFailedHvac(hvac);
              const canPlace = !!onAlignItem && !!hvac.hvacId;
              const unsaved = draftItemIds.includes(hvacId);
              const canDrag = canPlace && !unsaved;

              return (
                <button
                  key={hvacId}
                  type="button"
                  disabled={!canPlace}
                  draggable={canDrag}
                  onDragStart={canDrag ? (event) => startDrag(event, hvacId) : undefined}
                  onClick={() => onSelectItem(active ? null : hvacId)}
                  className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-4 text-left transition ${
                    active
                      ? failed
                        ? "border-rose-500/40 bg-rose-500/10 shadow-[0_0_30px_rgba(244,63,94,0.08)]"
                        : "border-cyan-400/30 bg-cyan-500/10 shadow-[0_0_30px_rgba(34,211,238,0.08)]"
                      : failed
                        ? "border-rose-500/20 bg-rose-500/5 hover:bg-rose-500/10"
                        : "border-white/10 bg-white/4 hover:border-cyan-300/20 hover:bg-white/[0.07]"
                  } ${canDrag ? "cursor-grab active:cursor-grabbing" : "disabled:opacity-60"}`}
                >
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-2xl ${
                      failed
                        ? "bg-rose-500/10 text-rose-300"
                        : active
                          ? "bg-cyan-500/10 text-cyan-300"
                          : "bg-white/10 text-slate-300"
                    }`}
                  >
                    <EquipmentIcon subtype={equipmentSubtype(hvac)} className="size-5" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate font-medium ${
                        failed ? "text-rose-200" : "text-white"
                      }`}
                    >
                      {hvacName}
                    </p>
                    {unsaved && <p className="text-xs text-amber-200">Unsaved preview</p>}

                    <p
                      className={`truncate text-xs ${
                        failed ? "text-rose-300" : "text-slate-400"
                      }`}
                    >
                      {failed
                        ? "Fault detected"
                        : hvac.externalDeviceId ||
                          hvac.deviceId ||
                          "No device id"}
                    </p>
                  </div>

                  {active && !failed ? (
                    <CheckCircle2 className="h-5 w-5 text-cyan-300" />
                  ) : null}

                  {failed ? (
                    <AlertTriangle className="h-5 w-5 text-rose-300" />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </section>

      <section>
        <h4 className="mb-3 text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
          Placed HVACs
        </h4>

        <div className="space-y-3">
          {placements.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-white/4 p-4 text-sm text-slate-400">
              No HVACs placed yet.
            </div>
          ) : (
            placements.map((placement) => {
              const hvacId = placement.itemId;
              const hvac = hvacMap.get(hvacId);
              const hvacName = hvac?.hvacName ?? hvac?.name ?? placement.itemName;
              const failed = isFailedHvac(hvac);
              const isSaving = savingItemId === hvacId;
              const isDeleting = deletingItemId === hvacId;
              const busy = isSaving || isDeleting;
              const disabled = busy || draftItemIds.includes(hvacId);
              const unaligned = !isAlignedPlacement(placement, sourceRevision);
              const stale = placement.alignmentStatus === "STALE_SOURCE";
              const canDrag = !!onAlignItem && !!hvac?.hvacId && unaligned && !placement.locked && !disabled;

              return (
                <div
                  key={hvacId}
                  draggable={canDrag}
                  onDragStart={canDrag ? (event) => startDrag(event, hvacId) : undefined}
                  className={`grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 rounded-2xl border p-4 transition ${
                    failed
                      ? "border-rose-500/20 bg-rose-500/5"
                      : "border-white/10 bg-white/4 hover:bg-white/6"
                  } ${canDrag ? "cursor-grab active:cursor-grabbing" : ""}`}
                >
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-2xl ${
                      failed
                        ? "bg-rose-500/10 text-rose-300"
                        : "bg-white/10 text-slate-300"
                    }`}
                  >
                    <EquipmentIcon subtype={equipmentSubtype(hvac)} className="size-5" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate font-medium ${
                        failed ? "text-rose-200" : "text-white"
                      }`}
                    >
                      {hvacName}
                    </p>

                    <p
                      className={`truncate text-xs ${
                        failed ? "text-rose-300" : "text-slate-400"
                      }`}
                    >
                      {failed
                        ? `Fault | X: ${placement.x.toFixed(
                            1
                          )}% | Y: ${placement.y.toFixed(1)}%`
                        : `X: ${placement.x.toFixed(
                            1
                          )}% | Y: ${placement.y.toFixed(1)}%`}
                    </p>
                    {unaligned && <p className="text-xs text-amber-200">{stale ? "Stale source" : "Unaligned"}</p>}
                    {unaligned && (
                      <p className="break-words text-xs text-slate-400">
                        {placement.locked ? "Locked" : "Unlocked"}
                        {placement.rotationDegrees != null && ` · ${placement.rotationDegrees}°`}
                        {placement.mountingElevationMeters != null && ` · ${placement.mountingElevationMeters} m`}
                      </p>
                    )}
                  </div>
                  <div className="col-span-2 flex flex-wrap items-center gap-2">
                    {onAlignItem && hvac && (
                      <BmsButton type="button" variant="primary" size="sm"
                        aria-label={`${unaligned ? "Align equipment" : "Reposition"}: ${hvacName}`} aria-pressed={selectedItemId === hvacId}
                        disabled={busy} onClick={() => onAlignItem(hvacId)}>
                        {unaligned ? "Align equipment" : "Reposition"}
                      </BmsButton>
                    )}
                    <BmsButton
                      type="button"
                      variant={placement.locked ? "warning" : "ghost"}
                      size="sm"
                      onClick={() => handleToggleLock(hvacId, placement.locked)}
                      disabled={disabled || (stale && (!placement.locked || !canRecoverStale))}
                      aria-label={`${placement.locked ? "Unlock" : "Lock"} ${hvacName}`}
                      title={stale && placement.locked ? "Unlock stale placement" : placement.locked ? "Unlock item" : "Lock item"}
                      className="min-h-0 rounded-2xl px-3 py-2.5"
                    >
                      {isSaving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : placement.locked ? (
                        <Unlock className="h-4 w-4" />
                      ) : (
                        <Lock className="h-4 w-4" />
                      )}
                      {placement.locked ? "Unlock" : "Lock"}
                    </BmsButton>

                    <BmsButton
                      type="button"
                      variant="danger"
                      size="sm"
                      onClick={() => handleRemove(hvacId)}
                      disabled={disabled || placement.locked}
                      aria-label={`Remove ${hvacName} from floor plan`}
                      title="Remove from floor plan"
                      className="min-h-0 rounded-2xl px-3 py-2.5"
                    >
                      {isDeleting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                      Remove
                    </BmsButton>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </BmsCard>
  );
}
