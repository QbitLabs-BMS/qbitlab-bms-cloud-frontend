import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import {
  loadRefrigerationEquipment,
  loadRefrigerationShelves,
  refrigerationErrorMessage,
  sensorCapabilities,
  type RefrigerationEquipment,
  type RefrigerationLifecycleAction,
  type RefrigerationOperatingMode,
  type RefrigerationShelf,
  type SensorCapability,
  type SensorChannel,
  type SensorMapping,
  type SensorMutation,
  type SensorProtocol,
  type SensorDiscovery,
  type WirelessSensor,
} from "@/api/refrigeration";
import { BmsButton, BmsFormModal, BmsFormModalFooter, BmsInput, BmsSelect } from "@/components/UI";
import { keycloak, onSessionLoss } from "@/keycloak";

const lifecycleActions = { activate: "Activate", deactivate: "Deactivate", decommission: "Decommission" };
type MetadataDialog = { kind: "register"; identity?: Pick<SensorDiscovery, "protocol" | "identityNamespace" | "physicalDeviceId"> }
  | { kind: "edit"; sensor: WirelessSensor; channels: SensorChannel[] };
type MappingDialog = { kind: "mapping"; channel: SensorChannel; current?: SensorMapping };
export type SensorDialog = MetadataDialog | MappingDialog
  | { kind: "lifecycle"; sensor: WirelessSensor; action: RefrigerationLifecycleAction }
  | { kind: "unmap"; channel: SensorChannel };

type DialogProps = {
  blocked: boolean;
  onClose: () => void;
  submit: (mutation: SensorMutation) => void;
  operatingMode: RefrigerationOperatingMode;
  allowDemo: boolean;
};

function SensorModal({ title, submitLabel, disabled, onClose, onSubmit, children }: {
  title: string;
  submitLabel: string;
  disabled: boolean;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    body.current?.querySelector<HTMLElement>("input:enabled, select:enabled, form button:enabled")?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const fields = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input:enabled, select:enabled, button:enabled"));
    const first = fields[0];
    const last = fields.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!disabled) onSubmit();
  }

  return (
    <BmsFormModal open constrainToViewport eyebrow="Wireless sensors" title={<span id={titleId}>{title}</span>} onClose={onClose}>
      <div ref={body} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={handleKey}>
        <form className="space-y-4" onSubmit={submit}>
          {children}
          <BmsFormModalFooter submitLabel={submitLabel} canSubmit={!disabled} onCancel={onClose} />
        </form>
      </div>
    </BmsFormModal>
  );
}

type ChannelDraft = { id: number; key: string; capability: SensorCapability | "" };

