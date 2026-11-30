import { hvacUnitTypes } from "@/utils/hvacEquipment";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BmsApi, type EditHvacRequest, type HvacDto } from "@/api/bms";
import { useCallback, useEffect, useRef, useState, type FC } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Cpu,
  Sparkles,
  Thermometer,
  Wind,
} from "lucide-react";

import { BmsConfirmDeleteModal, BmsEntityCard } from "@/components/UI";

import UpdateHvacModal, { type EditHvacForm } from "./UpdateHvacModal";
import ConfirmDeleteHvacModal from "./ConfirmDeleteHvacModal";
import HvacCommandPanel from "@/components/Hvac/HvacCommandPanel";
import BackButton from "@/components/common/BackButton";

import { hasNavigationRole } from "@/utils/siteNavigation";
import { hvacOperationError, lifecycleActions, lifecycleLabels } from "@/utils/hvacLifecycle";
import type { HvacLifecycleAction, HvacLifecycleStatus } from "@/types/hvac";

type UnitType = EditHvacRequest["unitType"];
type ListedHvac = HvacDto & { lifecycleLookupError?: string };

function isLifecycleStatus(value: unknown): value is HvacLifecycleStatus {
  return value === "ACTIVE" || value === "INACTIVE" || value === "DECOMMISSIONED";
}

async function resolveLifecycle(hvac: HvacDto, tenantId: string, siteId: string): Promise<ListedHvac> {
  if (isLifecycleStatus(hvac.lifecycleStatus)) return hvac;

  const unresolved = { ...hvac, lifecycleStatus: undefined };
  if (!hasNavigationRole("ROOT_ADMIN", "BMS_ADMIN", "SITE_MANAGER")) return unresolved;

  const hvacId = hvac.hvacId || (hvac as HvacDto & { id?: string }).id;
  if (!hvacId) return { ...unresolved, lifecycleLookupError: "The listing did not include an HVAC ID." };

  try {
    const result = await BmsApi.getHvacLifecycle(tenantId, siteId, hvacId);
    if (!result) return { ...unresolved, lifecycleLookupError: "The lifecycle endpoint returned no JSON response." };
    if (result.tenantId !== tenantId || result.siteId !== siteId || result.hvacId !== hvacId) {
      return { ...unresolved, lifecycleLookupError: "The lifecycle response did not match the requested tenant, site, and HVAC." };
    }
    if (!isLifecycleStatus(result.lifecycleStatus)) {
      return { ...unresolved, lifecycleLookupError: "The lifecycle response did not contain a recognized status." };
    }
    return { ...hvac, lifecycleStatus: result.lifecycleStatus };
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    const detail = (error as { body?: { message?: string }; message?: string } | null);
    return {
      ...unresolved,
      lifecycleLookupError: [
        typeof status === "number" ? `HTTP ${status}` : null,
        detail?.body?.message || detail?.message || "The lifecycle request could not be completed.",
      ].filter(Boolean).join(" · "),
    };
  }
}

const isUnitType = (value: unknown): value is UnitType => hvacUnitTypes.some((type) => type === value);

const EMPTY_HVAC_FORM: EditHvacForm = {
  hvacName: "",
  deviceId: "",
  protocol: "BACNET",
  unitType: "AHU",
};

const HvacsPages: FC = () => {
  const { tenantId, siteId } = useParams();
  if (!tenantId || !siteId) return null;
  return <ScopedHvacsPage key={JSON.stringify([tenantId, siteId])} tenantId={tenantId} siteId={siteId} />;
};

