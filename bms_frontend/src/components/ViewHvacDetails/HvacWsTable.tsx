/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
} from "react";
import {
  Activity,
  AlertCircle,
  Fan,
  Gauge,
  Thermometer,
  Wind,
  TriangleAlert,
  Boxes,
} from "lucide-react";

import type { HvacDto } from "@/api/bms";
import type { HvacSiteDetailsDto } from "@/types/hvac";
import { equipmentTelemetry, isFreshHvacReading, useSiteHvacTelemetry } from "@/hooks/useSiteHvacTelemetry";
import { readingValue } from "@/utils/hvacPointTelemetry";
import { selectTemperatureReading, siteAverageTemperature } from "@/utils/siteTemperature";
import { lifecycleStatusLabel } from "@/utils/hvacLifecycle";
import HvacCommandPanel from "@/components/Hvac/HvacCommandPanel";

function resolveExternalDeviceId(row: HvacSiteDetailsDto & { deviceId?: string; device_id?: string }) {
  return row.externalDeviceId || row.deviceId || row.device_id ||
    row.unitName?.match(/HVAC-(\d+)/i)?.[1]?.replace(/^/, "hvac-");
}

type HvacWsTableProps = {
  tenantId: string;
  siteId: string;

  /**
   * Optional because older/simple pages only display HVAC telemetry.
   *
   * Command-enabled pages should pass edgeControllerId.
   * If missing, the command panel is hidden safely.
   */
  edgeControllerId?: string;

  onSelectHvac?: (hvac: HvacDto) => void;
  selectedHvacId?: string;
};

const glassCard =
  "rounded-3xl border border-white/10 bg-white/5 shadow-[0_12px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl";

