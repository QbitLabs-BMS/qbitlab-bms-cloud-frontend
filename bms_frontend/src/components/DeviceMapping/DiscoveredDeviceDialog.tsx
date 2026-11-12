import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { DiscoveredHvacDeviceDto } from "@/api/bms";
import { BmsButton, BmsFormModal, BmsInput } from "@/components/UI";
import { canonicalProtocol } from "@/utils/hvacProtocol";
import { keycloak, onSessionLoss } from "@/keycloak";
import { canManageDiscoveredDevices, deleteDiscoveredDevice, discoveredDeviceError, updateDiscoveredDevice } from "@/api/discoveredDevices";

export function isManageablePhysicalDevice(device: DiscoveredHvacDeviceDto, tenantId: string, siteId: string) {
  return device.tenantId === tenantId && device.siteId === siteId && Boolean(device.discoveredDeviceId)
    && Boolean(canonicalProtocol(device.protocol) && canonicalProtocol(device.protocol) !== "SIMULATOR")
    && Number.isSafeInteger(device.metadataVersion) && (device.metadataVersion ?? -1) >= 0;
}

export default function DiscoveredDeviceDialog({ device, mode, tenantId, siteId, onClose, onChanged }: {
  device: DiscoveredHvacDeviceDto; mode: "edit" | "delete"; tenantId: string; siteId: string;
  onClose: () => void; onChanged: (message: string) => Promise<void>;
}) {
  const [name, setName] = useState(device.adminDisplayName ?? "");
  const [description, setDescription] = useState(device.adminDescription ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidated, setInvalidated] = useState(false);
  const [sessionValid, setSessionValid] = useState(true);
  const generation = useRef(0);
  const busy = useRef(false);
  useEffect(() => {
    const unsubscribe = onSessionLoss(() => { generation.current++; setSessionValid(false); });
    return () => { generation.current++; unsubscribe(); };
  }, []);
  const authorized = sessionValid && keycloak.authenticated && canManageDiscoveredDevices();
  async function submit() {
    if (!authorized || !canManageDiscoveredDevices() || busy.current || invalidated || !isManageablePhysicalDevice(device, tenantId, siteId)) return;
    busy.current = true;
    setPending(true);
    setError(null);
    const current = generation.current;
    let changed = false;
    try {
      if (mode === "edit") await updateDiscoveredDevice(tenantId, siteId, device.discoveredDeviceId!, {
        adminDisplayName: name, adminDescription: description, expectedMetadataVersion: device.metadataVersion!,
      });
      else await deleteDiscoveredDevice(tenantId, siteId, device.discoveredDeviceId!, device.metadataVersion!);
      changed = true;
      if (current !== generation.current || !canManageDiscoveredDevices()) return;
      setInvalidated(true);
      await onChanged(mode === "edit" ? "Discovered-device administrator metadata saved." : "Discovered-device record deleted.");
      if (current === generation.current) onClose();
    } catch (failure) {
      if (current !== generation.current) return;
      const status = (failure as { status?: number })?.status;
      if (changed || [401, 403, 404, 409].includes(status ?? 0)) setInvalidated(true);
      setError(changed ? "Change succeeded, but refreshing records failed. Close this dialog and refresh before making further changes." : discoveredDeviceError(failure));
    } finally {
      if (current === generation.current) { busy.current = false; setPending(false); }
    }
  }
  const readOnly = [
    ["Discovered record ID", device.discoveredDeviceId], ["Physical identity", device.externalDeviceId],
    ["Protocol", device.protocol], ["Network / serial identifier", device.deviceIdentifier],
    ["Controller device ID", device.controllerDeviceId], ["Discovered name", device.deviceName],
    ["Manufacturer", device.manufacturer], ["Model", device.model],
    ["Metadata version", device.metadataVersion],
  ];
  return createPortal(<BmsFormModal constrainToViewport open={authorized} onClose={onClose} saving={pending} eyebrow="Discovered physical device"
    title={mode === "edit" ? "Edit administrator metadata" : "Delete discovered-device record"}
    subtitle={`Tenant: ${tenantId} · Site: ${siteId}`}
    footer={<div className="flex flex-wrap justify-end gap-3">
      <BmsButton type="button" variant="ghost" disabled={pending} onClick={onClose}>Cancel</BmsButton>
      <BmsButton type="button" variant={mode === "delete" ? "danger" : "primary"} disabled={pending || invalidated} onClick={() => void submit()}>
        {pending ? "Saving…" : mode === "edit" ? "Save metadata" : "Confirm delete"}
      </BmsButton>
    </div>}>
    <div role="dialog" aria-modal="true" aria-label={mode === "edit" ? "Edit discovered device" : "Confirm discovered-device deletion"} className="space-y-4">
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      <dl className="grid gap-2 text-sm text-slate-300">{readOnly.map(([label, value]) => <div key={label}>
        <dt className="font-semibold">{label} (read-only)</dt><dd className="break-all">{value ?? "Not provided"}</dd>
      </div>)}</dl>
      <p className="text-sm text-slate-400">Physical addresses and unit IDs cannot be changed here. No hardware settings are modified.</p>
      {mode === "edit" ? <>
        <BmsInput label="Administrator display name" value={name} disabled={pending || invalidated} onChange={event => setName(event.target.value)} autoFocus />
        <label className="block text-sm text-slate-300">Administrator description
          <textarea className="bms-input mt-2" value={description} disabled={pending || invalidated} onChange={event => setDescription(event.target.value)} rows={3} />
        </label>
      </> : <p className="text-sm text-amber-100">Delete only this site's discovered-device record for {device.adminDisplayName || device.deviceName || device.externalDeviceId}? Mapped devices and protected dependencies cannot be deleted. Logical HVACs and historical telemetry must remain intact.</p>}
    </div>
  </BmsFormModal>, document.body);
}
