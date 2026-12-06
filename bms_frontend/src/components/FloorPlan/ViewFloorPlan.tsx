import BuildingWorkspace from "./BuildingWorkspace";
import { buildingError, canManageBuildings } from "@/api/buildings";
import { actionClass } from "./FloorPlanUploadValidation";
import { hvacOperationError, mergeFloorPlanHvacs, useHvacLifecycleRefresh } from "@/utils/hvacLifecycle";
import { hasNavigationRole } from "@/utils/siteNavigation";
import { canConfigureEquipment, equipmentSubtype } from "@/utils/hvacEquipment";
import { isAlignedPlacement, isStaleWall, mountingSide, placementSize, snapToWall, wallFitMessage } from "@/components/Equipment/equipmentPlacement";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  AlertCircle,
  CheckSquare,
  ImageIcon,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { BmsApi, type FloorPlanDto, type HvacDto, type HvacFloorPlanDetailsDto } from "@/api/bms";
import { placementVisualFields, type FloorPlanPlacement } from "./types/floorplan.types";
import type { FloorPlanDraft } from "./Model/geometry";
import FloorPlanModelPanel from "./Model/FloorPlanModelPanel";
import { discardDraftCorrections, hasDraftCorrections } from "./Model/useFloorPlanModel";
import FloorPlanCanvas from "./Pages/FloorPlanCanvas";
import FloorPlanItemsPanel from "./Pages/FloorPlanItemsPanel";
import FloorPlanToolbar from "./Pages/FloorPlanToolbar";

const glassCard =
  "rounded-3xl border border-white/10 bg-white/5 shadow-[0_12px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl";

const inputClass =
  "w-full rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-white placeholder:text-slate-400 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-500/30";

const staleSourceMessage = "This placement refers to an older floor plan image. Reload the floor plan before editing it.";

type PlacementChange = {
  itemId: string;
  itemType: FloorPlanPlacement["itemType"];
  before?: FloorPlanPlacement;
  requested?: FloorPlanPlacement;
  recoverStale?: true;
  confirmAlignment?: true;
};

function samePlacement(a?: FloorPlanPlacement, b?: FloorPlanPlacement) {
  if (!a || !b) return a === b;
  return a.itemId === b.itemId && a.itemType === b.itemType && a.itemName === b.itemName &&
    a.x === b.x && a.y === b.y && a.locked === b.locked &&
    (a.coordinateFrame ?? "LEGACY_WRAPPER_PERCENT") === (b.coordinateFrame ?? "LEGACY_WRAPPER_PERCENT") &&
    (a.sourceRevision ?? null) === (b.sourceRevision ?? null) &&
    placementVisualFields.every((field) => (a[field] ?? null) === (b[field] ?? null));
}

function hasStaleSource(placement?: FloorPlanPlacement) {
  return placement?.coordinateFrame === "SOURCE_IMAGE_PERCENT_V1" &&
    (placement.alignmentStatus === "STALE_SOURCE" ||
      placement.sourceRevision == null || !Number.isSafeInteger(placement.sourceRevision) || placement.sourceRevision < 1);
}

export default function ViewFloorPlan({ workspace = false }: { workspace?: boolean }) {
  const { tenantId, siteId } = useParams<{ tenantId: string; siteId: string }>();
  return <AdminFloorPlan key={JSON.stringify([tenantId, siteId])} tenantId={tenantId} siteId={siteId} workspace={workspace} />;
}

