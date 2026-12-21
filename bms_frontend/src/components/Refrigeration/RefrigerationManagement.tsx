import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type {
  RefrigerationCategory,
  RefrigerationDoorType,
  RefrigerationEquipment,
  RefrigerationLifecycle,
  RefrigerationLifecycleAction,
  RefrigerationMutation,
  RefrigerationOperatingMode,
  RefrigerationPhysicalConfiguration,
  RefrigerationPhysicalModel,
  RefrigerationShelf,
  RefrigerationStorageConfiguration,
  RefrigerationStorageKind,
} from "@/api/refrigeration";
import { BmsBadge, BmsButton, BmsCard, BmsFormModal, BmsFormModalFooter, BmsInput, BmsSelect } from "@/components/UI";

export const categoryLabels: Record<RefrigerationCategory, string> = {
  FREEZER: "Freezer",
  REFRIGERATOR: "Refrigerator",
  COLD_ROOM: "Cold room",
};

export const lifecycleLabels: Record<RefrigerationLifecycle, string> = {
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  DECOMMISSIONED: "Decommissioned",
};

const physicalModelLabels: Record<RefrigerationPhysicalModel, string> = {
  UPRIGHT_CABINET: "Upright cabinet",
  CHEST: "Chest",
  WALK_IN_ROOM: "Walk-in room",
};

const doorTypeLabels: Record<RefrigerationDoorType, string> = {
  SOLID: "Solid door",
  GLASS: "Glass door",
  TOP_LID: "Top lid",
  SLIDING: "Sliding door",
};

const storageKindLabels: Record<RefrigerationStorageKind, string> = {
  SHELF: "Shelf",
  BASKET: "Basket",
  COMPARTMENT: "Compartment",
  RACK: "Rack",
};

const actionLabels: Record<RefrigerationLifecycleAction, string> = {
  activate: "Activate",
  deactivate: "Deactivate",
  decommission: "Decommission",
};

type FormDialog =
  | { kind: "registerEquipment" }
  | { kind: "editEquipment"; equipment: RefrigerationEquipment; canChangeCategory: boolean }
  | { kind: "registerShelf"; equipmentId: string }
  | { kind: "editShelf"; shelf: RefrigerationShelf };

type LifecycleDialog = {
  equipmentId: string;
  displayName: string;
  action: RefrigerationLifecycleAction;
} & ({ kind: "equipmentLifecycle" } | { kind: "shelfLifecycle"; shelfId: string });

export type ManagementDialog = FormDialog | LifecycleDialog;

type ConfigurationAction = "keep" | "omit" | "replace" | "clear";

function optionalInteger(value: string, minimum: number, maximum: number) {
  return value === "" || (/^[1-9]\d*$/.test(value) && Number(value) >= minimum && Number(value) <= maximum);
}

function optionalText(value: string) {
  return value === "" || (value.trim().length > 0 && value.length <= 100);
}

function physicalSummary(configuration: RefrigerationPhysicalConfiguration | null | undefined) {
  if (!configuration) return "Not recorded";
  const values = [
    configuration.physicalModel ? physicalModelLabels[configuration.physicalModel] : undefined,
    configuration.doorType ? doorTypeLabels[configuration.doorType] : undefined,
    configuration.doorCount != null ? `${configuration.doorCount} ${configuration.doorCount === 1 ? "door" : "doors"}` : undefined,
    configuration.widthMm != null ? `${configuration.widthMm} mm wide` : undefined,
    configuration.heightMm != null ? `${configuration.heightMm} mm high` : undefined,
    configuration.depthMm != null ? `${configuration.depthMm} mm deep` : undefined,
  ].filter(Boolean);
  return values.length ? values.join(" · ") : "Not recorded";
}

function storageSummary(configuration: RefrigerationStorageConfiguration | null | undefined) {
  if (!configuration) return "Not recorded";
  const values = [
    configuration.storageKind ? storageKindLabels[configuration.storageKind] : undefined,
    configuration.rackGroup ? `Group ${configuration.rackGroup}` : undefined,
    configuration.storagePosition ? `Position ${configuration.storagePosition}` : undefined,
  ].filter(Boolean);
  return values.length ? values.join(" · ") : "Not recorded";
}

