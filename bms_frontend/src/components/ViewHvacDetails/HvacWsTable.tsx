/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
} from "react";
import { Client, type IMessage, type StompSubscription } from "@stomp/stompjs";
import SockJS from "sockjs-client";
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

import type { HvacCurrentState, HvacSiteDetailsDto } from "../../types/hvac";
import { api } from "@/api/http";
import { keycloak, onSessionLoss } from "@/keycloak";

import { BmsApi, type HvacDto } from "@/api/bms";
import { POINT_STALE_MS, readingValue } from "@/utils/hvacPointTelemetry";
import type { HvacPointTelemetry } from "@/types/hvac";
import { selectTemperatureReading, siteAverageTemperature } from "@/utils/siteTemperature";
import { lifecycleStatusLabel, useHvacLifecycleRefresh, withoutLiveReadings } from "@/utils/hvacLifecycle";
import HvacCommandPanel from "@/components/Hvac/HvacCommandPanel";

function resolveExternalDeviceId(row: any): string | undefined {
  if (row.externalDeviceId) return row.externalDeviceId;
  if (row.deviceId) return row.deviceId;
  if (row.device_id) return row.device_id;

  const match = row.unitName?.match(/HVAC-(\d+)/i);
  if (match?.[1]) return `hvac-${match[1]}`;

  return undefined;
}

/**
 * SockJS expects an HTTP/HTTPS endpoint, not ws:// or wss://.
 *
 * Recommended:
 * - Set VITE_WS_BASE_URL in .env
 *
 * Example:
 * VITE_WS_BASE_URL=http://localhost:8084/ws
 * or
 * VITE_WS_BASE_URL=https://localhost:8084/ws
 */
