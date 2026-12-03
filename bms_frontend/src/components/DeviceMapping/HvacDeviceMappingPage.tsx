import { useHvacLifecycleRefresh } from "@/utils/hvacLifecycle";
import { canManageDiscoveredDevices } from "@/api/discoveredDevices";
import { keycloak } from "@/keycloak";
import { hasNavigationRole } from "@/utils/siteNavigation";
import { hvacOperationError, hvacConflictCode } from "@/utils/hvacLifecycle";
import BackButton from "@/components/common/BackButton";
import { discoveredDeviceDragId } from "@/utils/hvacDeviceIdentity";
import { canonicalProtocol, protocolIssue, protocolError } from "@/utils/hvacProtocol";
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  BmsApi,
  type DiscoveredHvacDeviceDto,
  type HvacDeviceMappingDto,
  type HvacDto,
  type HvacPointMappingResponse,
  type SiteEdgeAssignmentResponse,
} from "@/api/bms";
import { BmsButton, BmsCard, BmsConfirmDeleteModal } from "@/components/UI";
import { useCallback, useEffect, useMemo, useRef, useState, type FC } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  RefreshCw,
  Sparkles,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";

import DiscoveredDevicesPanel from "./DiscoveredDevicesPanel";
import LogicalHvacsPanel from "./LogicalHvacsPanel";
import ExistingMappingsPanel from "./ExistingMappingsPanel";
import HvacPointMappingPanel from "./HvacPointMappingPanel";
import ManufacturerPointConfigurationPanel from "./ManufacturerPointConfigurationPanel";

const HvacDeviceMappingPage: FC = () => {
  const { tenantId, siteId } = useParams<{ tenantId: string; siteId: string }>();
  return <ScopedHvacDeviceMapping key={JSON.stringify([tenantId, siteId])} tenantId={tenantId} siteId={siteId} />;
};

