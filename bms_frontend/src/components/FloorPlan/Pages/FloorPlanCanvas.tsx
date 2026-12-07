import { lifecycleStatusLabel } from "@/utils/hvacLifecycle";
import EquipmentIcon from "@/components/Equipment/EquipmentIcon";
import EquipmentDetails from "@/components/Equipment/EquipmentDetails";
import { equipmentSubtype } from "@/utils/hvacEquipment";
import { equipmentDimensions, isAlignedPlacement } from "@/components/Equipment/equipmentPlacement";
import RegisteredPlan from "../Model/RegisteredPlan";
import type { BuildingScene } from "../Model/geometry";
import { pointInSourceImage } from "../Model/sourcePlanImage";
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type PointerEvent } from "react";
import { ImageIcon, AlertCircle, Settings2 } from "lucide-react";
import type { HvacDto } from "@/api/bms";
import type { FloorPlanPlacement } from "../types/floorplan.types";
import { isFailedHvac } from "@/utils/hvac.utils";
import { BmsButton } from "@/components/UI";
import { floorPlanEquipmentDragType } from "./FloorPlanItemsPanel";
import { useFloorPlanImage, type SourceRegistration } from "../Model/useFloorPlanModel";

type Props = {
  imageUrl: string;
  floorPlanId: string;
  source?: BuildingScene["source"];
  sourceRegistration?: SourceRegistration;
  canAlign: boolean;
  canAdjustPlacement?: (placement: FloorPlanPlacement) => boolean;
  allowSidebarDrop?: boolean;
  onVisualChange: (itemId: string, field: "rotationDegrees" | "mountingElevationMeters", value: number | null) => void;
  onDiscardDraft: (itemId: string) => void;
  hvacs: HvacDto[];
  placements: FloorPlanPlacement[];
  drafts: FloorPlanPlacement[];
  placementControlsDisabled: boolean;
  selectedItemId: string | null;
  onPlaceItem: (itemId: string, x: number, y: number, sourceRevision: number, fromSidebar?: boolean) => void;
  onMoveItem: (itemId: string, x: number, y: number) => void;
  onToggleLock: (itemId: string, locked: boolean) => Promise<void> | void;
  onSaveDraft: (itemId: string, locked: boolean) => Promise<void> | void;
};

type DragState = {
  itemId: string;
  pointerId: number;
  offsetX: number;
  offsetY: number;
};

