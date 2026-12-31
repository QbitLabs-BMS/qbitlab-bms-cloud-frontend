import { useCallback, useSyncExternalStore } from "react";
import { Client, type IMessage, type StompSubscription } from "@stomp/stompjs";
import SockJS from "sockjs-client";
import {
  loadEquipmentSensorMappings,
  loadAlarmPolicies,
  loadRefrigerationAlarmStatus,
  loadRefrigerationEquipment,
  loadRefrigerationMonitoring,
  loadRefrigerationShelves,
  parseRefrigerationMeasurement,
  sensorCapabilities,
  type RefrigerationEquipment,
  type RefrigerationMeasurement,
  type RefrigerationOperatingMode,
  type RefrigerationShelf,
  type SensorCapability,
  type SensorMapping,
  type AlarmPolicy,
  type RefrigerationAlarmStatus,
} from "@/api/refrigeration";
import { keycloak, onSessionLoss } from "@/keycloak";

export const REFRIGERATION_REFRESH_EVENT = "qbitlabs:refrigeration-refresh";

export type RefrigerationLiveChannel = {
  sensorId: string;
  channelId: string;
  capabilityCode: SensorCapability;
  unit: string | null;
  lastReceivedAt: string | null;
  measurement: RefrigerationMeasurement | null;
};

export type RefrigerationTelemetrySnapshot = {
  equipment: RefrigerationEquipment[];
  shelves: Record<string, RefrigerationShelf[]>;
  channels: RefrigerationLiveChannel[];
  alarmPolicies?: AlarmPolicy[];
  alarmStatuses?: RefrigerationAlarmStatus[];
  connection: "waiting" | "connected" | "disconnected";
  loading: boolean;
  blocked: boolean;
  now: number;
  error?: string;
};

const empty: RefrigerationTelemetrySnapshot = {
  equipment: [], shelves: {}, channels: [], alarmPolicies: undefined, alarmStatuses: undefined,
  connection: "waiting", loading: true, blocked: false, now: 0,
};
const denied = { ...empty, loading: false, blocked: true };
const idle = { ...empty, loading: false };
const lower = (value: string | null | undefined) => value?.toLowerCase() ?? "";

function newer(left: RefrigerationMeasurement, right: RefrigerationMeasurement) {
  const time = Date.parse(left.observedAt) - Date.parse(right.observedAt);
  return time > 0 || (time === 0 && left.eventId.localeCompare(right.eventId) > 0);
}

function resolveSockJsEndpoint() {
  const { protocol, hostname } = window.location;
  return import.meta.env.VITE_WS_BASE_URL?.trim() || `${protocol}//${hostname || "localhost"}:8084/ws`;
}

