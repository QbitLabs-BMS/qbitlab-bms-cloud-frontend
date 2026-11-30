import EquipmentIcon from "@/components/Equipment/EquipmentIcon";
import EquipmentDetails from "@/components/Equipment/EquipmentDetails";
import { equipmentSubtype } from "@/utils/hvacEquipment";
import { equipmentDimensions, isAlignedPlacement } from "@/components/Equipment/equipmentPlacement";
import RegisteredPlan from "../Model/RegisteredPlan";
import type { BuildingScene } from "../Model/geometry";
import { pointInSourceImage } from "../Model/sourcePlanImage";
import { useEffect, useMemo, useRef, useState } from "react";
import { Lock, Unlock, Trash2, Loader2, ImageIcon, AlertCircle, Save, Settings2 } from "lucide-react";
import type { HvacDto } from "@/api/bms";
import type { FloorPlanPlacement } from "../types/floorplan.types";
import { isFailedHvac } from "@/utils/hvac.utils";
import { useProtectedImageUrl } from "@/hooks/useProtectedImageUrl";
import { BmsButton } from "@/components/UI";

type Props = {
  imageUrl: string;
  source?: BuildingScene["source"];
  canAlign: boolean;
  onVisualChange: (itemId: string, field: "rotationDegrees" | "mountingElevationMeters", value: number | null) => void;
  onDiscardDraft: (itemId: string) => void;
  hvacs: HvacDto[];
  placements: FloorPlanPlacement[];
  drafts: FloorPlanPlacement[];
  placementControlsDisabled: boolean;
  selectedItemId: string | null;
  onPlaceItem: (hvac: HvacDto, x: number, y: number, sourceRevision?: number) => void;
  onMoveItem: (itemId: string, x: number, y: number) => void;
  onToggleLock: (itemId: string, locked: boolean) => Promise<void> | void;
  onRemoveItem: (itemId: string) => Promise<void> | void;
};

type DragState = {
  itemId: string;
} | null;