function AdminFloorPlan({ tenantId, siteId, workspace }: { tenantId?: string; siteId?: string; workspace: boolean }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const preferredFloorPlanId = searchParams.get("floorPlanId");
  const [showBuilding, setShowBuilding] = useState(workspace || searchParams.get("view") === "buildings");

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [floorPlans, setFloorPlans] = useState<FloorPlanDto[]>([]);
  const [selectedFloorPlanId, setSelectedFloorPlanId] = useState<string | null>(null);
  const [floorPlanImageUrl, setFloorPlanImageUrl] = useState("");

  const [hvacs, setHvacs] = useState<HvacDto[]>([]);
  const [hvacDetails, setHvacDetails] = useState<HvacFloorPlanDetailsDto[]>([]);
  const loadGeneration = useRef(0);
  const [placements, setPlacements] = useState<FloorPlanPlacement[]>([]);
  const [drafts, setDrafts] = useState<FloorPlanPlacement[]>([]);
  const activePlacementChange = useRef<PlacementChange | null>(null);
  const [placementBusy, setPlacementBusy] = useState(false);
  const [placementError, setPlacementError] = useState<string | null>(null);
  const [failedChange, setFailedChange] = useState<PlacementChange | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const [openUpdateModal, setOpenUpdateModal] = useState(false);
  const [updateName, setUpdateName] = useState("");
  const [updatingFloorPlan, setUpdatingFloorPlan] = useState(false);
  const [updateFloorPlanError, setUpdateFloorPlanError] = useState<string | null>(null);

  const [openDeleteModal, setOpenDeleteModal] = useState(false);
  const [deletingFloorPlan, setDeletingFloorPlan] = useState(false);
  const [deleteFloorPlanError, setDeleteFloorPlanError] = useState<string | null>(null);

  const selectedFloorPlan = useMemo(() => {
    return (
      floorPlans.find((p) => (p.floorPlanId ?? p.id ?? "") === selectedFloorPlanId) ?? null
    );
  }, [floorPlans, selectedFloorPlanId]);

  const displayHvacs = useMemo(() => mergeFloorPlanHvacs(hvacs, hvacDetails, tenantId, siteId),
    [hvacs, hvacDetails, tenantId, siteId]);
  const visibleIds = new Set(displayHvacs.map(hvac => hvac.hvacId));
  const currentPlacements = placements.filter(item => visibleIds.has(item.itemId));
  const currentDrafts = drafts.filter(item => visibleIds.has(item.itemId));
  const visiblePlacements = [
    ...currentPlacements.map(placement => currentDrafts.find(draft => draft.itemId === placement.itemId) ?? placement),
    ...currentDrafts.filter(draft => !currentPlacements.some(placement => placement.itemId === draft.itemId)),
  ];
  const lifecycleRead = useRef(0);
  const pendingLifecycleIds = useRef(new Set<string>());
  const [showPlacementHistory, setShowPlacementHistory] = useState(false);
  const [placementHistory, setPlacementHistory] = useState<{ floorPlanId: string; items: FloorPlanPlacement[]; error?: string }>();
  const [historyRevision, refreshHistory] = useState(0);
  const canReadHistory = hasNavigationRole("BMS_ADMIN", "ROOT_ADMIN");
  const canAlign = canConfigureEquipment();
  const placementControlsDisabled = placementBusy || failedChange !== null;

  function resetPlacementEdits() {
    activePlacementChange.current = null;
    setPlacementBusy(false);
    setPlacementError(null);
    setFailedChange(null);
    setDrafts([]);
  }

  async function loadData(preferredFloorPlanId?: string | null) {
    const generation = ++loadGeneration.current;
    resetPlacementEdits();
    if (!tenantId || !siteId) {
      setErrorMessage("Tenant ID or Site ID is missing in the route.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      const [plans, siteHvacs, details] = await Promise.all([
        BmsApi.getFloorPlansByTenantSite(tenantId, siteId),
        BmsApi.getHvacsByTenantSite(tenantId, siteId),
        BmsApi.getHvacFloorPlanDetails(tenantId, siteId).catch(() => []),
      ]);

      if (generation !== loadGeneration.current) return;

      const safePlans = Array.isArray(plans) ? plans : [];
      const safeHvacs = Array.isArray(siteHvacs) ? siteHvacs : [];

      setFloorPlans(safePlans);
      setHvacs(safeHvacs);
      setHvacDetails(Array.isArray(details) ? details : []);

      if (safePlans.length === 0) {
        setSelectedFloorPlanId(null);
        setFloorPlanImageUrl("");
        setPlacements([]);
        setSelectedItemId(null);
        return;
      }

      const preferred = preferredFloorPlanId
        ? safePlans.find((p) => (p.floorPlanId ?? p.id ?? "") === preferredFloorPlanId)
        : undefined;

      const targetPlan = preferred ?? safePlans[0];
      const targetPlanId = targetPlan?.floorPlanId ?? targetPlan?.id ?? "";

      if (!targetPlanId) {
        setErrorMessage("Selected floor plan does not contain an id.");
        setSelectedFloorPlanId(null);
        setFloorPlanImageUrl("");
        setPlacements([]);
        setSelectedItemId(null);
        return;
      }

      setSelectedFloorPlanId(targetPlanId);
      setFloorPlanImageUrl(BmsApi.getFloorPlanFileUrl(tenantId, siteId, targetPlanId));

      const placementData = await BmsApi.getFloorPlanPlacements(
        tenantId,
        siteId,
        targetPlanId
      );

      if (generation !== loadGeneration.current) return;
      setPlacements(Array.isArray(placementData) ? placementData : []);
      setSelectedItemId(null);
    } catch (error) {
      if (generation !== loadGeneration.current) return;
      console.error(error);
      setErrorMessage("Failed to load floor plans or HVACs.");
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }

  useEffect(() => {
    setHvacs([]);
    setHvacDetails([]);
    setPlacements([]);
    setSelectedItemId(null);
    setLoading(true);
    loadData(preferredFloorPlanId);
    return () => { loadGeneration.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, siteId, preferredFloorPlanId]);

  useEffect(() => {
    if (!showPlacementHistory || !canReadHistory || !tenantId || !siteId || !selectedFloorPlanId) return;
    let cancelled = false;
    void Promise.all([
      BmsApi.getHistoricalFloorPlanPlacements(tenantId, siteId, selectedFloorPlanId),
      BmsApi.getHvacsByTenantSite(tenantId, siteId, true),
    ]).then(([items, inventory]) => {
      if (cancelled) return;
      const decommissioned = new Set(inventory.filter(hvac => hvac.lifecycleStatus === "DECOMMISSIONED" &&
        (!hvac.tenantId || hvac.tenantId === tenantId) && (!hvac.siteId || hvac.siteId === siteId)).map(hvac => hvac.hvacId));
      setPlacementHistory({ floorPlanId: selectedFloorPlanId, items: items.filter(item => decommissioned.has(item.itemId)) });
    }).catch(error => {
      if (!cancelled) setPlacementHistory({ floorPlanId: selectedFloorPlanId, items: [],
        error: hvacOperationError(error, "Historical placements could not be loaded.") });
    });
    return () => { cancelled = true; };
  }, [showPlacementHistory, canReadHistory, tenantId, siteId, selectedFloorPlanId, historyRevision]);

  useHvacLifecycleRefresh(change => {
    if (!tenantId || !siteId || !selectedFloorPlanId) return;
    const changed = new Set(change.hvacIds);
    const generation = loadGeneration.current;
    const version = ++lifecycleRead.current;
    for (const id of changed) pendingLifecycleIds.current.add(id);
    setHvacs(current => current.flatMap(hvac => {
      if (!changed.has(hvac.hvacId)) return [hvac];
      return change.status === "INACTIVE" ? [{ ...hvac, lifecycleStatus: "INACTIVE" }] : [];
    }));
    setHvacDetails(current => current.filter(hvac => !changed.has(hvac.hvacId)));
    setPlacementHistory(undefined);
    refreshHistory(value => value + 1);
    void Promise.all([
      BmsApi.getHvacsByTenantSite(tenantId, siteId),
      BmsApi.getFloorPlanPlacements(tenantId, siteId, selectedFloorPlanId, true),
    ]).then(([inventory, saved]) => {
      if (generation !== loadGeneration.current || version !== lifecycleRead.current) return;
      const ids = new Set(pendingLifecycleIds.current);
      pendingLifecycleIds.current.clear();
      setHvacs(current => [...current.filter(hvac => !ids.has(hvac.hvacId)), ...inventory.filter(hvac => ids.has(hvac.hvacId))]);
      setPlacements(current => [...current.filter(item => !ids.has(item.itemId)), ...saved.filter(item => ids.has(item.itemId))]);
    }).catch(() => {
      if (generation === loadGeneration.current && version === lifecycleRead.current) {
        setPlacementError("Equipment changed. Refresh the floor plan to load current placements.");
      }
    });
  }, tenantId, siteId);

  function stagePlacement(next: FloorPlanPlacement) {
    setPlacementError(null);
    const before = placements.find((item) => item.itemId === next.itemId);
    setDrafts((prev) => {
      const otherDrafts = prev.filter((draft) => draft.itemId !== next.itemId);
      return samePlacement(before, next) && before?.alignmentStatus === next.alignmentStatus ? otherDrafts : [...otherDrafts, next];
    });
  }

  function discardPlacementDraft(itemId: string) {
    setDrafts((prev) => prev.filter((draft) => draft.itemId !== itemId));
    setPlacementError(null);
  }

  function stagePosition(next: FloorPlanPlacement, existing: FloorPlanPlacement | undefined, published?: FloorPlanDraft) {
    if (next.mountingMode !== "WALL") {
      stagePlacement(next);
      return true;
    }
    const wall = published?.geometry.walls.find((wall) => wall.id === next.wallId);
    if (!published || !wall || !existing || !isAlignedPlacement(existing, published.sourceRevision) ||
        next.sourceRevision !== published.sourceRevision || isStaleWall(existing, published)) {
      setPlacementError("Resolve the wall reference in the published 3D model before moving this equipment.");
      return false;
    }
    const subtype = equipmentSubtype(displayHvacs.find((item) => item.hvacId === next.itemId));
    const snapped = snapToWall(next, published, wall, mountingSide(existing, published, wall), placementSize(next, subtype));
    if (!snapped) {
      setPlacementError(wallFitMessage);
      return false;
    }
    stagePlacement(snapped);
    return true;
  }

  function handlePlaceItem(itemId: string, x: number, y: number, sourceRevision: number,
    { fromSidebar, published, fromModel }: { fromSidebar?: boolean; published?: FloorPlanDraft; fromModel?: boolean }) {
    if (!canAlign || !selectedFloorPlanId || !itemId || activePlacementChange.current || failedChange) return false;
    if (![x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)) return false;
    const hvac = displayHvacs.find((item) => item.hvacId === itemId);
    if (!hvac) return false;
    const existing = visiblePlacements.find((placement) => placement.itemId === itemId);
    if (existing?.locked || (fromModel && existing) || (fromSidebar && existing && isAlignedPlacement(existing, sourceRevision))) return false;

    const staged = stagePosition({
      ...existing,
      ...(fromModel ? { mountingMode: "FLOOR" as const } : {}),
      itemId,
      itemType: "HVAC",
      itemName: existing?.itemName ?? hvac.hvacName ?? hvac.name ?? "Unnamed HVAC",
      x,
      y,
      locked: false,
      coordinateFrame: "SOURCE_IMAGE_PERCENT_V1",
      sourceRevision,
      alignmentStatus: "CURRENT_SOURCE",
    }, existing, published);
    if (staged) setSelectedItemId(null);
    return staged;
  }

  function handleMoveItem(itemId: string, x: number, y: number, published?: FloorPlanDraft) {
    if (activePlacementChange.current || failedChange) return;
    const placement = visiblePlacements.find((item) => item.itemId === itemId);
    if (!placement || placement.locked || (placement.x === x && placement.y === y)) return;
    if (!canAlign || placement.coordinateFrame !== "SOURCE_IMAGE_PERCENT_V1" || hasStaleSource(placement)) return;
    stagePosition({ ...placement, x, y }, placement, published);
  }

  function handleVisualChange(itemId: string, field: "rotationDegrees" | "mountingElevationMeters", value: number | null) {
    if (!canAlign || activePlacementChange.current || failedChange) return;
    const placement = visiblePlacements.find((item) => item.itemId === itemId);
    if (!placement || placement.locked || hasStaleSource(placement)) return;
    if (placement.mountingMode && (placement.mountingMode === "WALL" || field === "mountingElevationMeters")) {
      setPlacementError("Use the published 3D model to edit this mounting configuration.");
      return;
    }
    stagePlacement({ ...placement, [field]: value });
  }

  function applyServerPlacement(change: PlacementChange, saved?: FloorPlanPlacement) {
    setPlacements((prev) => {
      const matches = (item: FloorPlanPlacement) => item.itemId === change.itemId && item.itemType === change.itemType;
      if (!saved) return prev.filter((item) => !matches(item));
      if (!prev.some(matches)) return [...prev, saved];
      return prev.map((item) => matches(item) ? saved : item);
    });
  }

  async function changePlacement(change: PlacementChange, mode: "submit" | "retry" | "discard") {
    if (!tenantId || !siteId || !selectedFloorPlanId || activePlacementChange.current) return;
    if (!change.recoverStale && hasStaleSource(change.requested)) {
      setPlacementError(staleSourceMessage);
      return;
    }
    const generation = loadGeneration.current;
    const isCurrent = () => generation === loadGeneration.current && activePlacementChange.current === change;
    activePlacementChange.current = change;
    setPlacementBusy(true);
    setPlacementError(null);

    try {
      if (mode !== "submit") {
        const latest = await BmsApi.getFloorPlanPlacements(tenantId, siteId, selectedFloorPlanId, true);
        if (!isCurrent()) return;
        if (!Array.isArray(latest)) throw new Error("Invalid floor plan placements response.");
        const current = latest.find((item) => item.itemId === change.itemId && item.itemType === change.itemType);
        const alreadyApplied = samePlacement(current, change.requested) &&
          (!change.confirmAlignment || current?.alignmentStatus === "CURRENT_SOURCE");
        const conflict = !samePlacement(current, change.before) || current?.alignmentStatus !== change.before?.alignmentStatus;
        if (mode === "discard" || alreadyApplied || conflict) {
          applyServerPlacement(change, current);
          setFailedChange(null);
          if (mode === "retry" && !alreadyApplied && conflict) {
            setPlacementError("The saved placement changed on the server. The latest version is shown. Review it before editing again.");
          }
          return;
        }
      }

      if (change.recoverStale) {
        const saved = await BmsApi.unlockStaleFloorPlanPlacement(tenantId, siteId, selectedFloorPlanId, change.itemId, change.itemType);
        if (!isCurrent()) return;
        if (!samePlacement(saved, change.requested) || saved.alignmentStatus !== "STALE_SOURCE") {
          throw new Error("The server did not confirm the stale placement unlock.");
        }
        applyServerPlacement(change, saved);
      } else if (change.requested) {
        const requested = { ...change.requested };
        for (const field of placementVisualFields) {
          if (requested[field] === change.before?.[field]) delete requested[field];
        }
        const updated = await BmsApi.saveFloorPlanPlacements(tenantId, siteId, selectedFloorPlanId, [
          change.confirmAlignment ? { ...requested, alignmentConfirmed: true } : requested,
        ]);
        if (!isCurrent()) return;
        const saved = Array.isArray(updated) ? updated.find((item) => samePlacement(item, change.requested) &&
          (!change.confirmAlignment || item.alignmentStatus === "CURRENT_SOURCE")) : undefined;
        if (!saved) throw new Error("The server did not confirm the requested placement.");
        applyServerPlacement(change, saved);
      } else {
        await BmsApi.deleteFloorPlanPlacement(tenantId, siteId, selectedFloorPlanId, change.itemId, change.itemType);
        if (!isCurrent()) return;
        applyServerPlacement(change);
      }
      setFailedChange(null);
    } catch (error) {
      if (!isCurrent()) return;
      if (mode === "submit" && typeof error === "object" && error && "status" in error && error.status === 409) {
        setPlacementError(buildingError(error, "The placement conflicts with an existing floor assignment."));
        return;
      }
      setFailedChange(change);
      const submitError = change.recoverStale ? "Failed to unlock stale placement." : change.requested ? "Failed to save floor plan placement." : "Failed to remove floor plan placement.";
      setPlacementError(mode === "submit" ? submitError : "Could not resolve the placement change. Try again.");
    } finally {
      if (isCurrent()) {
        setDrafts((prev) => prev.filter((draft) => draft.itemId !== change.itemId));
        activePlacementChange.current = null;
        setPlacementBusy(false);
      }
    }
  }

  function handlePlacementSave(itemId: string, locked: boolean, saveDraft = false) {
    if (activePlacementChange.current || failedChange) return;
    const before = placements.find((item) => item.itemId === itemId);
    const placement = saveDraft ? drafts.find((item) => item.itemId === itemId) ?? before : before;
    if (!placement || (saveDraft && (!canAlign || before?.locked)) || (before?.locked && locked)) return;
    if (hasStaleSource(before) && before?.locked) {
      if (!locked && canAlign && before.alignmentStatus === "STALE_SOURCE") {
        return changePlacement({ itemId, itemType: before.itemType, before, requested: { ...before, locked: false }, recoverStale: true }, "submit");
      }
      return;
    }
    const requested = { ...placement, locked };
    if (samePlacement(before, requested) && (!saveDraft || before?.alignmentStatus === requested.alignmentStatus)) return;
    if (hasStaleSource(requested)) {
      setPlacementError("This placement refers to an older floor plan image. Pick its location on the current source image before saving.");
      return;
    }

    const { rotationDegrees, mountingElevationMeters } = requested;
    if ((rotationDegrees != null && (!Number.isFinite(rotationDegrees) || rotationDegrees < 0 || rotationDegrees >= 360)) ||
        (mountingElevationMeters != null && (!Number.isFinite(mountingElevationMeters) || mountingElevationMeters < 0 || mountingElevationMeters > 100))) {
      setPlacementError("Enter rotation from 0° up to 360° and mounting elevation from 0 to 100 m.");
      return;
    }

    if (requested.mountingMode === "WALL" && (!requested.wallId || !requested.wallModelRevisionId)) {
      setPlacementError("Select a wall in the published 3D model before saving.");
      return;
    }
    const wallChanged = requested.mountingMode === "WALL" &&
      (requested.wallId !== before?.wallId || requested.wallModelRevisionId !== before?.wallModelRevisionId);
    const needsAlignment = saveDraft && requested.coordinateFrame === "SOURCE_IMAGE_PERCENT_V1" &&
      (!before || !isAlignedPlacement(before, requested.sourceRevision ?? undefined) ||
        before.x !== requested.x || before.y !== requested.y || wallChanged);
    if (needsAlignment && (!canAlign || !window.confirm(`Confirm ${requested.itemName} is correctly positioned on the verified source image?`))) return;
    return changePlacement({ itemId, itemType: requested.itemType, before, requested, confirmAlignment: needsAlignment ? true : undefined }, "submit");
  }

  function handleRemoveItem(itemId: string) {
    if (activePlacementChange.current || failedChange) return;
    const before = placements.find((item) => item.itemId === itemId);
    if (before?.locked) {
      setPlacementError("Unlock the placement before removing it.");
      return;
    }
    if (!before) {
      setDrafts((prev) => prev.filter((draft) => draft.itemId !== itemId));
      return;
    }
    return changePlacement({ itemId, itemType: before.itemType, before }, "submit");
  }

  async function handleFloorPlanChange(floorPlanId: string) {
    if (!tenantId || !siteId) return;
    const generation = ++loadGeneration.current;
    resetPlacementEdits();
    setLoading(true);
    setErrorMessage(null);

    setSelectedFloorPlanId(floorPlanId);
    setFloorPlanImageUrl(BmsApi.getFloorPlanFileUrl(tenantId, siteId, floorPlanId));
    setSelectedItemId(null);
    setPlacements([]);

    try {
      const placementData = await BmsApi.getFloorPlanPlacements(
        tenantId,
        siteId,
        floorPlanId
      );

      if (generation !== loadGeneration.current) return;
      setPlacements(Array.isArray(placementData) ? placementData : []);
    } catch (error) {
      if (generation !== loadGeneration.current) return;
      console.error(error);
      setPlacements([]);
      setErrorMessage("Failed to load floor plan placements.");
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }

  function handleOpenUpdateModal() {
    if (!selectedFloorPlan) return;
    setUpdateName(selectedFloorPlan.name ?? "");
    setUpdateFloorPlanError(null);
    setOpenUpdateModal(true);
  }

  async function handleConfirmUpdateFloorPlan() {
    if (!tenantId || !siteId || !selectedFloorPlanId) return;

    const trimmedName = updateName.trim();

    if (!trimmedName) {
      setUpdateFloorPlanError("Floor plan name is required.");
      return;
    }

    try {
      setUpdatingFloorPlan(true);
      setUpdateFloorPlanError(null);

      await BmsApi.updateFloorPlanMetaData(tenantId, siteId, selectedFloorPlanId, {
        name: trimmedName,
      });

      setOpenUpdateModal(false);
      await loadData(selectedFloorPlanId);
    } catch (error) {
      console.error(error);
      setUpdateFloorPlanError("Failed to update floor plan.");
    } finally {
      setUpdatingFloorPlan(false);
    }
  }

  function handleOpenDeleteModal() {
    setDeleteFloorPlanError(null);
    setOpenDeleteModal(true);
  }

  async function handleConfirmDeleteFloorPlan() {
    if (!tenantId || !siteId || !selectedFloorPlanId) return;
    const scope = { tenantId, siteId, floorPlanId: selectedFloorPlanId };
    if (hasDraftCorrections(scope) && !window.confirm("Discard the unsaved geometry corrections and delete this floor plan?")) return;

    try {
      setDeletingFloorPlan(true);
      setDeleteFloorPlanError(null);

      const deletingId = selectedFloorPlanId;
      const remainingPlans = floorPlans.filter(
        (p) => (p.floorPlanId ?? p.id ?? "") !== deletingId
      );

      const nextSelectedId =
        remainingPlans.length > 0
          ? remainingPlans[0].floorPlanId ?? remainingPlans[0].id ?? null
          : null;

      await BmsApi.deleteFloorPlan(tenantId, siteId, deletingId);
      discardDraftCorrections(scope);

      setOpenDeleteModal(false);
      setSelectedItemId(null);

      await loadData(nextSelectedId);
    } catch (error) {
      console.error(error);
      setDeleteFloorPlanError("Failed to delete floor plan.");
    } finally {
      setDeletingFloorPlan(false);
    }
  }

  const selectedItemName =
    hvacs.find((hvac) => (hvac.hvacId ?? "") === selectedItemId)?.hvacName ??
    hvacs.find((hvac) => (hvac.hvacId ?? "") === selectedItemId)?.name ??
    null;

  const placementFeedback = placementError && (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-200">
      <span>{placementError}</span>
      {failedChange && (
        <>
          <button type="button" className="underline" disabled={placementBusy} onClick={() => void changePlacement(failedChange, "retry")}>Retry</button>
          <button type="button" className="underline" disabled={placementBusy} onClick={() => void changePlacement(failedChange, "discard")}>Discard change</button>
        </>
      )}
    </div>
  );

  if (showBuilding && tenantId && siteId) return (
    <div className="space-y-4">
      <button type="button" className={actionClass} onClick={() => navigate(`/admin/tenants/query/${tenantId}/sites`)}>Back to sites</button>
      <BuildingWorkspace scope={{ tenantId, siteId }} administrator={canManageBuildings()} selectedPlanId={selectedFloorPlanId}
        hvacs={displayHvacs} onOpenFloor={(id, edit) => {
          if (!edit) {
            navigate(`/buildings/user/tenants/${tenantId}/sites/${siteId}/floor-plans/view?floorPlanId=${encodeURIComponent(id)}`);
            return;
          }
          setShowBuilding(false);
          void loadData(id);
        }} />
    </div>
  );

  if (loading) {
    return (
      <div className={`${glassCard} p-6 text-slate-300`}>
        Loading floor plans...
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="rounded-3xl border border-rose-500/20 bg-rose-500/10 p-6 text-rose-300 shadow-[0_12px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl">
        {errorMessage}
      </div>
    );
  }

  if (!tenantId || !siteId) {
    return (
      <div className="rounded-3xl border border-rose-500/20 bg-rose-500/10 p-6 text-rose-300 shadow-[0_12px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl">
        Tenant ID or Site ID is missing in the route.
      </div>
    );
  }

  const buildingButton = (
    <button type="button" className={actionClass} disabled={placementControlsDisabled} onClick={() => {
      if (drafts.length && !window.confirm("Discard unsaved equipment edits and open the building workspace?")) return;
      setShowBuilding(true);
    }}>Building Workspace</button>
  );


  if (!selectedFloorPlanId || !selectedFloorPlan || !floorPlanImageUrl) {
    return (
      <div className="space-y-6">
        <div>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-200 shadow-[0_8px_30px_rgba(0,0,0,0.18)] backdrop-blur-xl transition hover:bg-white/10 hover:text-white"
            onClick={() => navigate(`/admin/tenants/query/${tenantId}/sites`)}
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
        </div>

        {buildingButton}
        <div className={`${glassCard} p-6`}>
          <h1 className="text-3xl font-bold text-white">View Floor Plan</h1>
          <p className="mt-2 text-slate-400">
            No floor plan found for this site. Upload a floor plan first.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-6">
        {buildingButton}
        <div>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-200 shadow-[0_8px_30px_rgba(0,0,0,0.18)] backdrop-blur-xl transition hover:bg-white/10 hover:text-white"
            onClick={() => navigate(`/admin/tenants/query/${tenantId}/sites`)}
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
        </div>

        <div className={`${glassCard} p-6`}>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-blue-300">
                <Sparkles className="h-4 w-4" />
                Floor Plan Workspace
              </div>

              <h1 className="mt-3 text-3xl font-bold text-white">
                View Floor Plan
              </h1>

              <p className="mt-2 text-slate-400">
                Manage floor plans, place HVAC devices, and maintain a smart visual layout for this site.
              </p>

              <p className="mt-3 text-sm text-slate-500">
                <span className="font-medium text-slate-300">Tenant:</span> {tenantId}
                <span className="mx-2 text-slate-600">•</span>
                <span className="font-medium text-slate-300">Site:</span> {siteId}
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <div className="min-w-0 max-w-full sm:w-60">
                <label className="mb-2 block text-sm font-medium text-slate-300">
                  Floor Plan
                </label>
                <select
                  value={selectedFloorPlanId}
                  onChange={(e) => handleFloorPlanChange(e.target.value)}
                  className={inputClass}
                >
                  {floorPlans.map((plan) => {
                    const planId = plan.floorPlanId ?? plan.id ?? "";
                    return (
                      <option key={planId} value={planId} className="bg-slate-900 text-white">
                        {plan.name}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <div className="inline-flex items-center gap-2 rounded-2xl border border-emerald-400/20 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-300">
                  <CheckSquare className="h-4 w-4" />
                  Active Plan Selected
                </div>

                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm font-medium text-slate-200 transition hover:bg-white/10 hover:text-white"
                  onClick={handleOpenUpdateModal}
                >
                  <Pencil className="h-4 w-4" />
                  Update
                </button>

                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-2xl bg-rose-500/90 px-4 py-3 text-sm font-medium text-white transition hover:bg-rose-500"
                  onClick={handleOpenDeleteModal}
                >
                  <Trash2 className="h-4 w-4" />
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>

        {canReadHistory && <section className="mb-4 text-sm text-slate-200">
          <button type="button" aria-expanded={showPlacementHistory} className="rounded-lg border border-white/20 px-3 py-2"
            onClick={() => setShowPlacementHistory(value => !value)}>
            {showPlacementHistory ? "Hide historical placements" : "View historical placements"}
          </button>
          {showPlacementHistory && (placementHistory?.floorPlanId !== selectedFloorPlanId || !placementHistory
            ? <p role="status">Loading historical placements…</p>
            : placementHistory.error ? <p role="alert">{placementHistory.error}</p>
            : placementHistory.items.length ? <ul aria-label="Decommissioned equipment placements">
              {placementHistory.items.map(item => <li key={item.itemId}>
                {item.itemName} · {item.x}% × {item.y}%{item.mountingMode && ` · ${item.mountingMode.toLowerCase()} mounted`}
              </li>)}
            </ul> : <p>No decommissioned equipment placements on this floor plan.</p>)}
        </section>}
        <FloorPlanModelPanel
          audience="admin"
          scope={{ tenantId, siteId, floorPlanId: selectedFloorPlanId }}
          imageUrl={floorPlanImageUrl}
          equipment={{ placements: currentPlacements, hvacs: displayHvacs }}
          equipmentPreview={currentDrafts.length ? { placements: visiblePlacements, hvacs: displayHvacs, drafts: currentDrafts } : undefined}
          equipmentEditing={canAlign ? {
            disabled: placementControlsDisabled,
            draftIds: currentDrafts.map((item) => item.itemId),
            onChange: stagePlacement,
            onPlace: (itemId, x, y, revision) => handlePlaceItem(itemId, x, y, revision, { fromModel: true }),
            onSave: (itemId, locked) => handlePlacementSave(itemId, locked, true),
            onUnlock: (itemId) => handlePlacementSave(itemId, false),
            onDiscard: discardPlacementDraft,
            feedback: placementFeedback,
          } : undefined}
        >
          {(source, published, originalImageUrl, sourceRegistration) => <>
            <FloorPlanToolbar
              floorPlanName={selectedFloorPlan.name}
              selectedItemName={selectedItemName}
              totalHvacs={displayHvacs.length}
              placedHvacs={currentPlacements.length}
              onClearSelection={() => setSelectedItemId(null)}
            />

            {placementFeedback}

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_1fr]">
              <fieldset disabled={placementControlsDisabled} className="min-w-0">
                <FloorPlanItemsPanel
                  hvacs={displayHvacs}
                  placements={currentPlacements}
                  floorPlanId={selectedFloorPlanId}
                  sourceRevision={source?.revision}
                  onAlignItem={canAlign && source ? setSelectedItemId : undefined}
                  canRecoverStale={canAlign}
                  draftItemIds={drafts.map((item) => item.itemId)}
                  selectedItemId={selectedItemId}
                  onSelectItem={setSelectedItemId}
                  onToggleLock={handlePlacementSave}
                  onRemoveItem={handleRemoveItem}
                />
              </fieldset>

              <FloorPlanCanvas
                key={JSON.stringify([selectedFloorPlanId, originalImageUrl, source?.revision, source?.sha256])}
                imageUrl={originalImageUrl ?? floorPlanImageUrl}
                floorPlanId={selectedFloorPlanId}
                source={source}
                sourceRegistration={sourceRegistration}
                canAlign={canAlign}
                onVisualChange={handleVisualChange}
                onDiscardDraft={discardPlacementDraft}
                hvacs={displayHvacs}
                placements={visiblePlacements}
                drafts={currentDrafts}
                placementControlsDisabled={placementControlsDisabled}
                selectedItemId={selectedItemId}
                onPlaceItem={(itemId, x, y, revision, fromSidebar) =>
                  handlePlaceItem(itemId, x, y, revision, { fromSidebar, published })}
                onMoveItem={(itemId, x, y) => handleMoveItem(itemId, x, y, published)}
                onToggleLock={handlePlacementSave}
                onSaveDraft={(itemId, locked) => handlePlacementSave(itemId, locked, true)}
              />
            </div>
          </>}
        </FloorPlanModelPanel>
      </div>

      {openUpdateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
          <div className="relative w-full max-w-md overflow-hidden rounded-3xl border border-white/10 bg-slate-950/90 shadow-[0_24px_80px_rgba(0,0,0,0.45)] backdrop-blur-2xl">
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(59,130,246,0.14),transparent_26%),radial-gradient(circle_at_bottom_left,rgba(168,85,247,0.12),transparent_24%)]" />

            <div className="relative border-b border-white/10 px-6 py-5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-4">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-blue-300">
                    <ImageIcon className="h-5 w-5" />
                  </div>

                  <div>
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-blue-300">
                      <Sparkles className="h-4 w-4" />
                      Update Floor Plan
                    </div>
                    <h2 className="mt-2 text-2xl font-bold text-white">
                      Rename Plan
                    </h2>
                    <p className="mt-1 text-sm text-slate-400">
                      Change the floor plan name.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  className="rounded-2xl border border-white/10 bg-white/5 p-2 text-slate-300 transition hover:bg-white/10 hover:text-white"
                  onClick={() => {
                    if (updatingFloorPlan) return;
                    setOpenUpdateModal(false);
                    setUpdateFloorPlanError(null);
                  }}
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="relative px-6 py-5">
              <label className="mb-2 block text-sm font-medium text-slate-200">
                Floor Plan Name
              </label>
              <input
                type="text"
                value={updateName}
                onChange={(e) => setUpdateName(e.target.value)}
                className={inputClass}
                placeholder="Enter floor plan name"
              />

              {updateFloorPlanError && (
                <div className="mt-4 flex items-start gap-3 rounded-2xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{updateFloorPlanError}</span>
                </div>
              )}

              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-slate-200 transition hover:bg-white/10"
                  onClick={() => {
                    if (updatingFloorPlan) return;
                    setOpenUpdateModal(false);
                    setUpdateFloorPlanError(null);
                  }}
                >
                  Cancel
                </button>

                <button
                  type="button"
                  className="rounded-2xl bg-gradient-to-r from-blue-500 to-purple-500 px-4 py-3 font-semibold text-white transition hover:scale-[1.02] disabled:opacity-60"
                  onClick={handleConfirmUpdateFloorPlan}
                  disabled={updatingFloorPlan}
                >
                  {updatingFloorPlan ? "Updating..." : "Save Changes"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {openDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
          <div className="relative w-full max-w-md overflow-hidden rounded-3xl border border-white/10 bg-slate-950/90 shadow-[0_24px_80px_rgba(0,0,0,0.45)] backdrop-blur-2xl">
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(244,63,94,0.12),transparent_26%),radial-gradient(circle_at_bottom_left,rgba(168,85,247,0.10),transparent_24%)]" />

            <div className="relative border-b border-white/10 px-6 py-5">
              <div className="flex items-start gap-4">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-rose-500/20 bg-rose-500/10 text-rose-300">
                  <Trash2 className="h-5 w-5" />
                </div>

                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-rose-300">
                    <AlertCircle className="h-4 w-4" />
                    Delete Floor Plan
                  </div>
                  <h2 className="mt-2 text-2xl font-bold text-white">
                    Confirm Delete
                  </h2>
                  <p className="mt-1 text-sm text-slate-400">
                    This action cannot be undone.
                  </p>
                </div>
              </div>
            </div>

            <div className="relative px-6 py-5">
              <p className="text-sm text-slate-300">
                Are you sure you want to delete{" "}
                <span className="font-semibold text-white">
                  {selectedFloorPlan.name}
                </span>
                ?
              </p>

              {deleteFloorPlanError && (
                <div className="mt-4 flex items-start gap-3 rounded-2xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{deleteFloorPlanError}</span>
                </div>
              )}

              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-slate-200 transition hover:bg-white/10"
                  onClick={() => {
                    if (deletingFloorPlan) return;
                    setOpenDeleteModal(false);
                    setDeleteFloorPlanError(null);
                  }}
                >
                  Cancel
                </button>

                <button
                  type="button"
                  className="rounded-2xl bg-rose-500 px-4 py-3 font-semibold text-white transition hover:bg-rose-600 disabled:opacity-60"
                  onClick={handleConfirmDeleteFloorPlan}
                  disabled={deletingFloorPlan}
                >
                  {deletingFloorPlan ? "Deleting..." : "Delete"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
