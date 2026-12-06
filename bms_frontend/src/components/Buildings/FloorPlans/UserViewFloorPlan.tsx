import BuildingWorkspace from "@/components/FloorPlan/BuildingWorkspace";
import { actionClass } from "@/components/FloorPlan/FloorPlanUploadValidation";
import { lifecycleStatusLabel, mergeFloorPlanHvacs, useHvacLifecycleRefresh, withoutLiveReadings } from "@/utils/hvacLifecycle";
import EquipmentIcon from "@/components/Equipment/EquipmentIcon";
import EquipmentDetails from "@/components/Equipment/EquipmentDetails";
import { isAlignedPlacement } from "@/components/Equipment/equipmentPlacement";
import RegisteredPlan from "@/components/FloorPlan/Model/RegisteredPlan";
import { equipmentSubtype } from "@/utils/hvacEquipment";
import BackButton from "@/components/common/BackButton";
import { sitesParent } from "@/utils/siteNavigation";
/* eslint-disable @typescript-eslint/no-unused-vars */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Sparkles,
  Map as MapIcon,
  AlertCircle,
  CheckSquare,
} from "lucide-react";

import { BmsApi, type FloorPlanDto, type HvacDto } from "@/api/bms";
import FloorPlanModelPanel from "@/components/FloorPlan/Model/FloorPlanModelPanel";
import type { BuildingScene } from "@/components/FloorPlan/Model/geometry";
import { useFloorPlanImage, type SourceRegistration } from "@/components/FloorPlan/Model/useFloorPlanModel";
import { BmsCard, BmsSelect } from "@/components/UI";
import { isFailedHvac } from "@/utils/hvac.utils";

import type { FloorPlanPlacement } from "@/components/FloorPlan/types/floorplan.types";

export default function UserViewFloorPlan({ workspace = false }: { workspace?: boolean }) {
  const { tenantId, siteId } = useParams<{ tenantId: string; siteId: string }>();
  return <SiteFloorPlan key={JSON.stringify([tenantId, siteId])} tenantId={tenantId} siteId={siteId} workspace={workspace} />;
}