function resolveSockJsEndpoint(): string {
  const envUrl = import.meta.env.VITE_WS_BASE_URL?.trim();

  if (envUrl) {
    return envUrl;
  }

  const protocol = window.location.protocol === "https:" ? "https" : "http";
  const hostname = window.location.hostname || "localhost";

  return `${protocol}://${hostname}:8084/ws`;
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
  const [rows, setRows] = useState<HvacSiteDetailsDto[]>([]);
  const [selectedHvac, setSelectedHvac] = useState<any | null>(null);
  const [pointEvents, setPointEvents] = useState<Record<string, HvacPointTelemetry>>({});
  const [pointConnected, setPointConnected] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { setPointEvents({}); }, [tenantId, siteId, edgeControllerId]);
  const pointSubscriptionRef = useRef<StompSubscription | null>(null);
  const restoredSelectionRef = useRef<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const scopeRef = useRef({ tenantId, siteId });
  scopeRef.current = { tenantId, siteId };
  const generationRef = useRef(0);
  const requestRef = useRef(0);
  const liveAfter = useRef(new Map<string, number>());
  const blockedRef = useRef(false);
  const [blocked, setBlocked] = useState(false);

  const clientRef = useRef<Client | null>(null);
  const subscriptionRef = useRef<StompSubscription | null>(null);

  const rowsRef = useRef<HvacSiteDetailsDto[]>([]);
  const liveByDeviceIdRef = useRef<Map<string, HvacCurrentState>>(new Map());
  const hasLoadedOnceRef = useRef<boolean>(false);

  /**
   * Prevents normal React cleanup / Vite refresh WebSocket closes
   * from being treated as real connection errors.
   */
  const manuallyClosingRef = useRef<boolean>(false);

  const canUseCommandPanel = Boolean(edgeControllerId && edgeControllerId.trim());

  const mergeMappedRowsWithLiveData = useCallback(
    (mappedRows: HvacSiteDetailsDto[]): HvacSiteDetailsDto[] => {
      const liveByDeviceId = liveByDeviceIdRef.current;

      return mappedRows.map((mappedRow) => {
        const externalKey = (mappedRow.externalDeviceId || "")
          .trim()
          .toLowerCase();

        if (!externalKey || mappedRow.lifecycleStatus !== "ACTIVE") {
          return mappedRow;
        }

        const live = liveByDeviceId.get(externalKey);

        if (!live) {
          return mappedRow;
        }

        return {
          ...mappedRow,
          unitName: mappedRow.unitName || live.unitName || mappedRow.hvacName,
          temperature: live.temperature,
          setpoint: live.setpoint,
          onState: live.onState,
          fanSpeed: live.fanSpeed,
          flowRate: live.flowRate,
          fault: live.fault,
          telemetryTime: live.telemetryTime,
        };
      });
    },
    []
  );

  const updateRows = useCallback(
    (updater: (current: HvacSiteDetailsDto[]) => HvacSiteDetailsDto[]) => {
      const next = updater(rowsRef.current);
      rowsRef.current = next;
      setRows(next);
    },
    []
  );

  const loadMappedRows = useCallback(
    async (showInitialLoader = false) => {
      if (!tenantId || !siteId || blockedRef.current || !keycloak.authenticated) return;
      const generation = generationRef.current;
      const request = ++requestRef.current;
      const isCurrent = () => request === requestRef.current && generation === generationRef.current && !blockedRef.current && keycloak.authenticated &&
        scopeRef.current.tenantId === tenantId && scopeRef.current.siteId === siteId;

      try {
        if (showInitialLoader) {
          setLoading(true);
        }

        setError(null);

        const [data, inventory] = await Promise.all([
          api<HvacSiteDetailsDto[]>(`/api/tenants/${tenantId}/sites/${siteId}/hvacs/details`),
          BmsApi.getHvacsByTenantSite(tenantId, siteId, false, false),
        ]);

        if (!isCurrent()) return;
        const inScope = (row: { tenantId?: string | null; siteId?: string | null }) =>
          (!row.tenantId || row.tenantId === tenantId) && (!row.siteId || row.siteId === siteId);
        const byId = new Map(inventory.filter(inScope).map(row => [row.hvacId, row]));
        const previousById = new Map(rowsRef.current.map(row => [row.hvacId, row]));
        const mappedRows = data.filter(row => inScope(row) && row.lifecycleStatus !== "DECOMMISSIONED" &&
          byId.has(row.hvacId) && byId.get(row.hvacId)?.lifecycleStatus !== "DECOMMISSIONED").map(row => {
          const lifecycleStatus = row.lifecycleStatus === "INACTIVE" ? "INACTIVE" : byId.get(row.hvacId)?.lifecycleStatus;
          const current = { ...row, lifecycleStatus };
          if (lifecycleStatus !== "ACTIVE") return withoutLiveReadings(current);
          const previous = previousById.get(row.hvacId);
          if (previous && previous.lifecycleStatus !== "ACTIVE" && !liveAfter.current.has(row.hvacId)) {
            liveAfter.current.set(row.hvacId, Date.now());
          }
          const minimum = liveAfter.current.get(row.hvacId);
          return minimum !== undefined && !(Date.parse(row.telemetryTime ?? "") >= minimum)
            ? withoutLiveReadings(current) : current;
        });
        const activeRows = mappedRows.filter(row => row.lifecycleStatus === "ACTIVE");
        const activeDevices = new Set(activeRows.map(row => row.externalDeviceId?.trim().toLowerCase()));
        for (const device of liveByDeviceIdRef.current.keys()) {
          if (!activeDevices.has(device)) liveByDeviceIdRef.current.delete(device);
        }
        setPointEvents(current => {
          const activeById = new Map(activeRows.map(row => [row.hvacId, row.externalDeviceId]));
          return Object.fromEntries(Object.entries(current).filter(([id, event]) => activeById.get(id) === event.externalDeviceId));
        });
        const mergedRows = mergeMappedRowsWithLiveData(mappedRows);

        rowsRef.current = mergedRows;
        setRows(mergedRows);
        setSelectedHvac((current: HvacSiteDetailsDto | null) => {
          if (!current) return null;
          const row = mergedRows.find(candidate => candidate.hvacId === current.hvacId &&
            resolveExternalDeviceId(candidate) === current.externalDeviceId);
          return row ? { ...row, externalDeviceId: resolveExternalDeviceId(row) } : null;
        });
        hasLoadedOnceRef.current = true;
      } catch (err) {
        if (!isCurrent()) return;
        if (err && typeof err === "object" && "status" in err &&
            (err.status === 401 || err.status === 403)) {
          blockedRef.current = true;
          setBlocked(true);
          liveByDeviceIdRef.current.clear();
          rowsRef.current = [];
          setRows([]);
          setSelectedHvac(null);
          setPointEvents({});
          void clientRef.current?.deactivate();
        }
        setError(
          err instanceof Error
            ? err.message
            : "Failed to load mapped HVAC rows."
        );

        if (!hasLoadedOnceRef.current) {
          rowsRef.current = [];
          setRows([]);
        }
      } finally {
        if (isCurrent()) {
          setLoading(false);
        }
      }
    },
    [tenantId, siteId, mergeMappedRowsWithLiveData]
  );

  /**
   * Reload mapped HVAC rows when tenant/site changes.
   *
   * This resets local live-state cache so data from another site
   * is not accidentally shown.
   */
  useEffect(() => {
    blockedRef.current = false;
    liveAfter.current.clear();
    setBlocked(false);
    hasLoadedOnceRef.current = false;
    liveByDeviceIdRef.current = new Map();
    rowsRef.current = [];

    setRows([]);
    setSelectedHvac(null);
    setError(null);
    setLoading(true);
    setPointEvents({});
    setPointConnected(false);

    loadMappedRows(true);
    return () => { generationRef.current += 1; };
  }, [tenantId, siteId, loadMappedRows]);

  /**
   * Background refresh for mapped rows.
   *
   * WebSocket updates live telemetry, but this interval catches:
   * - new mappings
   * - renamed HVACs
   * - backend changes
   */
  useEffect(() => {
    if (!tenantId || !siteId) return;

    const interval = window.setInterval(() => {
      setNow(Date.now());
      loadMappedRows(false);
    }, 15000);

    return () => window.clearInterval(interval);
  }, [tenantId, siteId, loadMappedRows]);

  /**
   * WebSocket/STOMP subscription for live HVAC telemetry.
   *
   * Only this component updates live telemetry state, avoiding
   * full dashboard refreshes for every telemetry message.
   */
  useEffect(() => {
    if (!tenantId || !siteId) return;

    let disposed = false;
    let connectionGeneration = 0;
    const isCurrent = () => !disposed && !blockedRef.current && Boolean(keycloak.authenticated) &&
      scopeRef.current.tenantId === tenantId && scopeRef.current.siteId === siteId;
    const deny = () => {
      if (disposed) return;
      blockedRef.current = true;
      setBlocked(true);
      setLoading(false);
      setError("HVAC telemetry authorization ended. Sign in again or select an authorized site.");
      liveByDeviceIdRef.current.clear();
      rowsRef.current = [];
      setRows([]);
      setSelectedHvac(null);
      setPointEvents({});
      void client.deactivate();
    };

    const clearTemperatures = () => {
      liveByDeviceIdRef.current.clear();
      updateRows(current => current.map(row => ({ ...row, temperature: null, telemetryTime: null })));
      setPointEvents({});
      setPointConnected(false);
    };

    const wsEndpoint = resolveSockJsEndpoint();
    const topic = `/topic/tenants/${tenantId}/sites/${siteId}/hvac`;

    manuallyClosingRef.current = false;

    if (clientRef.current) {
      manuallyClosingRef.current = true;
      subscriptionRef.current?.unsubscribe();
      subscriptionRef.current = null;
      clientRef.current.deactivate();
      clientRef.current = null;
      manuallyClosingRef.current = false;
    }

    const client = new Client({
      webSocketFactory: () => new SockJS(wsEndpoint) as unknown as WebSocket,

      beforeConnect: async () => {
        client.connectHeaders = {};
        try {
          if (!isCurrent()) { deny(); return; }
          await keycloak.updateToken(30);
          if (!isCurrent()) { void client.deactivate(); return; }
          if (!keycloak.token || keycloak.isTokenExpired(0)) { deny(); return; }
          client.connectHeaders = { Authorization: `Bearer ${keycloak.token}` };
        } catch {
          deny();
        }
      },
      reconnectDelay: 5000,
      heartbeatIncoming: 10000,
      heartbeatOutgoing: 10000,

      /**
       * Keep this disabled in production/dev performance testing.
       * Too much STOMP logging can make Chrome/Vivaldi CPU usage high.
       */
      debug: () => undefined,

      onConnect: () => {
        const connection = ++connectionGeneration;
        if (!isCurrent()) { void client.deactivate(); return; }
        subscriptionRef.current?.unsubscribe();

        pointSubscriptionRef.current?.unsubscribe();
        setPointConnected(true);
        setPointEvents({});
        pointSubscriptionRef.current = client.subscribe(`${topic}-points`, (message: IMessage) => {
          if (!isCurrent() || connection !== connectionGeneration) return;
          try {
            const event: HvacPointTelemetry = JSON.parse(message.body);
            const mapped = rowsRef.current.find(row => row.hvacId === event.hvacId && row.externalDeviceId === event.externalDeviceId);
            if (mapped?.lifecycleStatus !== "ACTIVE" || Date.parse(event.timestamp) < (liveAfter.current.get(event.hvacId) ?? 0) || event.tenantId !== tenantId || event.siteId !== siteId ||
              !Number.isSafeInteger(event.configVersion) || event.configVersion < 1 ||
              typeof event.source !== "string" || !Number.isFinite(Date.parse(event.timestamp)) ||
              !Array.isArray(event.readings) || event.readings.some(reading => !reading || typeof reading.pointId !== "string" || typeof reading.pointKey !== "string" || typeof reading.valueType !== "string") || new Set(event.readings.map(reading => reading.pointId)).size !== event.readings.length || Date.parse(event.timestamp) > Date.now() + POINT_STALE_MS) return;
            setNow(Date.now());
            setPointEvents(current => {
              const previous = current[event.hvacId];
              if (previous && previous.externalDeviceId === event.externalDeviceId && (event.configVersion < previous.configVersion ||
                event.configVersion === previous.configVersion && Date.parse(event.timestamp) < Date.parse(previous.timestamp))) return current;
              const readings = new Map(previous && previous.configVersion === event.configVersion && previous.externalDeviceId === event.externalDeviceId
                ? previous.readings.map(reading => [reading.pointId, reading]) : []);
              for (const reading of event.readings) readings.set(reading.pointId, { ...reading, observedAt: event.timestamp });
              return { ...current, [event.hvacId]: { ...event, readings: [...readings.values()] } };
            });
          } catch { /* Invalid frames cannot replace verified scoped readings. */ }
        });
        subscriptionRef.current = client.subscribe(topic, (message: IMessage) => {
          if (!isCurrent() || connection !== connectionGeneration) return;
          try {
            setNow(Date.now());
            const parsed = JSON.parse(message.body);

            const liveRows = Array.isArray(parsed)
              ? (parsed as HvacCurrentState[])
              : ([parsed] as HvacCurrentState[]);

            const nextLiveMap = new Map(liveByDeviceIdRef.current);

            for (const row of liveRows) {
              if (row.tenantId && row.tenantId !== tenantId || row.siteId && row.siteId !== siteId) continue;
              const key = (row.deviceId || "").trim().toLowerCase();

              const mapped = rowsRef.current.find(candidate => candidate.lifecycleStatus === "ACTIVE" &&
                candidate.externalDeviceId?.trim().toLowerCase() === key);
              if (!mapped || !key) continue;
              const minimum = liveAfter.current.get(mapped.hvacId);
              const timestamp = Date.parse(row.telemetryTime);
              if (minimum !== undefined && !(timestamp >= minimum)) continue;
              const previousTimestamp = Date.parse(nextLiveMap.get(key)?.telemetryTime ?? "");
              if (Number.isFinite(previousTimestamp) && !(timestamp >= previousTimestamp)) continue;
              nextLiveMap.set(key, row);
            }

            liveByDeviceIdRef.current = nextLiveMap;

            updateRows((currentRows) => {
              if (!isCurrent()) return [];
              if (!currentRows.length) return currentRows;

              return currentRows.map((mappedRow) => {
                const externalKey = (mappedRow.externalDeviceId || "")
                  .trim()
                  .toLowerCase();

                if (!externalKey || mappedRow.lifecycleStatus !== "ACTIVE") {
                  return mappedRow;
                }

                const live = nextLiveMap.get(externalKey);

                if (!live) {
                  return mappedRow;
                }

                return {
                  ...mappedRow,
                  unitName:
                    mappedRow.unitName || live.unitName || mappedRow.hvacName,
                  temperature: live.temperature,
                  setpoint: live.setpoint,
                  onState: live.onState,
                  fanSpeed: live.fanSpeed,
                  flowRate: live.flowRate,
                  fault: live.fault,
                  telemetryTime: live.telemetryTime,
                };
              });
            });

            /**
             * Keep command panel selected HVAC fresh when live telemetry arrives.
             */
            setSelectedHvac((current: any | null) => {
              if (!isCurrent()) return null;
              if (!current || current.lifecycleStatus !== "ACTIVE") return current;

              const currentKey = (
                current.externalDeviceId ||
                current.deviceId ||
                ""
              )
                .trim()
                .toLowerCase();

              if (!currentKey) return current;

              const live = nextLiveMap.get(currentKey);

              if (!live) return current;

              return {
                ...current,
                unitName: current.unitName || live.unitName || current.hvacName,
                temperature: live.temperature,
                setpoint: live.setpoint,
                onState: live.onState,
                fanSpeed: live.fanSpeed,
                flowRate: live.flowRate,
                fault: live.fault,
                telemetryTime: live.telemetryTime,
              };
            });
          } catch (parseError) {
            console.error("[HVAC WS] Error parsing payload:", parseError);
          }
        });
      },

      onStompError: (frame) => {
        void frame;
        deny();
      },

      onWebSocketError: (event) => {
        connectionGeneration++;
        if (!disposed) clearTemperatures();
        console.error("[HVAC WS] WebSocket error:", event);
      },

      onWebSocketClose: (event) => {
        connectionGeneration++;
        if (!disposed) clearTemperatures();
        if (manuallyClosingRef.current) {
          return;
        }

        console.warn("[HVAC WS] WebSocket closed:", event);
      },
    });

    const removeSessionListener = onSessionLoss(deny);
    clientRef.current = client;
    client.activate();

    return () => {
      disposed = true;
      removeSessionListener();
      manuallyClosingRef.current = true;

      subscriptionRef.current?.unsubscribe();
      subscriptionRef.current = null;

      pointSubscriptionRef.current?.unsubscribe();
      pointSubscriptionRef.current = null;
      client.deactivate();
      clientRef.current = null;
    };
  }, [tenantId, siteId, edgeControllerId, updateRows]);

  /**
   * Refresh mapped rows when browser tab becomes active again.
   */
  useEffect(() => {
    const handleFocus = () => {
      loadMappedRows(false);
    };

    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [loadMappedRows]);

  useHvacLifecycleRefresh(change => {
    const changed = new Set(change.hvacIds);
    const now = Date.now();
    for (const id of changed) liveAfter.current.set(id, now);
    for (const row of rowsRef.current) {
      if (!changed.has(row.hvacId)) continue;
      const key = row.externalDeviceId?.trim().toLowerCase();
      if (key) liveByDeviceIdRef.current.delete(key);
    }
    const remaining = rowsRef.current.filter(row => !changed.has(row.hvacId));
    rowsRef.current = remaining;
    setRows(remaining);
    setPointEvents(current => Object.fromEntries(Object.entries(current).filter(([id]) => !changed.has(id))));
    setSelectedHvac((current: HvacSiteDetailsDto | null) => current && changed.has(current.hvacId) ? null : current);
    void loadMappedRows();
  }, tenantId, siteId);

  // Restore Details navigation from already-loaded, authorized rows only.
  // This does not select a command target or change the telemetry lifecycle.
  useEffect(() => {
    if (!selectedHvacId) {
      restoredSelectionRef.current = null;
      return;
    }
    if (!keycloak.authenticated || blockedRef.current || !onSelectHvac) return;
    const row = rowsRef.current.find((candidate) => candidate.hvacId === selectedHvacId);
    if (!row) return;
    const selectionKey = `${tenantId}/${siteId}/${selectedHvacId}/${row.lifecycleStatus}`;
    if (restoredSelectionRef.current === selectionKey) return;
    restoredSelectionRef.current = selectionKey;
    onSelectHvac({
      ...row,
      externalDeviceId: resolveExternalDeviceId(row),
    } as HvacDto);
  }, [rows, selectedHvacId, onSelectHvac, tenantId, siteId]);

  const activeUnits = useMemo(
    () => rows.filter((row) => row.onState).length,
    [rows]
  );

  const faultCount = useMemo(
    () => rows.filter((row) => row.fault).length,
    [rows]
  );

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

  if (blocked || !keycloak.authenticated) {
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
                  const hasLegacyTelemetry = row.lifecycleStatus === "ACTIVE" && (Boolean(row.telemetryTime) || (!event && !physical));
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

                        setSelectedHvac(selected);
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
                              className={row.onState ? "animate-spin" : ""}
                              style={
                                row.onState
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
                            {row.lifecycleStatus !== "ACTIVE" && <p className="text-xs text-amber-200">{lifecycleStatusLabel(row.lifecycleStatus)}</p>}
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
