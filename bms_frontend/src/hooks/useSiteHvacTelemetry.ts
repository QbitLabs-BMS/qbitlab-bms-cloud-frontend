import { useCallback, useSyncExternalStore } from "react";
import { Client, type IMessage, type StompSubscription } from "@stomp/stompjs";
import SockJS from "sockjs-client";
import { BmsApi, type HvacDto } from "@/api/bms";
import { api } from "@/api/http";
import { keycloak, onSessionLoss } from "@/keycloak";
import type { HvacCurrentState, HvacPointTelemetry, HvacSiteDetailsDto } from "@/types/hvac";
import { POINT_STALE_MS, readingValue } from "@/utils/hvacPointTelemetry";
import { withoutLiveReadings, useHvacLifecycleRefresh } from "@/utils/hvacLifecycle";
import { canonicalProtocol } from "@/utils/hvacProtocol";
import { selectTemperatureReading } from "@/utils/siteTemperature";

type Connection = "waiting" | "connected" | "disconnected";
type Snapshot = {
  rows: HvacSiteDetailsDto[];
  inventory: HvacDto[];
  mappedIds: ReadonlySet<string>;
  reportedOffline: ReadonlySet<string>;
  pointEvents: Record<string, HvacPointTelemetry>;
  legacyEvents: ReadonlyMap<string, HvacCurrentState>;
  connection: Connection;
  loading: boolean;
  blocked: boolean;
  error?: string;
  now: number;
};

const empty: Snapshot = {
  rows: [], inventory: [], mappedIds: new Set(), reportedOffline: new Set(), pointEvents: {}, legacyEvents: new Map(),
  connection: "waiting", loading: true, blocked: false, now: 0,
};
const denied = { ...empty, loading: false, blocked: true };
const idle = { ...empty, loading: false };
const deviceKey = (id?: string) => id?.trim().toLowerCase() ?? "";
export const isFreshHvacReading = (timestamp: string | null | undefined, now: number) => {
  const age = now - Date.parse(timestamp ?? "");
  return age >= 0 && age <= POINT_STALE_MS;
};

const numeric = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const boolean = (value: unknown): boolean | undefined => typeof value === "boolean" ? value : undefined;

function liveFields(event: HvacCurrentState) {
  return {
    temperature: numeric(event.temperature), setpoint: numeric(event.setpoint),
    fanSpeed: numeric(event.fanSpeed), flowRate: numeric(event.flowRate),
    onState: boolean(event.onState), fault: boolean(event.fault), telemetryTime: event.telemetryTime,
  };
}

function sourceMatches(protocol?: string | null, source?: unknown, verifiedSimulatorMapping = false) {
  const [prefix, edgeKey] = typeof source === "string" ? source.split(":") : [];
  const mode = prefix?.trim().toUpperCase();
  const canonical = canonicalProtocol(protocol);
  if (mode === "SIMULATOR" || mode === "DEMO") return canonical === "SIMULATOR";
  // EDGE identifies the authenticated transport in both DEMO and PRODUCTION.
  if (mode === "EDGE") return canonical !== "SIMULATOR" || (verifiedSimulatorMapping && !!edgeKey?.trim());
  if (mode === "PRODUCTION") return canonical !== "SIMULATOR";
  return true;
}

function resolveSockJsEndpoint() {
  const { protocol, hostname } = window.location;
  return import.meta.env.VITE_WS_BASE_URL?.trim() || `${protocol}//${hostname || "localhost"}:8084/ws`;
}