function createTelemetry(tenantId: string, siteId: string, operatingMode: RefrigerationOperatingMode, subject: string) {
  const listeners = new Set<() => void>();
  let snapshot = empty;
  let disposed = false;
  let loading = false;
  let refreshPending = false;
  let requestController: AbortController | undefined;
  let generation = 0;
  let subscription: StompSubscription | undefined;
  let mappings = new Map<string, SensorMapping>();
  let channelMetadata = new Map<string, Omit<RefrigerationLiveChannel, "measurement">>();
  const live = new Map<string, RefrigerationMeasurement>();
  const seen = new Set<string>();
  const active = () => !disposed && keycloak.authenticated && keycloak.subject === subject && !snapshot.blocked;

  function publish(update: Partial<RefrigerationTelemetrySnapshot>) {
    snapshot = { ...snapshot, ...update, now: Date.now() };
    listeners.forEach((listener) => listener());
  }

  function validAssociation(measurement: RefrigerationMeasurement, capability: SensorCapability) {
    const diagnostic = sensorCapabilities[capability].kind === "DEVICE_DIAGNOSTIC";
    if (diagnostic) {
      return measurement.mappingId === null && measurement.equipmentId === null && measurement.shelfId === null;
    }
    if (!measurement.mappingId || !measurement.equipmentId) return false;
    const mapping = mappings.get(lower(measurement.mappingId));
    return Boolean(mapping && lower(mapping.sensorId) === lower(measurement.sensorId)
      && lower(mapping.channelId) === lower(measurement.channelId)
      && lower(mapping.equipmentId) === lower(measurement.equipmentId)
      && lower(mapping.shelfId) === lower(measurement.shelfId));
  }

  function channelsWithLive(base = channelMetadata) {
    return [...base.values()].map((channel) => {
      const measurement = live.get(lower(channel.channelId));
      return { ...channel, measurement: measurement && validAssociation(measurement, channel.capabilityCode) ? measurement : null };
    });
  }

  async function refresh() {
    if (!active()) return;
    if (loading) { refreshPending = true; return; }
    loading = true;
    const controller = new AbortController();
    requestController = controller;
    try {
      const [allEquipment, monitoring, alarmResults] = await Promise.all([
        loadRefrigerationEquipment(tenantId, siteId, controller.signal),
        loadRefrigerationMonitoring(tenantId, siteId, operatingMode, controller.signal),
        Promise.allSettled([
          loadAlarmPolicies(tenantId, siteId, operatingMode, controller.signal),
          loadRefrigerationAlarmStatus(tenantId, siteId, operatingMode, controller.signal),
        ]),
      ]);
      if (!active()) return;
      const alarmFailure = alarmResults.find((result) => result.status === "rejected");
      if (alarmFailure?.status === "rejected") {
        const status = (alarmFailure.reason as { status?: number } | null)?.status;
        if (status === 401 || status === 403) { deny(); return; }
      }
      const alarmPolicies = alarmResults[0].status === "fulfilled" ? alarmResults[0].value : undefined;
      const alarmStatuses = alarmResults[1].status === "fulfilled" ? alarmResults[1].value : undefined;
      const equipment = allEquipment.filter((row) => row.operatingMode === operatingMode && row.lifecycleStatus !== "DECOMMISSIONED");
      const details = await Promise.all(equipment.map(async (row) => {
        const [shelves, currentMappings] = await Promise.all([
          loadRefrigerationShelves(tenantId, siteId, row.equipmentId, controller.signal),
          loadEquipmentSensorMappings(tenantId, siteId, row.equipmentId, controller.signal),
        ]);
        return { row, shelves: shelves.filter((shelf) => shelf.lifecycleStatus !== "DECOMMISSIONED"), currentMappings };
      }));
      if (!active()) return;
      mappings = new Map(details.flatMap(({ currentMappings }) => currentMappings)
        .map((mapping) => [lower(mapping.mappingId), mapping]));
      const nextMetadata = new Map<string, Omit<RefrigerationLiveChannel, "measurement">>();
      const snapshotMeasurements = new Map<string, RefrigerationMeasurement>();
      for (const sensor of monitoring) {
        if (sensor.lifecycleStatus === "DECOMMISSIONED") continue;
        for (const channel of sensor.channels) {
          nextMetadata.set(lower(channel.channelId), { sensorId: sensor.sensorId, channelId: channel.channelId,
            capabilityCode: channel.capabilityCode, unit: channel.unit, lastReceivedAt: channel.lastReceivedAt });
          if (channel.latestValidMeasurement) snapshotMeasurements.set(lower(channel.channelId), channel.latestValidMeasurement);
        }
      }
      channelMetadata = nextMetadata;
      for (const [channelId, measurement] of snapshotMeasurements) {
        const current = live.get(channelId);
        if (!current || newer(measurement, current)) live.set(channelId, measurement);
      }
      for (const channelId of [...live.keys()]) if (!nextMetadata.has(channelId)) live.delete(channelId);
      publish({ equipment, shelves: Object.fromEntries(details.map(({ row, shelves }) => [lower(row.equipmentId), shelves])),
        channels: channelsWithLive(), alarmPolicies, alarmStatuses, loading: false,
        error: alarmFailure ? "Failed to refresh refrigeration alarm status." : undefined });
    } catch (error) {
      if (!active()) return;
      const status = (error as { status?: number } | null)?.status;
      if (status === 401 || status === 403) deny();
      else publish({ loading: false, alarmPolicies: undefined, alarmStatuses: undefined,
        error: "Failed to refresh refrigeration monitoring." });
    } finally {
      loading = false;
      if (requestController === controller) requestController = undefined;
      if (refreshPending && active()) {
        refreshPending = false;
        void refresh();
      }
    }
  }

  function deny() {
    if (disposed || snapshot.blocked) return;
    mappings.clear();
    channelMetadata.clear();
    live.clear();
    requestController?.abort();
    publish(denied);
    void client.deactivate();
  }

  function receive({ body }: IMessage) {
    const payload = JSON.parse(body) as { tenantId?: unknown; siteId?: unknown; measurement?: unknown };
    if (payload.tenantId !== tenantId || payload.siteId !== siteId) return;
    const measurement = parseRefrigerationMeasurement(payload.measurement, tenantId, siteId, operatingMode);
    const metadata = channelMetadata.get(lower(measurement.channelId));
    if (!metadata || lower(metadata.sensorId) !== lower(measurement.sensorId) || measurement.quality !== "VALID"
      || !validAssociation(measurement, metadata.capabilityCode) || seen.has(lower(measurement.measurementId))) return;
    seen.add(lower(measurement.measurementId));
    if (seen.size > 1000) seen.delete(seen.values().next().value!);
    const current = live.get(lower(measurement.channelId));
    if (current && !newer(measurement, current)) return;
    live.set(lower(measurement.channelId), measurement);
    channelMetadata.set(lower(measurement.channelId), { ...metadata, lastReceivedAt: measurement.receivedAt });
    publish({ channels: channelsWithLive() });
  }

  function transition(connection: "connected" | "disconnected") {
    generation += 1;
    if (!active()) return;
    publish({ connection });
    if (connection === "connected") void refresh();
  }

  const topic = `/topic/tenants/${tenantId}/sites/${siteId}/refrigeration/${operatingMode === "DEMO" ? "demo/" : ""}measurements`;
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
        if (!active() || !keycloak.token || keycloak.isTokenExpired(0)) { deny(); return; }
        client.connectHeaders = { Authorization: `Bearer ${keycloak.token}` };
      } catch { deny(); }
    },
    onConnect: () => {
      if (!active()) { void client.deactivate(); return; }
      subscription?.unsubscribe();
      transition("connected");
      const connection = generation;
      subscription = client.subscribe(topic, (message) => {
        if (!active() || connection !== generation) return;
        try { receive(message); } catch { /* Malformed or out-of-scope frames cannot replace readings. */ }
      });
    },
    onStompError: deny,
    onWebSocketError: () => transition("disconnected"),
    onWebSocketClose: () => transition("disconnected"),
  });

  const sessionStop = onSessionLoss(deny);
  const eventRefresh = () => void refresh();
  window.addEventListener(REFRIGERATION_REFRESH_EVENT, eventRefresh);
  const interval = window.setInterval(eventRefresh, 30000);
  void refresh();
  client.activate();

  return {
    listeners,
    getSnapshot: () => snapshot,
    stop() {
      disposed = true;
      generation += 1;
      requestController?.abort();
      sessionStop();
      window.removeEventListener(REFRIGERATION_REFRESH_EVENT, eventRefresh);
      window.clearInterval(interval);
      subscription?.unsubscribe();
      void client.deactivate();
    },
  };
}

const stores = new Map<string, ReturnType<typeof createTelemetry>>();

export function useSiteRefrigerationTelemetry(
  tenantId: string, siteId: string, operatingMode: RefrigerationOperatingMode,
) {
  const subject = keycloak.subject;
  const key = JSON.stringify([subject, tenantId, siteId, operatingMode]);
  const subscribe = useCallback((listener: () => void) => {
    if (!subject || !keycloak.authenticated) return () => undefined;
    let store = stores.get(key);
    if (!store) {
      store = createTelemetry(tenantId, siteId, operatingMode, subject);
      stores.set(key, store);
    }
    store.listeners.add(listener);
    return () => {
      store!.listeners.delete(listener);
      if (!store!.listeners.size) {
        store!.stop();
        stores.delete(key);
      }
    };
  }, [key, operatingMode, siteId, subject, tenantId]);
  const getSnapshot = useCallback(() => !subject ? denied : stores.get(key)?.getSnapshot() ?? empty, [key, subject]);
  return useSyncExternalStore(subscribe, getSnapshot, () => idle);
}
