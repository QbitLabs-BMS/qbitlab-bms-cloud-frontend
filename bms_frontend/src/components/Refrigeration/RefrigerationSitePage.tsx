import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import type { SiteDto } from "@/api/bms";
import {
  isRefrigerationDisabled,
  loadRefrigerationEquipment,
  loadEquipmentSensorMappings,
  loadRefrigerationEquipmentDetails,
  loadRefrigerationShelves,
  refrigerationError,
  refrigerationErrorMessage,
  type RefrigerationEquipment,
  type RefrigerationOperatingMode,
  type RefrigerationShelf,
} from "@/api/refrigeration";
import { keycloak, onSessionLoss } from "@/keycloak";
import { BmsBadge, BmsButton, BmsCard, BmsDashboardWidgetCard } from "@/components/UI";
import {
  canManageRefrigeration,
  isRefrigerationAccessDenied,
  loadRefrigerationSites,
  refrigerationSitesPath,
} from "./refrigerationAccess";
import {
  categoryLabels,
  lifecycleLabels,
  RefrigerationManagement,
  RefrigerationManagementDialog,
  type ManagementDialog,
} from "./RefrigerationManagement";
import { RefrigerationSensorManagement } from "./RefrigerationSensorManagement";
import { RefrigerationEdgeControllers } from "./RefrigerationEdgeControllers";
import { RefrigerationAlarmPolicies } from "./RefrigerationAlarmPolicies";
import { RefrigerationDemoRecipients } from "./RefrigerationDemoRecipients";
import { RefrigerationMonitoring } from "./RefrigerationMonitoring";
import { useRefrigerationMutation } from "./useRefrigerationMutation";

export default function RefrigerationSitePage() {
  const { tenantId, siteId } = useParams();
  if (!tenantId || !siteId) return <Navigate to="/access-denied" replace />;

  return (
    <ScopedRefrigerationSite
      key={JSON.stringify([tenantId, siteId])}
      tenantId={tenantId}
      siteId={siteId}
    />
  );
}

type RefrigerationView = "monitoring" | "equipment" | "sensors" | "edges" | "alarms" | "demo-recipients";

function requestedView(value: string | null): RefrigerationView {
  return value === "equipment" || value === "sensors" || value === "edges" || value === "alarms" || value === "demo-recipients" ? value : "monitoring";
}