function ScopedHvacsPage({ tenantId, siteId }: { tenantId: string; siteId: string }) {
  const nav = useNavigate();

  const [searchParams] = useSearchParams();
  const selectedHvacId = searchParams.get("hvacId");
  const canManage = hasNavigationRole("ADMIN", "BMS_ADMIN");
  const rootLifecycleOnly = !canManage && hasNavigationRole("ROOT_ADMIN");
  const canViewMonitoring = hasNavigationRole("ADMIN", "BMS_ADMIN", "TECHNICIAN");

  const [hvacs, setHvacs] = useState<ListedHvac[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [openUpdateHvac, setOpenUpdateHvac] = useState(false);
  const [selectedHvac, setSelectedHvac] = useState<HvacDto | null>(null);
  const [hvacForm, setHvacForm] =
    useState<EditHvacForm>(EMPTY_HVAC_FORM);

  const [openDeleteHvac, setOpenDeleteHvac] = useState(false);
  const [hvacToDelete, setHvacToDelete] = useState<HvacDto | null>(null);
  const [deletingHvac, setDeletingHvac] = useState(false);
  const [deleteHvacError, setDeleteHvacError] = useState<string | null>(null);
  const [deleteHvacSuccess, setDeleteHvacSuccess] = useState(false);

  const [filter, setFilter] = useState(searchParams.get("history") === "true" ? "DECOMMISSIONED" : "current");
  const [transition, setTransition] = useState<{ hvac: HvacDto; action: HvacLifecycleAction } | null>(null);
  const [changing, setChanging] = useState(false);
  const [transitionError, setTransitionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(false);
  const loadVersion = useRef(0);
  const editRequest = useRef(0);
  const mutation = useRef(false);
  const historical = filter === "DECOMMISSIONED";
  const historyView = useRef(historical);
  historyView.current = historical;

  const loadHvacs = useCallback(async () => {
    if (!mounted.current) return;
    const version = ++loadVersion.current;
    const includeHistory = historyView.current;
    const isCurrent = () => mounted.current && version === loadVersion.current && includeHistory === historyView.current;

    setLoading(true);
    setError(null);
    try {
      const data = await (includeHistory
        ? BmsApi.getHvacsByTenantSite(tenantId, siteId, true)
        : BmsApi.getHvacsByTenantSite(tenantId, siteId));
      if (!isCurrent()) return;
      const scopedHvacs = Array.isArray(data) ? data.filter(hvac =>
        (!hvac.tenantId || hvac.tenantId === tenantId) && (!hvac.siteId || hvac.siteId === siteId)
      ) : [];
      const resolvedHvacs = await Promise.all(scopedHvacs.map(hvac => resolveLifecycle(hvac, tenantId, siteId)));
      if (isCurrent()) setHvacs(resolvedHvacs);
    } catch (error) {
      if (isCurrent()) setError(hvacOperationError(error, "An error occurred loading HVACs"));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [tenantId, siteId]);

  useEffect(() => {
    mounted.current = true;
    void loadHvacs();
    return () => { mounted.current = false; loadVersion.current += 1; };
  }, [loadHvacs, historical]);

  const visibleHvacs = hvacs.filter(hvac => filter === "current"
    ? hvac.lifecycleStatus !== "DECOMMISSIONED"
    : hvac.lifecycleStatus === filter);

  const selectedHistoricalAsset = rootLifecycleOnly && historical && !loading && !error
    ? visibleHvacs.find(hvac => getHvacId(hvac) === selectedHvacId) : undefined;

  async function confirmLifecycle() {
    if (!transition || mutation.current) return;
    const { hvac, action } = transition;
    if (!lifecycleActions(hvac.lifecycleStatus, hvac.protocol).includes(action)) return;
    mutation.current = true;
    setChanging(true);
    setTransitionError(null);
    setNotice(null);
    try {
      const hvacId = getHvacId(hvac);
      const result = await BmsApi.changeHvacLifecycle(tenantId, siteId, hvacId, action);
      const expected = { deactivate: "INACTIVE", reactivate: "ACTIVE", decommission: "DECOMMISSIONED" }[action];
      if (!mounted.current) return;
      if (result.tenantId !== tenantId || result.siteId !== siteId || result.hvacId !== hvacId ||
          result.lifecycleStatus !== expected) {
        setTransitionError("The lifecycle result could not be verified. Close this dialog and review the refreshed equipment list before retrying.");
        await loadHvacs();
        return;
      }
      setNotice(`${getHvacName(hvac)} lifecycle status is now ${result.lifecycleStatus}.`);
      setTransition(null);
      await loadHvacs();
    } catch (error) {
      if (mounted.current) setTransitionError(hvacOperationError(error, "The lifecycle change could not be confirmed. Refresh the equipment list before retrying."));
    } finally {
      mutation.current = false;
      if (mounted.current) setChanging(false);
    }
  }

  const onEditHvac = async (hvac: HvacDto) => {
    const hvacId = getHvacId(hvac);
    const request = ++editRequest.current;
    let unit = hvac;
    if (!isUnitType(hvac.unitType) || !(hvac.externalDeviceId || hvac.deviceId)) {
      try {
        const details = await BmsApi.getHvacSiteDetails(tenantId, siteId, false);
        const match = details.find((item) => item.hvacId === hvacId &&
          (!item.tenantId || item.tenantId === tenantId) && (!item.siteId || item.siteId === siteId));
        if (match) unit = { ...hvac, ...match };
      } catch {
        // The listing can omit functional fields for unmapped units. Ask for the existing values.
      }
    }
    if (!mounted.current || editRequest.current !== request) return;

    setSelectedHvac({ ...unit, hvacId });

    setHvacForm({
      hvacName: hvac.hvacName ?? hvac.name ?? unit.hvacName ?? "",
      deviceId: unit.externalDeviceId ?? unit.deviceId ?? "",
      protocol: unit.protocol ?? "",
      unitType: isUnitType(unit.unitType) ? unit.unitType : "",
    });

    setOpenUpdateHvac(true);
  };

  const closeEditModal = () => {
    setOpenUpdateHvac(false);
    setSelectedHvac(null);
    setHvacForm(EMPTY_HVAC_FORM);
  };

  const onAskDeleteHvac = (hvac: HvacDto) => {
    setHvacToDelete(hvac);
    setDeleteHvacError(null);
    setDeleteHvacSuccess(false);
    setOpenDeleteHvac(true);
  };

  const onConfirmDeleteHvac = async () => {
    if (!hvacToDelete || mutation.current || !hasNavigationRole("ADMIN", "BMS_ADMIN")) return;
    mutation.current = true;

    const hvacId = (hvacToDelete as any).hvacId ?? (hvacToDelete as any).id;

    setDeletingHvac(true);
    setDeleteHvacError(null);
    setDeleteHvacSuccess(false);

    try {
      await BmsApi.deleteHvac(tenantId, siteId, hvacId);

      if (!mounted.current) return;
      setDeleteHvacSuccess(true);
      await loadHvacs();


    } catch (e: unknown) {
      if (mounted.current) setDeleteHvacError(hvacOperationError(e, "Delete failed"));
    } finally {
      mutation.current = false;
      if (mounted.current) setDeletingHvac(false);
    }
  };

  function getHvacId(hvac: HvacDto): string {
    return (hvac as any).hvacId ?? (hvac as any).id ?? "";
  }

  function getHvacName(hvac: HvacDto): string {
    return (hvac as any).hvacName ?? (hvac as any).name ?? "Unnamed HVAC";
  }

  function getProtocol(hvac: HvacDto): string {
    return String((hvac as any).protocol ?? "Unknown");
  }

  function getUnitType(hvac: HvacDto): string {
    return String((hvac as any).unitType ?? "Unknown");
  }

  function getDeviceId(hvac: HvacDto): string {
    return hvac.externalDeviceId ?? hvac.deviceId ?? "";
  }

  function getLastSeen(hvac: HvacDto): string | null {
    const value = (hvac as any).lastSeenAt;

    if (!value) return null;

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return String(value);
    }

    return date.toLocaleString();
  }

  function getTemperature(hvac: HvacDto): string | null {
    const value = (hvac as any).temperature;

    if (typeof value !== "number") return null;

    return `${value.toFixed(1)}°C`;
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl">
      <div className="mb-6 space-y-4">
        <BackButton
          label={rootLifecycleOnly ? "Back to Device Mapping" : undefined}
          onClick={() => nav(rootLifecycleOnly
            ? `/admin/tenants/${tenantId}/sites/${siteId}/hvac-device-mapping`
            : `/admin/tenants/query/${tenantId}/sites`)}
        />

        <section className="bms-dashboard-hero">
          <div className="bms-dashboard-hero-content">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">
                <Sparkles className="h-4 w-4" />
                HVAC Assets
              </div>

              <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-100">
                HVAC Units
              </h1>

              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
                View HVAC units, edit configuration, monitor protocol details,
                and manage connected building equipment.
              </p>

              <p className="mt-3 max-w-2xl break-all text-sm text-slate-400">
                <span className="font-medium text-slate-200">Tenant:</span>{" "}
                {tenantId}
                <span className="mx-2 text-slate-600">•</span>
                <span className="font-medium text-slate-200">Site:</span>{" "}
                {siteId}
              </p>
            </div>

            <label className="flex flex-col gap-2 text-sm text-slate-200">
              Lifecycle filter
              <select className="rounded-lg border border-slate-600 bg-slate-900 px-3 py-2"
                value={filter} onChange={event => setFilter(event.target.value)}>
                <option value="current">Current equipment</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
                <option value="DECOMMISSIONED">Decommissioned (historical)</option>
              </select>
            </label>
          </div>
          </div>
        </section>
      </div>

      {notice && <p role="status" className="mb-4 text-cyan-100">{notice}</p>}

      {loading && (
        <div className="bms-section">
          <div className="flex items-center gap-3 text-slate-300">
            <Sparkles className="h-5 w-5 text-cyan-300" />
            <span>Loading HVAC units...</span>
          </div>
        </div>
      )}

      {error && (
        <div className="whitespace-pre-wrap rounded-2xl border border-rose-300/20 bg-rose-400/10 p-4 text-sm font-medium text-rose-100">
          {error}
        </div>
      )}

      {!loading && !error && filter !== "current" && hvacs.some(hvac => hvac.lifecycleLookupError) && (
        <ul role="status" className="mb-4 space-y-1 text-sm text-amber-100 [overflow-wrap:anywhere]">
          {hvacs.filter(hvac => hvac.lifecycleLookupError).map(hvac => (
            <li key={getHvacId(hvac)}>{getHvacName(hvac)} lifecycle lookup failed. {hvac.lifecycleLookupError}</li>
          ))}
        </ul>
      )}

      {!loading && !error && visibleHvacs.length === 0 && (
        <div className="bms-section">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-300/15 bg-slate-900/55 text-cyan-200">
              <Wind className="h-6 w-6" />
            </div>

            <div>
              <h2 className="text-xl font-semibold text-slate-100">
                No HVAC units found
              </h2>
              <p className="mt-1 text-sm text-slate-400">
                No equipment matches the selected lifecycle filter.
              </p>
            </div>
          </div>
        </div>
      )}

      {!loading && !error && visibleHvacs.length > 0 && (
        <div className="bms-entity-grid mt-5">
          {visibleHvacs.map((hvac) => {
            const hvacId = getHvacId(hvac);
            const hvacName = getHvacName(hvac);
            const retired = hvac.lifecycleStatus === "DECOMMISSIONED";
            const statusLabel = hvac.lifecycleStatus ?? "Lifecycle unavailable";
            const statusTone = hvac.lifecycleStatus === "ACTIVE" ? "active" : hvac.lifecycleStatus === "INACTIVE" ? "inactive" : "neutral";
            const lastSeen = getLastSeen(hvac);
            const temperature = getTemperature(hvac);
            const selection = `?hvacId=${encodeURIComponent(hvacId)}${retired ? "&history=true" : ""}`;
            const hasPrimaryAction = canViewMonitoring || (retired && rootLifecycleOnly);
            const returnTo = encodeURIComponent(`/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs${selection}`);

            return (
              <BmsEntityCard
                key={hvacId}
                className={selectedHvacId === hvacId ? "ring-2 ring-cyan-300" : undefined}
                eyebrow="HVAC"
                title={hvacName}
                icon={<Wind className="h-5 w-5" />}
                entityId={hvacId}
                visibleActionCount={hasPrimaryAction ? 1 : 0}
                statusLabel={statusLabel}
                status={statusTone}
                helperText={hvac.lifecycleLookupError && (
                  <span role="status">Lifecycle lookup failed. {hvac.lifecycleLookupError}</span>
                )}
                meta={
                  <div className="space-y-2">
                    <p className="flex items-center gap-2">
                      <Cpu className="h-4 w-4 text-cyan-300/80" />
                      <span>
                        <span className="text-slate-500">Protocol:</span>{" "}
                        <span className="text-slate-300">
                          {getProtocol(hvac)}
                        </span>
                      </span>
                    </p>

                    <p>
                      <span className="text-slate-500">Unit Type:</span>{" "}
                      <span className="text-slate-300">
                        {getUnitType(hvac)}
                      </span>
                    </p>

                    <p>
                      <span className="text-slate-500">Device mapping:</span>{" "}
                      <span className="break-all text-slate-300">
                        {hvac.mapped === true || (hvac.mapped == null && getDeviceId(hvac)) ? "Mapped" : "Unmapped"}
                      </span>
                    </p>

                    {temperature && (
                      <p className="flex items-center gap-2">
                        <Thermometer className="h-4 w-4 text-cyan-300/80" />
                        <span>
                          <span className="text-slate-500">Temperature:</span>{" "}
                          <span className="text-slate-300">
                            {temperature}
                          </span>
                        </span>
                      </p>
                    )}

                    {lastSeen && (
                      <p>
                        <span className="text-slate-500">Last seen:</span>{" "}
                        <span className="text-slate-300">{lastSeen}</span>
                      </p>
                    )}
                  </div>
                }
                actions={[
                  ...(hasPrimaryAction ? [{
                    label: retired ? "Historical Details" : "Monitoring & Details",
                    variant: "primary" as const,
                    onClick: () => nav(canViewMonitoring
                      ? `/user/tenants/${tenantId}/sites/${siteId}/hvacs${selection}`
                      : selection),
                  }] : []),
                  ...(hasNavigationRole("ADMIN", "BMS_ADMIN", "SITE_MANAGER", "TECHNICIAN") ? [{
                    label: <><AlertTriangle className="h-4 w-4" />Component Faults</>,
                    onClick: () => nav(`/tenants/${tenantId}/sites/${siteId}/hvacs/${hvacId}/fault-alarms?returnTo=${returnTo}`),
                  }] : []),
                  ...(!retired && canManage ? [
                    {
                      label: "Fault Mapping",
                      onClick: () => nav(`/tenants/${tenantId}/sites/${siteId}/hvacs/${hvacId}/fault-mapping?externalDeviceId=${encodeURIComponent(getDeviceId(hvac))}&returnTo=${returnTo}`),
                    },
                    { label: "Edit HVAC", onClick: () => onEditHvac(hvac) },
                    {
                      label: "Point & Device Mapping",
                      onClick: () => nav(`/admin/tenants/${tenantId}/sites/${siteId}/hvac-device-mapping`),
                    },
                  ] : []),
                  ...lifecycleActions(hvac.lifecycleStatus, hvac.protocol).map(action => ({
                    label: lifecycleLabels[action],
                    variant: action === "reactivate" ? "secondary" as const : "danger" as const,
                    onClick: () => { setTransitionError(null); setTransition({ hvac, action }); },
                  })),
                  ...(!retired && canManage ? [{
                    label: "Permanently Delete HVAC",
                    variant: "danger" as const,
                    onClick: () => onAskDeleteHvac(hvac),
                  }] : []),
                ]}
              />
            );
          })}
        </div>
      )}

      {selectedHistoricalAsset && <HvacCommandPanel
        key={selectedHistoricalAsset.hvacId}
        tenantId={tenantId}
        siteId={siteId}
        edgeControllerId=""
        selectedHvac={selectedHistoricalAsset}
        historyOnly
      />}

      {openUpdateHvac && selectedHvac && tenantId && siteId && (
        <UpdateHvacModal
          open={openUpdateHvac}
          tenantId={tenantId}
          siteId={siteId}
          hvacId={(selectedHvac as any).hvacId}
          hvac={selectedHvac}
          form={hvacForm}
          setForm={setHvacForm}
          onClose={closeEditModal}
          onUpdated={loadHvacs}
        />
      )}

      {transition && (
        <BmsConfirmDeleteModal
          open
          eyebrow="HVAC Lifecycle"
          title={lifecycleLabels[transition.action]}
          entityLabel="HVAC"
          entityName={getHvacName(transition.hvac)}
          entityId={getHvacId(transition.hvac)}
          description={transition.action === "reactivate"
            ? "Reactivation makes this HVAC eligible for new BMS commands, subject to the existing safety and authorization checks."
            : transition.action === "decommission"
              ? "Decommissioning is irreversible. Historical records are preserved. New BMS control commands will be blocked, and physical equipment will not automatically switch off."
              : "Deactivation blocks new BMS control commands. Physical equipment will not automatically switch off."}
          confirmLabel={lifecycleLabels[transition.action]}
          deletingLabel="Applying change..."
          deleting={changing}
          error={transitionError}
          onClose={() => setTransition(null)}
          onConfirmDelete={confirmLifecycle}
        />
      )}

      {hvacToDelete && (
        <ConfirmDeleteHvacModal
          open={openDeleteHvac}
          tenantId={tenantId}
          siteId={siteId}
          hvacId={(hvacToDelete as any).hvacId ?? (hvacToDelete as any).id}
          hvacName={(hvacToDelete as any).hvacName ?? (hvacToDelete as any).name}
          deleting={deletingHvac}
          error={deleteHvacError}
          success={deleteHvacSuccess}
          onClose={() => {
            if (deletingHvac) return;
            setOpenDeleteHvac(false);
            setHvacToDelete(null);
            setDeleteHvacError(null);
            setDeleteHvacSuccess(false);
          }}
          onConfirmDelete={onConfirmDeleteHvac}
        />
      )}
    </div>
  );
};

export default HvacsPages;