function createSiteTelemetry(tenantId: string, siteId: string) {
  const listeners = new Set<() => void>();
  let snapshot = empty;
  let mappedRows: HvacSiteDetailsDto[] = [];
  let disposed = false;
  let request = 0;
  let generation = 0;
  let hasConnected = false;
  let expiryTimer: number | undefined;
  const liveAfter = new Map<string, number>();
  let subscriptions: StompSubscription[] = [];
  const active = () => !disposed && !snapshot.blocked && Boolean(keycloak.authenticated);
  const inScope = (record: { tenantId?: string | null; siteId?: string | null }) =>
    (!record.tenantId || record.tenantId === tenantId) && (!record.siteId || record.siteId === siteId);
  const exactlyScoped = (record: { tenantId?: string | null; siteId?: string | null }) =>
    record.tenantId === tenantId && record.siteId === siteId;

  function publish(update: Partial<Snapshot>) {
    snapshot = { ...snapshot, ...update, now: Date.now() };
    window.clearTimeout(expiryTimer);
    const times = [
      ...snapshot.rows.map(row => row.telemetryTime),
      ...Object.values(snapshot.pointEvents).flatMap(event =>
        [event.timestamp, ...event.readings.map(reading => reading.observedAt)]),
    ];
    let next = Infinity;
    for (const time of times) {
      const start = Date.parse(time ?? "");
      const change = start > snapshot.now ? start : start + POINT_STALE_MS + 1;
      if (change > snapshot.now) next = Math.min(next, change);
    }
    if (Number.isFinite(next)) expiryTimer = window.setTimeout(() => publish({}), next - snapshot.now);
    listeners.forEach(listener => listener());
  }

  function rowsWithEvents(events: Snapshot["legacyEvents"]) {
    return mappedRows.map(row => {
      const live = events.get(row.hvacId);
      return live ? { ...row, unitName: row.unitName || live.unitName || row.hvacName, ...liveFields(live) } : row;
    });
  }

  function deny() {
    if (disposed || snapshot.blocked) return;
    mappedRows = [];
    publish(denied);
    void client.deactivate();
  }

  async function load() {
    if (!active()) return;
    const attempt = ++request;
    try {
      const [details, installed] = await Promise.all([
        api<HvacSiteDetailsDto[]>(`/api/tenants/${tenantId}/sites/${siteId}/hvacs/details`, { handle403Redirect: false }),
        BmsApi.getHvacsByTenantSite(tenantId, siteId, false, false),
      ]);
      if (!active() || attempt !== request) return;
      const inventory = installed.filter(row => inScope(row) && row.lifecycleStatus !== "DECOMMISSIONED");
      const byId = new Map(inventory.map(row => [row.hvacId, row]));
      const detailsById = new Map(details.filter(inScope).map(row => [row.hvacId, row]));
      const previous = new Map(mappedRows.map(row => [row.hvacId, row]));
      mappedRows = details.filter(row => inScope(row) && byId.has(row.hvacId) && row.lifecycleStatus !== "DECOMMISSIONED").map(row => {
        const asset = byId.get(row.hvacId)!;
        const lifecycleStatus: HvacSiteDetailsDto["lifecycleStatus"] =
          row.lifecycleStatus === "INACTIVE" || asset.lifecycleStatus === "INACTIVE" ? "INACTIVE" :
          row.lifecycleStatus == null || row.lifecycleStatus === asset.lifecycleStatus ? asset.lifecycleStatus : undefined;
        const current = { ...row, protocol: asset.protocol ?? row.protocol, lifecycleStatus };
        const prior = previous.get(row.hvacId);
        if (prior && (prior.lifecycleStatus !== "ACTIVE" || prior.externalDeviceId !== row.externalDeviceId ||
            prior.protocol !== current.protocol)) liveAfter.set(row.hvacId, Date.now());
        const minimum = liveAfter.get(row.hvacId);
        return lifecycleStatus !== "ACTIVE" || hasConnected ||
          (minimum !== undefined && !(Date.parse(row.telemetryTime ?? "") >= minimum))
          ? withoutLiveReadings(current) : current;
      });

      const counts = new Map<string, number>();
      for (const row of mappedRows) {
        const device = deviceKey(row.externalDeviceId);
        if (device) counts.set(device, (counts.get(device) ?? 0) + 1);
      }
      const activeRows = new Map(mappedRows.filter(row => {
        const asset = byId.get(row.hvacId);
        const installedDevice = deviceKey(asset?.externalDeviceId ?? asset?.deviceId);
        const detailProtocol = canonicalProtocol(detailsById.get(row.hvacId)?.protocol);
        return row.lifecycleStatus === "ACTIVE" && counts.get(deviceKey(row.externalDeviceId)) === 1 &&
          (!installedDevice || installedDevice === deviceKey(row.externalDeviceId)) &&
          (!detailProtocol || !asset?.protocol || detailProtocol === canonicalProtocol(asset.protocol));
      }).map(row => [row.hvacId, row]));
      const simulatorMappings = new Set([...activeRows.values()].filter(row => {
        const asset = byId.get(row.hvacId);
        const detail = detailsById.get(row.hvacId);
        return asset && exactlyScoped(asset) && detail?.siteId === siteId && detail.mapped === true &&
          canonicalProtocol(asset.protocol) === "SIMULATOR" && canonicalProtocol(detail.protocol) === "SIMULATOR";
      }).map(row => row.hvacId));

      // Both streams use the same authorized, unambiguous device mapping.
      mappedRows = mappedRows.map(row => activeRows.has(row.hvacId) ? row : withoutLiveReadings(row));
      const pointEvents = Object.fromEntries(Object.entries(snapshot.pointEvents).filter(([id, event]) =>
        activeRows.get(id)?.externalDeviceId === event.externalDeviceId &&
        previous.get(id)?.protocol === activeRows.get(id)?.protocol &&
        sourceMatches(activeRows.get(id)?.protocol, event.source, simulatorMappings.has(id) && exactlyScoped(event))));
      const legacyEvents = new Map([...snapshot.legacyEvents].filter(([id, event]) => {
        const row = activeRows.get(id);
        return !!row && deviceKey(row.externalDeviceId) === deviceKey(event.deviceId) && previous.get(id)?.protocol === row.protocol &&
          sourceMatches(row.protocol, event.source, simulatorMappings.has(id) && exactlyScoped(event));
      }));
      mappings = activeRows;
      verifiedSimulatorMappings = simulatorMappings;
      const reportedOffline = new Set([...activeRows.keys()].filter(id => detailsById.get(id)?.online === false));
      publish({ inventory, mappedIds: new Set(activeRows.keys()), reportedOffline, pointEvents, legacyEvents,
        rows: rowsWithEvents(legacyEvents), loading: false, error: undefined });
    } catch (error) {
      if (!active() || attempt !== request) return;
      const status = (error as { status?: number } | null)?.status;
      if (status === 401 || status === 403) deny();
      else publish({ loading: false, error: error instanceof Error ? error.message : "Failed to load mapped HVAC rows." });
    }
  }

  let mappings = new Map<string, HvacSiteDetailsDto>();
  let verifiedSimulatorMappings = new Set<string>();
  function receivePoints({ body }: IMessage) {
    const event: HvacPointTelemetry = JSON.parse(body);
    const row = mappings.get(event.hvacId);
    const time = Date.parse(event.timestamp);
    if (!row || row.externalDeviceId !== event.externalDeviceId ||
        event.tenantId !== tenantId || event.siteId !== siteId ||
        typeof event.source !== "string" || !sourceMatches(row.protocol, event.source,
          verifiedSimulatorMappings.has(event.hvacId)) ||
        !Number.isSafeInteger(event.configVersion) || event.configVersion < 1 ||
        !Number.isFinite(time) || time > Date.now() + POINT_STALE_MS || time < (liveAfter.get(event.hvacId) ?? 0) ||
        !Array.isArray(event.readings) || event.readings.some(reading => !reading ||
          typeof reading.pointId !== "string" || typeof reading.pointKey !== "string" || typeof reading.valueType !== "string") ||
        new Set(event.readings.map(reading => reading.pointId)).size !== event.readings.length) return;
    const previous = snapshot.pointEvents[event.hvacId];
    if (previous && (event.configVersion < previous.configVersion ||
        event.configVersion === previous.configVersion && time < Date.parse(previous.timestamp))) return;
    const readings = new Map(previous?.configVersion === event.configVersion
      ? previous.readings.map(reading => [reading.pointId, reading]) : []);
    for (const reading of event.readings) readings.set(reading.pointId, { ...reading, observedAt: event.timestamp });
    publish({ pointEvents: { ...snapshot.pointEvents, [event.hvacId]: { ...event, readings: [...readings.values()] } } });
  }

  function receiveLegacy({ body }: IMessage) {
    const data: HvacCurrentState | HvacCurrentState[] = JSON.parse(body);
    const events = new Map(snapshot.legacyEvents);
    const byDevice = new Map([...mappings.values()].map(row => [deviceKey(row.externalDeviceId), row]));
    let changed = false;
    for (const event of Array.isArray(data) ? data : [data]) {
      if (!event || !inScope(event) || typeof event.deviceId !== "string") continue;
      const row = byDevice.get(deviceKey(event.deviceId));
      if (!row || !sourceMatches(row.protocol, event.source, verifiedSimulatorMappings.has(row.hvacId) &&
          exactlyScoped(event) && isFreshHvacReading(event.telemetryTime, Date.now()))) continue;
      const time = Date.parse(event.telemetryTime);
      const previousTime = Date.parse(events.get(row.hvacId)?.telemetryTime ?? "");
      const minimum = Math.max(liveAfter.get(row.hvacId) ?? 0, Number.isFinite(previousTime) ? previousTime : 0);
      if (Number.isFinite(time) ? time < minimum || time > Date.now() + POINT_STALE_MS :
        minimum > 0 || ["BACNET", "MODBUS_TCP", "MODBUS_RTU"].includes(row.protocol ?? "")) continue;
      events.set(row.hvacId, event);
      changed = true;
    }
    if (changed) publish({ legacyEvents: events, rows: rowsWithEvents(events) });
  }

  function transition(connection: Connection) {
    generation += 1;
    if (!active()) return;
    hasConnected = true;
    mappedRows = mappedRows.map(withoutLiveReadings);
    publish({ connection, rows: mappedRows, reportedOffline: new Set(), pointEvents: {}, legacyEvents: new Map() });
  }

  const topic = `/topic/tenants/${tenantId}/sites/${siteId}/hvac`;
  const client = new Client({
    webSocketFactory: () => new SockJS(resolveSockJsEndpoint()) as unknown as WebSocket,
    reconnectDelay: 5000,
    heartbeatIncoming: 10000,
    heartbeatOutgoing: 10000,
    beforeConnect: async () => {
      client.connectHeaders = {};
      try {
        if (!active()) { deny(); return; }
        await keycloak.updateToken(30);
        if (!active()) { void client.deactivate(); return; }
        if (!keycloak.token || keycloak.isTokenExpired(0)) { deny(); return; }
        client.connectHeaders = { Authorization: `Bearer ${keycloak.token}` };
      } catch {
        deny();
      }
    },
    onConnect: () => {
      if (!active()) { void client.deactivate(); return; }
      subscriptions.forEach(subscription => subscription.unsubscribe());
      transition("connected");
      const connection = generation;
      const guarded = (receive: (message: IMessage) => void) => (message: IMessage) => {
        if (!active() || connection !== generation) return;
        try { receive(message); } catch { /* Malformed frames cannot replace scoped readings. */ }
      };
      subscriptions = [
        client.subscribe(`${topic}-points`, guarded(receivePoints)),
        client.subscribe(topic, guarded(receiveLegacy)),
      ];
    },
    onStompError: deny,
    onWebSocketError: () => transition("disconnected"),
    onWebSocketClose: () => transition("disconnected"),
  });

  const stopSession = onSessionLoss(deny);
  let lastChange: Parameters<Parameters<typeof useHvacLifecycleRefresh>[0]>[0] | undefined;
  const invalidateInventory: Parameters<typeof useHvacLifecycleRefresh>[0] = change => {
    if (change === lastChange || !active()) return;
    lastChange = change;
    const ids = new Set(change.hvacIds);
    const now = Date.now();
    ids.forEach(id => { liveAfter.set(id, now); mappings.delete(id); verifiedSimulatorMappings.delete(id); });
    mappedRows = mappedRows.filter(row => !ids.has(row.hvacId));
    const legacyEvents = new Map([...snapshot.legacyEvents].filter(([id]) => !ids.has(id)));
    const pointEvents = Object.fromEntries(Object.entries(snapshot.pointEvents).filter(([id]) => !ids.has(id)));
    publish({ rows: rowsWithEvents(legacyEvents), inventory: snapshot.inventory.filter(row => !ids.has(row.hvacId)), mappedIds: new Set(mappings.keys()), legacyEvents, pointEvents });
    void load();
  };
  const refresh = () => void load();
  const interval = window.setInterval(refresh, 15000);
  window.addEventListener("focus", refresh);
  refresh();
  client.activate();
  return {
    listeners,
    invalidateInventory,
    getSnapshot: () => snapshot,
    stop() {
      disposed = true;
      stopSession();
      window.removeEventListener("focus", refresh);
      window.clearInterval(interval);
      window.clearTimeout(expiryTimer);
      subscriptions.forEach(subscription => subscription.unsubscribe());
      void client.deactivate();
    },
  };
}

