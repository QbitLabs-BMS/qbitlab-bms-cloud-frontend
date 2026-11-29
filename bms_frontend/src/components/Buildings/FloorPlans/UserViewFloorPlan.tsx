import BackButton from "@/components/common/BackButton";
import { sitesParent } from "@/utils/siteNavigation";
/* eslint-disable @typescript-eslint/no-unused-vars */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Fan,
  Sparkles,
  Map as MapIcon,
  AlertCircle,
  CheckSquare,
  Thermometer,
} from "lucide-react";

import { BmsApi, type FloorPlanDto, type HvacDto } from "@/api/bms";
import FloorPlanModelPanel from "@/components/FloorPlan/Model/FloorPlanModelPanel";
import { BmsCard, BmsSelect } from "@/components/UI";
import { useProtectedImageUrl } from "@/hooks/useProtectedImageUrl";
import { isFailedHvac } from "@/utils/hvac.utils";

import type { FloorPlanPlacement } from "../../../types/floorplan.types";

export default function UserViewFloorPlan() {
  const { tenantId, siteId } = useParams<{ tenantId: string; siteId: string }>();
  return <SiteFloorPlan key={JSON.stringify([tenantId, siteId])} tenantId={tenantId} siteId={siteId} />;
}

function SiteFloorPlan({ tenantId, siteId }: { tenantId?: string; siteId?: string }) {
  const navigate = useNavigate();
  const loadGeneration = useRef(0);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [floorPlans, setFloorPlans] = useState<FloorPlanDto[]>([]);
  const [selectedFloorPlanId, setSelectedFloorPlanId] = useState<string | null>(
    null
  );
  const [floorPlanImageUrl, setFloorPlanImageUrl] = useState("");

  const [hvacs, setHvacs] = useState<HvacDto[]>([]);
  const [placements, setPlacements] = useState<FloorPlanPlacement[]>([]);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);

  const { resolvedImageUrl, imageLoadError, imageLoading } =
    useProtectedImageUrl(floorPlanImageUrl);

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

  async function loadData(preferredFloorPlanId?: string | null) {
    const generation = ++loadGeneration.current;
    if (!tenantId || !siteId) {
      setErrorMessage("Tenant ID or Site ID is missing in the route.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      const [plans, siteHvacs] = await Promise.all([
        BmsApi.getFloorPlansByTenantSite(tenantId, siteId),
        BmsApi.getHvacFloorPlanDetails(tenantId, siteId),
      ]);
      if (generation !== loadGeneration.current) return;

      const safePlans = Array.isArray(plans) ? plans : [];
      const safeHvacs = Array.isArray(siteHvacs) ? siteHvacs : [];

      setFloorPlans(safePlans);
      setHvacs(safeHvacs);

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
    void loadData();
    return () => { loadGeneration.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, siteId]);

  async function handleFloorPlanChange(floorPlanId: string) {
    if (!tenantId || !siteId) return;
    const generation = ++loadGeneration.current;

    setSelectedFloorPlanId(floorPlanId);
    setFloorPlanImageUrl(
      BmsApi.getFloorPlanFileUrl(tenantId, siteId, floorPlanId)
    );
    setHoveredItemId(null);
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

  function formatTemp(value?: number | null) {
    if (value == null) return "-";
    return `${value.toFixed(1)}°C`;
  }

  function formatLastSeen(value?: string) {
    if (!value) return "-";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return value;

    return date.toLocaleString();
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

  if (!selectedFloorPlanId || !selectedFloorPlan || !floorPlanImageUrl) {
    return (
      <div className="space-y-6">
        <div>
          <BackButton label={sitesParent(tenantId).label} onClick={() => navigate(sitesParent(tenantId).path)} />
        </div>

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
                Visible HVACs: {placements.length}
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

      <FloorPlanModelPanel audience="published" scope={{ tenantId, siteId, floorPlanId: selectedFloorPlanId }}>
        <BmsCard variant="section" className="p-4">
          <div
            className="relative overflow-clip rounded-3xl border border-white/10 bg-slate-950/40"
            style={{ minHeight: 600 }}
          >
            {imageLoadError ? (
              <div className="flex min-h-150 items-center justify-center p-6 text-center text-rose-300">
                <div className="flex items-center gap-3 rounded-2xl border border-rose-500/20 bg-rose-500/10 px-4 py-3">
                  <AlertCircle className="h-5 w-5" />
                  {imageLoadError}
                </div>
              </div>
            ) : resolvedImageUrl ? (
              <img
                src={resolvedImageUrl}
                alt="Floor plan"
                className="block h-auto w-full select-none object-contain"
                draggable={false}
              />
            ) : (
              <div className="flex min-h-150 items-center justify-center p-6 text-slate-400">
                {imageLoading ? "Loading floor plan..." : "No floor plan image"}
              </div>
            )}

            {resolvedImageUrl &&
              placements.map((placement) => {
                const hvac = hvacMap.get(placement.itemId);
                const failed = isFailedHvac(hvac);
                const hvacName =
                  hvac?.hvacName ??
                  hvac?.name ??
                  placement.itemName ??
                  "Unnamed HVAC";
                const detailsAboveMarker = placement.y > 50;
                const detailsOffset = `calc(${detailsAboveMarker ? 100 - placement.y : placement.y}% + 2.5rem)`;

                return (
                  <Fragment key={placement.itemId}>
                    <div
                      className="absolute -translate-x-1/2 -translate-y-1/2"
                      style={{ left: `${placement.x}%`, top: `${placement.y}%` }}
                      onMouseEnter={() => setHoveredItemId(placement.itemId)}
                      onMouseLeave={() =>
                        setHoveredItemId((previous) =>
                          previous === placement.itemId ? null : previous
                        )
                      }
                    >
                      <div
                        className={`flex min-w-35 items-center gap-2 rounded-2xl border px-3 py-2.5 shadow-2xl backdrop-blur-xl transition hover:scale-[1.02] ${
                          failed
                            ? "border-rose-500/30 bg-rose-500/10 text-rose-100"
                            : "border-cyan-400/20 bg-slate-950/75 text-white"
                        }`}
                      >
                        <div
                          className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                            failed
                              ? "bg-rose-500/10 text-rose-300"
                              : "bg-cyan-500/10 text-cyan-300"
                          }`}
                        >
                          <Fan
                            className="h-4 w-4 animate-spin"
                            style={{ animationDuration: "2s" }}
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2.5 w-2.5 rounded-full ${getStatusDotClass(
                                hvac?.status
                              )}`}
                            />

                            <p className="truncate text-xs font-semibold">
                              {hvacName}
                            </p>
                          </div>

                          <p
                            className={`truncate text-[11px] ${
                              failed ? "text-rose-200" : "text-slate-400"
                            }`}
                          >
                            {failed
                              ? "Fault detected"
                              : hvac?.deviceId || "No device ID"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {hoveredItemId === placement.itemId && hvac && (
                      <BmsCard
                        variant="section"
                        className="pointer-events-none absolute z-20 w-(--floor-details-width) overflow-hidden bg-slate-950/95 p-3 text-white shadow-[0_24px_80px_rgba(0,0,0,0.45)] [--floor-details-width:min(18rem,calc(100%_-_1rem))] [overflow-wrap:anywhere]"
                        style={{
                          left: `clamp(0.5rem, calc(${placement.x}% - var(--floor-details-width) / 2), calc(100% - var(--floor-details-width) - 0.5rem))`,
                          top: detailsAboveMarker ? undefined : detailsOffset,
                          bottom: detailsAboveMarker ? detailsOffset : undefined,
                        }}
                      >
                        <div className="mb-3 flex items-center gap-3">
                          <div
                            className={`flex h-10 w-10 items-center justify-center rounded-2xl ${
                              failed
                                ? "bg-rose-500/10 text-rose-300"
                                : "bg-cyan-500/10 text-cyan-300"
                            }`}
                          >
                            <Fan
                              className="h-5 w-5 animate-spin"
                              style={{ animationDuration: "2s" }}
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">
                              {hvac.hvacName ?? hvac.name ?? "Unnamed HVAC"}
                            </p>

                            <p className="truncate text-xs text-slate-400">
                              {hvac.deviceId || "No device ID"}
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3 text-sm">
                          <div>
                            <p className="text-xs uppercase tracking-wide text-slate-500">
                              Protocol
                            </p>
                            <p className="font-medium text-slate-200">
                              {hvac.protocol || "-"}
                            </p>
                          </div>

                          <div>
                            <p className="text-xs uppercase tracking-wide text-slate-500">
                              Unit Type
                            </p>
                            <p className="font-medium text-slate-200">
                              {hvac.unitType || "-"}
                            </p>
                          </div>

                          <div>
                            <p className="text-xs uppercase tracking-wide text-slate-500">
                              Status
                            </p>
                            <p
                              className={`font-medium ${
                                failed ? "text-rose-300" : "text-slate-200"
                              }`}
                            >
                              {hvac.status || "-"}
                            </p>
                          </div>

                          <div>
                            <p className="inline-flex items-center gap-1 text-xs uppercase tracking-wide text-slate-500">
                              <Thermometer className="h-3.5 w-3.5" />
                              Temperature
                            </p>
                            <p className="font-medium text-slate-200">
                              {formatTemp(hvac.temperature)}
                            </p>
                          </div>

                          <div className="col-span-2">
                            <p className="text-xs uppercase tracking-wide text-slate-500">
                              Last Seen
                            </p>
                            <p className="font-medium text-slate-200">
                              {formatLastSeen(hvac.lastSeenAt)}
                            </p>
                          </div>
                        </div>
                      </BmsCard>
                    )}
                  </Fragment>
                );
              })}
          </div>
        </BmsCard>
      </FloorPlanModelPanel>
    </div>
  );
}
