import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Navigate } from "react-router-dom";
import {
  isRefrigerationDisabled,
  loadRefrigerationEquipment,
  loadRefrigerationShelves,
  loadSensorChannels,
  loadSensorMappings,
  loadWirelessSensor,
  loadWirelessSensors,
  refrigerationError,
  refrigerationErrorMessage,
  sensorCapabilities,
  type SensorChannel,
  type SensorMapping,
  type RefrigerationOperatingMode,
  type WirelessSensor,
} from "@/api/refrigeration";
import { BmsBadge, BmsButton, BmsCard } from "@/components/UI";
import { keycloak, onSessionLoss } from "@/keycloak";
import { lifecycleLabels } from "./RefrigerationManagement";
import { RefrigerationSensorDialog, type SensorDialog } from "./RefrigerationSensorDialogs";
import { canManageRefrigeration, isRefrigerationAccessDenied } from "./refrigerationAccess";
import { useRefrigerationMutation } from "./useRefrigerationMutation";

type Load<T> = { status: "loading" } | { status: "loaded"; data: T } | { status: "failed"; message: string };
type Details = { sensor: WirelessSensor; channels: SensorChannel[]; mappings: Load<SensorMapping[]> };
type SiteScope = { tenantId: string; siteId: string; operatingMode: RefrigerationOperatingMode };

function readError(error: unknown, fallback: string): Load<never> {
  return { status: "failed", message: refrigerationErrorMessage(error, fallback) };
}

async function readMappings(
  tenantId: string, siteId: string, sensorId: string, channels: SensorChannel[], signal: AbortSignal, history = false,
): Promise<Load<SensorMapping[]>> {
  try {
    const rows = await loadSensorMappings(tenantId, siteId, sensorId, signal, history);
    const channelsById = new Map(channels.map((channel) => [channel.channelId.toLowerCase(), channel]));
    const current = new Set<string>();
    for (const row of rows) {
      const id = row.channelId.toLowerCase();
      const channel = channelsById.get(id);
      if (!channel || channel.kind !== "MEASUREMENT" || (row.shelfId && !sensorCapabilities[channel.capabilityCode].shelf)
        || (row.effectiveTo === null && current.has(id))) throw new Error("Invalid mapping channel or interval.");
      if (row.effectiveTo === null) current.add(id);
    }
    return { status: "loaded", data: rows };
  } catch (error) {
    return readError(error, "Could not load sensor mappings.");
  }
}