export default function FloorPlanCanvas({
  imageUrl, floorPlanId, source, sourceRegistration = "missing", canAlign, onVisualChange, onDiscardDraft,
  canAdjustPlacement = () => true, allowSidebarDrop = true,
  hvacs,
  placements,
  drafts,
  placementControlsDisabled,
  selectedItemId,
  onPlaceItem,
  onMoveItem,
  onToggleLock,
  onSaveDraft,
}: Props) {
  const imageRef = useRef<HTMLImageElement | null>(null);
  const alignmentGuide = useRef<HTMLDivElement>(null);

  const [verifiedPlanKey, setVerifiedPlanKey] = useState<string>();

  const [settingsItemId, setSettingsItemId] = useState<string>();
  const markerDrag = useRef<DragState | null>(null);
  const [infoItemId, setInfoItemId] = useState<string>();
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);

  const originalImage = sourceRegistration === "verified" && !!source;
  const { resolvedImageUrl, imageLoadError, imageLoading, verifiedRaster, verificationError } =
    useFloorPlanImage(imageUrl, originalImage ? source.sha256 : undefined);
  const sourceKey = source && JSON.stringify([imageUrl, resolvedImageUrl, source.revision, source.sha256, source.width, source.height]);
  const sourceReady = sourceKey !== undefined && sourceKey === verifiedPlanKey && !imageLoadError && !verificationError;

  const selectedHvac =
    hvacs.find((h) => (h.hvacId ?? h.externalDeviceId ?? "") === selectedItemId) ?? null;

  const selectedPlacement = placements.find((item) => item.itemId === selectedItemId);
  const selectedAdjustable = !selectedPlacement || canAdjustPlacement(selectedPlacement);
  const selectedAligned = selectedPlacement && isAlignedPlacement(selectedPlacement, source?.revision) ? selectedPlacement : undefined;
  const sourcePlacements = placements.filter((item) => isAlignedPlacement(item, source?.revision));
  const sourceDrafts = drafts.filter((item) => isAlignedPlacement(item, source?.revision));
  const canPlace = sourceReady && canAlign && !placementControlsDisabled;

  useEffect(() => {
    if (canAlign && selectedItemId) alignmentGuide.current?.focus();
  }, [canAlign, selectedItemId]);

  const hvacMap = useMemo(() => {
    return new Map(hvacs.map((h) => [h.hvacId ?? h.externalDeviceId ?? "", h] as const));
  }, [hvacs]);

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!canPlace || !allowSidebarDrop || !event.dataTransfer.types.includes(floorPlanEquipmentDragType)) return;
    const bounds = imageRef.current?.getBoundingClientRect();
    if (!bounds || !pointInSourceImage(event.clientX, event.clientY, bounds, 100, 100)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!canPlace || !allowSidebarDrop || !source || !event.dataTransfer.types.includes(floorPlanEquipmentDragType)) return;
    event.preventDefault();
    const bounds = imageRef.current?.getBoundingClientRect();
    const point = bounds && pointInSourceImage(event.clientX, event.clientY, bounds, 100, 100);
    if (!point) return;
    let payload: unknown;
    try {
      payload = JSON.parse(event.dataTransfer.getData(floorPlanEquipmentDragType));
    } catch {
      return;
    }
    if (!Array.isArray(payload) || payload[0] !== floorPlanId || typeof payload[1] !== "string") return;
    const existing = placements.find(item => item.itemId === payload[1]);
    if (existing && !canAdjustPlacement(existing)) return;
    onPlaceItem(payload[1], ...point, source.revision, true);
  }

  function handleKeyboardPlacement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPlace || !source || !selectedHvac || selectedPlacement?.locked || !selectedAdjustable) return;
    const values = new FormData(event.currentTarget);
    onPlaceItem(selectedHvac.hvacId, Number(values.get("x")), Number(values.get("y")), source.revision);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>, placement: FloorPlanPlacement) {
    const bounds = imageRef.current?.getBoundingClientRect();
    if (!canPlace || !bounds || event.button !== 0 || markerDrag.current || placement.locked ||
        !canAdjustPlacement(placement) || savingItemId === placement.itemId) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    markerDrag.current = {
      itemId: placement.itemId,
      pointerId: event.pointerId,
      offsetX: event.clientX - (bounds.left + bounds.width * placement.x / 100),
      offsetY: event.clientY - (bounds.top + bounds.height * placement.y / 100),
    };
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = markerDrag.current;
    if (!canPlace || !drag || drag.pointerId !== event.pointerId) return;
    const bounds = imageRef.current?.getBoundingClientRect();
    const point = bounds && pointInSourceImage(event.clientX - drag.offsetX, event.clientY - drag.offsetY, bounds, 100, 100);
    if (point) onMoveItem(drag.itemId, ...point);
  }

  function endMarkerDrag(event: PointerEvent<HTMLDivElement>) {
    if (markerDrag.current?.pointerId === event.pointerId) markerDrag.current = null;
  }

  async function applyPlacementAction(itemId: string, action: () => Promise<void> | void) {
    try {
      setSavingItemId(itemId);
      await action();
    } finally {
      setSavingItemId(null);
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
    const inactive = hvac?.lifecycleStatus === "INACTIVE";
    const failed = !inactive && isFailedHvac(hvac);
    const hvacName =
      hvac?.hvacName ?? hvac?.name ?? placement.itemName ?? "Unnamed HVAC";

    const isSaving = savingItemId === placement.itemId;
    const isDraft = drafts.some((item) => item.itemId === placement.itemId);
    const disabled = placementControlsDisabled || isSaving;
    const adjustable = canAdjustPlacement(placement);

    return (
      <div
        key={placement.itemId}
        className={`absolute ${canPlace && adjustable && !placement.locked ? "cursor-grab active:cursor-grabbing" : ""}`}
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
                  onClick={() => setInfoItemId((id) => id === placement.itemId ? undefined : placement.itemId)}>{hvacName}{inactive && ` · ${lifecycleStatusLabel("INACTIVE")}`}</button>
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

            {canAlign && adjustable && !placement.locked && placement.mountingMode !== "WALL" && (
              <button type="button" title="Placement settings" aria-label={`Placement settings for ${hvacName}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setSettingsItemId((id) => id === placement.itemId ? undefined : placement.itemId)}
                disabled={disabled} className="rounded-full bg-white/10 p-1.5 hover:bg-white/15 disabled:opacity-60">
                <Settings2 className="size-3.5" />
              </button>
            )}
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

  const settings = sourceReady && sourcePlacements.find((item) => item.itemId === settingsItemId && !item.locked &&
    item.mountingMode !== "WALL" && canAdjustPlacement(item));
  const settingsDefaults = equipmentDimensions[equipmentSubtype(hvacMap.get(settingsItemId ?? ""))];

  const wrapper = (
    <div className="relative overflow-hidden rounded-3xl border border-white/10 bg-slate-950/40" style={{ minHeight: 600 }}>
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
          {!settings.mountingMode && <label className="grid gap-1">Mounting elevation (m)
            <input type="number" min={0} max={100} step="any" placeholder={String(settingsDefaults.elevation)}
              className="w-28 rounded-lg border border-white/20 bg-slate-950 p-2"
              value={settings.mountingElevationMeters ?? ""}
              onChange={(event) => onVisualChange(settings.itemId, "mountingElevationMeters", event.target.value === "" ? null : event.target.valueAsNumber)} />
          </label>}
          <p className="w-full text-xs text-slate-400">{settings.mountingMode
            ? "Use 3D to edit the mounting configuration."
            : "Clear a field to use the model default. Mounting elevation is measured from the floor to the equipment base."}</p>
        </fieldset>
      )}
      {!source && <p className="text-sm text-amber-200">
        {sourceRegistration === "loading" ? "Checking the registered source image…" : sourceRegistration === "missing"
          ? "Verified placement is unavailable because this plan has no registered source image."
          : "The registered source image could not be verified."}
        {" "}Historical placements are listed in the equipment sidebar.
      </p>}
      {source && !sourceReady && <p className="text-sm text-amber-200">
        Verified placement requires the original floor plan image to pass verification.
      </p>}
      {canPlace && <p className="text-sm text-slate-300">{allowSidebarDrop && "Drag equipment from the sidebar onto the plan. "}
        Drag an unlocked marker to adjust its position.</p>}
      {canAlign && selectedHvac && (
        <div ref={alignmentGuide} tabIndex={-1} className="rounded-xl border border-cyan-400/25 bg-cyan-950/50 p-3 text-sm text-cyan-100">
          <p className="font-semibold">Place {selectedHvac.hvacName ?? selectedHvac.name}</p>
          {sourceReady && (!selectedAdjustable ? <p>Use 3D to adjust this wall attachment.</p> : selectedPlacement?.locked ? (
            <>
              <p>Unlock this placement before choosing a position.</p>
              <BmsButton type="button" variant="secondary" size="sm" className="mt-2"
                disabled={placementControlsDisabled || savingItemId === selectedPlacement.itemId}
                onClick={() => void applyPlacementAction(selectedPlacement.itemId, () => onToggleLock(selectedPlacement.itemId, false))}>
                Unlock to place
              </BmsButton>
            </>
          ) : <>
            <p>Click the verified floor plan to choose a position.</p>
            <form key={selectedItemId} onSubmit={handleKeyboardPlacement} className="mt-2 flex flex-wrap items-end gap-2">
              <label className="grid gap-1">X (% from left)
                <input name="x" type="number" required min={0} max={100} step="any" disabled={!canPlace}
                  defaultValue={selectedAligned?.x ?? 50}
                  className="w-28 rounded-lg border border-white/20 bg-slate-950 p-2" />
              </label>
              <label className="grid gap-1">Y (% from top)
                <input name="y" type="number" required min={0} max={100} step="any" disabled={!canPlace}
                  defaultValue={selectedAligned?.y ?? 50}
                  className="w-28 rounded-lg border border-white/20 bg-slate-950 p-2" />
              </label>
              <BmsButton type="submit" variant="secondary" size="sm" disabled={!canPlace}>Set position</BmsButton>
            </form>
          </>)}
        </div>
      )}
      <div onDragOver={handleDragOver} onDrop={handleDrop} onPointerMove={handlePointerMove}
        onPointerUp={endMarkerDrag} onPointerCancel={endMarkerDrag} onLostPointerCapture={endMarkerDrag}>
        {source ? (
          <RegisteredPlan key={sourceKey}
            resolvedImageUrl={originalImage ? null : resolvedImageUrl} imageLoadError={imageLoadError ?? verificationError}
            verifiedRaster={verifiedRaster} source={source} imageRef={imageRef}
            onReady={(ready) => setVerifiedPlanKey(ready ? sourceKey : undefined)}
            fallback={resolvedImageUrl && wrapper}
            onPick={canPlace && selectedHvac && !selectedPlacement?.locked && selectedAdjustable ? (event) => {
              const point = pointInSourceImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), 100, 100);
              if (point) onPlaceItem(selectedHvac.hvacId, ...point, source.revision);
            } : undefined}>
            {(ready) => ready && sourcePlacements.map(renderPlacement)}
          </RegisteredPlan>
        ) : wrapper}
      </div>
      {drafts.map((draft) => (
        <div key={draft.itemId} className="rounded-xl border border-cyan-400/25 bg-cyan-950/50 p-3 text-sm text-cyan-100">
          <p className="font-semibold">Review placement for {draft.itemName}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {sourceReady && sourceDrafts.includes(draft) && canAdjustPlacement(draft) && (
              <>
                <BmsButton type="button" variant="primary" size="sm"
                  disabled={placementControlsDisabled || savingItemId === draft.itemId}
                  onClick={() => void applyPlacementAction(draft.itemId, () => onSaveDraft(draft.itemId, false))}>
                  Save
                </BmsButton>
                <BmsButton type="button" variant="secondary" size="sm"
                  disabled={placementControlsDisabled || savingItemId === draft.itemId}
                  onClick={() => void applyPlacementAction(draft.itemId, () => onSaveDraft(draft.itemId, true))}>
                  Save and Lock
                </BmsButton>
              </>
            )}
            <BmsButton type="button" variant="ghost" size="sm" disabled={placementControlsDisabled}
              onClick={() => onDiscardDraft(draft.itemId)}>
              Discard unsaved placement for {draft.itemName}
            </BmsButton>
          </div>
        </div>
      ))}
    </div>
  );
}