function ScopedHvacDeviceMapping({ tenantId, siteId }: { tenantId?: string; siteId?: string }) {
  const navigate = useNavigate();

  const [assignmentFailure, setAssignmentFailure] = useState<{ hvacId: string; sourceId: string; message: string } | null>(null);
  const [validatingHvacId, setValidatingHvacId] = useState<string | null>(null);
  const [parents, setParents] = useState<Record<string, HvacPointMappingResponse | null>>({});
  const [legacyRevision, setLegacyRevision] = useState(0);
  const [pointRevision, setPointRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [discoveredDevices, setDiscoveredDevices] = useState<
    DiscoveredHvacDeviceDto[]
  >([]);
  const [logicalHvacs, setLogicalHvacs] = useState<HvacDto[]>([]);
  const [mappings, setMappings] = useState<HvacDeviceMappingDto[]>([]);
  const [edgeAssignment, setEdgeAssignment] =
    useState<SiteEdgeAssignmentResponse | null>(null);

  const [draggingDeviceId, setDraggingDeviceId] = useState<string | null>(null);
  const [selectedPointMapping, setSelectedPointMapping] =
    useState<HvacDeviceMappingDto | null>(null);

  const [pointsToRemove, setPointsToRemove] = useState<HvacDeviceMappingDto | null>(null);
  const [removalError, setRemovalError] = useState<string | null>(null);
  function canRemovePoints() {
    return keycloak.authenticated &&
      (keycloak.hasRealmRole("BMS_ADMIN") || keycloak.hasResourceRole("BMS_ADMIN", "bms-frontend"));
  }

  const removalLock = useRef(false);
  const mounted = useRef(false);
  const assignmentLock = useRef(false);
  const dropAttempted = useRef(false);
  const loadGeneration = useRef(0);
  const loadAll = useCallback(async () => {
    if (!tenantId || !siteId) {
      setLoading(false);
      return;
    }

    const generation = ++loadGeneration.current;
    setLoading(true);
    setAssignmentFailure(null);
    dropAttempted.current = false;
    setDraggingDeviceId(null);
    setErrorMessage(null);

    try {
      const [devices, hvacs, existingMappings, assignmentResult] =
        await Promise.allSettled([
          BmsApi.getDiscoveredDevices(tenantId, siteId),
          BmsApi.getHvacsByTenantSite(tenantId, siteId),
          BmsApi.getHvacMappings(tenantId, siteId),
          BmsApi.getSiteEdgeAssignment(tenantId, siteId),
        ]);

      if (generation !== loadGeneration.current) return;
      if (devices.status === "fulfilled") {
        const safeDevices = Array.isArray(devices.value) ? devices.value : [];
        setDiscoveredDevices(safeDevices);
        console.log("[HVAC MAPPING] Discovered devices:", safeDevices);
      } else {
        console.warn(
          "[HVAC MAPPING] Failed to load discovered devices:",
          devices.reason
        );
        setDiscoveredDevices([]);
      }

      const safeHvacs = hvacs.status === "fulfilled" && Array.isArray(hvacs.value)
        ? hvacs.value.filter(hvac => hvac.lifecycleStatus !== "DECOMMISSIONED" &&
          (!hvac.tenantId || hvac.tenantId === tenantId) && (!hvac.siteId || hvac.siteId === siteId))
        : [];
      if (hvacs.status === "fulfilled") {
        setLogicalHvacs(safeHvacs);
        const snapshots = await Promise.all(safeHvacs.map(async (hvac) => {
          try { return [hvac.hvacId, await BmsApi.getHvacPointMapping(tenantId, siteId, hvac.hvacId)] as const; }
          catch (error: any) { if (error?.status === 404) return [hvac.hvacId, null] as const; throw error; }
        }));
        if (generation !== loadGeneration.current) return;
        setParents(Object.fromEntries(snapshots));
        console.log("[HVAC MAPPING] Logical HVACs:", safeHvacs);
      } else {
        console.warn(
          "[HVAC MAPPING] Failed to load logical HVACs:",
          hvacs.reason
        );
        setLogicalHvacs([]);
      }

      if (existingMappings.status === "fulfilled") {
        const safeMappings = Array.isArray(existingMappings.value)
          ? existingMappings.value.filter(mapping => safeHvacs.some(hvac => hvac.hvacId === mapping.hvacId))
          : [];
        setMappings(safeMappings);
        console.log("[HVAC MAPPING] Existing mappings:", safeMappings);
      } else {
        console.warn(
          "[HVAC MAPPING] Failed to load existing mappings:",
          existingMappings.reason
        );
        setMappings([]);
      }

      if (assignmentResult.status === "fulfilled") {
        setEdgeAssignment(assignmentResult.value);
        console.log("[HVAC MAPPING] Edge assignment:", assignmentResult.value);
      } else {
        console.warn(
          "[HVAC MAPPING] Failed to load edge assignment:",
          assignmentResult.reason
        );
        setEdgeAssignment(null);
      }

      const rejected = [devices, hvacs, existingMappings].find(
        (item) => item.status === "rejected"
      );

      if (rejected && rejected.status === "rejected") {
        throw rejected.reason;
      }
    } catch (error: any) {
      if (generation !== loadGeneration.current) return;
      setErrorMessage(
        protocolError(error) || error?.message ||
          "Failed to load HVAC mapping data."
      );
      setDiscoveredDevices([]);
      setLogicalHvacs([]);
      setMappings([]);
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [tenantId, siteId]);

  useEffect(() => {
    mounted.current = true;
    setSelectedPointMapping(null);
    setAssignmentFailure(null);
    setValidatingHvacId(null);
    void loadAll();
    return () => { mounted.current = false; loadGeneration.current++; };
  }, [loadAll]);

  useHvacLifecycleRefresh(change => {
    const affected = new Set(change.hvacIds);
    setSelectedPointMapping(current => current && affected.has(current.hvacId) ? null : current);
    setPointsToRemove(current => current && affected.has(current.hvacId) ? null : current);
    if (change.status === "DECOMMISSIONED" || change.status === "DELETED") {
      setLogicalHvacs(current => current.filter(hvac => !affected.has(hvac.hvacId)));
      setMappings(current => current.filter(mapping => !affected.has(mapping.hvacId)));
    }
    void loadAll();
  }, tenantId, siteId);

  const mappedHvacIds = useMemo(() => {
    return new Set(mappings.map((mapping) => mapping.hvacId));
  }, [mappings]);

  const mappedDeviceIds = useMemo(() => {
    return new Set(
      mappings
        .map((mapping) => mapping.externalDeviceId)
        .filter((id): id is string => Boolean(id))
        .map((id) => id.trim().toLowerCase())
    );
  }, [mappings]);

  const availableDiscoveredDevices = useMemo(() => {
    return discoveredDevices.filter((device) => {
      const externalId = device.externalDeviceId || device.discoveredDeviceId;
      const dragId = discoveredDeviceDragId(device);

      if (!externalId || !dragId) {
        return false;
      }

      return !mappedDeviceIds.has(externalId.trim().toLowerCase());
    });
  }, [discoveredDevices, mappedDeviceIds]);

  const getProtocolForMapping = (mapping: HvacDeviceMappingDto): string => {
    const device = discoveredDevices.find(
      (discoveredDevice) =>
        discoveredDevice.externalDeviceId === mapping.externalDeviceId ||
        discoveredDevice.discoveredDeviceId === mapping.externalDeviceId ||
        discoveredDevice.discoveredDeviceId === mapping.mappingId
    );

    return (device?.protocol || "UNKNOWN").toUpperCase();
  };

  const reviewMapping = (mapping: HvacDeviceMappingDto) => {
    const device = discoveredDevices.find(d => d.externalDeviceId === mapping.externalDeviceId);
    const hvac = logicalHvacs.find(h => h.hvacId === mapping.hvacId);
    const parent = parents[mapping.hvacId];
    if (parent && (parent.externalDeviceId !== mapping.externalDeviceId || parent.hvacId !== mapping.hvacId || parent.tenantId !== tenantId || parent.siteId !== siteId)) return "Configuration Review Required: saved point mapping device or scope differs from the assignment.";
    return protocolIssue(device?.protocol, hvac?.protocol, parent ? parent.protocol ?? null : undefined);
  };
  const assignmentIssue = (hvacId: string, dragId = draggingDeviceId) => {
    if (mappedHvacIds.has(hvacId) || logicalHvacs.find(h => h.hvacId === hvacId)?.mapped === true) return null;
    const device = discoveredDevices.find(d => discoveredDeviceDragId(d) === dragId);
    return protocolIssue(device?.protocol, logicalHvacs.find(h => h.hvacId === hvacId)?.protocol, parents[hvacId] ? parents[hvacId].protocol ?? null : undefined);
  };

  // These findings depend only on persisted configuration, never on a drag candidate.
  const configurationIssue = (hvacId: string) => {
    const parent = parents[hvacId];
    if (!parent) return null;
    if (!parent.id || parent.hvacId !== hvacId || parent.tenantId !== tenantId || parent.siteId !== siteId || !parent.externalDeviceId) return "Configuration Review Required: saved point mapping identity or scope is invalid.";
    const logicalProtocol = logicalHvacs.find(h => h.hvacId === hvacId)?.protocol;
    if (!canonicalProtocol(parent.protocol) || canonicalProtocol(parent.protocol) !== canonicalProtocol(logicalProtocol)) return `Configuration Review Required: saved point mapping protocol ${parent.protocol || "MISSING"} does not match logical HVAC protocol ${logicalProtocol || "MISSING"}.`;
    if (mappings.some(m => m.externalDeviceId === parent.externalDeviceId && m.hvacId !== hvacId)) return "Configuration Review Required: saved point mapping device is assigned to another logical HVAC.";
    return null;
  };

  const handleStartDrag = (deviceId: string) => {
    if (assignmentLock.current) return;
    dropAttempted.current = false;
    setAssignmentFailure(null);
    setErrorMessage(null);
    setDraggingDeviceId(deviceId);
  };

  const handleEndDrag = () => {
    setDraggingDeviceId(null);
    if (!dropAttempted.current) {
      setAssignmentFailure(null);
      setErrorMessage(null);
    }
  };

  const handleCreateMapping = async (
    hvacId: string,
    discoveredDeviceId: string
  ) => {
    if (!tenantId || !siteId || assignmentLock.current) return;
    assignmentLock.current = true;
    dropAttempted.current = true;
    const generation = loadGeneration.current;

    setSaving(true);
    setValidatingHvacId(hvacId);
    setAssignmentFailure(null);
    setErrorMessage(null);
    setSuccessMessage(null);

    let sourceId = discoveredDeviceId;
    try {
      const selectedDevices = discoveredDevices.filter(device => discoveredDeviceDragId(device) === discoveredDeviceId);
      const selectedDevice = selectedDevices[0];
      if (selectedDevices.length !== 1 || typeof selectedDevice.externalDeviceId !== "string" || !selectedDevice.externalDeviceId.trim()) {
        throw new Error("Configuration Review Required: selected device identity is missing or ambiguous.");
      }

      sourceId = selectedDevice.externalDeviceId;

      // Cached feedback is advisory. Only fresh scoped data can authorize assignment.
      const [freshDevices, freshHvacs, parent, freshMappings] = await Promise.all([
        BmsApi.getDiscoveredDevices(tenantId, siteId), BmsApi.getHvacsByTenantSite(tenantId, siteId),
        BmsApi.getHvacPointMapping(tenantId, siteId, hvacId).catch((error: any) => { if (error?.status === 404) return null; throw error; }),
        BmsApi.getHvacMappings(tenantId, siteId),
      ]);
      if (generation !== loadGeneration.current) return;
      if (![freshDevices, freshHvacs, freshMappings].every(Array.isArray)) throw new Error("Configuration Review Required: malformed assignment validation response.");
      const devices = freshDevices.filter(d => d && d.externalDeviceId === selectedDevice.externalDeviceId);
      const hvacs = freshHvacs.filter(h => h && h.hvacId === hvacId && h.lifecycleStatus !== "DECOMMISSIONED");
      const freshDevice = devices[0], freshHvac = hvacs[0];
      if (devices.length !== 1 || hvacs.length !== 1) throw new Error("Configuration Review Required: selected device or HVAC is missing or ambiguous in fresh data.");
      // Discovery carries mandatory scope; HVAC scope is optional in its scoped-list contract.
      if (freshDevice.tenantId !== tenantId || freshDevice.siteId !== siteId ||
          (freshHvac.tenantId !== undefined && freshHvac.tenantId !== tenantId) ||
          (freshHvac.siteId !== undefined && freshHvac.siteId !== siteId) ||
          (selectedDevice.discoveredDeviceId?.trim() && freshDevice.discoveredDeviceId !== selectedDevice.discoveredDeviceId)) {
        throw new Error("Configuration Review Required: discovered device or logical HVAC identity/scope changed.");
      }
      if (freshMappings.some(m => !m || typeof m.hvacId !== "string" || !m.hvacId.trim() || typeof m.externalDeviceId !== "string" || !m.externalDeviceId.trim() || m.tenantId !== tenantId || m.siteId !== siteId)) throw new Error("Configuration Review Required: malformed or out-of-scope assignment state.");
      if (freshMappings.some(m => m.hvacId === hvacId || m.externalDeviceId.trim().toLowerCase() === selectedDevice.externalDeviceId.trim().toLowerCase()) || freshHvac.mapped === true) throw new Error("Configuration Review Required: HVAC or discovered device is already mapped. Refresh assignments before retrying.");
      if (parent !== null && (!parent || typeof parent !== "object" || Array.isArray(parent) || typeof parent.id !== "string" || !parent.id.trim())) throw new Error("Configuration Review Required: malformed saved parent point mapping.");
      const issue = protocolIssue(freshDevice.protocol, freshHvac.protocol, parent !== null ? parent?.protocol ?? null : undefined);
      if (issue) throw new Error(`${issue} Discovered: ${freshDevice.protocol ?? "MISSING"}; logical HVAC: ${freshHvac.protocol ?? "MISSING"}; parent: ${parent === null ? "ABSENT" : parent?.protocol ?? "MISSING"}.`);
      if (parent !== null && (!parent || parent.externalDeviceId !== selectedDevice.externalDeviceId || parent.hvacId !== hvacId || parent.tenantId !== tenantId || parent.siteId !== siteId)) throw new Error("Configuration Review Required: saved parent belongs to a different device or scope.");
      const created = await BmsApi.createHvacMapping(tenantId, siteId, {
        hvacId,
        externalDeviceId: selectedDevice.externalDeviceId,
      });

      setMappings((previous) => {
        const withoutSameHvac = previous.filter(
          (mapping) => mapping.hvacId !== created.hvacId
        );

        return [...withoutSameHvac, created];
      });

      const protocol = (freshDevice?.protocol || "UNKNOWN").toUpperCase();

      if (protocol === "SIMULATOR" && edgeAssignment?.edgeControllerId) {
        await BmsApi.createSimulatorPointMappingDefaults(
          tenantId,
          siteId,
          created.hvacId,
          {
            edgeControllerId: edgeAssignment.edgeControllerId,
            externalDeviceId: created.externalDeviceId,
            unitName:
              created.unitName ||
              selectedDevice.deviceName ||
              created.externalDeviceId,
          }
        );

        setSuccessMessage("HVAC mapped and simulator point defaults created.");
      } else {
        setSuccessMessage(
          "HVAC mapped successfully. Configure points before running edge."
        );
      }

      await loadAll();
    } catch (error: any) {
      if (generation === loadGeneration.current) {
        const ownershipConflict = [error?.body?.code, error?.body?.error].includes("DEVICE_ALREADY_ASSIGNED");
        const message = protocolError(error) || (ownershipConflict
          ? `DEVICE_ALREADY_ASSIGNED: ${error?.body?.message || error?.message || "This device is already assigned to another HVAC."}`
          : error?.message || "Failed to create HVAC mapping.");
        const feedback = `Last rejected assignment for ${sourceId || "missing device identifier"}: ${message}`;
        setAssignmentFailure({ hvacId, sourceId, message: feedback });
        setErrorMessage(feedback);
      }
    } finally {
      assignmentLock.current = false;
      setSaving(false);
      setValidatingHvacId(null);
      setDraggingDeviceId(null);

      window.setTimeout(() => {
        setSuccessMessage(null);
      }, 3000);
    }
  };

  const handleUnmap = async (mappingId: string) => {
    const mapping = mappings.find(record => record.mappingId === mappingId);
    if (!tenantId || !siteId || !mapping || saving || removalLock.current || assignmentLock.current) return;

    if (parents[mapping.hvacId] && canRemovePoints()) {
      setRemovalError(null);
      setPointsToRemove(mapping);
      return;
    }

    removalLock.current = true;
    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await BmsApi.unmapByMappingId(tenantId, siteId, mappingId);
      if (!mounted.current) return;
      setSelectedPointMapping(null);
      setSuccessMessage("Mapping removed successfully.");
      await loadAll();
    } catch (error) {
      if (!mounted.current) return;
      if (hvacConflictCode(error) === "POINT_MAPPING_EXISTS") {
        if (canRemovePoints()) {
          setRemovalError(null);
          setPointsToRemove(mapping);
        } else {
          setErrorMessage("Device unmapping is blocked by an existing point mapping. An authorized administrator must remove it first.");
        }
      } else {
        setErrorMessage(hvacOperationError(error, "Failed to remove device mapping."));
      }
    } finally {
      removalLock.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  async function removePointMapping() {
    if (!tenantId || !siteId || !pointsToRemove || removalLock.current || !canRemovePoints()) return;
    removalLock.current = true;
    setSaving(true);
    setRemovalError(null);
    setSuccessMessage(null);
    try {
      await BmsApi.deleteHvacPointMapping(tenantId, siteId, pointsToRemove.hvacId);
      if (!mounted.current) return;
      setSelectedPointMapping(null);
      setPointsToRemove(null);
      setLegacyRevision(value => value + 1);
      setPointRevision(value => value + 1);
      setSuccessMessage("Point configuration removed. Review the refreshed mapping, then select Unmap to remove the device mapping.");
      await loadAll();
    } catch (error) {
      if (mounted.current) {
        const detail = hvacOperationError(error, "Failed to remove point configuration.");
        const legacyAuthorityConflict = (error as { status?: number } | null)?.status === 409 &&
          detail === "Command authority outstanding";
        setRemovalError(legacyAuthorityConflict
          ? `${detail}. Wait until the command execution deadline has passed, then refresh.` : detail);
      }
    } finally {
      removalLock.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  const handleConfigurePoints = (mapping: HvacDeviceMappingDto) => {
    setSelectedPointMapping(mapping);

    window.setTimeout(() => {
      document
        .getElementById("point-mapping-panel")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };

  if (!tenantId || !siteId) {
    return (
      <div className="p-6">
        <BmsCard
          variant="section"
          className="border-rose-500/20 bg-rose-500/10 p-4 text-rose-300"
        >
          Missing tenantId or siteId.
        </BmsCard>
      </div>
    );
  }

  return (
    <div className="bms-dashboard-bg min-h-screen">
      <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-6">
        <div>
          <BackButton label="Back to Sites" onClick={() => navigate(`/admin/tenants/query/${tenantId}/sites`)} />
        </div>

        <BmsCard
          variant="section"
          className="flex flex-col gap-4 p-6 md:flex-row md:items-start md:justify-between"
        >
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-blue-300">
              <Sparkles className="h-4 w-4" />
              Mapping Workspace
            </div>

            <h1 className="mt-3 text-3xl font-bold text-white">
              HVAC Device Mapping
            </h1>

            <p className="mt-2 text-slate-400">
              Drag a discovered device onto a logical BMS HVAC, then configure
              its telemetry and command points.
            </p>

            <p className="mt-3 text-sm text-slate-500">
              <span className="font-medium text-slate-300">Tenant:</span>{" "}
              {tenantId}
              <span className="mx-2 text-slate-600">•</span>
              <span className="font-medium text-slate-300">Site:</span>{" "}
              {siteId}
            </p>

            <p className="mt-2 text-sm text-slate-500">
              <span className="font-medium text-slate-300">Edge:</span>{" "}
              {edgeAssignment?.edgeKey ||
                edgeAssignment?.edgeControllerId ||
                "No edge assigned"}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {hasNavigationRole("ROOT_ADMIN") && (
              <BmsButton variant="secondary" onClick={() =>
                navigate(`/admin/tenants/query/${tenantId}/sites/${siteId}/hvacs`)
              }>HVAC Asset Lifecycle</BmsButton>
            )}
            <BmsButton
              type="button"
              variant="primary"
              onClick={() => void loadAll()}
              disabled={loading || saving}
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </BmsButton>
          </div>
        </BmsCard>

        {errorMessage && (
          <BmsCard
            variant="section"
            className="flex items-start gap-3 border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm font-medium text-rose-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </BmsCard>
        )}

        {successMessage && (
          <BmsCard
            variant="section"
            className="flex items-start gap-3 border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-300"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{successMessage}</span>
          </BmsCard>
        )}

        {loading ? (
          <BmsCard
            variant="section"
            className="p-8 text-center text-slate-400"
          >
            Loading mapping data...
          </BmsCard>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
              <DiscoveredDevicesPanel
                key={`${tenantId}/${siteId}`}
                tenantId={tenantId}
                siteId={siteId}
                onChanged={async (message) => {
                  if (!canManageDiscoveredDevices()) return;
                  const generation = loadGeneration.current;
                  const records = await BmsApi.getDiscoveredDevices(tenantId, siteId);
                  if (generation !== loadGeneration.current || !canManageDiscoveredDevices()) return;
                  if (!Array.isArray(records)) throw new Error("Invalid discovered-device response");
                  setDiscoveredDevices(records);
                  setSuccessMessage(message);
                }}
                devices={availableDiscoveredDevices}
                draggingDeviceId={draggingDeviceId}
                onStartDrag={handleStartDrag}
                onEndDrag={handleEndDrag}
              />

              <LogicalHvacsPanel
                hvacs={logicalHvacs}
                assignmentIssue={draggingDeviceId ? assignmentIssue : undefined}
                assignmentErrors={assignmentFailure ? { [assignmentFailure.hvacId]: assignmentFailure.message } : {}}
                configurationIssue={configurationIssue}
                validatingHvacId={validatingHvacId}
                reviewMapping={reviewMapping}
                mappedHvacIds={mappedHvacIds}
                mappings={mappings}
                discoveredDevices={discoveredDevices}
                disabled={saving}
                onDropDevice={handleCreateMapping}
              />
            </div>

            <ExistingMappingsPanel
              tenantId={tenantId}
              siteId={siteId}
              mappings={mappings}
              onUnmap={handleUnmap}
              onConfigurePoints={handleConfigurePoints}
              busy={saving}
            />

            {selectedPointMapping && (
              <div id="point-mapping-panel">
                <HvacPointMappingPanel
                  key={`${tenantId}/${siteId}/${selectedPointMapping.hvacId}/${legacyRevision}`}
                  tenantId={tenantId}
                  siteId={siteId}
                  mapping={mappings.find(m => m.hvacId === selectedPointMapping.hvacId) ?? selectedPointMapping}
                  expectedProtocol={logicalHvacs.find(h => h.hvacId === selectedPointMapping.hvacId)?.protocol ?? null}
                  compatibilityIssue={reviewMapping(selectedPointMapping)}
                  edgeControllerId={edgeAssignment?.edgeControllerId}
                  protocol={getProtocolForMapping(selectedPointMapping)}
                  onClose={() => setSelectedPointMapping(null)}
                  onSaved={() => { setPointRevision((value) => value + 1); void loadAll(); }}
                />
                <ManufacturerPointConfigurationPanel
                  key={`${tenantId}/${siteId}/${selectedPointMapping.hvacId}/${pointRevision}`}
                  tenantId={tenantId}
                  siteId={siteId}
                  hvacId={selectedPointMapping.hvacId}
                  compatibilityIssue={reviewMapping(selectedPointMapping)}
                  onParentChanged={() => setLegacyRevision(value => value + 1)}
                />
              </div>
            )}
          </>
        )}
        {pointsToRemove && (
          <BmsConfirmDeleteModal
            open
            eyebrow="Point Mapping"
            title="Remove HVAC Point Configuration"
            entityLabel="HVAC"
            entityName={logicalHvacs.find(hvac => hvac.hvacId === pointsToRemove.hvacId)?.hvacName ?? pointsToRemove.hvacId}
            entityId={pointsToRemove.hvacId}
            description="The point configuration must be removed before unmapping the device. Confirm removal of this HVAC's configured points. The device mapping remains in place until you select Unmap separately."
            deleting={saving}
            error={removalError}
            confirmLabel="Remove Point Configuration"
            deletingLabel="Removing..."
            onClose={() => setPointsToRemove(null)}
            onConfirmDelete={removePointMapping}
          />
        )}
      </div>
    </div>
  );
}

export default HvacDeviceMappingPage;