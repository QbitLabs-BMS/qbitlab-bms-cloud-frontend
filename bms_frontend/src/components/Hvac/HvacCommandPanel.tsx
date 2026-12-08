import { useHvacLifecycleRefresh } from "@/utils/hvacLifecycle";
/* eslint-disable react-hooks/exhaustive-deps */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  BmsApi,
  type CurrentUserDto,
  type EdgeCommandResponse,
  type HvacCommandType,
  type HvacProtocol,
  type HvacPointMappingResponse,
  type PhysicalHvacCommandRequest,
} from "@/api/bms";
import { BmsButton, BmsCard, BmsInput, BmsSelect } from "@/components/UI";

import { keycloak, onSessionLoss } from "@/keycloak";
import { createR1DemoCommand, isDemoOpen, type R1DemoCommand } from "@/api/r1Demo";
import { preflightPhysicalHvacCommand, type PhysicalPreflightRequest } from "@/api/physicalHvacPreflight";
import { HvacManufacturerPointsApi } from "@/api/hvacManufacturerPoints";
import type { HvacLifecycleStatus } from "@/types/hvac";
import { useR1DemoState } from "@/hooks/useR1DemoState";

import BmsDatePicker from "@/components/common/BmsDatePicker";
import BmsTimePicker from "@/components/common/BmsTimePicker";

type SelectedHvac = {
  hvacId?: string | null;
  externalDeviceId?: string | null;
  hvacName?: string | null;
  unitName?: string | null;
  protocol?: string | null;
  lifecycleStatus?: HvacLifecycleStatus | null;

  temperature?: number | null;
  setpoint?: number | null;
  onState?: boolean | null;
  fanSpeed?: number | null;
  flowRate?: number | null;
  fault?: boolean | null;
};

type Props = {
  tenantId: string;
  siteId: string;
  edgeControllerId: string;
  selectedHvac: SelectedHvac | null;
  historyOnly?: boolean;
};

type CommandFilter = "ALL" | "ACTIVE" | "COMPLETED" | "REJECTED" | "EXPIRED";

type TimeFilter =
  | "ALL_TIME"
  | "LAST_1_HOUR"
  | "TODAY"
  | "LAST_24_HOURS"
  | "CUSTOM";

const MIN_SETPOINT = 16;
const MAX_SETPOINT = 30;

function normalizeRole(role: string): string {
  return role.startsWith("ROLE_") ? role.replace("ROLE_", "") : role;
}

function activeStatus(status?: string | null) {
  return status === "PENDING" || status === "PICKED_UP";
}

const PANEL_SAFE_WIDTH =
  "w-full min-w-0 max-w-full overflow-x-hidden";