function SensorMetadataForm({ dialog, blocked, onClose, submit, operatingMode, allowDemo }: DialogProps & { dialog: MetadataDialog }) {
  const sensor = dialog.kind === "edit" ? dialog.sensor : undefined;
  const identity = dialog.kind === "register" ? dialog.identity : undefined;
  const [displayName, setDisplayName] = useState(sensor?.displayName ?? "");
  const [manufacturer, setManufacturer] = useState(sensor?.manufacturer ?? "");
  const [model, setModel] = useState(sensor?.model ?? "");
  const [protocol, setProtocol] = useState<SensorProtocol>(identity?.protocol ?? "LORAWAN");
  const [namespace, setNamespace] = useState(identity?.identityNamespace ?? "");
  const [physicalId, setPhysicalId] = useState(identity?.physicalDeviceId ?? "");
  const [drafts, setDrafts] = useState<ChannelDraft[]>(dialog.kind === "register" ? [{ id: 0, key: "", capability: "" }] : []);
  const nextId = useRef(1);
  const draftKeys = drafts.map((row) => row.key.trim());
  const allKeys = [...(dialog.kind === "edit" ? dialog.channels.map((row) => row.channelKey) : []), ...draftKeys];
  const duplicateKeys = new Set(allKeys).size !== allKeys.length;
  const validIdentity = sensor || (protocol === "LORAWAN"
    ? /^[0-9a-f]{16}$/i.test(physicalId.trim().replace(/[-:]/g, ""))
    : namespace.trim() && physicalId.trim());
  const valid = Boolean((dialog.kind === "edit" || operatingMode === "PRODUCTION" || allowDemo)
    && displayName.trim() && validIdentity && !duplicateKeys
    && (sensor || drafts.length) && drafts.every((row) => row.key.trim() && row.capability));

  function save() {
    const metadata = { displayName: displayName.trim(), manufacturer: manufacturer.trim() || null, model: model.trim() || null };
    const channels = drafts.flatMap((row) => {
      if (!row.capability) return [];
      const { kind, valueType, unit } = sensorCapabilities[row.capability];
      return [{ channelKey: row.key.trim(), capabilityCode: row.capability, kind, valueType, unit }];
    });
    if (sensor) {
      submit({ kind: "editSensor", sensorId: sensor.sensorId, details: { ...metadata, ...(channels.length ? { newChannels: channels } : {}) } });
    } else {
      submit({
        kind: "registerSensor",
        details: {
          ...metadata, protocol, identityNamespace: protocol === "LORAWAN" ? "LORAWAN" : namespace.trim(),
          physicalDeviceId: physicalId.trim(), channels, ...(operatingMode === "DEMO" ? { operatingMode } : {}),
        },
      });
    }
  }

  function updateDraft(id: number, change: Partial<ChannelDraft>) {
    setDrafts((rows) => rows.map((row) => row.id === id ? { ...row, ...change } : row));
  }

  return (
    <SensorModal title={sensor ? "Edit sensor" : "Register sensor"} submitLabel={sensor ? "Save changes" : "Register"}
      disabled={blocked || !valid} onClose={onClose} onSubmit={save}>
      <BmsInput label="Display name" maxLength={255} required value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
      <div className="grid gap-3 sm:grid-cols-2">
        <BmsInput label="Manufacturer" maxLength={255} value={manufacturer} onChange={(event) => setManufacturer(event.target.value)} />
        <BmsInput label="Model" maxLength={255} value={model} onChange={(event) => setModel(event.target.value)} />
      </div>
      {sensor ? (
        <p className="break-all text-sm text-slate-300">
          Identity · {sensor.protocol} · {sensor.identityNamespace} · {sensor.physicalDeviceId}
        </p>
      ) : (
        <>
          <BmsSelect label="Protocol" value={protocol} onChange={(event) => {
            setProtocol(event.target.value === "MQTT" ? "MQTT" : "LORAWAN");
            setNamespace("");
            setPhysicalId("");
          }}>
            <option value="LORAWAN">LoRaWAN</option>
            <option value="MQTT">MQTT</option>
          </BmsSelect>
          {protocol === "MQTT" && (
            <BmsInput label="Identity namespace" maxLength={255} required value={namespace} onChange={(event) => setNamespace(event.target.value)} />
          )}
          <BmsInput label={protocol === "LORAWAN" ? "DevEUI" : "Physical device ID"} maxLength={255} required value={physicalId}
            autoComplete="off" helperText={protocol === "LORAWAN" ? "Enter 16 hexadecimal digits. Colons and hyphens are accepted." : undefined}
            onChange={(event) => setPhysicalId(event.target.value)} />
        </>
      )}
      <fieldset className="space-y-3">
        <legend className="font-semibold">{sensor ? "Add channels" : "Sensor channels"}</legend>
        <p className="text-sm text-slate-300">Choose capabilities supported by this device.</p>
        {drafts.map((row, index) => (
          <div key={row.id} className="space-y-2 rounded-lg border border-slate-600 p-3">
            <BmsInput label={`Channel key ${index + 1}`} maxLength={100} required value={row.key}
              onChange={(event) => updateDraft(row.id, { key: event.target.value })} />
            <BmsSelect label={`Capability ${index + 1}`} required value={row.capability}
              onChange={(event) => updateDraft(row.id, { capability: event.target.value as ChannelDraft["capability"] })}>
              <option value="">Select capability</option>
              {Object.entries(sensorCapabilities).map(([code, capability]) => (
                <option key={code} value={code}>{capability.label}{capability.unit ? ` (${capability.unit})` : ""}</option>
              ))}
            </BmsSelect>
            {(sensor || drafts.length > 1) && (
              <BmsButton type="button" variant="ghost" size="sm" onClick={() => setDrafts((rows) => rows.filter((item) => item.id !== row.id))}>
                Remove channel {index + 1}
              </BmsButton>
            )}
          </div>
        ))}
        {duplicateKeys && <p role="alert" className="text-rose-300">Channel keys must be unique within this sensor.</p>}
        <BmsButton type="button" variant="secondary" onClick={() => {
          const id = nextId.current++;
          setDrafts((rows) => [...rows, { id, key: "", capability: "" }]);
        }}>Add channel</BmsButton>
      </fieldset>
    </SensorModal>
  );
}

type TargetLoad<T> = { status: "loading" } | { status: "failed"; message: string } | { status: "loaded"; rows: T[] };

function useActiveTargets<T extends { lifecycleStatus: string }>(
  load: (signal: AbortSignal) => Promise<T[]>,
  fallback: string,
) {
  const [state, setState] = useState<TargetLoad<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const subject = keycloak.subject;
  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = onSessionLoss(() => controller.abort());
    const isCurrent = () => !controller.signal.aborted && keycloak.authenticated && keycloak.subject === subject;
    void load(controller.signal).then((rows) => {
      if (isCurrent()) setState({ status: "loaded", rows: rows.filter((row) => row.lifecycleStatus === "ACTIVE") });
    }).catch((error: unknown) => {
      if (isCurrent()) setState({ status: "failed", message: refrigerationErrorMessage(error, fallback) });
    });
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [attempt, fallback, load, subject]);

  function retry() {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }
  return { state, retry };
}

type SiteScope = { tenantId: string; siteId: string };