function ScopedRefrigerationSite({ tenantId, siteId }: { tenantId: string; siteId: string }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [site, setSite] = useState<SiteDto>();
  const [failed, setFailed] = useState(false);
  const requested = requestedView(searchParams.get("view"));
  const [view, setView] = useState<RefrigerationView>(requested);
  const [operatingMode, setOperatingMode] = useState<RefrigerationOperatingMode>("PRODUCTION");

  useEffect(() => setView(requested), [requested]);

  function selectView(nextView: RefrigerationView) {
    const next = new URLSearchParams(searchParams);
    next.set("view", nextView);
    next.delete("action");
    setView(nextView);
    setSearchParams(next, { replace: true });
  }

  function consumeRegistrationIntent() {
    const next = new URLSearchParams(searchParams);
    next.delete("action");
    setSearchParams(next, { replace: true });
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void loadRefrigerationSites(tenantId, signal)
      .then((sites) => {
        if (signal.aborted) return;
        const selectedId = siteId.toLowerCase();
        const selected = sites.find((row) => row.siteId.toLowerCase() === selectedId);
        if (selected) setSite(selected);
        else navigate("/access-denied", { replace: true });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (isRefrigerationAccessDenied(error)) navigate("/access-denied", { replace: true });
        else setFailed(true);
      });

    return () => controller.abort();
  }, [navigate, siteId, tenantId]);

  return (
    <div className="space-y-6">
      <BmsButton type="button" variant="ghost" onClick={() => navigate(refrigerationSitesPath(tenantId))}>
        <ArrowLeft className="h-4 w-4" />
        Back to Sites
      </BmsButton>

      {failed ? (
        <BmsCard variant="section" className="border-rose-500/20 bg-rose-500/10 p-6 text-rose-300">
          Failed to load the site.
        </BmsCard>
      ) : site ? (
        <>
          <BmsCard variant="section" className="p-6 text-white">
            <h1 className="text-3xl font-bold">Refrigeration</h1>
            <p className="mt-2 text-slate-300">{site.siteName}</p>
          </BmsCard>
          <div role="group" aria-label="Refrigeration views" className="flex flex-wrap gap-2">
            <BmsButton type="button" variant={view === "monitoring" ? "primary" : "secondary"}
              aria-pressed={view === "monitoring"} onClick={() => selectView("monitoring")}>Monitoring</BmsButton>
            <BmsButton type="button" variant={view === "equipment" ? "primary" : "secondary"}
              aria-pressed={view === "equipment"} onClick={() => selectView("equipment")}>Equipment</BmsButton>
            <BmsButton type="button" variant={view === "sensors" ? "primary" : "secondary"}
              aria-pressed={view === "sensors"} onClick={() => selectView("sensors")}>Wireless sensors</BmsButton>
            <BmsButton type="button" variant={view === "edges" ? "primary" : "secondary"}
              aria-pressed={view === "edges"} onClick={() => selectView("edges")}>Edge Controllers</BmsButton>
            <BmsButton type="button" variant={view === "alarms" ? "primary" : "secondary"}
              aria-pressed={view === "alarms"} onClick={() => selectView("alarms")}>Alarm Policies</BmsButton>
            {keycloak.authenticated && keycloak.hasRealmRole("ROOT_ADMIN") && <BmsButton type="button"
              variant={view === "demo-recipients" ? "primary" : "secondary"} aria-pressed={view === "demo-recipients"}
              onClick={() => selectView("demo-recipients")}>DEMO email recipients</BmsButton>}
          </div>
          <BmsCard variant="section" className={operatingMode === "DEMO" ? "border-amber-400/40 bg-amber-500/10 p-4" : "p-4"}>
            <fieldset className="flex flex-wrap items-center gap-3">
              <legend className="sr-only">Operating mode</legend>
              <span className="font-semibold text-white">Operating mode</span>
              {(["PRODUCTION", "DEMO"] as const).map((mode) => <BmsButton key={mode} type="button" size="sm"
                variant={operatingMode === mode ? "primary" : "secondary"} aria-pressed={operatingMode === mode}
                onClick={() => setOperatingMode(mode)}>{mode}</BmsButton>)}
              {operatingMode === "DEMO" && <BmsBadge variant="warning">DEMO data only</BmsBadge>}
            </fieldset>
          </BmsCard>
          {view === "monitoring" ? <RefrigerationMonitoring tenantId={tenantId} siteId={site.siteId} operatingMode={operatingMode} />
            : view === "equipment" ? <RefrigerationInventory key={operatingMode} tenantId={tenantId} siteId={site.siteId} operatingMode={operatingMode}
              registrationIntent={searchParams.get("action") === "register"} consumeRegistrationIntent={consumeRegistrationIntent} />
              : view === "sensors" ? <RefrigerationSensorManagement key={operatingMode} tenantId={tenantId} siteId={site.siteId} operatingMode={operatingMode} />
                : view === "edges" ? <RefrigerationEdgeControllers key={operatingMode} tenantId={tenantId} siteId={site.siteId} operatingMode={operatingMode} />
                  : view === "alarms" ? <RefrigerationAlarmPolicies key={operatingMode} tenantId={tenantId} siteId={site.siteId} operatingMode={operatingMode} />
                    : keycloak.authenticated && keycloak.hasRealmRole("ROOT_ADMIN")
                      ? <RefrigerationDemoRecipients tenantId={tenantId} siteId={site.siteId} />
                      : <Navigate to="/access-denied" replace />}
        </>
      ) : (
        <BmsCard variant="section" className="p-6 text-slate-300">
          Loading site...
        </BmsCard>
      )}
    </div>
  );
}

function RefrigerationEquipmentSummary({ equipment }: { equipment: RefrigerationEquipment[] }) {
  const categories = { FREEZER: 0, REFRIGERATOR: 0, COLD_ROOM: 0 };
  const lifecycles = { ACTIVE: 0, INACTIVE: 0 };
  let total = 0;
  for (const item of equipment) {
    if (item.lifecycleStatus === "DECOMMISSIONED") continue;
    total += 1;
    categories[item.category] += 1;
    lifecycles[item.lifecycleStatus] += 1;
  }

  const metrics = [
    { label: "Total equipment", count: total },
    { label: "Freezers", count: categories.FREEZER },
    { label: "Refrigerators", count: categories.REFRIGERATOR },
    { label: "Cold rooms", count: categories.COLD_ROOM },
    { label: "Active lifecycle", count: lifecycles.ACTIVE },
    { label: "Inactive lifecycle", count: lifecycles.INACTIVE },
  ];

  return (
    <section aria-labelledby="refrigeration-equipment-summary" className="space-y-4">
      <h2 id="refrigeration-equipment-summary" className="text-xl font-semibold text-white">
        Equipment summary
      </h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {metrics.map(({ label, count }) => (
          <BmsDashboardWidgetCard
            key={label}
            title={label}
            subtitle={null}
            showDragHandle={false}
            contentClassName="min-h-0!"
          >
            <p className="wrap-break-word text-3xl font-bold tabular-nums text-white">{count}</p>
          </BmsDashboardWidgetCard>
        ))}
      </div>
    </section>
  );
}