export function RefrigerationManagementDialog({
  dialog, blocked, onClose, submit, operatingMode, allowDemo,
}: {
  dialog: ManagementDialog;
  blocked: boolean;
  onClose: () => void;
  submit: (mutation: RefrigerationMutation) => boolean;
  operatingMode: RefrigerationOperatingMode;
  allowDemo: boolean;
}) {
  const titleId = useId();
  const dialogBody = useRef<HTMLDivElement>(null);
  const [name, setName] = useState(
    dialog.kind === "editEquipment" ? dialog.equipment.displayName
      : dialog.kind === "editShelf" ? dialog.shelf.displayName : "",
  );
  const [category, setCategory] = useState<RefrigerationCategory | "">(
    dialog.kind === "editEquipment" ? dialog.equipment.category : "",
  );
  const lifecycle = "action" in dialog;
  const equipmentForm = dialog.kind === "registerEquipment" || dialog.kind === "editEquipment";
  const shelfForm = dialog.kind === "registerShelf" || dialog.kind === "editShelf";
  const registration = dialog.kind === "registerEquipment" || dialog.kind === "registerShelf";
  const existingPhysical = dialog.kind === "editEquipment" ? dialog.equipment.physicalConfiguration : undefined;
  const existingStorage = dialog.kind === "editShelf" ? dialog.shelf.storageConfiguration : undefined;
  const [configurationAction, setConfigurationAction] = useState<ConfigurationAction>(registration ? "omit" : "keep");
  const [physicalModel, setPhysicalModel] = useState<RefrigerationPhysicalModel | "">(existingPhysical?.physicalModel ?? "");
  const [doorType, setDoorType] = useState<RefrigerationDoorType | "">(existingPhysical?.doorType ?? "");
  const [doorCount, setDoorCount] = useState(existingPhysical?.doorCount?.toString() ?? "");
  const [widthMm, setWidthMm] = useState(existingPhysical?.widthMm?.toString() ?? "");
  const [heightMm, setHeightMm] = useState(existingPhysical?.heightMm?.toString() ?? "");
  const [depthMm, setDepthMm] = useState(existingPhysical?.depthMm?.toString() ?? "");
  const [storageKind, setStorageKind] = useState<RefrigerationStorageKind | "">(existingStorage?.storageKind ?? "");
  const [rackGroup, setRackGroup] = useState(existingStorage?.rackGroup ?? "");
  const [storagePosition, setStoragePosition] = useState(existingStorage?.storagePosition ?? "");
  const title = lifecycle ? `${actionLabels[dialog.action]} ${dialog.kind === "equipmentLifecycle" ? "equipment" : "shelf"}`
    : `${registration ? "Register" : "Edit"} ${equipmentForm ? "equipment" : "shelf"}`;
  const replacingPhysical = equipmentForm && configurationAction === "replace";
  const replacingStorage = shelfForm && configurationAction === "replace";
  const hasPhysicalValue = Boolean(physicalModel || doorType || doorCount || widthMm || heightMm || depthMm);
  const physicalValid = hasPhysicalValue
    && optionalInteger(doorCount, 1, 100) && optionalInteger(widthMm, 1, 50_000)
    && optionalInteger(heightMm, 1, 50_000) && optionalInteger(depthMm, 1, 50_000)
    && (!doorCount || Boolean(doorType)) && (doorType !== "TOP_LID" || !physicalModel || physicalModel === "CHEST");
  const hasStorageValue = Boolean(storageKind || rackGroup.trim() || storagePosition.trim());
  const storageValid = hasStorageValue && optionalText(rackGroup) && optionalText(storagePosition);
  const canSubmit = !blocked && (dialog.kind !== "registerEquipment" || operatingMode === "PRODUCTION" || allowDemo)
    && (lifecycle || (name.trim().length > 0 && name.length <= 255 && (!equipmentForm || Boolean(category))
      && (!replacingPhysical || physicalValid) && (!replacingStorage || storageValid)));

  useLayoutEffect(() => {
    const opener = document.activeElement;
    const firstField = dialogBody.current?.querySelector<HTMLElement>("input, form button");
    firstField?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  function handleDialogKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const fields = event.currentTarget.querySelectorAll<HTMLElement>("input:enabled, select:enabled, button:enabled");
    const first = fields[0];
    const last = fields[fields.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    const details = { displayName: name.trim() };
    const physicalConfiguration: RefrigerationPhysicalConfiguration = {
      ...(physicalModel ? { physicalModel } : {}),
      ...(doorType ? { doorType } : {}),
      ...(doorCount ? { doorCount: Number(doorCount) } : {}),
      ...(widthMm ? { widthMm: Number(widthMm) } : {}),
      ...(heightMm ? { heightMm: Number(heightMm) } : {}),
      ...(depthMm ? { depthMm: Number(depthMm) } : {}),
    };
    const storageConfiguration: RefrigerationStorageConfiguration = {
      ...(storageKind ? { storageKind } : {}),
      ...(rackGroup ? { rackGroup: rackGroup.trim() } : {}),
      ...(storagePosition ? { storagePosition: storagePosition.trim() } : {}),
    };
    const physicalChange = configurationAction === "replace" ? { physicalConfiguration }
      : configurationAction === "clear" ? { physicalConfiguration: null } : {};
    const storageChange = configurationAction === "replace" ? { storageConfiguration }
      : configurationAction === "clear" ? { storageConfiguration: null } : {};
    let sent = false;
    switch (dialog.kind) {
      case "registerEquipment":
        if (category && (operatingMode === "PRODUCTION" || allowDemo)) {
          sent = submit({ kind: dialog.kind, details: { ...details, category, ...physicalChange,
            ...(operatingMode === "DEMO" ? { operatingMode } : {}) } });
        }
        break;
      case "editEquipment":
        if (category) sent = submit({ kind: dialog.kind, equipmentId: dialog.equipment.equipmentId,
          details: { ...details, category, ...physicalChange } });
        break;
      case "registerShelf":
        sent = submit({ kind: dialog.kind, equipmentId: dialog.equipmentId, details: { ...details, ...storageChange } });
        break;
      case "editShelf":
        sent = submit({ kind: dialog.kind, equipmentId: dialog.shelf.equipmentId, shelfId: dialog.shelf.shelfId,
          details: { ...details, ...storageChange } });
        break;
      case "equipmentLifecycle":
        sent = submit({ kind: dialog.kind, equipmentId: dialog.equipmentId, action: dialog.action });
        break;
      case "shelfLifecycle":
        sent = submit({
          kind: dialog.kind, equipmentId: dialog.equipmentId, shelfId: dialog.shelfId, action: dialog.action,
        });
    }
    if (sent) onClose();
  }

  return (
    <BmsFormModal open eyebrow="Refrigeration" title={<span id={titleId}>{title}</span>} onClose={onClose} maxWidthClassName="max-w-2xl">
      <div ref={dialogBody} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={handleDialogKey}>
        <form className="space-y-4" onSubmit={submitForm}>
          {lifecycle ? (
            <div className="space-y-2 text-slate-200">
              <p className="wrap-break-word">{actionLabels[dialog.action]} <strong>{dialog.displayName}</strong>?</p>
              {dialog.action === "decommission" && <p>Decommissioning is permanent.</p>}
              <p>This changes the inventory lifecycle only. It does not physically control refrigeration machinery.</p>
            </div>
          ) : (
            <>
              {registration && <p className="text-sm text-slate-300">New records start inactive.</p>}
              <BmsInput label="Name" value={name} onChange={(event) => setName(event.target.value)}
                required maxLength={255}
                error={name.length > 255 ? "Use no more than 255 characters." : undefined} />
              {equipmentForm && (
                <>
                  <BmsSelect
                    label="Refrigeration category"
                    value={category}
                    onChange={(event) => setCategory(event.target.value as RefrigerationCategory)}
                    required
                    disabled={dialog.kind === "editEquipment" && !dialog.canChangeCategory}
                    helperText={dialog.kind === "editEquipment" && !dialog.canChangeCategory
                      ? "Category changes require inactive equipment with no shelves, including decommissioned shelves."
                      : "Category describes the equipment's refrigeration purpose, not its physical model."}
                  >
                    <option value="" disabled>Select a refrigeration category</option>
                    {Object.entries(categoryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </BmsSelect>
                  <BmsSelect label="Physical configuration" value={configurationAction}
                    onChange={(event) => setConfigurationAction(event.target.value as ConfigurationAction)}
                    helperText={dialog.kind === "editEquipment" ? `Currently: ${physicalSummary(existingPhysical)}`
                      : "Physical configuration is optional and does not change the refrigeration category."}>
                    {dialog.kind === "editEquipment"
                      ? <><option value="keep">Keep existing configuration</option><option value="replace">Replace configuration</option>
                        <option value="clear">Clear configuration</option></>
                      : <><option value="omit">No physical configuration</option><option value="replace">Add physical configuration</option></>}
                  </BmsSelect>
                  {replacingPhysical && <fieldset className="space-y-4 rounded-xl border border-white/10 p-4">
                    <legend className="px-1 text-sm font-semibold text-white">Physical equipment model</legend>
                    <BmsSelect label="Physical model" value={physicalModel}
                      onChange={(event) => setPhysicalModel(event.target.value as RefrigerationPhysicalModel | "")}>
                      <option value="">Not specified</option>
                      {Object.entries(physicalModelLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </BmsSelect>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <BmsSelect label="Door type" value={doorType}
                        error={doorType === "TOP_LID" && physicalModel && physicalModel !== "CHEST"
                          ? "Top lid is only valid for a chest physical model." : undefined}
                        onChange={(event) => setDoorType(event.target.value as RefrigerationDoorType | "")}>
                        <option value="">Not specified</option>
                        {Object.entries(doorTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </BmsSelect>
                      <BmsInput label="Door count" type="number" min={1} max={100} step={1} value={doorCount}
                        onChange={(event) => setDoorCount(event.target.value)}
                        error={!optionalInteger(doorCount, 1, 100) ? "Enter a whole number from 1 to 100."
                          : doorCount && !doorType ? "Select a door type when specifying a door count." : undefined} />
                    </div>
                    <div className="grid gap-4 sm:grid-cols-3">
                      {([["Width (mm)", widthMm, setWidthMm], ["Height (mm)", heightMm, setHeightMm],
                        ["Depth (mm)", depthMm, setDepthMm]] as const).map(([label, value, update]) =>
                        <BmsInput key={label} label={label} type="number" min={1} max={50_000} step={1} value={value}
                          onChange={(event) => update(event.target.value)}
                          error={!optionalInteger(value, 1, 50_000) ? "Enter 1–50,000 mm." : undefined} />)}
                    </div>
                    {!hasPhysicalValue && <p className="text-xs font-medium text-rose-300">Specify at least one physical configuration field.</p>}
                  </fieldset>}
                </>
              )}
              {shelfForm && <>
                <BmsSelect label="Storage configuration" value={configurationAction}
                  onChange={(event) => setConfigurationAction(event.target.value as ConfigurationAction)}
                  helperText={dialog.kind === "editShelf" ? `Currently: ${storageSummary(existingStorage)}`
                    : "Storage configuration is optional and applies only to this shelf record."}>
                  {dialog.kind === "editShelf"
                    ? <><option value="keep">Keep existing configuration</option><option value="replace">Replace configuration</option>
                      <option value="clear">Clear configuration</option></>
                    : <><option value="omit">No storage configuration</option><option value="replace">Add storage configuration</option></>}
                </BmsSelect>
                {replacingStorage && <fieldset className="space-y-4 rounded-xl border border-white/10 p-4">
                  <legend className="px-1 text-sm font-semibold text-white">Storage arrangement</legend>
                  <BmsSelect label="Storage kind" value={storageKind}
                    onChange={(event) => setStorageKind(event.target.value as RefrigerationStorageKind | "")}>
                    <option value="">Not specified</option>
                    {Object.entries(storageKindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </BmsSelect>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <BmsInput label="Rack group" value={rackGroup} maxLength={100}
                      onChange={(event) => setRackGroup(event.target.value)}
                      error={!optionalText(rackGroup) ? "Use 1–100 nonblank characters." : undefined} />
                    <BmsInput label="Storage position" value={storagePosition} maxLength={100}
                      onChange={(event) => setStoragePosition(event.target.value)}
                      error={!optionalText(storagePosition) ? "Use 1–100 nonblank characters." : undefined} />
                  </div>
                  {!hasStorageValue && <p className="text-xs font-medium text-rose-300">Specify at least one storage configuration field.</p>}
                </fieldset>}
              </>}
            </>
          )}
          <BmsFormModalFooter onCancel={onClose} canSubmit={canSubmit}
            submitLabel={lifecycle ? `Confirm ${dialog.action}` : registration ? "Register" : "Save changes"} />
        </form>
      </div>
    </BmsFormModal>
  );
}

function LifecycleButtons({
  status, canActivate, canDeactivate, canDecommission, onAction,
}: {
  status: RefrigerationLifecycle;
  canActivate: boolean;
  canDeactivate: boolean;
  canDecommission: boolean;
  onAction: (action: RefrigerationLifecycleAction) => void;
}) {
  return (
    <>
      {status === "ACTIVE" && <BmsButton size="sm" variant="secondary" disabled={!canDeactivate} onClick={() => onAction("deactivate")}>Deactivate</BmsButton>}
      {status === "INACTIVE" && (
        <>
          <BmsButton size="sm" variant="secondary" disabled={!canActivate} onClick={() => onAction("activate")}>Activate</BmsButton>
          <BmsButton size="sm" variant="danger" disabled={!canDecommission} onClick={() => onAction("decommission")}>Decommission</BmsButton>
        </>
      )}
    </>
  );
}

export function RefrigerationManagement({
  equipment, shelves, canManage, forceHistory, openDialog,
}: {
  equipment: RefrigerationEquipment;
  shelves: RefrigerationShelf[];
  canManage: boolean;
  forceHistory: boolean;
  openDialog: (dialog: ManagementDialog) => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const { equipmentId, displayName, lifecycleStatus } = equipment;
  const editable = canManage && lifecycleStatus !== "DECOMMISSIONED";
  const canDeactivate = !shelves.some((shelf) => shelf.lifecycleStatus === "ACTIVE");
  const canDecommission = shelves.every((shelf) => shelf.lifecycleStatus === "DECOMMISSIONED");
  const includeRetired = showHistory || forceHistory;
  const visibleShelves = includeRetired ? shelves : shelves.filter((shelf) => shelf.lifecycleStatus !== "DECOMMISSIONED");

  return (
    <>
      <p className="text-slate-300">{categoryLabels[equipment.category]} <BmsBadge>{lifecycleLabels[lifecycleStatus]}</BmsBadge></p>
      <dl className="grid gap-1 rounded-xl border border-white/10 p-3 text-sm sm:grid-cols-[12rem_1fr]" aria-label="Physical configuration">
        <dt className="font-medium text-slate-300">Physical equipment model</dt>
        <dd className="text-slate-100">{physicalSummary(equipment.physicalConfiguration)}</dd>
      </dl>
      {editable && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Equipment actions">
            <BmsButton size="sm" variant="secondary" onClick={() => openDialog({
              kind: "editEquipment", equipment, canChangeCategory: lifecycleStatus === "INACTIVE" && shelves.length === 0,
            })}>Edit equipment</BmsButton>
            <LifecycleButtons
              status={lifecycleStatus} canActivate canDeactivate={canDeactivate} canDecommission={canDecommission}
              onAction={(action) => openDialog({ kind: "equipmentLifecycle", equipmentId, displayName, action })}
            />
          </div>
          {lifecycleStatus === "ACTIVE" && !canDeactivate && <p className="text-sm text-slate-300">Deactivate all active shelves before deactivating this equipment.</p>}
          {lifecycleStatus === "INACTIVE" && !canDecommission && <p className="text-sm text-slate-300">Decommission all shelves before decommissioning this equipment.</p>}
        </div>
      )}
      <BmsCard variant="section" className="space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="text-lg font-semibold text-white">Shelves</h3>
            <p className="text-sm text-slate-300">Operating mode: {equipment.operatingMode}</p></div>
          <div className="flex flex-wrap gap-2">
            <BmsButton type="button" size="sm" variant="secondary" disabled={forceHistory}
              onClick={() => setShowHistory(!showHistory)}>
              {includeRetired ? "Hide decommissioned shelves" : "Show decommissioned shelves"}
            </BmsButton>
            {editable && <BmsButton type="button" size="sm" onClick={() => openDialog({ kind: "registerShelf", equipmentId })}>Register shelf</BmsButton>}
          </div>
        </div>
        {visibleShelves.length === 0 ? <p className="bms-empty-state">No shelves found.</p> : (
          <div className="bms-table-wrap">
            <div className="overflow-x-auto" role="region" aria-label="Shelves table" tabIndex={0}>
              <table className="bms-table min-w-64">
                <thead><tr><th scope="col">Shelf</th><th scope="col">Storage configuration</th><th scope="col">Lifecycle status</th>{editable && <th scope="col">Actions</th>}</tr></thead>
                <tbody>
                  {visibleShelves.map((shelf) => (
                    <tr key={shelf.shelfId}>
                      <td className="font-medium [overflow-wrap:anywhere]">{shelf.displayName}</td>
                      <td>{storageSummary(shelf.storageConfiguration)}</td>
                      <td><BmsBadge>{lifecycleLabels[shelf.lifecycleStatus]}</BmsBadge></td>
                      {editable && (
                        <td>
                          {shelf.lifecycleStatus !== "DECOMMISSIONED" && (
                            <div className="flex flex-wrap gap-2">
                              <BmsButton size="sm" variant="secondary" onClick={() => openDialog({ kind: "editShelf", shelf })}>Edit shelf</BmsButton>
                              <LifecycleButtons
                                status={shelf.lifecycleStatus} canActivate={lifecycleStatus === "ACTIVE"} canDeactivate canDecommission
                                onAction={(action) => openDialog({
                                  kind: "shelfLifecycle", equipmentId, shelfId: shelf.shelfId, displayName: shelf.displayName, action,
                                })}
                              />
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {editable && lifecycleStatus === "INACTIVE" && visibleShelves.some((shelf) => shelf.lifecycleStatus === "INACTIVE") && (
          <p className="text-sm text-slate-300">Activate this equipment before activating its shelves.</p>
        )}
      </BmsCard>
    </>
  );
}