const sites = new Map<string, ReturnType<typeof createSiteTelemetry>>();

export function useSiteHvacTelemetry(tenantId?: string, siteId?: string) {
  const key = JSON.stringify([tenantId, siteId]);
  const subscribe = useCallback((listener: () => void) => {
    if (!tenantId || !siteId || !keycloak.authenticated) return () => undefined;
    let site = sites.get(key);
    if (!site) {
      site = createSiteTelemetry(tenantId, siteId);
      sites.set(key, site);
    }
    site.listeners.add(listener);
    return () => {
      site.listeners.delete(listener);
      if (site.listeners.size) return;
      site.stop();
      sites.delete(key);
    };
  }, [key, tenantId, siteId]);
  const getSnapshot = useCallback(() => !tenantId || !siteId ? idle : !keycloak.authenticated ? denied :
    sites.get(key)?.getSnapshot() ?? empty, [key, tenantId, siteId]);
  const invalidateInventory = useCallback<Parameters<typeof useHvacLifecycleRefresh>[0]>(
    change => sites.get(key)?.invalidateInventory(change), [key],
  );
  useHvacLifecycleRefresh(invalidateInventory, tenantId, siteId);
  return useSyncExternalStore(subscribe, getSnapshot);
}

export type HvacOperationalState = "Running" | "Stopped" | "Faulted" | "Offline" | "Stale" | "Unknown";