export default function HvacCommandPanel({
  tenantId,
  siteId,
  edgeControllerId,
  selectedHvac,
  historyOnly = false,
}: Props) {
  const [blockingReasons, setBlockingReasons] = useState<string[]>([]);
  const physicalRevision = useRef(0);
  const [fanValue, setFanValue] = useState("");
  const [vendorValue, setVendorValue] = useState("");
  const [vendorPointId, setVendorPointId] = useState("");
  const [vendorPoints, setVendorPoints] = useState<{ context: string; points: { id: string; label: string }[] } | null>(null);
  const [pointsLoading, setPointsLoading] = useState(false);
  const [pointsMessage, setPointsMessage] = useState<string | null>(null);
  const pointsBusy = useRef(false);
  const [approvingCommand, setApprovingCommand] = useState<string | null>(null);
  const [approvalMessage, setApprovalMessage] = useState<string | null>(null);
  const [onState, setOnState] = useState(true);
  const [setpoint, setSetpoint] = useState(22);

  const [recentCommands, setRecentCommands] = useState<EdgeCommandResponse[]>(
    []
  );

  const [commandFilter, setCommandFilter] = useState<CommandFilter>("ALL");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("ALL_TIME");

  const [customFromDate, setCustomFromDate] = useState("");
  const [customFromTime, setCustomFromTime] = useState("");
  const [customToDate, setCustomToDate] = useState("");
  const [customToTime, setCustomToTime] = useState("");

  const [historyError, setHistoryError] = useState<string | null>(null);
  const sessionEnded = useRef(false);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [lastCommand, setLastCommand] = useState<EdgeCommandResponse | null>(
    null
  );
  const [currentUser, setCurrentUser] = useState<CurrentUserDto | null>(null);

  useEffect(() => {
    BmsApi.getCurrentUser()
      .then(setCurrentUser)
      .catch(() => setCurrentUser(null));
  }, []);

  const roles = useMemo(() => {
    return (currentUser?.roles ?? []).map(normalizeRole);
  }, [currentUser?.roles]);

  const isAdmin = useMemo(() => {
    return roles.includes("ADMIN") || roles.includes("BMS_ADMIN");
  }, [roles]);

  const isSiteManager = useMemo(() => {
    return roles.includes("SITE_MANAGER");
  }, [roles]);

  const isTechnician = useMemo(() => {
    return roles.includes("TECHNICIAN");
  }, [roles]);

  const canAuditCommands = useMemo(() => {
    return isAdmin || isSiteManager;
  }, [isAdmin, isSiteManager]);

  const isTechnicianOnly = useMemo(() => {
    return isTechnician && !canAuditCommands;
  }, [isTechnician, canAuditCommands]);

  const hasCommandTarget = useMemo(() => {
    return Boolean(
      tenantId &&
        siteId &&
        edgeControllerId &&
        selectedHvac?.hvacId &&
        selectedHvac?.externalDeviceId &&
        selectedHvac?.protocol
    );
  }, [
    tenantId,
    siteId,
    edgeControllerId,
    selectedHvac?.hvacId,
    selectedHvac?.externalDeviceId,
    selectedHvac?.protocol,
  ]);

  const hvacId = selectedHvac?.hvacId;
  const lifecycleScope = JSON.stringify([tenantId, siteId, edgeControllerId, hvacId, selectedHvac?.protocol, selectedHvac?.externalDeviceId, selectedHvac?.lifecycleStatus, historyOnly]);
  const lifecycleScopeRef = useRef(lifecycleScope);
  lifecycleScopeRef.current = lifecycleScope;
  const [lifecycle, setLifecycle] = useState<{ scope: string; status?: HvacLifecycleStatus | null } | null>(null);
  const observedStatus = selectedHvac?.lifecycleStatus;
  const [lifecycleRefresh, setLifecycleRefresh] = useState(0);
  const lifecycleMutation = useRef(0);
  useHvacLifecycleRefresh(change => {
    if (!hvacId || !change.hvacIds.includes(hvacId)) return;
    physicalRevision.current += 1;
    lifecycleMutation.current += 1;
    setLifecycle(null);
    if (change.status === "ACTIVE") setLifecycleRefresh(revision => revision + 1);
  }, tenantId, siteId);
  const lifecycleStatus = observedStatus === "INACTIVE" || observedStatus === "DECOMMISSIONED"
    ? observedStatus : lifecycle?.scope === lifecycleScope ? lifecycle.status : undefined;

  const readLifecycle = useCallback(async () => {
    if (!hvacId || !tenantId || !siteId || historyOnly || !keycloak.authenticated) return;
    if (["ROOT_ADMIN", "BMS_ADMIN", "SITE_MANAGER"].some(role => keycloak.hasRealmRole(role))) {
      const record = await BmsApi.getHvacLifecycle(tenantId, siteId, hvacId);
      if (record.tenantId === tenantId && record.siteId === siteId && record.hvacId === hvacId) return record.lifecycleStatus;
      return;
    }
    // Legacy control roles can read current equipment through the scoped card endpoint.
    const records = await BmsApi.getHvacsByTenantSite(tenantId, siteId, false, false);
    return records.find(record => record.hvacId === hvacId &&
      (!record.tenantId || record.tenantId === tenantId) && (!record.siteId || record.siteId === siteId))?.lifecycleStatus;
  }, [tenantId, siteId, hvacId, historyOnly]);

  const protocol = useMemo<HvacProtocol>(() =>
    (selectedHvac?.protocol ?? "").trim().toUpperCase(), [selectedHvac?.protocol]);
  const isSimulator = protocol === "SIMULATOR";
  const isProduction = import.meta.env.PROD;
  const demo = useR1DemoState(tenantId, siteId, edgeControllerId);
  const demoReady = demo.root && isDemoOpen(demo.state, edgeControllerId);
  const mappingScope = JSON.stringify([tenantId, siteId, edgeControllerId, hvacId, selectedHvac?.externalDeviceId]);
  const [mappingSnapshot, setMappingSnapshot] = useState<{ scope: string; value: HvacPointMappingResponse } | null>(null);
  const [mappingRefresh, setMappingRefresh] = useState(0);
  useEffect(() => {
    if (!isSimulator || !demo.root || !hvacId || !tenantId || !siteId) return;
    let cancelled = false;
    setMappingSnapshot(null);
    void BmsApi.getHvacPointMapping(tenantId, siteId, hvacId).then(value => {
      if (!cancelled && value && value.tenantId === tenantId && value.siteId === siteId &&
          value.hvacId === hvacId && value.edgeControllerId === edgeControllerId &&
          value.externalDeviceId === selectedHvac?.externalDeviceId && value.protocol === "SIMULATOR") {
        setMappingSnapshot({ scope: mappingScope, value });
      }
    }).catch(() => { if (!cancelled) setMappingSnapshot(null); });
    return () => { cancelled = true; };
  }, [isSimulator, demo.root, tenantId, siteId, hvacId, edgeControllerId, selectedHvac?.externalDeviceId, mappingScope, mappingRefresh]);
  const mapping = mappingSnapshot?.scope === mappingScope && mappingSnapshot.value.enabled === true
    ? mappingSnapshot.value : null;
  const canSendCommand = hasCommandTarget && !historyOnly && lifecycleStatus === "ACTIVE" &&
    (!isSimulator || mapping !== null);
  const demoMessages = {
    ready: "Last verified DEMO/OPEN. Commands require current verification.",
    pending: "Verification in progress. Commands are disabled.",
    failed: `Verification failed. Commands are disabled. ${demo.error ?? ""}`,
    expired: "Verification expired or unavailable. Commands are disabled. Refresh DEMO state.",
    closed: "DEMO gate is closed. Commands are disabled.",
    unauthorized: "ROOT_ADMIN authorization is required. Commands are disabled.",
  };
  const demoStatus = !demo.root ? "unauthorized"
    : demo.error ? "failed"
    : demo.expired ? "expired"
    // A fresh prior OPEN result is informational only; demo.state remains null while checking.
    : demo.verifying && demo.backgroundVerification && isDemoOpen(demo.displayState, edgeControllerId) ? "ready"
    : demo.verifying && demo.backgroundVerification && demo.displayState?.gateState === "CLOSED" ? "closed"
    : demo.verifying ? "pending"
    : demoReady ? "ready"
    : demo.state?.gateState === "CLOSED" ? "closed" : "expired";
  // Preserve disabled contrast, but avoid an opacity animation on every safety check.
  // Use the same muted treatment for ready and fresh OPEN background checks.
  // Native disabled and the send guard still block every pending verification.
  const demoButtonClass = isSimulator
    ? `transition-none ${demoStatus === "ready" && !loading ? "opacity-75 disabled:opacity-75" : ""}`
    : "";
  const physicalAuthorized = isAdmin && keycloak.authenticated &&
    (keycloak.hasRealmRole("ADMIN") || keycloak.hasRealmRole("BMS_ADMIN"));
  const isModbus = ["MODBUS_TCP", "MODBUS_RTU"].includes(protocol);
  const physicalSupported = ["MODBUS_TCP", "MODBUS_RTU", "BACNET", "BACNET_IP"].includes(protocol);
  const physicalAvailable = physicalAuthorized && physicalSupported && canSendCommand;
  const physicalContext = JSON.stringify([tenantId, siteId, edgeControllerId, selectedHvac?.hvacId, protocol, selectedHvac?.externalDeviceId]);
  const latestPhysical = useRef({ context: physicalContext, authorized: physicalAvailable });
  latestPhysical.current = { context: physicalContext, authorized: physicalAvailable };
  const canSetSetpoint = isSimulator ? demoReady && mapping?.writableSetpoint === true &&
    mapping.setpointPoint === "simulator.setpoint" : physicalAvailable;
  const canSetOnOff = isSimulator ? demoReady && mapping?.writableOnoff === true &&
    mapping.onoffPoint === "simulator.on_state" : physicalAvailable;
  const generation = useRef(0);
  const commandBusy = useRef(false);
  useEffect(() => {
    generation.current += 1;
    physicalRevision.current += 1;
    setBlockingReasons([]);
    setApprovingCommand(null);
    setApprovalMessage(null);
    setFanValue(""); setVendorValue(""); setVendorPointId(""); setVendorPoints(null);
    setPointsLoading(false); setPointsMessage(null); pointsBusy.current = false;
    sessionEnded.current = false;
    setHistoryError(null);
    commandBusy.current = false;
    setLoading(false);
    setRecentCommands([]);
    setLastCommand(null);
    setStatusMessage(null);
    const unsubscribe = onSessionLoss(() => {
      generation.current += 1;
      sessionEnded.current = true;
      setLifecycle(null);
      setVendorPoints(null); setVendorPointId(""); setFanValue(""); setVendorValue(""); setPointsMessage(null);
      physicalRevision.current += 1;
      setBlockingReasons([]);
      setApprovingCommand(null);
      setApprovalMessage(null);
      setHistoryError(null);
      setCurrentUser(null);
      setLastCommand(null);
      setRecentCommands([]);
      setStatusMessage(null);
    });
    return () => { generation.current += 1; unsubscribe(); };
  }, [tenantId, siteId, edgeControllerId, selectedHvac?.hvacId, selectedHvac?.protocol, selectedHvac?.externalDeviceId]);

  useEffect(() => {
    if (!hvacId || historyOnly) return;
    let cancelled = false;
    const current = generation.current;
    const mutation = lifecycleMutation.current;
    setLifecycle(null);
    void readLifecycle().catch(() => undefined).then(status => {
      if (!cancelled && mutation === lifecycleMutation.current && current === generation.current && lifecycleScopeRef.current === lifecycleScope && keycloak.authenticated) {
        setLifecycle({ scope: lifecycleScope, status });
      }
    });
    return () => { cancelled = true; };
  }, [hvacId, historyOnly, lifecycleScope, readLifecycle, lifecycleRefresh]);

  async function verifyActiveLifecycle(stillCurrent: () => boolean, setMessage: (message: string) => void) {
    const mutation = lifecycleMutation.current;
    const status = await readLifecycle().catch(() => undefined);
    if (mutation !== lifecycleMutation.current || !stillCurrent() || lifecycleScopeRef.current !== lifecycleScope) return false;
    setLifecycle({ scope: lifecycleScope, status });
    if (status === "ACTIVE") return true;
    setMessage(status ? `HVAC lifecycle is ${status}. New BMS commands are disabled.`
      : "HVAC lifecycle could not be verified. Refresh the equipment details before trying again.");
    return false;
  }

  const canRestart = isSimulator ? demoReady && mapping?.writableRestart === true
    : isAdmin || isSiteManager || isTechnician;

  const canSimulateFault = isSimulator && demoReady && !isProduction;
  const canClearFault = isSimulator && demoReady && !isProduction;

  function buildCustomDateTime(
    date: string,
    time: string,
    isEndOfDay = false
  ) {
    if (!date) return null;

    const safeTime = time || (isEndOfDay ? "23:59" : "00:00");
    const value = new Date(`${date}T${safeTime}`);

    if (Number.isNaN(value.getTime())) {
      return null;
    }

    return value;
  }

  function isCommandInsideTimeFilter(
    command: EdgeCommandResponse,
    filter: TimeFilter
  ) {
    if (filter === "ALL_TIME") return true;
    if (!command.requestedAt) return false;

    const requestedAt = new Date(command.requestedAt);
    const now = new Date();

    if (Number.isNaN(requestedAt.getTime())) return false;

    if (filter === "LAST_1_HOUR") {
      const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
      return requestedAt >= oneHourAgo;
    }

    if (filter === "LAST_24_HOURS") {
      const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      return requestedAt >= twentyFourHoursAgo;
    }

    if (filter === "TODAY") {
      return (
        requestedAt.getFullYear() === now.getFullYear() &&
        requestedAt.getMonth() === now.getMonth() &&
        requestedAt.getDate() === now.getDate()
      );
    }

    if (filter === "CUSTOM") {
      const fromDate = buildCustomDateTime(
        customFromDate,
        customFromTime,
        false
      );
      const toDate = buildCustomDateTime(customToDate, customToTime, true);

      if (fromDate && requestedAt < fromDate) return false;
      if (toDate && requestedAt > toDate) return false;

      return true;
    }

    return true;
  }

  const filteredCommands = useMemo(() => {
    const statusFiltered =
      commandFilter === "ALL"
        ? recentCommands
        : commandFilter === "ACTIVE"
          ? recentCommands.filter((command) => activeStatus(command.status))
          : recentCommands.filter((command) => command.status === commandFilter);

    return statusFiltered.filter((command) =>
      isCommandInsideTimeFilter(command, timeFilter)
    );
  }, [
    recentCommands,
    commandFilter,
    timeFilter,
    customFromDate,
    customFromTime,
    customToDate,
    customToTime,
  ]);

  const hasActiveCommands = useMemo(() => {
    const tableHasActiveCommand = recentCommands.some((command) =>
      activeStatus(command.status)
    );

    const bannerHasActiveCommand = activeStatus(lastCommand?.status);

    return tableHasActiveCommand || bannerHasActiveCommand;
  }, [recentCommands, lastCommand?.status]);

  // Seed command drafts on target changes only; live readings must not overwrite edits.
  useEffect(() => {
    if (!selectedHvac) return;

    setOnState(selectedHvac.onState ?? true);
    setSetpoint(Number(selectedHvac.setpoint ?? 22));
  }, [
    tenantId,
    siteId,
    edgeControllerId,
    selectedHvac?.hvacId,
    selectedHvac?.externalDeviceId,
    selectedHvac?.protocol,
  ]);

  useEffect(() => {
    setStatusMessage(null);
    setLastCommand(null);
  }, [selectedHvac?.hvacId, selectedHvac?.externalDeviceId]);

  const refreshRecentCommands = useCallback(async () => {
    if (!tenantId || !siteId || sessionEnded.current || !keycloak.authenticated) return;

    const current = generation.current;
    try {
      const data = await BmsApi.listHvacCommands(tenantId, siteId);
      if (current === generation.current) {
        setRecentCommands(data.filter(command => command.tenantId === tenantId && command.siteId === siteId &&
          (!historyOnly || command.hvacId === hvacId)));
        setHistoryError(null);
      }
    } catch (error) {
      console.error("Failed to load recent HVAC commands", error);
      if (current === generation.current) {
        setRecentCommands([]);
        setHistoryError("Command history could not be loaded. Refresh to check the outcome; do not retry a command blindly.");
      }
    }
  }, [tenantId, siteId, historyOnly, hvacId]);

  useEffect(() => {
    refreshRecentCommands();
  }, [refreshRecentCommands]);

  useEffect(() => {
    if (!tenantId || !siteId) return;

    const intervalMs = hasActiveCommands ? 2000 : 10000;

    const intervalId = window.setInterval(() => {
      refreshRecentCommands();
    }, intervalMs);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [tenantId, siteId, hasActiveCommands, refreshRecentCommands]);

  function getCommandMessage(command: EdgeCommandResponse) {
    if (command.status === "UNCERTAIN" || command.status === "UNKNOWN" || !["PENDING", "PICKED_UP", "COMPLETED", "FAILED", "REJECTED", "EXPIRED", "CANCELLED"].includes(command.status ?? "")) {
      return "Command outcome is uncertain or unknown. Verify equipment state and command history; do not retry blindly.";
    }
    if (command.status === "CANCELLED") return "Command cancelled.";
    if (command.status === "REJECTED") {
      return (
        command.rejectedReason ||
        command.errorMessage ||
        "Command rejected by backend safety layer."
      );
    }

    if (command.status === "FAILED") {
      return command.errorMessage || "Command failed.";
    }

    if (command.status === "EXPIRED") {
      return command.errorMessage || "Command expired. Verify equipment state before submitting another command.";
    }

    if (command.status === "COMPLETED") {
      return (
        command.safetyCheckResult ||
        `Command completed successfully: ${command.commandType}`
      );
    }

    if (command.status === "PICKED_UP") {
      return `Command picked up by edge controller: ${command.commandType}`;
    }

    if (command.status === "PENDING" && command.protocol !== "SIMULATOR") {
      return "PENDING — awaiting separate approval. No physical execution or readback has been verified.";
    }
    return (
      command.safetyCheckResult ||
      `Command queued successfully: ${command.commandType}`
    );
  }

  useEffect(() => {
    if (!lastCommand?.commandId) return;

    const updatedCommand = recentCommands.find(
      (command) => command.commandId === lastCommand.commandId
    );

    if (!updatedCommand) return;

    if (
      updatedCommand.status !== lastCommand.status ||
      updatedCommand.completedAt !== lastCommand.completedAt ||
      updatedCommand.errorMessage !== lastCommand.errorMessage
    ) {
      setLastCommand(updatedCommand);
      setStatusMessage(getCommandMessage(updatedCommand));
    }
  }, [
    recentCommands,
    lastCommand?.commandId,
    lastCommand?.status,
    lastCommand?.completedAt,
    lastCommand?.errorMessage,
  ]);

  function buildCommandPayload(
    commandType: HvacCommandType,
    value?: boolean | number | string | null
  ): Record<string, unknown> {
    switch (commandType) {
      case "SET_ON_OFF": {
        const on = Boolean(value);

        return {
          value: on,
          on,
        };
      }

      case "SET_SETPOINT": {
        const setpointValue = Number(value);

        return {
          value: setpointValue,
          setpoint: setpointValue,
        };
      }

      case "SIMULATE_FAULT": {
        const reason = String(value ?? "Manual simulated fault");

        return {
          value: reason,
          fault: true,
          reason,
        };
      }

      case "CLEAR_FAULT":
        return {
          value: false,
          fault: false,
        };

      case "RESTART_HVAC":
        return {};

      default:
        return {};
    }
  }

  function canApprovePhysical(command: EdgeCommandResponse) {
    return physicalAvailable && !sessionEnded.current && command.status === "PENDING" &&
      command.tenantId === tenantId && command.siteId === siteId && command.hvacId === selectedHvac?.hvacId &&
      Boolean(command.commandId) && ["MODBUS_TCP", "MODBUS_RTU", "BACNET", "BACNET_IP"].includes(command.protocol);
  }

  async function approvePhysical(command: EdgeCommandResponse) {
    if (!canApprovePhysical(command) || commandBusy.current || !keycloak.authenticated ||
      !(keycloak.hasRealmRole("ADMIN") || keycloak.hasRealmRole("BMS_ADMIN"))) return;
    const current = generation.current;
    const context = physicalContext;
    const stillCurrent = () => current === generation.current && context === latestPhysical.current.context &&
      latestPhysical.current.authorized && !sessionEnded.current && keycloak.authenticated &&
      (keycloak.hasRealmRole("ADMIN") || keycloak.hasRealmRole("BMS_ADMIN"));
    if (!window.confirm(`Approve physical command ${command.commandId}: ${command.commandType} ${formatPayload(command.payload)} for HVAC ${command.hvacId}, site ${siteId}, tenant ${tenantId}? A different authenticated subject from the submitting operator must approve. The backend independently rechecks authorization and safety gates. Approval authorizes the command; it does not confirm physical execution or readback.`)) return;
    if (!stillCurrent() || commandBusy.current) return;
    commandBusy.current = true;
    setLoading(true);
    setApprovingCommand(command.commandId);
    setApprovalMessage(null);
    try {
      if (!await verifyActiveLifecycle(stillCurrent, setApprovalMessage) || !stillCurrent()) return;
      await BmsApi.approvePhysicalHvacCommand({ tenantId, siteId, hvacId: command.hvacId, commandId: command.commandId });
      if (!stillCurrent()) return;
      setRecentCommands([]);
      setApprovalMessage("Approval accepted as authorization only. Physical execution and readback are not verified. Refreshing history…");
      await refreshRecentCommands();
      if (stillCurrent()) setApprovalMessage("Approval accepted as authorization only. Check refreshed history for command progress; physical execution and readback are not verified.");
    } catch (error: unknown) {
      if (!stillCurrent()) return;
      const status = (error as { status?: number } | null)?.status;
      const message = status === 401 ? "Session unauthorized or expired. Sign in before another approval action."
        : status === 403 ? "Approval is not authorized. A different authenticated subject from the submitting operator is required; the backend enforces this rule."
        : status === 409 ? "Approval conflicts with current command state. Refreshing history; review before another action."
        : "Approval outcome could not be confirmed. Check history; do not retry blindly.";
      setApprovalMessage(message);
      if (status === 409) { setRecentCommands([]); await refreshRecentCommands(); }
    } finally {
      if (current === generation.current) { commandBusy.current = false; setLoading(false); setApprovingCommand(null); }
    }
  }

  function invalidatePhysicalDraft() {
    physicalRevision.current += 1;
    setBlockingReasons([]);
    setStatusMessage(null);
  }

  async function loadVendorPoints() {
    if (!physicalAvailable || !isModbus || commandBusy.current || pointsBusy.current || sessionEnded.current || !selectedHvac?.hvacId) return;
    const current = generation.current;
    const context = physicalContext;
    const stillCurrent = () => current === generation.current && context === latestPhysical.current.context &&
      latestPhysical.current.authorized && !sessionEnded.current && keycloak.authenticated &&
      (keycloak.hasRealmRole("ADMIN") || keycloak.hasRealmRole("BMS_ADMIN"));
    pointsBusy.current = true; setPointsLoading(true); setPointsMessage(null);
    invalidatePhysicalDraft(); setVendorPoints(null); setVendorPointId(""); setVendorValue("");
    try {
      const scope = { tenantId, siteId, hvacId: selectedHvac.hvacId };
      const mapping = await BmsApi.getHvacPointMapping(tenantId, siteId, selectedHvac.hvacId);
      if (!stillCurrent()) return;
      if (!mapping || mapping.tenantId !== tenantId || mapping.siteId !== siteId || mapping.hvacId !== scope.hvacId ||
        mapping.enabled !== true || mapping.protocol !== protocol) throw new Error("Mapping unavailable");
      const points = await HvacManufacturerPointsApi.list(scope);
      if (!stillCurrent()) return;
      if (!Array.isArray(points)) throw new Error("Invalid points");
      const candidates = points.filter(point => point && typeof point.id === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(point.id) &&
        point.enabled === true && point.writable === true && typeof point.dataType === "string" &&
        ["int16", "uint16", "int32", "uint32", "float32", "float64"].includes(point.dataType.toLowerCase()) &&
        typeof point.displayName === "string" && typeof point.pointKey === "string")
        .map(point => ({ id: point.id, label: `${point.displayName} (${point.pointKey})` }));
      if (new Set(candidates.map(point => point.id)).size !== candidates.length) throw new Error("Ambiguous points");
      setVendorPoints({ context, points: candidates });
      if (!candidates.length) setPointsMessage("No explicit writable numeric point candidates are available for this HVAC.");
    } catch {
      if (stillCurrent()) setPointsMessage("Mapped points could not be verified. Reload and review before selecting a point.");
    } finally {
      if (current === generation.current) { pointsBusy.current = false; setPointsLoading(false); }
    }
  }

  async function sendPhysicalCommand(request: PhysicalPreflightRequest) {
    if (!physicalAvailable || commandBusy.current || sessionEnded.current || !selectedHvac?.hvacId) return;
    if (request.commandType !== "SET_ON_OFF" && !Number.isFinite(request.value)) return;
    if ((request.commandType === "SET_FAN_SPEED" || request.commandType === "SET_VENDOR_POINT") && !isModbus) return;
    if (request.commandType === "SET_VENDOR_POINT" && (vendorPoints?.context !== physicalContext ||
      request.physicalPointId !== vendorPointId || !vendorPoints.points.some(point => point.id === request.physicalPointId))) return;
    const current = generation.current;
    const revision = ++physicalRevision.current;
    const context = physicalContext;
    const stillCurrent = () => current === generation.current && revision === physicalRevision.current &&
      context === latestPhysical.current.context && latestPhysical.current.authorized && !sessionEnded.current &&
      keycloak.authenticated && (keycloak.hasRealmRole("ADMIN") || keycloak.hasRealmRole("BMS_ADMIN"));
    commandBusy.current = true;
    setLoading(true);
    setBlockingReasons([]);
    setStatusMessage(null);
    setLastCommand(null);
    let submitted = false;
    try {
      const decision = await preflightPhysicalHvacCommand({ tenantId, siteId, hvacId: selectedHvac.hvacId }, request);
      if (!stillCurrent()) return;
      if (!decision.eligible) {
        setBlockingReasons(decision.blockingReasons);
        setStatusMessage("Physical preflight blocked this command. No command was submitted.");
        return;
      }
      const pointRequired = request.commandType !== "SET_ON_OFF" || ["BACNET", "BACNET_IP"].includes(protocol);
      if (pointRequired && !decision.physicalPointId) {
        setStatusMessage("Physical preflight did not return the required qualified point identity. No command was submitted.");
        return;
      }
      if (request.commandType === "SET_VENDOR_POINT" && decision.physicalPointId !== request.physicalPointId) {
        setStatusMessage("The backend-qualified point does not match the selected point. No command was submitted.");
        return;
      }
      if (request.commandType !== "SET_ON_OFF" &&
        (decision.minValue !== null && request.value < decision.minValue || decision.maxValue !== null && request.value > decision.maxValue)) {
        setStatusMessage("The value is outside the backend point limits. No command was submitted.");
        return;
      }
      const unit = request.commandType !== "SET_ON_OFF" ? ` ${decision.engineeringUnit ?? ""}` : "";
      const limits = request.commandType !== "SET_ON_OFF"
        ? ` Backend limits: ${decision.minValue ?? "unspecified"} to ${decision.maxValue ?? "unspecified"}.` : "";
      if (!window.confirm(`Submit ${request.commandType}${request.commandType === "SET_VENDOR_POINT" ? ` point ${request.physicalPointId}` : ""} value ${request.value}${unit} for tenant ${tenantId}, site ${siteId}, HVAC ${selectedHvac.hvacId} (${selectedHvac.unitName || selectedHvac.hvacName || selectedHvac.hvacId})?${limits} Preflight is advisory only, not equipment readiness. Backend submission and separate approval remain independently authoritative. This does not execute or verify physical equipment.`)) {
        if (stillCurrent()) setStatusMessage("Physical command cancelled. No command was submitted.");
        return;
      }
      if (!stillCurrent()) return;
      if (!await verifyActiveLifecycle(stillCurrent, setStatusMessage) || !stillCurrent()) return;
      const physicalIdempotencyKey = crypto.randomUUID();
      const body: PhysicalHvacCommandRequest = request.commandType !== "SET_ON_OFF"
        ? { commandType: request.commandType, payload: { value: request.value }, physicalPointId: decision.physicalPointId!, physicalIdempotencyKey }
        : { commandType: request.commandType, payload: { value: request.value },
          ...(decision.physicalPointId === null ? {} : { physicalPointId: decision.physicalPointId }), physicalIdempotencyKey };
      submitted = true;
      const command = await BmsApi.createReadableHvacCommand(tenantId, siteId, selectedHvac.hvacId, body);
      if (!stillCurrent()) return;
      if (command.tenantId !== tenantId || command.siteId !== siteId || command.hvacId !== selectedHvac.hvacId ||
        command.commandType !== request.commandType || command.status !== "PENDING") throw new Error("Unconfirmed response");
      setLastCommand(command);
      setRecentCommands(previous => [command, ...previous]);
      setStatusMessage("PENDING — awaiting separate approval. No physical execution or readback has been verified.");
      void refreshRecentCommands();
    } catch (error: unknown) {
      if (!stillCurrent()) return;
      const status = (error as { status?: number } | null)?.status;
      const reason = status === 401 ? "Session unauthorized or expired."
        : status === 403 ? "Physical command not authorized."
        : status === 409 ? "Physical command conflicts with current backend state." : "The request could not be confirmed.";
      setStatusMessage(`${reason} ${submitted ? "Submission outcome may be uncertain. Check history and equipment state; do not retry blindly." : "No command was submitted. Run a new preflight before another action."}`);
      if (submitted) void refreshRecentCommands();
    } finally {
      // Decisions are single-use and never survive success, cancellation or failure.
      if (revision === physicalRevision.current) physicalRevision.current += 1;
      if (current === generation.current) { commandBusy.current = false; setLoading(false); }
    }
  }

  async function sendCommand(
    commandType: HvacCommandType,
    value?: boolean | number | string | null
  ) {
    if (commandBusy.current || sessionEnded.current || !keycloak.authenticated) return;
    if (!isSimulator) {
      if (commandType === "SET_ON_OFF" && typeof value === "boolean") await sendPhysicalCommand({ commandType, value });
      else if (commandType === "SET_SETPOINT" && typeof value === "number") await sendPhysicalCommand({ commandType, value });
      return;
    }
    if (!canSendCommand || !selectedHvac) {
      setStatusMessage(
        "Please select a mapped HVAC with hvacId, externalDeviceId, protocol, and edgeControllerId."
      );
      return;
    }

    if (commandType === "SIMULATE_FAULT" && !canSimulateFault) {
      setStatusMessage("You are not allowed to simulate faults.");
      return;
    }

    if (commandType === "CLEAR_FAULT" && !canClearFault) {
      setStatusMessage("You are not allowed to clear faults from this screen.");
      return;
    }

    if (commandType === "SET_SETPOINT" && !canSetSetpoint) {
      setStatusMessage("You are not allowed to change setpoint.");
      return;
    }

    if (commandType === "SET_ON_OFF" && !canSetOnOff) {
      setStatusMessage("You are not allowed to change on/off state.");
      return;
    }

    if (commandType === "RESTART_HVAC" && !canRestart) {
      setStatusMessage("You are not allowed to restart this HVAC.");
      return;
    }

    if (commandType === "SET_SETPOINT") {
      const setpointValue = Number(value);

      if (
        Number.isNaN(setpointValue) ||
        setpointValue < MIN_SETPOINT ||
        setpointValue > MAX_SETPOINT
      ) {
        setStatusMessage(
          `Setpoint must be between ${MIN_SETPOINT}°C and ${MAX_SETPOINT}°C.`
        );
        return;
      }
    }

    const current = generation.current;
    commandBusy.current = true;
    const isDemoCommand = isSimulator;
    try {
      setLoading(true);
      setStatusMessage(null);
      setLastCommand(null);

      const payload = buildCommandPayload(commandType, value);

      const stillCurrent = () => current === generation.current && lifecycleScopeRef.current === lifecycleScope &&
        !sessionEnded.current && keycloak.authenticated;
      let command: EdgeCommandResponse;
      if (isDemoCommand) {
        const expected = demo.state;
        if (!demoReady || !isDemoOpen(expected, edgeControllerId)) throw new Error("R1 DEMO activation is unknown or closed.");
        if (!await verifyActiveLifecycle(stillCurrent, setStatusMessage) || !stillCurrent()) return;
        const fresh = await demo.refresh();
        if (!stillCurrent() || !keycloak.hasRealmRole("ROOT_ADMIN")) return;
        if (!isDemoOpen(fresh, edgeControllerId) || fresh.activationId !== expected.activationId || fresh.epoch !== expected.epoch) {
          demo.invalidate();
          throw new Error("R1 DEMO activation changed. Review current state before submitting.");
        }
        const request: R1DemoCommand | null = commandType === "SET_ON_OFF"
          ? { commandType: "SET_ON_OFF" as const, payload: { value: Boolean(value) } }
          : commandType === "SET_SETPOINT"
            ? { commandType: "SET_SETPOINT" as const, payload: { value: Number(value) } }
            : commandType === "RESTART_HVAC" || commandType === "SIMULATE_FAULT" || commandType === "CLEAR_FAULT"
              ? { commandType, payload: {} }
              : null;
        if (!request) return;
        const result = await createR1DemoCommand(tenantId, siteId, {
          ...request, activationId: fresh.activationId!, hvacId: selectedHvac.hvacId!,
        });
        command = { commandId: result.commandId, status: result.status, tenantId, siteId,
          hvacId: selectedHvac.hvacId!, edgeControllerId, externalDeviceId: selectedHvac.externalDeviceId!,
          protocol, commandType, payload: request.payload };
      } else {
        if (!await verifyActiveLifecycle(stillCurrent, setStatusMessage) || !stillCurrent()) return;
        command = await BmsApi.createHvacCommand(tenantId, siteId, {
          edgeControllerId, hvacId: selectedHvac.hvacId!, externalDeviceId: selectedHvac.externalDeviceId!,
          protocol, commandType, payload,
        });
      }
      if (current !== generation.current || isDemoCommand && (!keycloak.authenticated || !keycloak.hasRealmRole("ROOT_ADMIN"))) return;

      setLastCommand(command);
      setStatusMessage(getCommandMessage(command));
      setRecentCommands((prev) => [command, ...prev]);

      await refreshRecentCommands();

      window.setTimeout(() => {
        if (current === generation.current) void refreshRecentCommands();
      }, 1200);
    } catch (error: any) {
      if (current !== generation.current) return;
      if (isDemoCommand) {
        demo.invalidate();
        setStatusMessage("R1 DEMO command could not be confirmed. Check history and refresh activation state; do not retry blindly. No legacy command was submitted.");
        void refreshRecentCommands();
        return;
      }
      console.error(error);

      setStatusMessage("Command submission could not be confirmed. Check history and equipment state; do not retry blindly.");
      void refreshRecentCommands();
    } finally {
      if (current === generation.current) { commandBusy.current = false; setLoading(false); }
    }
  }

  function statusBadgeClass(status?: string) {
    switch (status) {
      case "COMPLETED":
        return "bg-emerald-500/10 text-emerald-200 border-emerald-400/20";
      case "PENDING":
      case "PICKED_UP":
        return "bg-cyan-500/10 text-cyan-200 border-cyan-400/20";
      case "UNCERTAIN":
      case "UNKNOWN":
      case "EXPIRED":
        return "bg-amber-500/10 text-amber-200 border-amber-400/20";
      case "REJECTED":
      case "FAILED":
        return "bg-red-500/10 text-red-200 border-red-400/20";
      default:
        return "bg-slate-500/10 text-slate-300 border-slate-400/20";
    }
  }

  function formatDateTime(value?: string | null) {
    if (!value) return "-";
    return new Date(value).toLocaleString();
  }

  function formatPayload(payload?: Record<string, unknown>) {
    if (!payload || Object.keys(payload).length === 0) return "-";
    return JSON.stringify(payload);
  }

  function timeFilterLabel(filter: TimeFilter) {
    if (filter === "ALL_TIME") return "All Time";
    if (filter === "LAST_1_HOUR") return "1 Hour";
    if (filter === "TODAY") return "Today";
    if (filter === "LAST_24_HOURS") return "24 Hours";
    return "Custom";
  }

  const commandCounts = useMemo(() => {
    return {
      ALL: recentCommands.length,
      ACTIVE: recentCommands.filter((command) => activeStatus(command.status))
        .length,
      COMPLETED: recentCommands.filter(
        (command) => command.status === "COMPLETED"
      ).length,
      REJECTED: recentCommands.filter(
        (command) => command.status === "REJECTED"
      ).length,
      EXPIRED: recentCommands.filter((command) => command.status === "EXPIRED")
        .length,
    };
  }, [recentCommands]);

  if (!selectedHvac) {
    return (
      <BmsCard variant="section" className={`${PANEL_SAFE_WIDTH} p-5`}>
        <p className="text-xs uppercase tracking-[0.25em] text-cyan-300">
          BMS Control
        </p>

        <h2 className="mt-2 text-xl font-semibold text-white">
          HVAC Commands
        </h2>

        <p className="mt-2 text-sm text-slate-400">
          Select a HVAC row to send available commands.
        </p>
      </BmsCard>
    );
  }

  return (
    <BmsCard
      variant="section"
      className={`${PANEL_SAFE_WIDTH} border-cyan-300/20 bg-slate-950/75 p-4 text-slate-100 sm:p-5`}
    >
      <div className="mb-5 min-w-0">
        <p className="text-xs uppercase tracking-[0.25em] text-cyan-300">
          BMS Control
        </p>

        <h2 className="mt-2 text-xl font-semibold text-white">
          {historyOnly ? "HVAC Command History" : "HVAC Command Console"}
        </h2>

        <BmsCard variant="glass" className="mt-3 p-4">
          <p className="text-sm text-slate-300">
            Selected HVAC:{" "}
            <span className="font-semibold text-cyan-200">
              {selectedHvac.unitName ||
                selectedHvac.hvacName ||
                selectedHvac.externalDeviceId}
            </span>
          </p>

          <p className="mt-1 break-all text-xs text-slate-500">
            Protocol: {selectedHvac.protocol ?? "UNKNOWN"} · External ID:{" "}
            {selectedHvac.externalDeviceId ?? "N/A"}
          </p>

          {!historyOnly && <p className="mt-1 break-all text-xs text-slate-500">
            Edge Controller ID: {edgeControllerId || "Missing"}
          </p>}

          {!historyOnly && isTechnician && (
            <p className="mt-3 rounded-2xl border border-amber-300/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              Technician access: setpoint, on/off, restart, acknowledge, and
              maintenance workflow commands are allowed. Simulator-only and
              forced telemetry commands are blocked.
            </p>
          )}

          {!historyOnly && !isSimulator && (
            <p className="mt-3 rounded-2xl border border-cyan-300/20 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-100">
              Physical ON/OFF and setpoint actions first request backend preflight. Preflight is advisory only and does not establish equipment readiness. Backend submission remains authoritative; separate approval is required. Monitoring and mapping do not authorize equipment control.
            </p>
          )}
        </BmsCard>
      </div>

      {!historyOnly && lifecycleStatus !== "ACTIVE" && (
        <p role="status" className="mb-4 text-amber-100">
          {lifecycleStatus ? `HVAC lifecycle is ${lifecycleStatus}. New BMS commands are disabled.`
            : "New BMS commands require verified ACTIVE lifecycle status."}
        </p>
      )}
      {!historyOnly && <>
      {/* Overlapping status slots reserve the same height at every viewport width. */}
      {isSimulator && <div role="status" aria-label={demoMessages[demoStatus]} className="mb-4 grid text-amber-100">
        {Object.entries(demoMessages).map(([status, message]) => <p
          key={status}
          aria-hidden={status !== demoStatus}
          className={`col-start-1 row-start-1 ${status === demoStatus ? "visible" : "invisible"}`}
        >{message}</p>)}
      </div>}
      {isSimulator && demo.root && <div className="mb-4 flex flex-wrap gap-2"><BmsButton disabled={loading} onClick={() => { setMappingRefresh(revision => revision + 1); void demo.refresh(); }}>Refresh DEMO state</BmsButton></div>}
      {!hasCommandTarget && (
        <BmsCard
          variant="glass"
          className="mb-4 border-amber-300/20 bg-amber-500/10 p-3 text-sm text-amber-100"
        >
          Missing required data. Check selected HVAC has hvacId,
          externalDeviceId, protocol, and edgeControllerId.
        </BmsCard>
      )}

      {!isSimulator && blockingReasons.length > 0 && <ul aria-label="Physical preflight blocking reasons">
        {blockingReasons.map((reason, index) => <li key={index}>{reason}</li>)}
      </ul>}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <BmsCard variant="glass" className="flex min-w-0 flex-col p-4">
          <h3 className="text-sm font-semibold text-white">Power Control</h3>

          <div className="mt-4 flex min-h-12 flex-wrap items-center gap-2">
            <BmsButton
              type="button"
              style={{ minHeight: "3rem" }}
              variant="success"
              className={demoButtonClass}
              disabled={loading || (isSimulator ? !canSendCommand : !physicalAvailable) || !canSetOnOff}
              onClick={() => {
                setOnState(true);
                sendCommand("SET_ON_OFF", true);
              }}
            >
              Turn On
            </BmsButton>

            <BmsButton
              type="button"
              style={{ minHeight: "3rem" }}
              variant="danger"
              className={demoButtonClass}
              disabled={loading || (isSimulator ? !canSendCommand : !physicalAvailable) || !canSetOnOff}
              onClick={() => {
                setOnState(false);
                sendCommand("SET_ON_OFF", false);
              }}
            >
              Turn Off
            </BmsButton>
          </div>

          <p className="mt-2 text-xs text-slate-500">
            Selected value: {String(onState)}
          </p>
        </BmsCard>

        <BmsCard variant="glass" className="flex min-w-0 flex-col p-4">
          <h3 className="text-sm font-semibold text-white">Setpoint</h3>

          <div className="mt-4 flex min-h-12 min-w-0 items-center gap-2">
            <BmsInput
              type="number"
              value={setpoint}
              min={isSimulator ? MIN_SETPOINT : undefined}
              max={isSimulator ? MAX_SETPOINT : undefined}
              step={isSimulator ? 0.5 : "any"}
              disabled={!canSendCommand || !isSimulator && !physicalAvailable}
              onChange={(event) => {
                if (!isSimulator) { physicalRevision.current += 1; setBlockingReasons([]); setStatusMessage(null); }
                setSetpoint(Number(event.target.value));
              }}
              wrapperClassName="min-w-0 flex-1"
              className="h-12 min-w-0"
              aria-label="Command setpoint"
            />

            <BmsButton
              type="button"
              style={{ minHeight: "3rem" }}
              variant="primary"
              disabled={loading || (isSimulator ? !canSendCommand : !physicalAvailable) || !canSetSetpoint}
              onClick={() => sendCommand("SET_SETPOINT", Number(setpoint))}
              className={`shrink-0 ${demoButtonClass}`}
            >
              Send
            </BmsButton>
          </div>

          <p className="mt-2 text-xs text-slate-500">
            Simulator setpoint range: {MIN_SETPOINT}°C to{" "}
            {MAX_SETPOINT}°C. Physical setpoints require verified point limits.
          </p>
        </BmsCard>

        {physicalAuthorized && isModbus && <>
          <BmsCard variant="glass" className="flex min-w-0 flex-col p-4">
            <h3 className="text-sm font-semibold text-white">Fan speed</h3>
            <BmsInput type="number" step="any" label="Physical fan-speed value" value={fanValue}
              disabled={!physicalAvailable || pointsLoading} onChange={event => { invalidatePhysicalDraft(); setFanValue(event.target.value); }} />
            <BmsButton type="button" disabled={!physicalAvailable || loading || pointsLoading || !fanValue.trim() || !Number.isFinite(Number(fanValue))}
              onClick={() => void sendPhysicalCommand({ commandType: "SET_FAN_SPEED", value: Number(fanValue) })}>Set fan speed</BmsButton>
            <p className="mt-2 text-xs text-slate-400">Preflight must qualify the point and value. Units and limits are returned by the backend; separate approval is required.</p>
          </BmsCard>
          <BmsCard variant="glass" className="flex min-w-0 flex-col p-4">
            <h3 className="text-sm font-semibold text-white">Writable vendor point</h3>
            <BmsButton type="button" disabled={!physicalAvailable || loading || pointsLoading} onClick={() => void loadVendorPoints()}>Load writable points</BmsButton>
            <BmsSelect label="Vendor point" value={vendorPointId} disabled={!physicalAvailable || pointsLoading || vendorPoints?.context !== physicalContext}
              onChange={event => { invalidatePhysicalDraft(); setVendorPointId(event.target.value); setVendorValue(""); }}>
              <option value="">Select a point explicitly</option>
              {vendorPoints?.context === physicalContext && vendorPoints.points.map(point => <option key={point.id} value={point.id}>{point.label}</option>)}
            </BmsSelect>
            <BmsInput type="number" step="any" label="Vendor-point value" value={vendorValue} disabled={!physicalAvailable || !vendorPointId || pointsLoading}
              onChange={event => { invalidatePhysicalDraft(); setVendorValue(event.target.value); }} />
            <BmsButton type="button" disabled={!physicalAvailable || loading || pointsLoading || vendorPoints?.context !== physicalContext || !vendorPointId || !vendorValue.trim() || !Number.isFinite(Number(vendorValue))}
              onClick={() => void sendPhysicalCommand({ commandType: "SET_VENDOR_POINT", value: Number(vendorValue), physicalPointId: vendorPointId })}>Set vendor point</BmsButton>
            <p className="mt-2 text-xs text-slate-400">Mapped writable points are candidates only. Preflight must qualify the exact selected point and value; units and limits are shown before confirmation.</p>
            {pointsMessage && <p role="status">{pointsMessage}</p>}
          </BmsCard>
        </>}

        <BmsCard variant="glass" className="flex min-w-0 flex-col p-4">
          <h3 className="text-sm font-semibold text-white">Restart</h3>

          <div className="mt-4 flex min-h-12 flex-wrap items-center gap-2">
            <BmsButton
              type="button"
              style={{ minHeight: "3rem" }}
              variant="secondary"
              disabled={!isSimulator || loading || !canSendCommand || !canRestart}
              onClick={() => sendCommand("RESTART_HVAC", null)}
            >
              Restart HVAC
            </BmsButton>
          </div>

          <p className="mt-2 text-xs text-slate-500">
            Restart commands expire quickly if the edge controller is offline.
          </p>
        </BmsCard>

        <BmsCard variant="glass" className="flex min-w-0 flex-col p-4">
          <h3 className="text-sm font-semibold text-white">Simulator / Dev</h3>

          <div className="mt-4 flex min-h-12 flex-wrap items-center gap-2">
            <BmsButton
              type="button"
              style={{ minHeight: "3rem" }}
              variant="danger"
              disabled={loading || !canSendCommand || !canSimulateFault}
              onClick={() =>
                sendCommand("SIMULATE_FAULT", "Manual simulated fault")
              }
            >
              Simulate Fault
            </BmsButton>

            <BmsButton
              type="button"
              style={{ minHeight: "3rem" }}
              variant="success"
              disabled={loading || !canSendCommand || !canClearFault}
              onClick={() => sendCommand("CLEAR_FAULT", null)}
            >
              Clear Fault
            </BmsButton>
          </div>

          {isProduction && (
            <p className="mt-2 text-xs text-amber-300">
              Simulator/dev commands are disabled in production.
            </p>
          )}

          {!isAdmin && (
            <p className="mt-2 text-xs text-amber-300">
              Simulator fault commands are admin-only.
            </p>
          )}
        </BmsCard>
      </div>

      </>}

      <div className="mt-4">
      {statusMessage && (
        <BmsCard
          variant="glass"
          className={`mb-4 p-3 text-sm ${
            lastCommand?.status === "REJECTED" ||
            lastCommand?.status === "FAILED" ||
            lastCommand?.status === "EXPIRED"
              ? "border-red-300/20 bg-red-500/10 text-red-100"
              : lastCommand?.status === "COMPLETED"
                ? "border-emerald-300/20 bg-emerald-500/10 text-emerald-100"
                : "border-cyan-300/20 bg-cyan-500/10 text-cyan-100"
          }`}
        >
          <p>{statusMessage}</p>

          {lastCommand?.status && (
            <p className="mt-1 text-xs opacity-80">
              Status: {lastCommand.status}
            </p>
          )}

          {lastCommand?.expiresAt && (
            <p className="mt-1 text-xs opacity-80">
              Expires: {new Date(lastCommand.expiresAt).toLocaleString()}
            </p>
          )}

          {lastCommand?.completedAt && (
            <p className="mt-1 text-xs opacity-80">
              Completed: {new Date(lastCommand.completedAt).toLocaleString()}
            </p>
          )}
        </BmsCard>
      )}

      </div>

      <BmsCard
        variant="glass"
        className="mt-6 w-full min-w-0 max-w-full overflow-hidden p-4"
      >
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-white">
              {isTechnicianOnly ? "My Recent Commands" : "Recent Commands"}
            </h3>

            <p className="mt-1 text-xs text-slate-500">
              {isTechnicianOnly
                ? "Only commands created by you are shown. Backend filtering is active."
                : "Showing latest command lifecycle events. Use status and time filters to inspect command history."}
            </p>
          </div>

          <BmsButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={refreshRecentCommands}
            className="shrink-0 rounded-xl px-3 py-1 text-xs"
          >
            Refresh
          </BmsButton>
        </div>

        {historyError && <p role="alert">{historyError}</p>}
        {physicalAvailable && <p className="mb-3 text-xs text-slate-400">Physical approval requires a different authenticated subject from the submitting operator. History does not provide a verified submitting subject; the backend enforces this rule.</p>}
        {approvalMessage && <p role="status">{approvalMessage}</p>}
        <div role="group" aria-label="Command history filters" className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
          {(["ALL", "ACTIVE", "COMPLETED", "REJECTED", "EXPIRED"] as const).map(
            (filter) => (
              <BmsButton
                key={filter}
                type="button"
                variant={commandFilter === filter ? "primary" : "ghost"}
                size="sm"
                aria-pressed={commandFilter === filter}
                onClick={() => setCommandFilter(filter)}
                className="rounded-xl px-3 py-1 text-xs hover:translate-y-0"
              >
                {filter}
                <span className="ml-1 inline-block min-w-[3ch] text-center tabular-nums opacity-70">
                  {commandCounts[filter]}
                </span>
              </BmsButton>
            )
          )}

          <div className="mx-1 hidden h-5 w-px bg-white/10 sm:block" />

          {(
            [
              "ALL_TIME",
              "LAST_1_HOUR",
              "TODAY",
              "LAST_24_HOURS",
              "CUSTOM",
            ] as const
          ).map((filter) => (
            <BmsButton
              key={filter}
              type="button"
              variant={timeFilter === filter ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={timeFilter === filter}
              onClick={() => setTimeFilter(filter)}
              className="rounded-xl px-3 py-1 text-xs hover:translate-y-0"
            >
              {timeFilterLabel(filter)}
            </BmsButton>
          ))}
        </div>

        {timeFilter === "CUSTOM" && (
          <div className="mb-3 rounded-2xl border border-violet-300/10 bg-violet-500/5 p-3">
            <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
              <div className="grid gap-2 sm:grid-cols-2">
                <BmsDatePicker
                  label="From Date"
                  value={customFromDate}
                  onChange={setCustomFromDate}
                  helperText="Start date"
                />

                <BmsTimePicker
                  label="From Time"
                  value={customFromTime}
                  onChange={setCustomFromTime}
                  helperText="Defaults to 00:00"
                />
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <BmsDatePicker
                  label="To Date"
                  value={customToDate}
                  onChange={setCustomToDate}
                  helperText="End date"
                />

                <BmsTimePicker
                  label="To Time"
                  value={customToTime}
                  onChange={setCustomToTime}
                  helperText="Defaults to 23:59"
                />
              </div>

              <BmsButton
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCustomFromDate("");
                  setCustomFromTime("");
                  setCustomToDate("");
                  setCustomToTime("");
                }}
                className="self-end rounded-xl px-3 py-2 text-xs"
              >
                Clear Dates
              </BmsButton>
            </div>

            <p className="mt-2 text-xs text-slate-500">
              Date fields open the browser calendar picker. If time is empty,
              From uses 00:00 and To uses 23:59.
            </p>
          </div>
        )}

        <div className="h-80 w-full min-w-0 max-w-full overflow-x-auto overflow-y-auto rounded-2xl border border-white/10">
          <table className="w-full min-w-215 table-auto text-left text-sm">
            <thead className="sticky top-0 z-10 bg-slate-900 text-xs uppercase tracking-wide text-slate-400">
              <tr>
                <th className="px-3 py-2">Command</th>
                <th className="px-3 py-2">Payload</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Safety / Reason</th>
                <th className="px-3 py-2">Requested</th>
                <th className="px-3 py-2">Expires</th>
                <th className="px-3 py-2">Picked Up</th>
                <th className="px-3 py-2">Completed</th>
                {canAuditCommands && (
                  <th className="whitespace-nowrap px-2 py-2">
                    Requested By
                  </th>
                )}
                {physicalAvailable && <th className="px-3 py-2">Approval</th>}
              </tr>
            </thead>

            <tbody>
              {filteredCommands.length === 0 ? (
                <tr>
                  <td
                    colSpan={(canAuditCommands ? 9 : 8) + (physicalAvailable ? 1 : 0)}
                    className="px-3 py-4 text-center text-slate-500"
                  >
                    {historyError ? "Command history unavailable." : isTechnicianOnly
                      ? "You have no commands for this filter."
                      : "No commands for this filter."}
                  </td>
                </tr>
              ) : (
                filteredCommands.slice(0, 20).map((command) => (
                  <tr
                    key={command.commandId}
                    className="border-t border-white/10 text-slate-300"
                  >
                    <td className="whitespace-nowrap px-3 py-2">
                      {command.commandType}
                    </td>

                    <td className="max-w-35 truncate px-3 py-2 text-xs text-slate-400">
                      {formatPayload(command.payload)}
                    </td>

                    <td className="whitespace-nowrap px-3 py-2">
                      <span
                        className={`rounded-full border px-2 py-1 text-xs ${statusBadgeClass(
                          command.status
                        )}`}
                      >
                        {command.status ?? "UNKNOWN"}
                      </span>
                    </td>

                    <td className="max-w-62.5 truncate px-3 py-2 text-xs text-slate-400">
                      {["UNCERTAIN", "UNKNOWN"].includes(command.status ?? "UNKNOWN") ? getCommandMessage(command) : command.rejectedReason ||
                        command.errorMessage ||
                        command.safetyCheckResult ||
                        "-"}
                    </td>

                    <td className="whitespace-nowrap px-3 py-2 text-xs">
                      {formatDateTime(command.requestedAt)}
                    </td>

                    <td className="whitespace-nowrap px-3 py-2 text-xs">
                      {formatDateTime(command.expiresAt)}
                    </td>

                    <td className="whitespace-nowrap px-3 py-2 text-xs">
                      {formatDateTime(command.pickedUpAt)}
                    </td>

                    <td className="whitespace-nowrap px-3 py-2 text-xs">
                      {formatDateTime(command.completedAt)}
                    </td>

                    {canAuditCommands && (
                      <td className="max-w-45 truncate whitespace-nowrap px-2 py-2 text-xs text-slate-400">
                        {command.requestedByEmail ||
                          command.requestedByRole ||
                          "-"}
                      </td>
                    )}
                    {physicalAvailable && <td className="px-3 py-2">
                      {canApprovePhysical(command) && <BmsButton type="button" size="sm" disabled={loading || approvingCommand !== null}
                        aria-label={`Approve physical command ${command.commandId}`} onClick={() => void approvePhysical(command)}>
                        {approvingCommand === command.commandId ? "Approving…" : "Approve"}
                      </BmsButton>}
                    </td>}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <p className="mt-2 text-xs text-slate-500">
          {isTechnicianOnly
            ? "Commands are validated by backend safety rules. This view only shows your own command activity."
            : "Commands are validated by backend safety rules, queued, picked up by the Python edge controller, then completed or failed. Active commands auto-refresh faster."}
        </p>
      </BmsCard>
    </BmsCard>
  );
}