function MappingForm({ dialog, tenantId, siteId, blocked, onClose, submit, operatingMode }:
  DialogProps & SiteScope & { dialog: MappingDialog }) {
  const { channel, current } = dialog;
  const [equipmentId, setEquipmentId] = useState("");
  const [shelfId, setShelfId] = useState<string | null>(null);
  const load = useCallback(async (signal: AbortSignal) => (await loadRefrigerationEquipment(tenantId, siteId, signal))
    .filter((row) => row.operatingMode === operatingMode), [operatingMode, tenantId, siteId]);
  const equipment = useActiveTargets<RefrigerationEquipment>(load, "Could not load mapping equipment.");
  const selected = equipment.state.status === "loaded" && equipment.state.rows.some((row) => row.equipmentId === equipmentId);
  const title = current ? "Reassign mapping" : "Map channel";

  const sameTarget = current?.equipmentId.toLowerCase() === equipmentId.toLowerCase()
    && current.shelfId?.toLowerCase() === shelfId?.toLowerCase();

  return (
    <SensorModal title={title} submitLabel={title} disabled={blocked || !selected || Boolean(sameTarget)} onClose={onClose}
      onSubmit={() => submit({
        kind: current ? "reassignChannel" : "mapChannel", sensorId: channel.sensorId, channelId: channel.channelId,
        details: { equipmentId, shelfId },
      })}>
      <p className="break-all text-sm text-slate-300">{channel.channelKey} · {sensorCapabilities[channel.capabilityCode].label}</p>
      {equipment.state.status === "loading" && <p role="status">Loading active equipment…</p>}
      {equipment.state.status === "failed" && (
        <>
          <p role="alert">{equipment.state.message}</p>
          <BmsButton type="button" variant="secondary" onClick={equipment.retry}>Retry equipment</BmsButton>
        </>
      )}
      {equipment.state.status === "loaded" && (equipment.state.rows.length ? (
        <BmsSelect label="Equipment" value={equipmentId} required onChange={(event) => {
          setEquipmentId(event.target.value);
          setShelfId(null);
        }}>
          <option value="">Select equipment</option>
          {equipment.state.rows.map((row) => <option key={row.equipmentId} value={row.equipmentId}>{row.displayName}</option>)}
        </BmsSelect>
      ) : <p className="bms-empty-state">No active equipment is available at this site.</p>)}
      {selected && sensorCapabilities[channel.capabilityCode].shelf && (
        <MappingShelfPicker key={equipmentId} tenantId={tenantId} siteId={siteId}
          equipmentId={equipmentId} shelfId={shelfId} select={setShelfId} />
      )}
    </SensorModal>
  );
}

function MappingShelfPicker({ tenantId, siteId, equipmentId, shelfId, select }:
  SiteScope & { equipmentId: string; shelfId: string | null; select: (value: string | null) => void }) {
  const load = useCallback((signal: AbortSignal) => loadRefrigerationShelves(tenantId, siteId, equipmentId, signal), [tenantId, siteId, equipmentId]);
  const shelves = useActiveTargets<RefrigerationShelf>(load, "Could not load the active shelves for this equipment.");
  if (shelves.state.status === "loading") return <p role="status">Loading active shelves…</p>;
  if (shelves.state.status === "failed") return (
    <div className="space-y-2">
      <p role="alert">{shelves.state.message}</p>
      <BmsButton type="button" variant="secondary" onClick={shelves.retry}>Retry shelves</BmsButton>
    </div>
  );
  return (
    <BmsSelect label="Shelf (optional)" value={shelfId ?? ""} onChange={(event) => select(event.target.value || null)}>
      <option value="">Equipment level</option>
      {shelves.state.rows.map((row) => <option key={row.shelfId} value={row.shelfId}>{row.displayName}</option>)}
    </BmsSelect>
  );
}

export function RefrigerationSensorDialog({ dialog, tenantId, siteId, ...props }: DialogProps & SiteScope & { dialog: SensorDialog }) {
  if (dialog.kind === "register" || dialog.kind === "edit") return <SensorMetadataForm dialog={dialog} {...props} />;
  if (dialog.kind === "mapping") return <MappingForm dialog={dialog} tenantId={tenantId} siteId={siteId} {...props} />;
  if (dialog.kind === "unmap") {
    const { sensorId, channelId, channelKey } = dialog.channel;
    return (
      <SensorModal title="Unmap channel" submitLabel="Confirm unmap" disabled={props.blocked} onClose={props.onClose}
        onSubmit={() => props.submit({ kind: "unmapChannel", sensorId, channelId })}>
        <p className="text-slate-200">Close the current mapping for <strong className="break-all">{channelKey}</strong>? The interval remains in mapping history.</p>
      </SensorModal>
    );
  }

  const label = lifecycleActions[dialog.action];
  return (
    <SensorModal title={`${label} sensor`} submitLabel={`Confirm ${dialog.action}`} disabled={props.blocked} onClose={props.onClose}
      onSubmit={() => props.submit({ kind: "sensorLifecycle", sensorId: dialog.sensor.sensorId, action: dialog.action })}>
      <p className="text-slate-200">{label} <strong className="break-all">{dialog.sensor.displayName}</strong>?</p>
      {dialog.action === "decommission" && <p className="text-slate-200">Decommissioning is permanent.</p>}
      <p className="text-slate-200">This changes sensor management and monitoring eligibility only. Physical machinery control is separate.</p>
    </SensorModal>
  );
}
