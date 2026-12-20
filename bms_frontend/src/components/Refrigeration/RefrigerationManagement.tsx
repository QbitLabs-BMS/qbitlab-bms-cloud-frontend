import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type {
  RefrigerationCategory,
  RefrigerationEquipment,
  RefrigerationLifecycle,
  RefrigerationLifecycleAction,
  RefrigerationMutation,
  RefrigerationOperatingMode,
  RefrigerationShelf,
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
  const registration = dialog.kind === "registerEquipment" || dialog.kind === "registerShelf";
  const title = lifecycle ? `${actionLabels[dialog.action]} ${dialog.kind === "equipmentLifecycle" ? "equipment" : "shelf"}`
    : `${registration ? "Register" : "Edit"} ${equipmentForm ? "equipment" : "shelf"}`;
  const canSubmit = !blocked && (dialog.kind !== "registerEquipment" || operatingMode === "PRODUCTION" || allowDemo)
    && (lifecycle || (name.trim().length > 0 && name.length <= 255 && (!equipmentForm || Boolean(category))));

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
    let sent = false;
    switch (dialog.kind) {
      case "registerEquipment":
        if (category && (operatingMode === "PRODUCTION" || allowDemo)) {
          sent = submit({ kind: dialog.kind, details: { ...details, category,
            ...(operatingMode === "DEMO" ? { operatingMode } : {}) } });
        }
        break;
      case "editEquipment":
        if (category) sent = submit({ kind: dialog.kind, equipmentId: dialog.equipment.equipmentId, details: { ...details, category } });
        break;
      case "registerShelf":
        sent = submit({ kind: dialog.kind, equipmentId: dialog.equipmentId, details });
        break;
      case "editShelf":
        sent = submit({ kind: dialog.kind, equipmentId: dialog.shelf.equipmentId, shelfId: dialog.shelf.shelfId, details });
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
    <BmsFormModal open eyebrow="Refrigeration" title={<span id={titleId}>{title}</span>} onClose={onClose} maxWidthClassName="max-w-lg">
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
                <BmsSelect
                  label="Category"
                  value={category}
                  onChange={(event) => setCategory(event.target.value as RefrigerationCategory)}
                  required
                  disabled={dialog.kind === "editEquipment" && !dialog.canChangeCategory}
                  helperText={dialog.kind === "editEquipment" && !dialog.canChangeCategory
                    ? "Category changes require inactive equipment with no shelves, including decommissioned shelves."
                    : undefined}
                >
                  <option value="" disabled>Select a category</option>
                  {Object.entries(categoryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </BmsSelect>
              )}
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
                <thead><tr><th scope="col">Shelf</th><th scope="col">Lifecycle status</th>{editable && <th scope="col">Actions</th>}</tr></thead>
                <tbody>
                  {visibleShelves.map((shelf) => (
                    <tr key={shelf.shelfId}>
                      <td className="font-medium [overflow-wrap:anywhere]">{shelf.displayName}</td>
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