export default function FloorPlanCanvas({
  imageUrl, source, canAlign, onVisualChange, onDiscardDraft,
  hvacs,
  placements,
  drafts,
  placementControlsDisabled,
  selectedItemId,
  onPlaceItem,
  onMoveItem,
  onToggleLock,
  onRemoveItem,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const legacyReference = useRef<HTMLDetailsElement>(null);
  const alignmentGuide = useRef<HTMLDivElement>(null);

  const [alignmentItemId, setAlignmentItemId] = useState<string>();
  const [verifiedPlanKey, setVerifiedPlanKey] = useState<string>();

  const [settingsItemId, setSettingsItemId] = useState<string>();
  const [dragState, setDragState] = useState<DragState>(null);
  const [infoItemId, setInfoItemId] = useState<string>();
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);

  const { resolvedImageUrl, imageLoadError, imageLoading } =
    useProtectedImageUrl(imageUrl);
  const sourceKey = source && JSON.stringify([imageUrl, resolvedImageUrl, source.revision, source.sha256, source.width, source.height]);
  const sourceReady = sourceKey !== undefined && sourceKey === verifiedPlanKey && !imageLoadError;

  const selectedHvac =
    hvacs.find((h) => (h.hvacId ?? h.externalDeviceId ?? "") === selectedItemId) ?? null;

  const selectedPlacement = placements.find((item) => item.itemId === selectedItemId);
  const alignmentSelectionId = canAlign && source && selectedHvac && selectedPlacement &&
    !isAlignedPlacement(selectedPlacement, source.revision) ? selectedPlacement.itemId : undefined;
  const alignmentDraft = drafts.find((item) => item.itemId === alignmentItemId && isAlignedPlacement(item, source?.revision));

  useEffect(() => {
    if (!alignmentSelectionId) return;
    legacyReference.current?.removeAttribute("open");
    alignmentGuide.current?.focus();
  }, [alignmentSelectionId]);

  const hvacMap = useMemo(() => {
    return new Map(hvacs.map((h) => [h.hvacId ?? h.externalDeviceId ?? "", h] as const));
  }, [hvacs]);

  function clamp(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
  }

  function clientToPercent(clientX: number, clientY: number, frame?: FloorPlanPlacement["coordinateFrame"]) {
    const element = frame === "SOURCE_IMAGE_PERCENT_V1" ? imageRef.current : containerRef.current;
    const rect = element?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;

    const x = ((clientX - rect.left) / rect.width) * 100;
    const y = ((clientY - rect.top) / rect.height) * 100;

    return {
      x: clamp(x, 0, 100),
      y: clamp(y, 0, 100),
    };
  }

  function handleCanvasClick(e: React.MouseEvent<HTMLDivElement>) {
    if (source || !selectedHvac || !resolvedImageUrl || placementControlsDisabled) return;

    const point = clientToPercent(e.clientX, e.clientY);
    if (!point) return;

    onPlaceItem(selectedHvac, point.x, point.y);
  }

  function handlePointerDown(
    e: React.PointerEvent<HTMLDivElement>,
    placement: FloorPlanPlacement
  ) {
    if (placement.locked || placementControlsDisabled || savingItemId === placement.itemId ||
        (placement.coordinateFrame === "SOURCE_IMAGE_PERCENT_V1" && !canAlign)) {
      return;
    }

    e.stopPropagation();
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    setDragState({ itemId: placement.itemId });
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragState || placementControlsDisabled) return;

    const activePlacement = placements.find((p) => p.itemId === dragState.itemId);
    if (!activePlacement || activePlacement.locked) return;

    const point = clientToPercent(e.clientX, e.clientY, activePlacement.coordinateFrame);
    if (!point) return;

    onMoveItem(dragState.itemId, point.x, point.y);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (dragState) {
      try {
        (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    setDragState(null);
  }

  async function handleToggleLock(
    e: React.MouseEvent<HTMLButtonElement>,
    placement: FloorPlanPlacement,
    locked = !placement.locked
  ) {
    e.stopPropagation();

    try {
      setSavingItemId(placement.itemId);
      await onToggleLock(placement.itemId, locked);
    } finally {
      setSavingItemId(null);
    }
  }

  async function handleRemove(
    e: React.MouseEvent<HTMLButtonElement>,
    placement: FloorPlanPlacement
  ) {
    e.preventDefault();
    e.stopPropagation();

    try {
      setDeletingItemId(placement.itemId);
      await onRemoveItem(placement.itemId);
    } finally {
      setDeletingItemId(null);
    }
  }

  function getStatusDotClass(status?: string) {
    switch ((status ?? "").toUpperCase()) {
      case "ONLINE":
        return "bg-emerald-500";
      case "OFFLINE":
      case "FAILED":
      case "FAULT":
        return "bg-red-500";
      case "WARNING":
        return "bg-amber-500";
      default:
        return "bg-slate-400";
    }
  }

  function renderPlacement(placement: FloorPlanPlacement) {
    const hvac = hvacMap.get(placement.itemId);
    const failed = isFailedHvac(hvac);
    const hvacName =
      hvac?.hvacName ?? hvac?.name ?? placement.itemName ?? "Unnamed HVAC";

    const isSaving = savingItemId === placement.itemId;
    const isDeleting = deletingItemId === placement.itemId;
    const isDraft = drafts.some((item) => item.itemId === placement.itemId);
    const disabled = placementControlsDisabled || isSaving || isDeleting;

    return (
      <div
        key={placement.itemId}
        className="absolute"
        style={{
          left: `${placement.x}%`,
          top: `${placement.y}%`,
          transform: "translate(-50%, -50%)",
          touchAction: "none",
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => handlePointerDown(e, placement)}
        onMouseEnter={() => setHoveredItemId(placement.itemId)}
        onMouseLeave={() =>
          setHoveredItemId((prev) => (prev === placement.itemId ? null : prev))
        }
      >
        <div className="relative">
          <div
            className={`flex min-w-[140px] items-center gap-2 rounded-2xl border px-3 py-2.5 shadow-2xl backdrop-blur-xl transition ${
              placement.locked
                ? "border-amber-400/20 bg-slate-900/85 text-white"
                : failed
                ? "border-rose-500/30 bg-rose-500/10 text-rose-100"
                : "border-cyan-400/20 bg-slate-950/75 text-white"
            } ${isSaving ? "opacity-80" : ""}`}
          >
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                placement.locked
                  ? "bg-white/10 text-white"
                  : failed
                  ? "bg-rose-500/10 text-rose-300"
                  : "bg-cyan-500/10 text-cyan-300"
              }`}
            >
              <EquipmentIcon subtype={equipmentSubtype(hvac)} rotation={placement.rotationDegrees ?? 0} className="size-5" />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2.5 w-2.5 rounded-full ${getStatusDotClass(hvac?.status)}`}
                />
                <button type="button" className="truncate text-xs font-semibold"
                  aria-expanded={infoItemId === placement.itemId || hoveredItemId === placement.itemId}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => setInfoItemId((id) => id === placement.itemId ? undefined : placement.itemId)}>{hvacName}</button>
              </div>

              <p
                className={`truncate text-[11px] ${
                  placement.locked
                    ? "text-slate-300"
                    : failed
                    ? "text-rose-200"
                    : "text-slate-400"
                }`}
              >
                {failed
                  ? "Fault detected"
                  : hvac?.externalDeviceId || hvac?.deviceId || "No device ID"}
              </p>
              {isDraft && <p className="text-[11px] text-amber-200">Unsaved position</p>}
            </div>

            {canAlign && !placement.locked && (
              <button type="button" title="Placement settings" aria-label={`Placement settings for ${hvacName}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setSettingsItemId((id) => id === placement.itemId ? undefined : placement.itemId)}
                disabled={disabled} className="rounded-full bg-white/10 p-1.5 hover:bg-white/15 disabled:opacity-60">
                <Settings2 className="size-3.5" />
              </button>
            )}
            {isDraft && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => handleToggleLock(e, placement, false)}
                disabled={disabled}
                className="rounded-full bg-white/10 p-1.5 hover:bg-white/15 disabled:opacity-60"
                title="Save position"
                aria-label="Save position"
              >
                <Save className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => handleToggleLock(e, placement)}
              disabled={disabled}
              className={`rounded-full p-1.5 transition disabled:cursor-not-allowed disabled:opacity-60 ${
                placement.locked
                  ? "bg-white/10 hover:bg-white/20"
                  : "bg-white/10 hover:bg-white/15"
              }`}
              title={placement.locked ? "Unlock item" : "Lock item"}
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : placement.locked ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <Unlock className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => handleRemove(e, placement)}
              disabled={disabled || placement.locked}
              className="rounded-full bg-rose-500/90 p-1.5 text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-60"
              title="Remove from floor plan"
            >
              {isDeleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {(infoItemId === placement.itemId || (!infoItemId && hoveredItemId === placement.itemId)) && (
            <div className={`absolute z-20 w-64 rounded-2xl border border-white/10 bg-slate-950/95 p-3 text-white shadow-xl ${placement.y > 50 ? "bottom-full mb-2" : "top-full mt-2"} ${placement.x > 50 ? "right-0" : "left-0"}`}>
              <EquipmentDetails hvac={hvac} name={hvacName} />
            </div>
          )}
        </div>
      </div>
    );
  }

  const sourcePlacements = placements.filter((item) => isAlignedPlacement(item, source?.revision));
  const wrapperPlacements = placements.filter((item) => !item.coordinateFrame || item.coordinateFrame === "LEGACY_WRAPPER_PERCENT");
  const settings = [...sourcePlacements, ...wrapperPlacements].find((item) => item.itemId === settingsItemId && !item.locked);
  const settingsDefaults = equipmentDimensions[equipmentSubtype(hvacMap.get(settingsItemId ?? ""))];

  const wrapper = (
    <div ref={containerRef} className="relative overflow-hidden rounded-3xl border border-white/10 bg-slate-950/40"
      style={{ minHeight: 600 }} onClick={handleCanvasClick}>
      {imageLoadError ? (
        <div className="flex min-h-[600px] items-center justify-center p-6 text-center text-rose-300">
          <AlertCircle className="mr-2 size-5" />{imageLoadError}
        </div>
      ) : resolvedImageUrl ? (
        <div className="relative">
          <img src={resolvedImageUrl} alt="Floor plan" className="block h-auto w-full select-none object-contain" draggable={false} />
        </div>
      ) : (
        <div className="flex min-h-[600px] items-center justify-center gap-2 p-6 text-slate-400">
          <ImageIcon className="size-5 text-blue-300" />{imageLoading ? "Loading floor plan..." : "No floor plan image"}
        </div>
      )}
      {resolvedImageUrl && wrapperPlacements.map(renderPlacement)}
      {!source && resolvedImageUrl && selectedHvac && (
        <p className="pointer-events-none absolute bottom-4 left-4 rounded-xl bg-slate-950/90 px-4 py-2 text-sm text-white">
          Click on the plan to place {selectedHvac.hvacName ?? selectedHvac.name}.
        </p>
      )}
    </div>
  );

  return (
    <div className="min-w-0 space-y-3 rounded-3xl border border-white/10 bg-white/5 p-4 shadow-[0_12px_40px_rgba(0,0,0,0.28)]">
      {canAlign && settings && (
        <fieldset disabled={placementControlsDisabled} className="flex flex-wrap items-end gap-3 rounded-xl border border-white/15 p-3 text-sm text-slate-200">
          <legend className="px-1">{settings.itemName} placement</legend>
          <label className="grid gap-1">Rotation (°)
            <input type="number" min={0} max={359.999} step="any" placeholder="0"
              className="w-28 rounded-lg border border-white/20 bg-slate-950 p-2"
              value={settings.rotationDegrees ?? ""}
              onChange={(event) => onVisualChange(settings.itemId, "rotationDegrees", event.target.value === "" ? null : event.target.valueAsNumber)} />
          </label>
          <label className="grid gap-1">Mounting elevation (m)
            <input type="number" min={0} max={100} step="any" placeholder={String(settingsDefaults.elevation)}
              className="w-28 rounded-lg border border-white/20 bg-slate-950 p-2"
              value={settings.mountingElevationMeters ?? ""}
              onChange={(event) => onVisualChange(settings.itemId, "mountingElevationMeters", event.target.value === "" ? null : event.target.valueAsNumber)} />
          </label>
          <p className="w-full text-xs text-slate-400">Clear a field to use the model default. Mounting elevation is measured from the floor to the equipment base.</p>
        </fieldset>
      )}
      {drafts.length > 0 && <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-amber-200">
        {drafts.map((item) => <button type="button" key={item.itemId} className="underline disabled:opacity-60"
          disabled={placementControlsDisabled} onClick={() => onDiscardDraft(item.itemId)}>
          Discard unsaved placement for {item.itemName}
        </button>)}
      </div>}
      <div onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp}>
        {source && (
          <>
            {canAlign && selectedHvac && (
              <div ref={alignmentGuide} tabIndex={-1} className="mb-3 rounded-xl border border-cyan-400/25 bg-cyan-950/50 p-3 text-sm text-cyan-100">
                {alignmentSelectionId && <p className="font-semibold">Align {selectedHvac.hvacName ?? selectedHvac.name}</p>}
                <p aria-live="polite">
                  {!sourceReady
                    ? "A verified source image is required to pick a new position."
                    : selectedPlacement?.locked
                      ? "Unlock this placement to pick a fresh position on the verified source image."
                      : `Pick a position for ${selectedHvac.hvacName ?? selectedHvac.name} on the verified source image.`}
                </p>
                {sourceReady && alignmentSelectionId && selectedPlacement?.locked && (
                  <BmsButton type="button" variant="secondary" size="sm" className="mt-2"
                    disabled={placementControlsDisabled || savingItemId === selectedPlacement.itemId}
                    onClick={(event) => void handleToggleLock(event, selectedPlacement, false)}>
                    Unlock to align
                  </BmsButton>
                )}
              </div>
            )}
            {!selectedHvac && canAlign && alignmentDraft && (
              <div className="mb-3 rounded-xl border border-cyan-400/25 bg-cyan-950/50 p-3 text-sm text-cyan-100">
                <p className="font-semibold">Review alignment for {alignmentDraft.itemName}</p>
                <p>Review the marker on the plan and confirm the new position when prompted.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <BmsButton type="button" variant="primary" size="sm"
                    disabled={placementControlsDisabled || savingItemId === alignmentDraft.itemId}
                    onClick={(event) => void handleToggleLock(event, alignmentDraft, false)}>
                    Confirm and save
                  </BmsButton>
                  <BmsButton type="button" variant="secondary" size="sm"
                    disabled={placementControlsDisabled || savingItemId === alignmentDraft.itemId}
                    onClick={(event) => void handleToggleLock(event, alignmentDraft, true)}>
                    Confirm, save and lock
                  </BmsButton>
                </div>
              </div>
            )}
            <RegisteredPlan key={sourceKey}
              resolvedImageUrl={resolvedImageUrl} imageLoadError={imageLoadError} source={source} imageRef={imageRef}
              onReady={(ready) => setVerifiedPlanKey(ready ? sourceKey : undefined)}
              fallback={resolvedImageUrl && wrapper}
              onPick={canAlign && selectedHvac && !selectedPlacement?.locked && !placementControlsDisabled ? (event) => {
                const point = pointInSourceImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), 100, 100);
                if (point) {
                  setAlignmentItemId(alignmentSelectionId);
                  onPlaceItem(selectedHvac, ...point, source.revision);
                }
              } : undefined}>
              {(ready) => ready && sourcePlacements.map(renderPlacement)}
            </RegisteredPlan>
          </>
        )}
        {!source && wrapper}
        {sourceReady && wrapperPlacements.length > 0 && (
          <details ref={legacyReference} className="mt-3 rounded-xl border border-white/15 p-2">
            <summary className="cursor-pointer px-2 py-1 text-sm font-medium text-slate-200">Legacy placement reference</summary>
            <div className="mt-2">{wrapper}</div>
          </details>
        )}
      </div>
    </div>
  );
}