const HvacWsTable: FC<HvacWsTableProps> = ({
  tenantId,
  siteId,
  edgeControllerId,
  onSelectHvac,
  selectedHvacId,
}) => {
  const telemetry = useSiteHvacTelemetry(tenantId, siteId);
  const { rows, pointEvents, now, loading, blocked, error } = telemetry;
  const pointConnected = telemetry.connection === "connected";
  const [selection, setSelection] = useState<{ scope: string; id: string; device?: string }>();
  const restoredSelectionRef = useRef<string | null>(null);
  const scope = JSON.stringify([tenantId, siteId, edgeControllerId]);
  const selectedRow = selection?.scope === scope ? rows.find(row =>
    row.hvacId === selection.id && resolveExternalDeviceId(row) === selection.device) : undefined;
  const selectedHvac = selectedRow ? { ...selectedRow, externalDeviceId: resolveExternalDeviceId(selectedRow) } : null;
  const canUseCommandPanel = Boolean(edgeControllerId?.trim());

  useEffect(() => {
    if (selection && !selectedRow) setSelection(undefined);
  }, [selection, selectedRow]);

  useEffect(() => {
    if (!selectedHvacId) {
      restoredSelectionRef.current = null;
      return;
    }
    const row = rows.find(candidate => candidate.hvacId === selectedHvacId);
    if (!row || blocked || !onSelectHvac) return;
    const selectionKey = JSON.stringify([scope, selectedHvacId, row.lifecycleStatus, resolveExternalDeviceId(row)]);
    if (restoredSelectionRef.current === selectionKey) return;
    restoredSelectionRef.current = selectionKey;
    onSelectHvac({ ...row, externalDeviceId: resolveExternalDeviceId(row) } as HvacDto);
  }, [rows, selectedHvacId, onSelectHvac, scope, blocked]);

  const operational = useMemo(() => rows.map(row => equipmentTelemetry(telemetry, row.hvacId)), [rows, telemetry]);
  const activeUnits = operational.filter(item => item.state === "Running").length;
  const faultCount = operational.filter(item => item.state === "Faulted").length;

  const avgTemp = useMemo(
    () => pointConnected
      ? siteAverageTemperature(rows.filter(row => row.lifecycleStatus === "ACTIVE"), pointEvents, tenantId, siteId, now)
      : "-",
    [rows, pointEvents, tenantId, siteId, now, pointConnected]
  );

  const formatNumber = (value?: number | null, digits = 2) => {
    if (value === null || value === undefined || Number.isNaN(value)) {
      return "-";
    }

    return value.toFixed(digits);
  };

  const formatTime = (value?: string | null) => {
    if (!value) return "-";

    try {
      return new Date(value).toLocaleTimeString();
    } catch {
      return value;
    }
  };

  if (blocked) {
    return <div role="alert">HVAC telemetry is unavailable. Authorization required.</div>;
  }

  if (loading) {
    return (
      <div className={`${glassCard} p-6`}>
        <p className="text-slate-300">Loading HVAC details...</p>
      </div>
    );
  }

  if (error && rows.length === 0) {
    return (
      <div className="rounded-3xl border border-rose-500/20 bg-rose-500/10 p-6 shadow-[0_12px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl">
        <p className="font-medium text-rose-300">{error}</p>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6">
      {error && rows.length > 0 && (
        <div className="flex items-start gap-3 rounded-3xl border border-amber-400/20 bg-amber-500/10 p-4 shadow-[0_12px_40px_rgba(0,0,0,0.20)] backdrop-blur-xl">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <p className="text-sm font-medium text-amber-300">
            Background refresh failed. Showing last known data.
          </p>
        </div>
      )}

      <div className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div className={`${glassCard} p-5`}>
          <div className="mb-2 flex items-center gap-2 text-sm text-slate-400">
            <Activity className="h-4 w-4 text-emerald-300" />
            Active Units
          </div>
          <div className="text-4xl font-bold text-white">{activeUnits}</div>
        </div>

        <div className={`${glassCard} p-5`}>
          <div className="mb-2 flex items-center gap-2 text-sm text-slate-400">
            <TriangleAlert className="h-4 w-4 text-amber-300" />
            Faults
          </div>
          <div className="text-4xl font-bold text-amber-300">{faultCount}</div>
        </div>

        <div className={`${glassCard} p-5`}>
          <div className="mb-2 flex items-center gap-2 text-sm text-slate-400">
            <Thermometer className="h-4 w-4 text-cyan-300" />
            Avg Temp
          </div>
          <div className="text-4xl font-bold text-white">
            {avgTemp === "-" ? "-" : `${avgTemp}°C`}
          </div>
        </div>

        <div className={`${glassCard} p-5`}>
          <div className="mb-2 flex items-center gap-2 text-sm text-slate-400">
            <Boxes className="h-4 w-4 text-blue-300" />
            Total Units
          </div>
          <div className="text-4xl font-bold text-white">{rows.length}</div>
        </div>
      </div>

      <div className={`${glassCard} min-w-0 p-6`}>
        <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-blue-300">
              <SparkLine />
              Live Telemetry
            </div>

            <h2 className="mt-3 text-2xl font-bold text-white">
              HVAC Details
            </h2>

            <p className="mt-1 text-sm text-slate-400">
              Live HVAC data for mapped devices only. Click a row to send
              commands when an edge controller is available.
            </p>
          </div>
        </div>

        {!pointConnected && <p role="status" className="mb-3 text-sm text-amber-200">Live point telemetry disconnected — waiting for connection. Flexible readings are cleared.</p>}
        <div className="min-w-0 overflow-x-auto rounded-3xl border border-white/10">
          <table className="min-w-full border-collapse">
            <thead className="bg-white/5">
              <tr className="text-left text-xs uppercase tracking-wider text-slate-400">
                <th className="px-4 py-3">Unit</th>
                <th className="px-4 py-3">Temperature</th>
                <th className="px-4 py-3">Setpoint</th>
                <th className="px-4 py-3">On/Off</th>
                <th className="px-4 py-3">Fan</th>
                <th className="px-4 py-3">Flow</th>
                <th className="px-4 py-3">Fault</th>
                <th className="px-4 py-3">Last Update</th>
              </tr>
            </thead>

            <tbody className="bg-slate-950/30">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center">
                    <div className="mx-auto max-w-md rounded-2xl border border-dashed border-white/10 bg-white/5 p-6 text-sm text-slate-400">
                      No mapped HVAC devices found for this site.
                    </div>
                  </td>
                </tr>
              ) : (
                rows.map((row, index) => {
                  const externalDeviceId = resolveExternalDeviceId(row);
                  const cached = pointEvents[row.hvacId];
                  const event = row.lifecycleStatus === "ACTIVE" && cached?.tenantId === tenantId && cached?.siteId === siteId && cached?.externalDeviceId === row.externalDeviceId ? cached : null;
                  const physical = ["MODBUS_TCP", "MODBUS_RTU", "BACNET"].includes(row.protocol ?? "");
                  const hasLegacyTelemetry = row.lifecycleStatus === "ACTIVE" && (isFreshHvacReading(row.telemetryTime, now) ||
                    (!row.telemetryTime && !event && !physical && telemetry.connection !== "disconnected"));
                  const state = operational[index].state;
                  const temperature = selectTemperatureReading(event, now)?.reading;
                  const lastUpdate = event && (!row.telemetryTime || Date.parse(event.timestamp) > Date.parse(row.telemetryTime)) ? event.timestamp : row.telemetryTime;
                  const isSelected =
                    selectedHvac?.hvacId === row.hvacId ||
                    selectedHvac?.externalDeviceId === externalDeviceId ||
                    selectedHvacId === row.hvacId;

                  return (
                    <tr
                      key={
                        row.hvacId ??
                        row.externalDeviceId ??
                        `${row.hvacName}-${index}`
                      }
                      onClick={() => {
                        const selected = {
                          hvacId: row.hvacId,
                          edgeControllerId: edgeControllerId ?? "",
                          deviceId: externalDeviceId,
                          externalDeviceId,
                          hvacName: row.hvacName,
                          unitName: row.unitName,
                          protocol: row.protocol ?? null,
                          lifecycleStatus: row.lifecycleStatus,
                          temperature: row.temperature,
                          setpoint: row.setpoint,
                          onState: row.onState,
                          fanSpeed: row.fanSpeed,
                          flowRate: row.flowRate,
                          fault: row.fault,
                          telemetryTime: row.telemetryTime ?? undefined,
                        };

                        setSelection({ scope, id: row.hvacId, device: externalDeviceId });
                        onSelectHvac?.(selected as HvacDto);
                      }}
                      className={`cursor-pointer border-t border-white/10 text-slate-100 transition ${
                        isSelected ? "bg-cyan-500/15" : "hover:bg-white/5"
                      }`}
                    >
                      <td className="whitespace-nowrap px-4 py-4 text-sm font-medium">
                        <div className="flex items-center gap-3">
                          <div
                            className={`flex h-9 w-9 items-center justify-center rounded-2xl border border-white/10 ${
                              row.fault
                                ? "bg-rose-500/10 text-rose-300"
                                : row.onState
                                  ? "bg-cyan-500/10 text-cyan-300"
                                  : "bg-white/5 text-slate-400"
                            }`}
                          >
                            <div
                              className={state === "Running" ? "motion-safe:animate-spin" : ""}
                              style={
                                state === "Running"
                                  ? { animationDuration: "1.2s" }
                                  : undefined
                              }
                            >
                              <Fan className="h-5 w-5" />
                            </div>
                          </div>

                          <div>
                            <p className="text-white">
                              {row.unitName || row.hvacName}
                            </p>
                            <p className="text-xs text-slate-500">
                              {row.externalDeviceId || row.hvacId || "No ID"}
                            </p>
                            <p className="text-xs text-slate-300">{row.lifecycleStatus === "ACTIVE" ? state : lifecycleStatusLabel(row.lifecycleStatus)}</p>
                          </div>
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-4 py-4 text-sm">
                        <span className="inline-flex items-center gap-2 rounded-full border border-cyan-400/20 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300">
                          <Thermometer className="h-3.5 w-3.5" />
                          {temperature ? `${readingValue(temperature)}${temperature.engineeringUnit ? ` ${temperature.engineeringUnit}` : ""}` : hasLegacyTelemetry ? formatNumber(row.temperature) : "-"}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-4 py-4 text-sm">
                        <span className="inline-flex items-center gap-2 rounded-full border border-blue-400/20 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300">
                          <Gauge className="h-3.5 w-3.5" />
                          {hasLegacyTelemetry ? formatNumber(row.setpoint) : "-"}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-4 py-4 text-sm">
                        <span
                          className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                            row.onState
                              ? "border border-emerald-400/20 bg-emerald-500/10 text-emerald-300"
                              : "border border-white/10 bg-white/5 text-slate-300"
                          }`}
                        >
                          {!hasLegacyTelemetry || row.onState == null ? "-" : row.onState ? "ON" : "OFF"}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-4 py-4 text-sm text-slate-200">
                        {hasLegacyTelemetry && row.fanSpeed !== null && row.fanSpeed !== undefined
                          ? `${formatNumber(row.fanSpeed, 0)}%`
                          : "-"}
                      </td>

                      <td className="whitespace-nowrap px-4 py-4 text-sm">
                        <span className="inline-flex items-center gap-2 rounded-full border border-sky-400/20 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300">
                          <Wind className="h-3.5 w-3.5" />
                          {hasLegacyTelemetry && row.flowRate !== null && row.flowRate !== undefined
                            ? `${formatNumber(row.flowRate)} m³/h`
                            : "-"}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-4 py-4 text-sm">
                        <span
                          className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ${
                            row.fault
                              ? "border border-rose-400/20 bg-rose-500/10 text-rose-300"
                              : "border border-emerald-400/20 bg-emerald-500/10 text-emerald-300"
                          }`}
                        >
                          <TriangleAlert className="h-3.5 w-3.5" />
                          {!hasLegacyTelemetry || row.fault == null ? "-" : row.fault ? "FAULT" : "OK"}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-4 py-4 text-sm text-slate-400">
                        {formatTime(lastUpdate)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {canUseCommandPanel ? (
        <HvacCommandPanel
          tenantId={tenantId}
          siteId={siteId}
          edgeControllerId={edgeControllerId as string}
          selectedHvac={selectedHvac && (!selectedHvacId || selectedHvac.hvacId === selectedHvacId)
            ? selectedHvac : null}
        />
      ) : (
        <div className="rounded-3xl border border-amber-400/20 bg-amber-500/10 p-5 text-sm text-amber-200 shadow-[0_12px_40px_rgba(0,0,0,0.20)] backdrop-blur-xl">
          Command panel is hidden because this page did not receive an edge
          controller id. Open the site HVAC details page or pass
          <span className="mx-1 font-semibold">edgeControllerId</span>
          to enable commands.
        </div>
      )}
    </div>
  );
};

function SparkLine() {
  return (
    <span className="inline-flex items-center">
      <span className="h-1.5 w-1.5 rounded-full bg-blue-300" />
      <span className="mx-1 h-1.5 w-1.5 rounded-full bg-cyan-300" />
      <span className="h-1.5 w-1.5 rounded-full bg-purple-300" />
    </span>
  );
}

export default HvacWsTable;
