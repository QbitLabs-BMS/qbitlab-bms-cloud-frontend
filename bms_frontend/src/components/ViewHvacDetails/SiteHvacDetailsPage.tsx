import { lifecycleStatusLabel, useHvacLifecycleRefresh, withoutLiveReadings } from "@/utils/hvacLifecycle";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Fan,
  Sparkles,
  Activity,
} from "lucide-react";
import { motion } from "framer-motion";
import { useInView } from "react-intersection-observer";

import HvacCommandPanel from "@/components/Hvac/HvacCommandPanel";
import HvacWsTable from "./HvacWsTable";
import HvacMaintenanceNotesPanel from "@/components/Maintenance/HvacMaintenanceNotesPanel";
import HvacAiInsightPanel from "@/components/Hvac/HvacAiInsightPanel";
import { BmsApi, type CurrentUserDto, type HvacDto } from "@/api/bms";
import { BmsButton, BmsEntityCard } from "@/components/UI";
import BackButton from "@/components/common/BackButton";
import { hasNavigationRole, sitesParent } from "@/utils/siteNavigation";

type LocationState = {
  siteName?: string;
};

type UserRole =
  | "ADMIN"
  | "BMS_ADMIN"
  | "TECHNICIAN"
  | "FACILITY_MANAGER"
  | "SITE_MANAGER";

type ViewportRevealProps = {
  children: ReactNode;
  className?: string;
  delay?: number;
};

/**
 * Small viewport animation wrapper.
 *
 * Important:
 * - triggerOnce is true to prevent scroll jumping.
 * - Do not use this wrapper for long interactive panels such as Maintenance History.
 */