type InventoryState =
  | { status: "loading" | "disabled" | "denied" }
  | { status: "failed"; message: string }
  | { status: "loaded"; equipment: RefrigerationEquipment[] };

type Selection = { equipmentId: string } & (
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "loaded"; equipment: RefrigerationEquipment; shelves: RefrigerationShelf[] }
);

function RefrigerationInventory({ tenantId, siteId, operatingMode, registrationIntent = false, consumeRegistrationIntent = () => undefined }: {
  tenantId: string;
  siteId: string;
  operatingMode: RefrigerationOperatingMode;
  registrationIntent?: boolean;
  consumeRegistrationIntent?: () => void;
}) {
  const subject = keycloak.subject;
  const [inventory, setInventory] = useState<InventoryState>({ status: "loading" });
  const [loadingInventory, setLoadingInventory] = useState(true);
  const [showHistory, setShowHistory] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [dialog, setDialog] = useState<ManagementDialog>();
  const inventoryRequest = useRef<AbortController>(null);
  const selectionRequest = useRef<AbortController>(null);
  const selectionHeading = useRef<HTMLHeadingElement>(null);
  const registrationConsumed = useRef(false);
  const selectedId = selection?.equipmentId;
  const manage = canManageRefrigeration();
  const canCreateEquipment = manage && (operatingMode === "PRODUCTION" || keycloak.hasRealmRole("ROOT_ADMIN"));

  useLayoutEffect(() => {
    const cancel = () => {
      inventoryRequest.current?.abort();
      selectionRequest.current?.abort();
    };
    const unsubscribe = onSessionLoss(cancel);
    return () => {
      unsubscribe();
      cancel();
    };
  }, []);

  useLayoutEffect(() => {
    if (selectedId) selectionHeading.current?.focus();
  }, [selectedId]);

  const readInventory = useCallback(async (includeHistory: boolean, redirectOnDenied: boolean, parentSignal?: AbortSignal) => {
    inventoryRequest.current?.abort();
    const controller = new AbortController();
    inventoryRequest.current = controller;
    const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
    const current = () => !signal.aborted && keycloak.authenticated && subject === keycloak.subject;
    setLoadingInventory(true);
    try {
      const equipment = (await loadRefrigerationEquipment(tenantId, siteId, signal, includeHistory))
        .filter((row) => row.operatingMode === operatingMode);
      if (!current()) return false;
      setInventory({ status: "loaded", equipment });
      setShowHistory(includeHistory);
      return true;
    } catch (error) {
      if (!current()) return false;
      if (redirectOnDenied && isRefrigerationAccessDenied(error)) setInventory({ status: "denied" });
      else if (isRefrigerationDisabled(error)) setInventory({ status: "disabled" });
      else setInventory({ status: "failed", message: refrigerationErrorMessage(error, "Failed to load equipment inventory.") });
      return false;
    } finally {
      if (current()) setLoadingInventory(false);
    }
  }, [operatingMode, siteId, subject, tenantId]);

  useEffect(() => {
    // Reconciliation can start before this mount effect runs.
    if (!inventoryRequest.current || inventoryRequest.current.signal.aborted) void readInventory(false, true);
  }, [readInventory]);

  async function readSelection(
    equipmentId: string, parentSignal?: AbortSignal, parentConflict?: "deactivate" | "decommission", shelfId?: string,
  ) {
    selectionRequest.current?.abort();
    const controller = new AbortController();
    selectionRequest.current = controller;
    const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
    const current = () => !signal.aborted && keycloak.authenticated && subject === keycloak.subject;
    setSelection({ status: "loading", equipmentId });
    try {
      const [equipment, shelves, mappings] = await Promise.all([
        loadRefrigerationEquipmentDetails(tenantId, siteId, equipmentId, signal),
        loadRefrigerationShelves(tenantId, siteId, equipmentId, signal),
        parentConflict ? loadEquipmentSensorMappings(tenantId, siteId, equipmentId, signal, shelfId).catch(() => undefined) : undefined,
      ]);
      if (equipment.operatingMode !== operatingMode) throw new Error("Equipment operating mode changed.");
      if (!current()) return false;
      setSelection({ status: "loaded", equipmentId, equipment, shelves });
      if (!parentConflict) return true;

      const shelfBlock = parentConflict === "deactivate"
        ? "Deactivate all active shelves before deactivating this equipment."
        : "Decommission all shelves before decommissioning this equipment.";
      const mappingBlock = shelfId ? "Unmap current sensor channels from this shelf before continuing."
        : "Unmap current sensor channels from this equipment and its shelves before continuing.";
      if (shelfId) {
        return { loaded: true, message: mappings?.length ? mappingBlock
          : "The shelf’s current lifecycle status or sensor mappings prevented this change. Review the refreshed shelf." };
      }
      const hasShelfBlock = shelves.some((shelf) => parentConflict === "deactivate"
        ? shelf.lifecycleStatus === "ACTIVE" : shelf.lifecycleStatus !== "DECOMMISSIONED");
      if (hasShelfBlock && mappings?.length) return { loaded: true, message: `${shelfBlock} ${mappingBlock}` };
      if (hasShelfBlock) return { loaded: true, message: shelfBlock };
      if (mappings?.length) return { loaded: true, message: mappingBlock };
      return { loaded: true, message: "Shelf lifecycle status or current sensor mappings prevented this change. Review both before trying again." };
    } catch (error) {
      if (!current()) return false;
      setSelection({ status: "failed", equipmentId, message: refrigerationErrorMessage(error, "Failed to load equipment details and shelves.") });
      const { status, code } = refrigerationError(error);
      return status === 404 && code === "EQUIPMENT_NOT_FOUND";
    }
  }

  const mutation = useRefrigerationMutation(tenantId, siteId, async (target, signal) => {
    const includeHistory = showHistory || (target.uncertain && target.registration && !target.equipmentId);
    const [inventoryLoaded, selectionLoaded] = await Promise.all([
      readInventory(includeHistory, false, signal),
      target.equipmentId ? readSelection(target.equipmentId, signal, target.parentConflict, target.shelfId) : true,
    ]);
    return inventoryLoaded ? selectionLoaded : false;
  });
  const blocked = Boolean(mutation.state) || mutation.otherAreaPending || loadingInventory || inventory.status !== "loaded";
  const reviewing = mutation.state?.phase === "review";

  useEffect(() => {
    if (!registrationIntent) {
      registrationConsumed.current = false;
      return;
    }
    if (registrationConsumed.current || inventory.status === "loading"
      || (inventory.status === "loaded" && blocked)) return;
    registrationConsumed.current = true;
    consumeRegistrationIntent();
    if (inventory.status === "loaded" && canCreateEquipment && !blocked) setDialog({ kind: "registerEquipment" });
  }, [blocked, canCreateEquipment, consumeRegistrationIntent, inventory.status, registrationIntent]);

  function closeSelection() {
    selectionRequest.current?.abort();
    setSelection(undefined);
  }

  if (inventory.status === "denied") return <Navigate to="/access-denied" replace />;

  return (
    <>
      {inventory.status === "loaded" && <RefrigerationEquipmentSummary equipment={inventory.equipment} />}
      <BmsCard variant="section" className="min-w-0 space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-white">Equipment inventory</h2>
          <div className="flex flex-wrap gap-2">
            {inventory.status === "loaded" && (
              <BmsButton type="button" variant="secondary" disabled={blocked} onClick={() => {
                const selectedRow = inventory.equipment.find((item) => item.equipmentId === selectedId);
                if (showHistory && selectedRow?.lifecycleStatus === "DECOMMISSIONED") {
                  closeSelection();
                }
                void readInventory(!showHistory, false);
              }}>
                {showHistory ? "Hide decommissioned equipment" : "Show decommissioned equipment"}
              </BmsButton>
            )}
            {canCreateEquipment && inventory.status === "loaded" && (
              <BmsButton type="button" disabled={blocked} onClick={() => setDialog({ kind: "registerEquipment" })}>
                Register equipment
              </BmsButton>
            )}
          </div>
        </div>
        {loadingInventory && <p role="status" className="text-slate-300">Loading equipment...</p>}
        {inventory.status === "disabled" && <p role="status" className="bms-empty-state">Refrigeration inventory is disabled.</p>}
        {inventory.status === "failed" && (
          <div className="space-y-2">
            <p role="alert" className="text-rose-300">{inventory.message}</p>
            {!mutation.state && <BmsButton type="button" variant="secondary" disabled={loadingInventory} onClick={() => void readInventory(showHistory, false)}>Reload inventory</BmsButton>}
          </div>
        )}
        {mutation.otherAreaPending && <p role="status">Open Wireless sensors to review the pending change.</p>}
        {mutation.notice && (
          <p role={mutation.notice.error ? "alert" : "status"} className={mutation.notice.error ? "text-rose-300" : "text-emerald-300"}>
            {mutation.notice.message}
          </p>
        )}
        {mutation.state && (
          <div className="space-y-3 rounded-xl border border-slate-500/40 p-4 text-slate-200">
            {(mutation.state.phase === "pending" || mutation.state.phase === "refreshing") && (
              <p role="status">{mutation.state.phase === "pending" ? mutation.state.message : "Refreshing affected records…"}</p>
            )}
            {mutation.state.phase === "needsRefresh" && (
              <>
                <p role="status">{mutation.state.message}</p>
                <BmsButton type="button" variant="secondary" onClick={mutation.reconcile}>Refresh affected records</BmsButton>
              </>
            )}
            {reviewing && (
              <p role="status">
                Review the refreshed records below. The original request may still have taken effect or may still complete.
              </p>
            )}
          </div>
        )}
        {inventory.status === "loaded" && (inventory.equipment.length === 0 ? (
          <p className="bms-empty-state">No refrigeration equipment found.</p>
        ) : (
          <div className="bms-table-wrap">
            <div className="overflow-x-auto" role="region" aria-label="Equipment inventory table" tabIndex={0}>
              <table className="bms-table min-w-80">
                <thead>
                  <tr>
                    <th scope="col">Equipment</th>
                    <th scope="col">Category</th>
                    <th scope="col">Mode</th>
                    <th scope="col">Lifecycle status</th>
                    <th scope="col">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.equipment.map((item) => (
                    <tr key={item.equipmentId}>
                      <td className="font-medium [overflow-wrap:anywhere]">{item.displayName}</td>
                      <td>{categoryLabels[item.category]}</td>
                      <td><BmsBadge>{item.operatingMode}</BmsBadge></td>
                      <td><BmsBadge>{lifecycleLabels[item.lifecycleStatus]}</BmsBadge></td>
                      <td>
                        <BmsButton type="button" size="sm" variant="secondary" disabled={Boolean(mutation.state)}
                          aria-label={`View ${item.displayName}`}
                          aria-expanded={selection?.equipmentId === item.equipmentId}
                          onClick={() => void readSelection(item.equipmentId)}>View</BmsButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </BmsCard>
      {selection && (
        <BmsCard variant="section" className="min-w-0 space-y-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 ref={selectionHeading} tabIndex={-1} className="text-xl font-semibold text-white [overflow-wrap:anywhere]">
              {selection.status === "loaded" ? selection.equipment.displayName : "Equipment details"}
            </h2>
            <BmsButton type="button" size="sm" variant="ghost" disabled={Boolean(mutation.state)} onClick={closeSelection}>Close details</BmsButton>
          </div>
          {selection.status === "loading" && <p role="status" className="text-slate-300">Loading equipment details and shelves…</p>}
          {selection.status === "failed" && (
            <div className="space-y-2">
              <p role="alert" className="text-rose-300">{selection.message}</p>
              {!mutation.state && <BmsButton type="button" size="sm" variant="secondary" onClick={() => void readSelection(selection.equipmentId)}>Reload details</BmsButton>}
            </div>
          )}
          {selection.status === "loaded" && (
              <RefrigerationManagement key={selection.equipmentId} equipment={selection.equipment} shelves={selection.shelves}
              canManage={manage && !blocked} forceHistory={reviewing && mutation.state?.registration === true && Boolean(mutation.state.equipmentId)}
              openDialog={setDialog} />
          )}
        </BmsCard>
      )}
      {reviewing && (
        <BmsCard variant="section" className="space-y-3 p-4 text-slate-200 sm:p-6">
          <p>{mutation.state?.registration
            ? "Check whether the registration already exists. Continue only after deciding whether another registration is appropriate."
            : "Check the current records before deciding whether to make another change."}</p>
          <BmsButton type="button" variant="secondary" onClick={mutation.acknowledgeReview}>I reviewed the records</BmsButton>
        </BmsCard>
      )}
      {dialog && <RefrigerationManagementDialog dialog={dialog} blocked={blocked || !manage}
        operatingMode={operatingMode} allowDemo={keycloak.hasRealmRole("ROOT_ADMIN")}
        onClose={() => setDialog(undefined)} submit={mutation.submit} />}
    </>
  );
}
