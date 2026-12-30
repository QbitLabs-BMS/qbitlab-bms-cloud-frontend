import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  deleteAlarmPolicy, loadAlarmPolicies, loadRefrigerationEquipment, loadRefrigerationShelves,
  loadSensorChannels, loadWirelessSensors, refrigerationError, refrigerationErrorMessage,
  sensorCapabilities, setAlarmPolicyEnabled, submitAlarmPolicy, validAlarmPolicyInput,
  type AlarmPolicy, type AlarmPolicyCondition, type AlarmPolicyInput, type AlarmPolicyScope,
  type RefrigerationOperatingMode, type SensorCapability,
} from "@/api/refrigeration";
import { BmsBadge, BmsButton, BmsCard, BmsFormModal, BmsFormModalFooter, BmsInput, BmsSelect } from "@/components/UI";
import { keycloak, onSessionLoss } from "@/keycloak";
import { canManageRefrigeration } from "./refrigerationAccess";

type Props = { tenantId: string; siteId: string; operatingMode: RefrigerationOperatingMode };
type Target = { id: string; name: string; capabilities?: SensorCapability[] };
type Targets = Record<AlarmPolicyScope, Target[]>;
const emptyTargets = (): Targets => ({ EQUIPMENT: [], SHELF: [], SENSOR: [] });
const scopes: { value: AlarmPolicyScope; label: string }[] = [
  { value: "EQUIPMENT", label: "Equipment" }, { value: "SHELF", label: "Shelf" }, { value: "SENSOR", label: "Sensor" },
];
const capabilityEntries = Object.entries(sensorCapabilities) as [SensorCapability, typeof sensorCapabilities[SensorCapability]][];
const secondsPattern = /^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/;
const decimalPattern = /^-?\d{1,14}(?:\.\d{1,6})?$/;

function message(error: unknown, fallback: string) {
  const { status, code } = refrigerationError(error);
  if (status === 404 && code === "POLICY_NOT_FOUND") return "This alarm policy is no longer available. Refresh the list.";
  if (status === 404 && code === "TARGET_NOT_FOUND") return "The selected target is no longer available.";
  if (status === 409 && code === "DUPLICATE_POLICY") return "An alarm policy already exists for this target and condition.";
  return refrigerationErrorMessage(error, fallback);
}

function capabilitiesFor(scope: AlarmPolicyScope, target?: Target) {
  return capabilityEntries.filter(([code, details]) => scope === "SHELF" ? details.shelf
    : scope === "EQUIPMENT" ? details.kind !== "DEVICE_DIAGNOSTIC"
      : details.kind === "DEVICE_DIAGNOSTIC" && target?.capabilities?.includes(code));
}

function seconds(value: number) { return String(value / 1000); }
function milliseconds(value: string, positive = false) {
  if (!secondsPattern.test(value)) return null;
  const result = Number(value) * 1000;
  return Number.isSafeInteger(result) && (positive ? result > 0 : result >= 0) ? result : null;
}
function numeric(value: string) { return decimalPattern.test(value) ? Number(value) : null; }
function booleanChoice(value: string) { return value === "true" ? true : value === "false" ? false : null; }
function booleanText(value: boolean | null) { return value === null ? "Not set" : value ? "Yes" : "No"; }