function ViewportReveal({
  children,
  className = "",
  delay = 0,
}: ViewportRevealProps) {
  const { ref, inView } = useInView({
    threshold: 0.05,
    triggerOnce: true,
    rootMargin: "120px 0px",
  });

  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: 18 }}
      animate={inView ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 }}
      transition={{
        duration: 0.32,
        delay,
        ease: "easeOut",
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

function normalizeRole(role: string): string {
  return role.startsWith("ROLE_") ? role.replace("ROLE_", "") : role;
}

export default function SiteHvacDetailsPage() {
  const { tenantId, siteId } = useParams();
  return <ScopedSiteHvacDetails key={JSON.stringify([tenantId, siteId])} tenantId={tenantId} siteId={siteId} />;
}

function ScopedSiteHvacDetails({ tenantId, siteId }: { tenantId?: string; siteId?: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedHvacId = searchParams.get("hvacId") || undefined;

  const historyView = searchParams.get("history") === "true";
  const [assets, setAssets] = useState<{ historyView: boolean; records: HvacDto[]; failed?: boolean } | null>(null);
  const displayedAssets = assets?.historyView === historyView ? assets.records : [];
  const historicalAsset = historyView ? displayedAssets.find(hvac => hvac.hvacId === requestedHvacId) : undefined;

  const [lifecycleRevision, refreshLifecycle] = useState(0);
  useHvacLifecycleRefresh(() => {
    setAssets(null);
    setSelection(null);
    refreshLifecycle(revision => revision + 1);
  }, tenantId, siteId);

  useEffect(() => {
    if (!tenantId || !siteId) return;
    let cancelled = false;
    setAssets(null);
    const request = BmsApi.getHvacsByTenantSite(tenantId, siteId, historyView, false);
    void request.then(records => {
      if (!cancelled) setAssets({ historyView, records: records.filter(hvac =>
        Boolean(hvac.hvacId) && (!hvac.tenantId || hvac.tenantId === tenantId) &&
        (!hvac.siteId || hvac.siteId === siteId) &&
        (historyView ? hvac.lifecycleStatus === "DECOMMISSIONED" : hvac.lifecycleStatus !== "DECOMMISSIONED")
      ) });
    }).catch(() => {
      if (!cancelled) setAssets({ historyView, records: [], failed: true });
    });
    return () => { cancelled = true; };
  }, [tenantId, siteId, historyView, lifecycleRevision]);

  function showHistory(show: boolean) {
    setSelection(null);
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("hvacId");
      if (show) next.set("history", "true");
      else next.delete("history");
      return next;
    }, { state: location.state });
  }

  const state = location.state as LocationState | null;
  const siteName = state?.siteName || "Selected Site";

  const [selection, setSelection] = useState<{ tenantId?: string; siteId?: string; hvac: HvacDto } | null>(null);
  const listedSelection = displayedAssets.find(hvac => hvac.hvacId === (requestedHvacId ?? selection?.hvac.hvacId));
  const selectedHvac = historyView ? historicalAsset ?? null : listedSelection
    ? listedSelection.lifecycleStatus === "ACTIVE"
      ? { ...listedSelection, ...(selection?.hvac.hvacId === listedSelection.hvacId ? selection.hvac : {}),
          lifecycleStatus: listedSelection.lifecycleStatus }
      : withoutLiveReadings(listedSelection)
    : null;

  function selectHvac(hvac: HvacDto) {
    if (!historyView) setSelection({ tenantId, siteId, hvac });
    if (hvac.hvacId && hvac.hvacId !== requestedHvacId) {
      setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        next.set("hvacId", hvac.hvacId);
        return next;
      }, { replace: true, state: location.state });
    }
  }
  const [currentUser, setCurrentUser] = useState<CurrentUserDto | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [edgeControllerId, setEdgeControllerId] = useState<string>("");
  const [edgeError, setEdgeError] = useState<string | null>(null);
  const [edgeLoading, setEdgeLoading] = useState<boolean>(true);

  /**
   * Loads the current logged-in user once when this page opens.
   *
   * Used for:
   * - Maintenance review button visibility
   * - Technician name placeholder
   * - Admin-only Edge Controller button visibility
   * - Continuous Commissioning permissions
   */
  useEffect(() => {
    BmsApi.getCurrentUser()
      .then(setCurrentUser)
      .catch(() => setCurrentUser(null));
  }, []);

  /**
   * Loads the readable edge assignment for the selected tenant/site.
   *
   * The WebSocket HVAC table needs edgeControllerId for live telemetry.
   *
   * Important:
   * - We do NOT render HvacCommandPanel here.
   * - This prevents duplicate command panels and duplicate recent-command loading.
   */
  useEffect(() => {
    if (!tenantId || !siteId) {
      return;
    }

    const tenantIdValue = tenantId;
    const siteIdValue = siteId;

    let cancelled = false;

    async function loadEdgeAssignment() {
      try {
        setEdgeLoading(true);
        setEdgeError(null);

        const assignment = await BmsApi.getReadableSiteEdgeAssignment(
          tenantIdValue,
          siteIdValue
        );

        if (!cancelled) {
          setEdgeControllerId(assignment.edgeControllerId);
        }
      } catch (error: any) {
        console.error("Failed to load readable edge assignment", error);

        if (!cancelled) {
          setEdgeControllerId("");

          setEdgeError(
            error?.response?.data?.message ||
              error?.response?.data?.error ||
              error?.message ||
              "No edge controller assigned to this site."
          );
        }
      } finally {
        if (!cancelled) {
          setEdgeLoading(false);
        }
      }
    }

    void loadEdgeAssignment();

    return () => {
      cancelled = true;
    };
  }, [tenantId, siteId]);

  const currentUserRoles = useMemo(() => {
    return (currentUser?.roles ?? []).map(normalizeRole);
  }, [currentUser?.roles]);

  const currentUserRole = currentUserRoles.find((role) =>
    [
      "ADMIN",
      "BMS_ADMIN",
      "TECHNICIAN",
      "FACILITY_MANAGER",
      "SITE_MANAGER",
    ].includes(role)
  ) as UserRole | undefined;

  const currentUserName =
    currentUser?.name ||
    currentUser?.username ||
    currentUser?.email ||
    "";

  const canManageEdgeController = hasNavigationRole("ROOT_ADMIN", "ADMIN", "BMS_ADMIN");
  const canViewContinuousCommissioning = hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER", "TECHNICIAN");

  function handleFailureResolved() {
    /*
     * Reloads the HVAC WebSocket/table area after a failure is marked resolved.
     * This makes the selected HVAC fault state refresh without manually reloading page.
     */
    setReloadKey((prev) => prev + 1);
  }

  if (!tenantId || !siteId) {
    return (
      <div className="min-h-screen bg-slate-950 p-6">
        <div className="rounded-3xl border border-rose-500/20 bg-rose-500/10 p-6 text-rose-300">
          <p className="font-medium">Missing tenantId or siteId.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl">
      <div className="w-full min-w-0 max-w-full space-y-6 overflow-x-hidden">

        {/* ================= Back Button ================= */}

        <ViewportReveal>
          <BackButton label={sitesParent(tenantId, true).label} onClick={() => navigate(sitesParent(tenantId, true).path)} />
        </ViewportReveal>

        {/* ================= Hero ================= */}

        <ViewportReveal delay={0.05}>
          <div className="w-full min-w-0 overflow-hidden rounded-3xl border border-white/10 bg-[linear-gradient(135deg,rgba(2,6,23,0.96),rgba(15,23,42,0.94),rgba(30,41,59,0.94))] p-4 text-white shadow-[0_12px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl sm:p-6">
            <div className="flex min-w-0 flex-wrap items-end justify-between gap-5">

              <div className="min-w-0 flex-[1_1_24rem] [overflow-wrap:anywhere]">
                <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-blue-300">
                  <Sparkles className="h-4 w-4 shrink-0" />
                  {historyView ? "HVAC History" : "Live HVAC Monitoring"}
                </div>

                <h1 className="mt-3 flex items-center gap-3 text-2xl font-bold sm:text-3xl">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-cyan-300">
                    <Fan className="h-6 w-6" />
                  </span>

                  HVAC Details
                </h1>

                <p className="mt-2 text-sm text-slate-300">
                  {siteName} · Site HVAC details
                </p>

                <dl className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <div className="flex min-w-0 flex-wrap gap-x-1">
                    <dt className="text-slate-400">Tenant:</dt>
                    <dd className="min-w-0 text-slate-300">{tenantId}</dd>
                  </div>
                  <div className="flex min-w-0 flex-wrap gap-x-1">
                    <dt className="text-slate-400">Site:</dt>
                    <dd className="min-w-0 text-slate-300">{siteId}</dd>
                  </div>
                </dl>
              </div>

              {/* ================= Site Actions ================= */}

              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">

                {canManageEdgeController && (
                  <button
                    type="button"
                    onClick={() =>
                      navigate(
                        `/admin/tenants/${tenantId}/sites/${siteId}/edge-controller`
                      )
                    }
                    className="min-h-11 rounded-2xl border border-cyan-300/20 bg-cyan-300/10 px-4 py-2.5 text-sm font-medium text-cyan-100 transition hover:bg-cyan-300/20"
                  >
                    Edge Controller
                  </button>
                )}

                {hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER") && (
                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      `/admin/tenants/${tenantId}/sites/${siteId}/reports/command-audit`
                    )
                  }
                  className="min-h-11 rounded-2xl border border-amber-300/20 bg-amber-400/10 px-4 py-2.5 text-sm font-medium text-amber-100 transition hover:bg-amber-400/20"
                >
                  Command Audit
                </button>
                )}

                {canViewContinuousCommissioning && (
                  <button
                    type="button"
                    onClick={() =>
                      navigate(
                        `/tenants/${tenantId}/sites/${siteId}/continuous-commissioning`
                      )
                    }
                    className="inline-flex min-h-11 items-center gap-2 rounded-2xl border border-violet-300/20 bg-violet-400/10 px-4 py-2.5 text-sm font-medium text-violet-100 transition hover:bg-violet-400/20"
                  >
                    <Activity className="h-4 w-4 shrink-0" />
                    Continuous Commissioning
                  </button>
                )}

                <div className="flex min-h-11 items-center rounded-2xl border border-cyan-400/20 bg-cyan-500/10 px-4 py-2.5 text-sm font-medium text-cyan-300">
                  {historyView ? "Historical equipment" : "Real-time telemetry view"}
                </div>
              </div>
            </div>
          </div>
        </ViewportReveal>

        <section aria-label={historyView ? "Decommissioned HVACs" : "Site HVACs"} className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold text-slate-100">{historyView ? "Decommissioned HVACs" : "Site HVACs"}</h2>
            <BmsButton variant="secondary" onClick={() => showHistory(!historyView)}>
              {historyView ? "Show current equipment" : "Show decommissioned HVACs"}
            </BmsButton>
          </div>
          {assets?.failed && <p role="status" className="text-amber-100">Equipment records are unavailable for this site.</p>}
          {historyView && assets && !assets.failed && !displayedAssets.length && (
            <p className="text-slate-300">No decommissioned HVACs found.</p>
          )}
          {displayedAssets.length > 0 && <div className="bms-entity-grid">
            {displayedAssets.map(hvac => (
              <BmsEntityCard
                key={hvac.hvacId}
                eyebrow="HVAC"
                title={hvac.hvacName ?? hvac.unitName ?? hvac.name ?? "Unnamed HVAC"}
                icon={<Fan className="h-5 w-5" />}
                entityId={hvac.hvacId}
                statusLabel={lifecycleStatusLabel(hvac.lifecycleStatus)}
                status={hvac.lifecycleStatus === "ACTIVE" ? "active" : hvac.lifecycleStatus === "INACTIVE" ? "inactive" : "neutral"}
                className={hvac.hvacId === requestedHvacId ? "ring-2 ring-cyan-300" : undefined}
                meta={<>{hvac.protocol && <p>Protocol: {hvac.protocol}</p>}{hvac.unitType && <p>Unit type: {hvac.unitType}</p>}</>}
                actions={[{
                  label: historyView ? "Historical Details" : "Monitoring & Details",
                  variant: "primary",
                  onClick: () => selectHvac(hvac),
                }]}
              />
            ))}
          </div>}
        </section>

        {historicalAsset && (
          <HvacCommandPanel tenantId={tenantId} siteId={siteId} edgeControllerId=""
            selectedHvac={historicalAsset} historyOnly />
        )}

        {/* ================= Edge Loading ================= */}

        {!historyView && edgeLoading && (
          <ViewportReveal>
            <div className="rounded-3xl border border-white/10 bg-white/5 p-5 text-slate-300">
              Loading edge controller assignment...
            </div>
          </ViewportReveal>
        )}

        {/* ================= Edge Error ================= */}

        {!historyView && edgeError && (
          <ViewportReveal>
            <div className="rounded-3xl border border-amber-400/20 bg-amber-500/10 p-5 text-amber-100">
              <p className="font-medium">
                Edge controller assignment missing
              </p>

              <p className="mt-1 text-sm text-amber-200/80">
                {edgeError}
              </p>
            </div>
          </ViewportReveal>
        )}

        {/* ================= HVAC Live Table ================= */}

        {!historyView && !edgeLoading && edgeControllerId && (
          <ViewportReveal delay={0.08}>
            <div className="min-w-0 max-w-full overflow-x-hidden">
              <HvacWsTable
                key={`${edgeControllerId}/${reloadKey}`}
                tenantId={tenantId}
                siteId={siteId}
                edgeControllerId={edgeControllerId}
                onSelectHvac={selectHvac}
                selectedHvacId={requestedHvacId ?? selectedHvac?.hvacId}
              />
            </div>
          </ViewportReveal>
        )}

        {!historyView && !edgeLoading && !edgeControllerId && !edgeError && (
          <ViewportReveal>
            <div className="rounded-3xl border border-amber-400/20 bg-amber-500/10 p-5 text-amber-100">
              <p className="font-medium">
                No edge controller assigned
              </p>

              <p className="mt-1 text-sm text-amber-200/80">
                Assign an edge controller before opening live HVAC details.
              </p>
            </div>
          </ViewportReveal>
        )}

        {/* ================= Selected HVAC ================= */}

        {selectedHvac ? (
          <div className="min-w-0 max-w-full space-y-6 overflow-x-hidden">

            {/* ================= Component Faults ================= */}

            <ViewportReveal delay={0.03}>
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-amber-300/15 bg-amber-400/5 p-5 backdrop-blur-xl">

                <div>
                  <p className="text-sm font-semibold text-slate-100">
                    {selectedHvac.unitName || "Selected HVAC"}
                  </p>

                  <p className="mt-1 text-xs text-slate-400">
                    View active and resolved component-level fault alarms for
                    this HVAC.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3" aria-label="Selected HVAC actions">
                  {selectedHvac.hvacId && <>
                    {hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER", "TECHNICIAN") && (
                      <BmsButton variant="warning" onClick={() => navigate(
                        `/tenants/${tenantId}/sites/${siteId}/hvacs/${selectedHvac.hvacId}/fault-alarms?returnTo=${encodeURIComponent(`/user/tenants/${tenantId}/sites/${siteId}/hvacs?hvacId=${encodeURIComponent(selectedHvac.hvacId)}`)}`
                      )}><AlertTriangle className="h-4 w-4" />Component Faults</BmsButton>
                    )}
                    {!historyView && hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER") && (
                      <BmsButton variant="secondary" onClick={() => navigate(
                        `/tenants/${tenantId}/sites/${siteId}/hvacs/${selectedHvac.hvacId}/fault-mapping?externalDeviceId=${encodeURIComponent(selectedHvac.externalDeviceId ?? selectedHvac.deviceId ?? "")}&returnTo=${encodeURIComponent(`/user/tenants/${tenantId}/sites/${siteId}/hvacs?hvacId=${encodeURIComponent(selectedHvac.hvacId)}`)}`
                      )}>Fault Mapping</BmsButton>
                    )}
                    {!historyView && hasNavigationRole("ADMIN", "BMS_ADMIN") && (
                      <BmsButton variant="secondary" onClick={() => navigate(
                        `/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs?hvacId=${encodeURIComponent(selectedHvac.hvacId)}`
                      )}>HVAC Configuration</BmsButton>
                    )}
                  </>}
                </div>
              </div>
            </ViewportReveal>

            {/* ================= AI Insight ================= */}

            {selectedHvac.lifecycleStatus === "ACTIVE" && <ViewportReveal delay={0.05}>
              <div className="min-w-0 max-w-full overflow-x-hidden">
                <HvacAiInsightPanel
                  tenantId={tenantId}
                  siteId={siteId}
                  hvacId={selectedHvac.hvacId}
                />
              </div>
            </ViewportReveal>}

            {/*
             * Maintenance Workflow is intentionally NOT wrapped in ViewportReveal.
             *
             * It contains filters, note cards, and a fixed drawer.
             * Wrapping long interactive panels in scroll animations can cause
             * jumpy UX.
             */}

            {/* ================= Maintenance Workflow ================= */}

            <div className="min-w-0 max-w-full overflow-x-hidden">
              <HvacMaintenanceNotesPanel
                tenantId={tenantId}
                siteId={siteId}
                externalDeviceId={selectedHvac.externalDeviceId ?? selectedHvac.deviceId ?? ""}
                unitName={selectedHvac.unitName ?? selectedHvac.hvacName}
                temperature={selectedHvac.temperature}
                setpoint={selectedHvac.setpoint}
                fanSpeed={
                  selectedHvac.fanSpeed != null
                    ? String(selectedHvac.fanSpeed)
                    : null
                }
                flowRate={selectedHvac.flowRate}
                fault={selectedHvac.fault}
                currentUserRole={currentUserRole}
                currentUserRoles={currentUserRoles}
                currentUserName={currentUserName}
                onFailureResolved={handleFailureResolved}
              />
            </div>
          </div>
        ) : !historyView ? (
          <ViewportReveal delay={0.1}>
            <div className="rounded-3xl border border-white/10 bg-white/10 p-5 text-slate-300">
              Select an HVAC to view AI insight and maintenance
              notes.
            </div>
          </ViewportReveal>
        ) : null}
      </div>
    </div>
  );
}