function SiteFloorPlan({ tenantId, siteId, workspace }: { tenantId?: string; siteId?: string; workspace: boolean }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const preferredPlanId = searchParams.get("floorPlanId");
  const [showBuilding, setShowBuilding] = useState(workspace);
  const loadGeneration = useRef(0);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [floorPlans, setFloorPlans] = useState<FloorPlanDto[]>([]);
  const [selectedFloorPlanId, setSelectedFloorPlanId] = useState<string | null>(
    null
  );
  const [floorPlanImageUrl, setFloorPlanImageUrl] = useState("");

  const [hvacs, setHvacs] = useState<HvacDto[]>([]);
  const [savedPlacements, setPlacements] = useState<FloorPlanPlacement[]>([]);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const selectedFloorPlan = useMemo(() => {
    return (
      floorPlans.find(
        (plan) => (plan.floorPlanId ?? plan.id ?? "") === selectedFloorPlanId
      ) ?? null
    );
  }, [floorPlans, selectedFloorPlanId]);

  const hvacMap = useMemo(() => {
    return new Map<string, HvacDto>(hvacs.map((hvac) => [hvac.hvacId ?? "", hvac]));
  }, [hvacs]);

  const placements = savedPlacements.filter(item => hvacMap.has(item.itemId));

  async function loadData(preferredFloorPlanId?: string | null, background = false) {
    const generation = ++loadGeneration.current;
    if (!tenantId || !siteId) {
      setErrorMessage("Tenant ID or Site ID is missing in the route.");
      setLoading(false);
      return;
    }

    if (!background) setLoading(true);
    setErrorMessage(null);

    try {
      const [plans, details, listed] = await Promise.all([
        BmsApi.getFloorPlansByTenantSite(tenantId, siteId),
        BmsApi.getHvacFloorPlanDetails(tenantId, siteId).catch(() => []),
        BmsApi.getHvacsByTenantSite(tenantId, siteId, false, false),
      ]);
      if (generation !== loadGeneration.current) return;

      const safePlans = Array.isArray(plans) ? plans : [];
      setFloorPlans(safePlans);
      setHvacs(mergeFloorPlanHvacs(Array.isArray(listed) ? listed : [], Array.isArray(details) ? details : [], tenantId, siteId));

      if (safePlans.length === 0) {
        setSelectedFloorPlanId(null);
        setFloorPlanImageUrl("");
        setPlacements([]);
        return;
      }

      const preferred = preferredFloorPlanId
        ? safePlans.find(
            (plan) =>
              (plan.floorPlanId ?? plan.id ?? "") === preferredFloorPlanId
          )
        : undefined;

      const targetPlan = preferred ?? safePlans[0];
      const targetPlanId = targetPlan?.floorPlanId ?? targetPlan?.id ?? "";

      if (!targetPlanId) {
        setErrorMessage("Selected floor plan does not contain an id.");
        setSelectedFloorPlanId(null);
        setFloorPlanImageUrl("");
        setPlacements([]);
        return;
      }

      setSelectedFloorPlanId(targetPlanId);
      setFloorPlanImageUrl(
        BmsApi.getFloorPlanFileUrl(tenantId, siteId, targetPlanId)
      );

      const placementData = await BmsApi.getFloorPlanPlacements(
        tenantId,
        siteId,
        targetPlanId
      );

      if (generation !== loadGeneration.current) return;
      setPlacements(Array.isArray(placementData) ? placementData : []);
    } catch (error) {
      if (generation !== loadGeneration.current) return;
      console.error(error);
      setErrorMessage("Failed to load floor plans or HVACs.");
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadData(preferredPlanId);
    return () => { loadGeneration.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, siteId, preferredPlanId]);

  useHvacLifecycleRefresh(change => {
    const changed = new Set(change.hvacIds);
    setHvacs(current => current.flatMap(hvac => {
      if (!changed.has(hvac.hvacId)) return [hvac];
      return change.status === "INACTIVE"
        ? [{ ...withoutLiveReadings(hvac), lifecycleStatus: "INACTIVE", status: "INACTIVE" }]
        : [];
    }));
    void loadData(selectedFloorPlanId, Boolean(selectedFloorPlanId));
  }, tenantId, siteId);

  async function handleFloorPlanChange(floorPlanId: string) {
    if (!tenantId || !siteId) return;
    const generation = ++loadGeneration.current;

    setSelectedFloorPlanId(floorPlanId);
    setFloorPlanImageUrl(
      BmsApi.getFloorPlanFileUrl(tenantId, siteId, floorPlanId)
    );
    setHoveredItemId(null);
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

  function renderMarker(placement: FloorPlanPlacement) {
    const hvac = hvacMap.get(placement.itemId);
    const inactive = hvac?.lifecycleStatus === "INACTIVE";
    const failed = !inactive && isFailedHvac(hvac);
    const name = hvac?.hvacName ?? hvac?.name ?? placement.itemName;
    const above = placement.y > 50;
    const offset = `calc(${above ? 100 - placement.y : placement.y}% + 2rem)`;
    const selected = selectedItemId === placement.itemId;

    return (
      <Fragment key={placement.itemId}>
        <button type="button" aria-label={name} aria-expanded={selected || hoveredItemId === placement.itemId}
          onMouseEnter={() => setHoveredItemId(placement.itemId)}
          onMouseLeave={() => setHoveredItemId((id) => id === placement.itemId ? null : id)}
          onClick={() => setSelectedItemId((id) => id === placement.itemId ? null : placement.itemId)}
          className={`absolute flex max-w-[45%] -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-xl border px-2 py-1.5 text-left text-white shadow-xl ${failed ? "border-rose-500/40 bg-slate-950 text-rose-200" : "border-cyan-400/25 bg-slate-950/90"}`}
          style={{ left: `${placement.x}%`, top: `${placement.y}%` }}>
          <EquipmentIcon subtype={equipmentSubtype(hvac)} rotation={placement.rotationDegrees ?? 0} className="size-6 shrink-0 text-cyan-300" />
          <span className={`size-2 shrink-0 rounded-full ${getStatusDotClass(hvac?.status)}`} />
          <span className="truncate text-xs font-semibold">{name}{inactive && ` · ${lifecycleStatusLabel("INACTIVE")}`}</span>
        </button>
        {(selected || (!selectedItemId && hoveredItemId === placement.itemId)) && (
          <BmsCard variant="section" className="pointer-events-none absolute z-20 w-(--floor-details-width) bg-slate-950/95 p-3 [--floor-details-width:min(18rem,calc(100%_-_1rem))]"
            style={{
              left: `clamp(0.5rem, calc(${placement.x}% - var(--floor-details-width) / 2), calc(100% - var(--floor-details-width) - 0.5rem))`,
              top: above ? undefined : offset,
              bottom: above ? offset : undefined,
            }}>
            <EquipmentDetails hvac={hvac} name={name} />
          </BmsCard>
        )}
      </Fragment>
    );
  }

  if (showBuilding && tenantId && siteId) return (
    <div className="space-y-4">
      <BackButton label={sitesParent(tenantId).label} onClick={() => navigate(sitesParent(tenantId).path)} />
      <BuildingWorkspace scope={{ tenantId, siteId }} administrator={false} selectedPlanId={selectedFloorPlanId}
        hvacs={hvacs} onOpenFloor={id => {
          setShowBuilding(false);
          void loadData(id);
        }} />
    </div>
  );

  if (loading) {
    return (
      <BmsCard variant="section" className="p-6 text-slate-300">
        Loading floor plans...
      </BmsCard>
    );
  }

  if (errorMessage) {
    return (
      <BmsCard
        variant="section"
        className="border-rose-500/20 bg-rose-500/10 p-6 text-rose-300"
      >
        {errorMessage}
      </BmsCard>
    );
  }

  if (!tenantId || !siteId) {
    return (
      <BmsCard
        variant="section"
        className="border-rose-500/20 bg-rose-500/10 p-6 text-rose-300"
      >
        Tenant ID or Site ID is missing in the route.
      </BmsCard>
    );
  }

  const buildingButton = (
    <button type="button" className={actionClass} onClick={() => setShowBuilding(true)}>Live Building View</button>
  );


  if (!selectedFloorPlanId || !selectedFloorPlan || !floorPlanImageUrl) {
    return (
      <div className="space-y-6">
        <div>
          <BackButton label={sitesParent(tenantId).label} onClick={() => navigate(sitesParent(tenantId).path)} />
        </div>

        {buildingButton}
        <BmsCard variant="section" className="p-6">
          <h1 className="text-3xl font-bold text-white">View Floor Plan</h1>
          <p className="mt-2 text-slate-400">
            No floor plan found for this site.
          </p>
        </BmsCard>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {buildingButton}
      <div>
        <BackButton label={sitesParent(tenantId).label} onClick={() => navigate(sitesParent(tenantId).path)} />
      </div>

      <BmsCard
        variant="section"
        className="overflow-hidden bg-[linear-gradient(135deg,rgba(2,6,23,0.96),rgba(15,23,42,0.94),rgba(30,41,59,0.94))] p-6 text-white"
      >
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-blue-300">
              <Sparkles className="h-4 w-4" />
              Floor Plans
            </div>

            <h1 className="mt-3 text-3xl font-bold">Site Floor Plan</h1>

            <p className="mt-2 text-sm text-slate-300">
              Hover over an HVAC marker to inspect equipment details.
            </p>

            <div className="mt-4 flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-2 rounded-full border border-cyan-400/20 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300">
                <MapIcon className="h-3.5 w-3.5" />
                {selectedFloorPlan.name ?? "Floor Plan"}
              </span>

              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300">
                <CheckSquare className="h-3.5 w-3.5" />
                Placed HVACs: {placements.length}
              </span>
            </div>
          </div>

          <label className="flex min-w-0 max-w-full flex-wrap items-center gap-3 text-sm font-medium text-slate-300">
            Floor Plan

            <BmsSelect
              value={selectedFloorPlanId}
              onChange={(event) => void handleFloorPlanChange(event.target.value)}
              wrapperClassName="min-w-0 max-w-full sm:w-56"
            >
              {floorPlans.map((plan) => {
                const planId = plan.floorPlanId ?? plan.id ?? "";

                return (
                  <option
                    key={planId}
                    value={planId}
                    className="bg-slate-900 text-white"
                  >
                    {plan.name}
                  </option>
                );
              })}
            </BmsSelect>
          </label>
        </div>
      </BmsCard>

      <FloorPlanModelPanel audience="published" scope={{ tenantId, siteId, floorPlanId: selectedFloorPlanId }}
        equipment={{ placements, hvacs }}>
        {(source, _published, imageUrl, registration) => (
          <ReadOnlyPlanImage key={JSON.stringify([imageUrl ?? floorPlanImageUrl, source?.revision, source?.sha256])}
            imageUrl={imageUrl ?? floorPlanImageUrl}
            source={source} registration={registration} placements={placements} hvacMap={hvacMap}
            renderMarker={renderMarker} />
        )}
      </FloorPlanModelPanel>
    </div>
  );
}

function ReadOnlyPlanImage({ imageUrl, source, registration, placements, hvacMap, renderMarker }: {
  imageUrl: string;
  source: BuildingScene["source"];
  registration: SourceRegistration;
  placements: FloorPlanPlacement[];
  hvacMap: Map<string, HvacDto>;
  renderMarker: (placement: FloorPlanPlacement) => ReactNode;
}) {
  const originalImage = registration === "verified" && !!source;
  const { resolvedImageUrl, imageLoadError, imageLoading, verifiedRaster, verificationError } =
    useFloorPlanImage(imageUrl, originalImage ? source.sha256 : undefined);
  const [verifiedPlanKey, setVerifiedPlanKey] = useState<string>();
  const sourceKey = source && JSON.stringify([imageUrl, resolvedImageUrl, source.revision, source.sha256, source.width, source.height]);
  const sourceReady = sourceKey !== undefined && sourceKey === verifiedPlanKey && !imageLoadError && !verificationError;
  const unaligned = placements.filter((item) => !sourceReady || !isAlignedPlacement(item, source?.revision));
  const wrapper = (
    <div className="relative overflow-clip rounded-3xl border border-white/10 bg-slate-950/40" style={{ minHeight: 600 }}>
      {imageLoadError ? (
        <div className="flex min-h-150 items-center justify-center gap-2 p-6 text-rose-300">
          <AlertCircle className="size-5" />{imageLoadError}
        </div>
      ) : resolvedImageUrl ? (
        <img src={resolvedImageUrl} alt="Floor plan" className="block h-auto w-full select-none object-contain" draggable={false} />
      ) : (
        <div className="flex min-h-150 items-center justify-center p-6 text-slate-400">
          {imageLoading ? "Loading floor plan..." : "No floor plan image"}
        </div>
      )}
    </div>
  );
  return (
    <div className={`grid min-w-0 gap-4 ${unaligned.length > 0 ? "xl:grid-cols-[minmax(0,1fr)_minmax(14rem,20rem)]" : ""}`}>
      <BmsCard variant="section" className="min-w-0 space-y-3 p-4">
        {!sourceReady && <p className="text-sm text-amber-200">
          {source
            ? "Equipment positions require the original floor plan image to pass verification."
            : registration === "loading" ? "Checking the registered source image…"
              : registration === "missing" ? "Verified placement is unavailable because this plan has no registered source image."
                : "The registered source image could not be verified."}
        </p>}
        {source ? <RegisteredPlan key={sourceKey}
          resolvedImageUrl={originalImage ? null : resolvedImageUrl} imageLoadError={imageLoadError ?? verificationError}
          verifiedRaster={verifiedRaster} source={source}
          onReady={(ready) => setVerifiedPlanKey(ready ? sourceKey : undefined)}
          fallback={resolvedImageUrl && wrapper}>
          {(ready) => ready && placements.filter((item) => isAlignedPlacement(item, source.revision)).map(renderMarker)}
        </RegisteredPlan> : wrapper}
      </BmsCard>
      {unaligned.length > 0 && (
        <aside aria-label="Equipment sidebar" className="min-w-0 xl:col-start-2">
          <BmsCard variant="section" className="space-y-3 p-4">
            <h2 className="font-semibold text-white">Unaligned equipment</h2>
            <ul className="space-y-3">
              {unaligned.map((item) => {
                const hvac = hvacMap.get(item.itemId);
                return (
                  <li key={item.itemId} className="space-y-2 rounded-xl border border-white/10 p-3">
                    <div className="flex items-center gap-2">
                      <EquipmentIcon subtype={equipmentSubtype(hvac)} className="size-5 shrink-0 text-cyan-300" />
                      <span className="min-w-0 break-words text-sm font-medium text-white">{hvac?.hvacName ?? hvac?.name ?? item.itemName}</span>
                    </div>
                    <p className="text-xs text-slate-400">
                      X: {item.x.toFixed(1)}% · Y: {item.y.toFixed(1)}% · {item.locked ? "Locked" : "Unlocked"}
                      {item.rotationDegrees != null && ` · ${item.rotationDegrees}°`}
                      {item.mountingElevationMeters != null && ` · ${item.mountingElevationMeters} m`}
                    </p>
                  </li>
                );
              })}
            </ul>
          </BmsCard>
        </aside>
      )}
    </div>
  );
}