export function equipmentTelemetry(snapshot: Snapshot, hvacId: string) {
  const legacy = snapshot.legacyEvents.get(hvacId);
  const point = snapshot.pointEvents[hvacId];
  const connected = !snapshot.blocked && snapshot.connection === "connected" && snapshot.mappedIds.has(hvacId);
  const fields = connected && legacy && isFreshHvacReading(legacy.telemetryTime, snapshot.now) ? liveFields(legacy) : undefined;
  const temperature = connected ? selectTemperatureReading(point, snapshot.now)?.reading : undefined;
  const readings = connected ? (point?.readings ?? []).filter(reading =>
    isFreshHvacReading(reading.observedAt ?? point?.timestamp, snapshot.now) && readingValue(reading) !== "Unavailable") : [];
  const legacyTime = Date.parse(legacy?.telemetryTime ?? "");
  const pointTime = Date.parse(point?.timestamp ?? "");
  const seen = pointTime > legacyTime || !Number.isFinite(legacyTime) ? point?.timestamp : legacy?.telemetryTime;
  const expired = [legacyTime, pointTime].some(time => snapshot.now - time > POINT_STALE_MS);
  const offline = snapshot.connection === "disconnected" ||
    snapshot.reportedOffline.has(hvacId) && !fields && !temperature && readings.length === 0;
  const state: HvacOperationalState = snapshot.blocked || !snapshot.mappedIds.has(hvacId) ? "Unknown"
    : offline ? "Offline"
    : fields?.fault === true ? "Faulted"
    : fields?.onState === true ? "Running"
    : fields?.onState === false ? "Stopped"
    : expired ? "Stale" : "Unknown";
  return {
    state, ...fields, readings: readings.filter(reading => reading.pointId !== temperature?.pointId), seen,
    temperature: temperature ? `${readingValue(temperature)}${temperature.engineeringUnit ? ` ${temperature.engineeringUnit}` : ""}`
      : fields?.temperature === undefined ? undefined : `${fields.temperature.toFixed(1)} °C`,
  };
}
export type EquipmentTelemetry = ReturnType<typeof equipmentTelemetry>;