function PolicyForm({ initial, targets, mode, busy, onClose, onSave }: {
  initial?: AlarmPolicy; targets: Targets; mode: RefrigerationOperatingMode; busy: boolean;
  onClose: () => void; onSave: (input: AlarmPolicyInput) => void;
}) {
  const [scopeType, setScopeType] = useState<AlarmPolicyScope>(initial?.scopeType ?? "EQUIPMENT");
  const [targetId, setTargetId] = useState(initial?.targetId ?? "");
  const [capabilityCode, setCapabilityCode] = useState<SensorCapability | "">(initial?.capabilityCode ?? "");
  const [conditionType, setConditionType] = useState<AlarmPolicyCondition>(initial?.conditionType ?? "HIGH");
  const [warningNumeric, setWarningNumeric] = useState(initial?.warningNumeric?.toString() ?? "");
  const [criticalNumeric, setCriticalNumeric] = useState(initial?.criticalNumeric?.toString() ?? "");
  const [hysteresis, setHysteresis] = useState(initial?.hysteresis?.toString() ?? "");
  const [warningBoolean, setWarningBoolean] = useState(initial?.warningBoolean == null ? "" : String(initial.warningBoolean));
  const [criticalBoolean, setCriticalBoolean] = useState(initial?.criticalBoolean == null ? "" : String(initial.criticalBoolean));
  const [persistence, setPersistence] = useState(initial ? seconds(initial.persistenceMs) : "");
  const [recovery, setRecovery] = useState(initial ? seconds(initial.recoveryMs) : "");
  const [maximumAge, setMaximumAge] = useState(initial ? seconds(initial.maximumMeasurementAgeMs) : "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const target = targets[scopeType].find((row) => row.id === targetId);
  const available = capabilitiesFor(scopeType, target);
  const capability = capabilityCode ? sensorCapabilities[capabilityCode] : undefined;
  const isBoolean = capability?.valueType === "BOOLEAN";
  const input: AlarmPolicyInput = {
    operatingMode: mode, scopeType, targetId, capabilityCode: capabilityCode as SensorCapability,
    conditionType: isBoolean ? "BOOLEAN" : conditionType,
    unit: capability?.unit ?? null,
    warningNumeric: isBoolean ? null : numeric(warningNumeric), criticalNumeric: isBoolean ? null : numeric(criticalNumeric),
    warningBoolean: isBoolean ? booleanChoice(warningBoolean) : null,
    criticalBoolean: isBoolean ? booleanChoice(criticalBoolean) : null,
    persistenceMs: milliseconds(persistence) ?? -1, recoveryMs: milliseconds(recovery) ?? -1,
    maximumMeasurementAgeMs: milliseconds(maximumAge, true) ?? -1,
    hysteresis: isBoolean ? null : numeric(hysteresis), enabled,
  };
  const valid = Boolean(target && available.some(([code]) => code === capabilityCode)
    && validAlarmPolicyInput(input) && (!initial || initial.operatingMode === mode));

  function submit(event: FormEvent) { event.preventDefault(); if (valid && !busy) onSave(input); }
  return <BmsFormModal open constrainToViewport eyebrow="Alarm policies" title={initial ? "Edit alarm policy" : "Create alarm policy"} onClose={onClose}>
    <form className="space-y-4" onSubmit={submit}>
      <BmsSelect label="Target type" value={scopeType} disabled={busy || Boolean(initial)} onChange={(event) => {
        setScopeType(event.target.value as AlarmPolicyScope); setTargetId(""); setCapabilityCode("");
      }}>{scopes.map((scope) => <option key={scope.value} value={scope.value}>{scope.label}</option>)}</BmsSelect>
      <BmsSelect label="Target" value={targetId} disabled={busy || Boolean(initial)} onChange={(event) => {
        setTargetId(event.target.value); setCapabilityCode("");
      }}><option value="">Select a target</option>{targets[scopeType].map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</BmsSelect>
      <BmsSelect label="Measurement" value={capabilityCode} disabled={busy || Boolean(initial) || !target}
        onChange={(event) => { setCapabilityCode(event.target.value as SensorCapability); setConditionType("HIGH"); }}>
        <option value="">Select a measurement</option>{available.map(([code, details]) => <option key={code} value={code}>{details.label}</option>)}
      </BmsSelect>
      {!isBoolean && <BmsSelect label="Condition" value={conditionType} disabled={busy || Boolean(initial)}
        onChange={(event) => setConditionType(event.target.value as AlarmPolicyCondition)}>
        <option value="HIGH">Above threshold</option><option value="LOW">Below threshold</option>
      </BmsSelect>}
      {isBoolean ? <>
        <BmsSelect label="Warning when" value={warningBoolean} disabled={busy} onChange={(event) => setWarningBoolean(event.target.value)}>
          <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
        </BmsSelect>
        <BmsSelect label="Critical when" value={criticalBoolean} disabled={busy} onChange={(event) => setCriticalBoolean(event.target.value)}>
          <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
        </BmsSelect>
      </> : <>
        <BmsInput label={`Warning threshold${capability?.unit ? ` (${capability.unit})` : ""}`} value={warningNumeric} disabled={busy}
          onChange={(event) => setWarningNumeric(event.target.value)} inputMode="decimal" />
        <BmsInput label={`Critical threshold${capability?.unit ? ` (${capability.unit})` : ""}`} value={criticalNumeric} disabled={busy}
          onChange={(event) => setCriticalNumeric(event.target.value)} inputMode="decimal" />
        <BmsInput label={`Hysteresis${capability?.unit ? ` (${capability.unit})` : ""}`} value={hysteresis} disabled={busy}
          onChange={(event) => setHysteresis(event.target.value)} inputMode="decimal" />
      </>}
      <BmsInput label="Persistence (seconds)" value={persistence} disabled={busy} onChange={(event) => setPersistence(event.target.value)} inputMode="decimal" />
      <BmsInput label="Recovery (seconds)" value={recovery} disabled={busy} onChange={(event) => setRecovery(event.target.value)} inputMode="decimal" />
      <BmsInput label="Maximum measurement age (seconds)" value={maximumAge} disabled={busy} onChange={(event) => setMaximumAge(event.target.value)} inputMode="decimal" />
      <label className="flex items-center gap-2 text-sm text-white"><input type="checkbox" checked={enabled} disabled={busy}
        onChange={(event) => setEnabled(event.target.checked)} /> Enabled</label>
      {!valid && <p className="text-sm text-slate-300">Choose a valid target, measurement, thresholds and durations. Warning and critical thresholds must follow the selected condition.</p>}
      <BmsFormModalFooter submitLabel={initial ? "Save changes" : "Create policy"} canSubmit={valid && !busy} onCancel={onClose} />
    </form>
  </BmsFormModal>;
}

export function RefrigerationAlarmPolicies({ tenantId, siteId, operatingMode }: Props) {
  const subject = keycloak.subject;
  const [policies, setPolicies] = useState<AlarmPolicy[]>([]);
  const [targets, setTargets] = useState<Targets>(emptyTargets);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<{ kind: "create" } | { kind: "edit" | "delete"; policy: AlarmPolicy }>();
  const writeRequest = useRef<AbortController | null>(null);
  const canWrite = canManageRefrigeration();

  const refresh = useCallback(async (signal: AbortSignal) => {
    const [rows, equipment, sensors] = await Promise.all([
      loadAlarmPolicies(tenantId, siteId, operatingMode, signal),
      loadRefrigerationEquipment(tenantId, siteId, signal),
      loadWirelessSensors(tenantId, siteId, signal),
    ]);
    const currentEquipment = equipment.filter((row) => row.operatingMode === operatingMode && row.lifecycleStatus !== "DECOMMISSIONED");
    const currentSensors = sensors.filter((row) => row.operatingMode === operatingMode && row.lifecycleStatus !== "DECOMMISSIONED");
    const [shelves, channels] = await Promise.all([
      Promise.all(currentEquipment.map((row) => loadRefrigerationShelves(tenantId, siteId, row.equipmentId, signal)
        .then((items) => items.filter((item) => item.lifecycleStatus !== "DECOMMISSIONED").map((item) => ({ id: item.shelfId, name: `${row.displayName} / ${item.displayName}` }))))),
      Promise.all(currentSensors.map((row) => loadSensorChannels(tenantId, siteId, row.sensorId, signal)
        .then((items) => ({ id: row.sensorId, name: row.displayName,
          capabilities: items.filter((item) => item.kind === "DEVICE_DIAGNOSTIC").map((item) => item.capabilityCode) })))),
    ]);
    signal.throwIfAborted();
    if (subject !== keycloak.subject || !keycloak.authenticated) return;
    setPolicies(rows);
    setTargets({ EQUIPMENT: currentEquipment.map((row) => ({ id: row.equipmentId, name: row.displayName })),
      SHELF: shelves.flat(), SENSOR: channels });
  }, [tenantId, siteId, operatingMode, subject]);

  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = onSessionLoss(() => controller.abort());
    setLoading(true); setError(""); setDialog(undefined);
    void refresh(controller.signal).catch((cause) => {
      if (!controller.signal.aborted) setError(message(cause, "Could not load alarm policies."));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); writeRequest.current?.abort(); unsubscribe(); };
  }, [refresh]);

  async function change(action: (signal: AbortSignal) => Promise<unknown>) {
    if (!canWrite || busy) return;
    const controller = new AbortController();
    writeRequest.current = controller;
    setBusy(true); setError("");
    try {
      await action(controller.signal);
      setDialog(undefined);
      await refresh(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(message(cause, "Could not confirm the alarm policy change. Refresh and review the list."));
        try { await refresh(controller.signal); } catch { /* Keep the original error. */ }
      }
    } finally { if (writeRequest.current === controller) writeRequest.current = null; if (!controller.signal.aborted) setBusy(false); }
  }

  const targetName = (policy: AlarmPolicy) => targets[policy.scopeType].find((item) => item.id === policy.targetId)?.name
    ?? "Unavailable target";
  return <BmsCard variant="section" className="space-y-4 p-4">
    <div className="flex items-center justify-between gap-3"><div><h2 className="text-xl font-semibold text-white">Alarm Policies</h2>
      <p className="text-sm text-slate-300">{operatingMode === "DEMO" ? "Demo" : "Production"} policies</p></div>
      {canWrite && <BmsButton onClick={() => setDialog({ kind: "create" })} disabled={loading || busy}>Create policy</BmsButton>}
    </div>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {loading ? <p className="text-slate-300">Loading alarm policies...</p> : policies.length === 0
      ? <p className="bms-empty-state">No alarm policies found.</p> : <div className="bms-table-wrap overflow-x-auto">
        <table className="bms-table"><thead><tr><th>Target</th><th>Measurement</th><th>Condition</th><th>Warning</th><th>Critical</th><th>Status</th>{canWrite && <th>Actions</th>}</tr></thead>
          <tbody>{policies.map((policy) => <tr key={policy.policyId}>
            <td>{targetName(policy)}</td><td>{sensorCapabilities[policy.capabilityCode].label}</td>
            <td>{policy.conditionType === "BOOLEAN" ? "State" : policy.conditionType === "HIGH" ? "Above threshold" : "Below threshold"}</td>
            <td>{policy.conditionType === "BOOLEAN" ? booleanText(policy.warningBoolean) : `${policy.warningNumeric} ${policy.unit}`}</td>
            <td>{policy.conditionType === "BOOLEAN" ? booleanText(policy.criticalBoolean) : `${policy.criticalNumeric} ${policy.unit}`}</td>
            <td><BmsBadge>{policy.enabled ? "Enabled" : "Disabled"}</BmsBadge></td>
            {canWrite && <td><div className="flex gap-2">
              <BmsButton size="sm" variant="secondary" disabled={busy} onClick={() => setDialog({ kind: "edit", policy })}>Edit</BmsButton>
              <BmsButton size="sm" variant="secondary" disabled={busy} onClick={() => void change((signal) => setAlarmPolicyEnabled(tenantId, siteId, policy, !policy.enabled, signal))}>
                {policy.enabled ? "Disable" : "Enable"}</BmsButton>
              <BmsButton size="sm" variant="danger" disabled={busy} onClick={() => setDialog({ kind: "delete", policy })}>Delete</BmsButton>
            </div></td>}
          </tr>)}</tbody></table></div>}
    {dialog?.kind === "create" && <PolicyForm targets={targets} mode={operatingMode} busy={busy} onClose={() => setDialog(undefined)}
      onSave={(input) => void change((signal) => submitAlarmPolicy(tenantId, siteId, input, signal))} />}
    {dialog?.kind === "edit" && <PolicyForm initial={dialog.policy} targets={targets} mode={operatingMode} busy={busy}
      onClose={() => setDialog(undefined)} onSave={(input) => void change((signal) => submitAlarmPolicy(tenantId, siteId, input, signal, dialog.policy))} />}
    {dialog?.kind === "delete" && <BmsFormModal open constrainToViewport eyebrow="Alarm policies" title="Delete alarm policy" onClose={() => setDialog(undefined)}>
      <p className="mb-4 text-slate-200">Permanently delete this policy for {targetName(dialog.policy)}? This cannot be undone.</p>
      <div className="flex gap-2"><BmsButton variant="danger" disabled={busy}
        onClick={() => void change((signal) => deleteAlarmPolicy(tenantId, siteId, dialog.policy, signal))}>Permanently delete</BmsButton>
        <BmsButton variant="secondary" disabled={busy} onClick={() => setDialog(undefined)}>Cancel</BmsButton></div>
    </BmsFormModal>}
  </BmsCard>;
}