export function RefrigerationSensorManagement({ tenantId, siteId, operatingMode }: SiteScope) {
  const subject = keycloak.subject;
  const [inventory, setInventory] = useState<Load<WirelessSensor[]> | { status: "denied" | "disabled" }>({ status: "loading" });
  const [showDecommissioned, setShowDecommissioned] = useState(false);
  const [selection, setSelection] = useState<{ sensorId: string; record: Load<Details> }>();
  const [history, setHistory] = useState<Load<SensorMapping[]>>();
  const [dialog, setDialog] = useState<SensorDialog>();
  const inventoryRequest = useRef<AbortController>(null);
  const selectionRequest = useRef<AbortController>(null);
  const historyRequest = useRef<AbortController>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const canManage = canManageRefrigeration();
  const selectedId = selection?.sensorId;

  useLayoutEffect(() => {
    const cancel = () => {
      inventoryRequest.current?.abort();
      selectionRequest.current?.abort();
      historyRequest.current?.abort();
    };
    const unsubscribe = onSessionLoss(cancel);
    return () => {
      unsubscribe();
      cancel();
    };
  }, [subject, tenantId, siteId]);

  useLayoutEffect(() => {
    if (selectedId) heading.current?.focus();
  }, [selectedId]);

  const isCurrent = useCallback((signal: AbortSignal) => (
    !signal.aborted && keycloak.authenticated && keycloak.subject === subject
  ), [subject]);

  const readInventory = useCallback(async (includeDecommissioned: boolean, signal?: AbortSignal) => {
    inventoryRequest.current?.abort();
    const controller = new AbortController();
    inventoryRequest.current = controller;
    const request = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    setInventory({ status: "loading" });
    try {
      const rows = (await loadWirelessSensors(tenantId, siteId, request, includeDecommissioned))
        .filter((row) => row.operatingMode === operatingMode);
      if (!isCurrent(request)) return false;
      setInventory({ status: "loaded", data: rows });
      setShowDecommissioned(includeDecommissioned);
      return true;
    } catch (error) {
      if (!isCurrent(request)) return false;
      if (isRefrigerationAccessDenied(error)) setInventory({ status: "denied" });
      else if (isRefrigerationDisabled(error)) setInventory({ status: "disabled" });
      else setInventory(readError(error, "Could not load wireless sensors."));
      return false;
    }
  }, [isCurrent, operatingMode, siteId, tenantId]);

  useEffect(() => {
    // Reconciliation can start before this mount effect runs.
    if (!inventoryRequest.current || inventoryRequest.current.signal.aborted) void readInventory(false);
  }, [readInventory]);

  async function readDetails(sensorId: string, parentSignal?: AbortSignal) {
    selectionRequest.current?.abort();
    historyRequest.current?.abort();
    setHistory(undefined);
    const controller = new AbortController();
    selectionRequest.current = controller;
    const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
    setSelection({ sensorId, record: { status: "loading" } });
    try {
      const [sensor, channels] = await Promise.all([
        loadWirelessSensor(tenantId, siteId, sensorId, signal),
        loadSensorChannels(tenantId, siteId, sensorId, signal),
      ]);
      if (sensor.operatingMode !== operatingMode) throw new Error("Sensor operating mode changed.");
      if (!isCurrent(signal)) return false;
      const mappings = await readMappings(tenantId, siteId, sensorId, channels, signal);
      if (!isCurrent(signal)) return false;
      setSelection({ sensorId, record: { status: "loaded", data: { sensor, channels, mappings } } });
      return mappings.status === "loaded";
    } catch (error) {
      if (!isCurrent(signal)) return false;
      setSelection({ sensorId, record: readError(error, "Could not load sensor details and channels.") });
      const { status, code } = refrigerationError(error);
      return status === 404 && code === "SENSOR_NOT_FOUND";
    }
  }

  async function showHistory(details: Details) {
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    setHistory({ status: "loading" });
    const result = await readMappings(tenantId, siteId, details.sensor.sensorId, details.channels, controller.signal, true);
    if (isCurrent(controller.signal)) setHistory(result);
  }

  function closeDetails() {
    selectionRequest.current?.abort();
    historyRequest.current?.abort();
    setSelection(undefined);
    setHistory(undefined);
  }

  const mutation = useRefrigerationMutation(tenantId, siteId, async (target, signal) => {
    // Include decommissioned sensors so reconciliation can reveal an applied decommission
    // or a matching registration that is absent from the default inventory.
    const [inventoryLoaded, detailsLoaded] = await Promise.all([
      readInventory(showDecommissioned || Boolean(target.decommission) || (target.uncertain && target.registration), signal),
      target.sensorId ? readDetails(target.sensorId, signal) : true,
    ]);
    return inventoryLoaded && detailsLoaded;
  }, "sensor");
  const pending = Boolean(mutation.state) || mutation.otherAreaPending;
  const blocked = pending || inventory.status !== "loaded";
  const reviewing = mutation.state?.phase === "review";

  if (inventory.status === "denied") return <Navigate to="/access-denied" replace />;

  const details = selection?.record.status === "loaded" ? selection.record.data : undefined;
  return (
    <>
      <BmsCard variant="section" className="min-w-0 space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-white">Wireless sensor inventory</h2>
          {inventory.status === "loaded" && <div className="flex flex-wrap gap-2">
            <BmsButton type="button" variant="secondary" disabled={Boolean(mutation.state)} onClick={() => {
              if (showDecommissioned && details?.sensor.lifecycleStatus === "DECOMMISSIONED") closeDetails();
              void readInventory(!showDecommissioned);
            }}>
              {showDecommissioned ? "Hide decommissioned sensors" : "Show decommissioned sensors"}
            </BmsButton>
            {canManage && (operatingMode === "PRODUCTION" || keycloak.hasRealmRole("ROOT_ADMIN"))
              && <BmsButton type="button" disabled={blocked} onClick={() => setDialog({ kind: "register" })}>Register sensor</BmsButton>}
          </div>}
        </div>
        {inventory.status === "loading" && <p role="status">Loading wireless sensors…</p>}
        {inventory.status === "disabled" && <p role="status" className="bms-empty-state">Refrigeration is disabled for this request.</p>}
        {inventory.status === "failed" && <>
          <p role="alert" className="text-rose-300">{inventory.message}</p>
          {!mutation.state && <BmsButton type="button" variant="secondary" onClick={() => void readInventory(showDecommissioned)}>Reload sensors</BmsButton>}
        </>}
        {mutation.otherAreaPending && <p role="status">Open Equipment to review the pending change.</p>}
        {mutation.notice && <p role={mutation.notice.error ? "alert" : "status"}
          className={mutation.notice.error ? "text-rose-300" : "text-emerald-300"}>{mutation.notice.message}</p>}
        {mutation.state && (
          <div className="space-y-3 rounded-xl border border-slate-500/40 p-4 text-slate-200">
            <p role="status">{mutation.state.phase === "refreshing" ? "Refreshing affected records…"
              : reviewing ? "Review the refreshed records. The original request may still have taken effect or may still complete."
                : mutation.state.message}</p>
            {mutation.state.phase === "needsRefresh" && (
              <BmsButton type="button" variant="secondary" onClick={mutation.reconcile}>Refresh affected records</BmsButton>
            )}
          </div>
        )}
        {inventory.status === "loaded" && (inventory.data.length ? (
          <div className="bms-table-wrap">
            <div role="region" aria-label="Wireless sensor inventory table" tabIndex={0} className="overflow-x-auto">
              <table className="bms-table min-w-96">
                <thead><tr><th scope="col">Sensor</th><th scope="col">Mode</th><th scope="col">Protocol</th><th scope="col">Lifecycle status</th><th scope="col">Details</th></tr></thead>
                <tbody>
                  {inventory.data.map((sensor) => (
                    <tr key={sensor.sensorId}>
                      <td className="font-medium [overflow-wrap:anywhere]">{sensor.displayName}</td>
                      <td><BmsBadge>{sensor.operatingMode}</BmsBadge></td>
                      <td>{sensor.protocol === "LORAWAN" ? "LoRaWAN" : "MQTT"}</td>
                      <td><BmsBadge>{lifecycleLabels[sensor.lifecycleStatus]}</BmsBadge></td>
                      <td><BmsButton type="button" size="sm" variant="secondary" aria-label={`View ${sensor.displayName}`}
                        aria-expanded={selectedId === sensor.sensorId} disabled={Boolean(mutation.state) && (!reviewing || Boolean(mutation.state?.sensorId))}
                        onClick={() => void readDetails(sensor.sensorId)}>View</BmsButton></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : <p className="bms-empty-state">No wireless sensors found.</p>)}
      </BmsCard>
      {selection && (
        <BmsCard variant="section" className="min-w-0 space-y-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold text-white [overflow-wrap:anywhere]">
              {details?.sensor.displayName ?? "Sensor details"}
            </h2>
            <BmsButton type="button" variant="ghost" disabled={Boolean(mutation.state)} onClick={closeDetails}>Close sensor details</BmsButton>
          </div>
          {selection.record.status === "loading" && <p role="status">Loading sensor details and channels…</p>}
          {selection.record.status === "failed" && <>
            <p role="alert" className="text-rose-300">{selection.record.message}</p>
            {!mutation.state && <BmsButton type="button" variant="secondary" onClick={() => void readDetails(selection.sensorId)}>Reload sensor details</BmsButton>}
          </>}
          {details && <SensorDetails tenantId={tenantId} siteId={siteId} operatingMode={operatingMode} details={details} history={history}
            canManage={canManage && !blocked && details.sensor.lifecycleStatus !== "DECOMMISSIONED"} openDialog={setDialog}
            retry={() => void readDetails(selection.sensorId)} canRetry={!mutation.state}
            toggleHistory={() => {
              if (history && history.status !== "failed") {
                historyRequest.current?.abort();
                setHistory(undefined);
              } else void showHistory(details);
            }} />}
        </BmsCard>
      )}
      {reviewing && (
        <BmsCard variant="section" className="space-y-3 p-4 text-slate-200">
          <p>{mutation.state?.registration
            ? "Check whether the sensor registration already exists before deciding whether to submit it again."
            : "Check the current sensor records before deciding whether to make another change."}</p>
          {details && mutation.state?.channelId && <p>Review channel <strong>{details.channels.find((channel) =>
            channel.channelId.toLowerCase() === mutation.state?.channelId?.toLowerCase())?.channelKey ?? mutation.state.channelId}</strong>.</p>}
          <BmsButton type="button" variant="secondary" onClick={mutation.acknowledgeReview}>I reviewed the records</BmsButton>
        </BmsCard>
      )}
      {dialog && <RefrigerationSensorDialog dialog={dialog} tenantId={tenantId} siteId={siteId}
        operatingMode={operatingMode} allowDemo={keycloak.hasRealmRole("ROOT_ADMIN")}
        blocked={blocked || !canManage} onClose={() => setDialog(undefined)} submit={(change) => {
          if (mutation.submit(change)) setDialog(undefined);
        }} />}
    </>
  );
}

function SensorDetails({ tenantId, siteId, details, history, canManage, openDialog, retry, canRetry, toggleHistory }:
  SiteScope & {
    details: Details; history?: Load<SensorMapping[]>; canManage: boolean; openDialog: (dialog: SensorDialog) => void;
    retry: () => void; canRetry: boolean; toggleHistory: () => void;
  }) {
  const { sensor, channels, mappings } = details;
  const active = sensor.lifecycleStatus === "ACTIVE";
  const lifecycleAction = sensor.lifecycleStatus === "INACTIVE" ? "decommission" : "deactivate";
  const currentMappings = mappings.status === "loaded" ? mappings.data : undefined;
  const mapped = new Map(currentMappings?.map((row) => [row.channelId.toLowerCase(), row]));
  const historyRows = history?.status === "loaded" ? history.data : undefined;
  const names = useMappingTargetNames(tenantId, siteId, currentMappings, historyRows);

  function targetLabel(row: SensorMapping) {
    const equipment = names.get(`equipment:${row.equipmentId.toLowerCase()}`) ?? `Equipment ${row.equipmentId}`;
    return row.shelfId ? `${equipment} / ${names.get(`${row.equipmentId.toLowerCase()}/${row.shelfId.toLowerCase()}`) ?? `Shelf ${row.shelfId}`}` : equipment;
  }

  return (
    <>
      <dl className="grid gap-2 text-sm text-slate-200 sm:grid-cols-2">
        <div><dt>Lifecycle status</dt><dd><BmsBadge>{lifecycleLabels[sensor.lifecycleStatus]}</BmsBadge></dd></div>
        <div><dt>Protocol</dt><dd>{sensor.protocol === "LORAWAN" ? "LoRaWAN" : "MQTT"}</dd></div>
        <div className="break-all"><dt>Identity namespace</dt><dd>{sensor.identityNamespace}</dd></div>
        <div className="break-all"><dt>{sensor.protocol === "LORAWAN" ? "DevEUI" : "Physical device ID"}</dt><dd>{sensor.physicalDeviceId}</dd></div>
        {sensor.manufacturer && <div className="break-all"><dt>Manufacturer</dt><dd>{sensor.manufacturer}</dd></div>}
        {sensor.model && <div className="break-all"><dt>Model</dt><dd>{sensor.model}</dd></div>}
      </dl>
      {canManage && (
        <>
          <div role="group" aria-label="Sensor actions" className="flex flex-wrap gap-2">
            <BmsButton type="button" variant="secondary" onClick={() => openDialog({ kind: "edit", sensor, channels })}>Edit sensor</BmsButton>
            {!active && <BmsButton type="button" variant="secondary" onClick={() => openDialog({ kind: "lifecycle", sensor, action: "activate" })}>Activate sensor</BmsButton>}
            <BmsButton type="button" variant="secondary" disabled={currentMappings?.length !== 0}
              onClick={() => openDialog({ kind: "lifecycle", sensor, action: lifecycleAction })}>
              {active ? "Deactivate sensor" : "Decommission sensor"}
            </BmsButton>
          </div>
          {Boolean(currentMappings?.length) && <p className="text-sm text-slate-300">Unmap current channels before changing this sensor’s lifecycle.</p>}
        </>
      )}
      <h3 className="text-lg font-semibold">Channels and current mappings</h3>
      {mappings.status === "failed" && (
        <div className="space-y-2">
          <p role="alert" className="text-rose-300">{mappings.message}</p>
          {canRetry && <BmsButton type="button" variant="secondary" onClick={retry}>Reload current mappings</BmsButton>}
        </div>
      )}
      {channels.length ? (
        <div className="bms-table-wrap">
          <div className="overflow-x-auto" role="region" aria-label="Sensor channels" tabIndex={0}>
            <table className="bms-table min-w-[32rem]">
              <thead><tr><th scope="col">Channel</th><th scope="col">Capability</th><th scope="col">Current target</th><th scope="col">Actions</th></tr></thead>
              <tbody>
                {channels.map((channel) => {
                  const capability = sensorCapabilities[channel.capabilityCode];
                  const current = mapped.get(channel.channelId.toLowerCase());
                  const measurement = channel.kind === "MEASUREMENT";
                  return (
                    <tr key={channel.channelId}>
                      <td className="[overflow-wrap:anywhere]">{channel.channelKey}</td>
                      <td>{capability.label}{capability.unit ? ` (${capability.unit})` : ""}{measurement ? "" : " · Diagnostic"}</td>
                      <td className="[overflow-wrap:anywhere]">{!measurement ? "—" : current ? targetLabel(current) : currentMappings ? "Unmapped" : "Unavailable"}</td>
                      <td><div className="flex flex-wrap gap-2">
                        {canManage && active && currentMappings && measurement && (
                          <BmsButton type="button" size="sm" variant="secondary" onClick={() => openDialog({ kind: "mapping", channel, current })}>
                            {current ? "Reassign" : "Map channel"}
                          </BmsButton>
                        )}
                        {canManage && current && (
                          <BmsButton type="button" size="sm" variant="ghost" onClick={() => openDialog({ kind: "unmap", channel })}>Unmap</BmsButton>
                        )}
                      </div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : <p className="bms-empty-state">No channels found.</p>}
      <BmsButton type="button" variant="secondary" onClick={toggleHistory}>
        {history?.status === "failed" ? "Retry mapping history" : history ? "Hide mapping history" : "Show mapping history"}
      </BmsButton>
      {history?.status === "loading" && <p role="status">Loading mapping history…</p>}
      {history?.status === "failed" && <p role="alert" className="text-rose-300">{history.message}</p>}
      {historyRows && (historyRows.length ? (
        <div className="bms-table-wrap">
          <div className="overflow-x-auto" role="region" aria-label="Mapping history" tabIndex={0}>
            <table className="bms-table min-w-[36rem]">
              <thead><tr><th scope="col">Channel</th><th scope="col">Target</th><th scope="col">Effective from (UTC)</th><th scope="col">Effective to (UTC)</th></tr></thead>
              <tbody>{historyRows.map((row) => (
                <tr key={row.mappingId}>
                  <td>{channels.find((channel) => channel.channelId.toLowerCase() === row.channelId.toLowerCase())?.channelKey}</td>
                  <td className="[overflow-wrap:anywhere]">{targetLabel(row)}</td>
                  <td><time dateTime={row.effectiveFrom}>{row.effectiveFrom}</time></td>
                  <td>{row.effectiveTo ? <time dateTime={row.effectiveTo}>{row.effectiveTo}</time> : "Current"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      ) : <p className="bms-empty-state">No mapping history found.</p>)}
    </>
  );
}

function useMappingTargetNames(tenantId: string, siteId: string, current?: SensorMapping[], history?: SensorMapping[]) {
  const [names, setNames] = useState(new Map<string, string>());
  const subject = keycloak.subject;
  useEffect(() => {
    const rows = [...(current ?? []), ...(history ?? [])];
    if (!rows.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const unsubscribe = onSessionLoss(() => controller.abort());
    const shelfEquipment = new Set(rows.filter((row) => row.shelfId).map((row) => row.equipmentId.toLowerCase()));
    void Promise.all([
      loadRefrigerationEquipment(tenantId, siteId, signal, true).catch(() => []),
      ...Array.from(shelfEquipment, (id) => loadRefrigerationShelves(tenantId, siteId, id, signal).catch(() => [])),
    ]).then(([equipment, ...shelves]) => {
      if (signal.aborted || !keycloak.authenticated || keycloak.subject !== subject) return;
      const refreshed = new Map(equipment.map((row) => [`equipment:${row.equipmentId.toLowerCase()}`, row.displayName]));
      for (const shelf of shelves.flat()) refreshed.set(`${shelf.equipmentId.toLowerCase()}/${shelf.shelfId.toLowerCase()}`, shelf.displayName);
      setNames(refreshed);
    });
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [current, history, siteId, subject, tenantId]);
  return names;
}
