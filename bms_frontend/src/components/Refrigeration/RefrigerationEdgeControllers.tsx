import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  canManageRefrigerationEdge,
  loadDemoSensorAssignments,
  loadRefrigerationEdges,
  loadWirelessSensors,
  RefrigerationEdgeError,
  setDemoSensorAssignment,
  submitRefrigerationEdgeMutation,
} from "@/api/refrigeration";
import type {
  EdgeAction,
  RefrigerationEdge,
  RefrigerationEdgeCredential,
  RefrigerationEdgeMutation,
  RefrigerationOperatingMode,
  WirelessSensor,
} from "@/api/refrigeration";
import { BmsBadge, BmsButton, BmsCard, BmsFormModal, BmsFormModalFooter, BmsInput, BmsSelect } from "@/components/UI";
import { REFRIGERATION_REFRESH_EVENT } from "@/hooks/useSiteRefrigerationTelemetry";
import { BmsManageMenu } from "@/components/UI/BmsManageMenu";
import { keycloak, onSessionLoss } from "@/keycloak";
import { lifecycleLabels } from "./RefrigerationManagement";

type SiteScope = { tenantId: string; siteId: string; operatingMode: RefrigerationOperatingMode };
type Inventory = { status: "loading" | "disabled" | "denied" | "failed" }
  | { status: "loaded"; edges: RefrigerationEdge[]; authorization: number };
type Dialog = { kind: "register" }
  | { kind: "edit"; edge: RefrigerationEdge }
  | { kind: "confirm"; action: Exclude<EdgeAction, "edit">; edge: RefrigerationEdge }
  | { kind: "credential"; credential: RefrigerationEdgeCredential };

const actionLabels: Record<EdgeAction, string> = {
  edit: "Edit display name",
  activate: "Activate",
  inactivate: "Inactivate",
  decommission: "Decommission",
  issue: "Issue credential",
  rotate: "Rotate credential",
  revoke: "Revoke credential",
  reissue: "Reissue credential",
  delete: "Permanently delete",
};
const edgeActions = Object.keys(actionLabels) as EdgeAction[];
const destructiveActions = new Set<EdgeAction>(["inactivate", "decommission", "delete", "rotate", "revoke"]);
const actionDetails = {
  activate: "The controller can authenticate again if its credential is active.",
  inactivate: "The controller will lose access until it is activated again.",
  decommission: "Decommissioning is irreversible. The controller will permanently lose access and any active credential will be revoked.",
  delete: "This permanently removes the controller. This action cannot be undone.",
  issue: "The secret is shown once. Securely store it before closing the dialog.",
  rotate: "The current secret becomes invalid immediately. Install the replacement before the controller can authenticate again.",
  revoke: "The controller will lose access immediately. It needs a reissued credential to authenticate again.",
  reissue: "A new secret will be displayed once. Install it on the controller to restore access.",
};
const credentialLabels = { UNISSUED: "Unissued", ACTIVE: "Active", REVOKED: "Revoked" };
const lifecycleBadges = { ACTIVE: "cyan", INACTIVE: "neutral", DECOMMISSIONED: "warning" } as const;
const credentialBadges = { UNISSUED: "neutral", ACTIVE: "success", REVOKED: "danger" } as const;
const confirmedMessages: Record<RefrigerationEdgeMutation["kind"], string> = {
  register: "Controller registered.", issue: "Credential issued.", rotate: "Credential rotated.", revoke: "Credential revoked.",
  edit: "Controller display name updated.", activate: "Controller activated.", inactivate: "Controller inactivated.",
  decommission: "Controller decommissioned.", delete: "Controller permanently deleted.", reissue: "Credential reissued.",
};

// Keep only an interrupted-write flag across view changes or a reload in this browser tab.
const interruptedWrites = new Set<string>();
function hasInterruptedWrite(scope: string) {
  if (interruptedWrites.has(scope)) return true;
  try { return sessionStorage.getItem(scope) === "1"; } catch { return false; }
}

function markInterruptedWrite(scope: string, pending: boolean) {
  if (pending) interruptedWrites.add(scope);
  else interruptedWrites.delete(scope);
  try {
    if (pending) sessionStorage.setItem(scope, "1");
    else sessionStorage.removeItem(scope);
  } catch {
    // The in-memory flag still protects view changes.
  }
}

function currentRoles() {
  const root = keycloak.hasRealmRole("ROOT_ADMIN");
  return { root, register: root || keycloak.hasRealmRole("BMS_ADMIN") || keycloak.hasRealmRole("ADMIN") };
}

export function RefrigerationEdgeControllers({ tenantId, siteId, operatingMode }: SiteScope) {
  const subject = keycloak.subject;
  if (!keycloak.authenticated || !subject) return <p role="alert">Sign in to view Edge Controllers.</p>;
  return <EdgeInventory key={JSON.stringify([subject, tenantId, siteId])}
    subject={subject} tenantId={tenantId} siteId={siteId} operatingMode={operatingMode} />;
}

function EdgeInventory({ subject, tenantId, siteId, operatingMode }: SiteScope & { subject: string }) {
  const scope = `refrigeration:edge-write:${JSON.stringify([subject, tenantId.toLowerCase(), siteId.toLowerCase()])}`;
  const [inventory, setInventory] = useState<Inventory>({ status: "loading" });
  const [recovery, setRecovery] = useState<"refresh" | "review" | undefined>(
    () => hasInterruptedWrite(scope) ? "refresh" : undefined,
  );
  const [dialog, setDialog] = useState<Dialog>();
  const [roles, setRoles] = useState(currentRoles);
  const lastRoles = useRef(roles);
  const [writeDenied, setWriteDenied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const lifetime = useRef<AbortController>(null);
  const reading = useRef(false);
  const writing = useRef(false);
  const authorization = useRef(0);

  const isCurrent = useCallback((signal: AbortSignal) =>
    !signal.aborted && keycloak.authenticated && keycloak.subject === subject, [subject]);

  const refresh = useCallback(async (): Promise<void> => {
    const signal = lifetime.current?.signal;
    if (!signal || !isCurrent(signal) || reading.current) return;
    const permission = authorization.current;
    reading.current = true;
    setInventory({ status: "loading" });
    if (hasInterruptedWrite(scope)) setRecovery("refresh");
    try {
      const edges = (await loadRefrigerationEdges(tenantId, siteId, signal)).filter((edge) => edge.operatingMode === operatingMode);
      if (!isCurrent(signal) || permission !== authorization.current) return;
      setInventory({ status: "loaded", edges, authorization: permission });
      if (hasInterruptedWrite(scope)) setRecovery("review");
    } catch (error) {
      if (!isCurrent(signal) || permission !== authorization.current) return;
      const kind = error instanceof RefrigerationEdgeError ? error.kind : "unconfirmed";
      if (kind === "denied") {
        setDialog(undefined);
        setNotice(undefined);
        setWriteDenied(true);
      }
      setInventory({ status: kind === "disabled" || kind === "denied" ? kind : "failed" });
    } finally {
      if (!signal.aborted) {
        reading.current = false;
        if (permission !== authorization.current) await refresh();
      }
    }
  }, [isCurrent, operatingMode, scope, siteId, tenantId]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    reading.current = false;
    writing.current = false;
    const loseSession = () => {
      controller.abort();
      setDialog(undefined);
      setNotice(undefined);
      setInventory({ status: "denied" });
    };
    const unsubscribe = onSessionLoss(loseSession);
    const previousRefresh = keycloak.onAuthRefreshSuccess;
    const refreshAuthorization = () => {
      previousRefresh?.call(keycloak);
      if (!isCurrent(controller.signal)) {
        loseSession();
        return;
      }
      const next = currentRoles();
      if (next.root === lastRoles.current.root && next.register === lastRoles.current.register) return;
      lastRoles.current = next;
      authorization.current += 1;
      setRoles(next);
      setDialog(undefined);
      setInventory({ status: "loading" });
      if (!writing.current) void refresh();
    };
    keycloak.onAuthRefreshSuccess = refreshAuthorization;
    return () => {
      controller.abort();
      unsubscribe();
      if (keycloak.onAuthRefreshSuccess === refreshAuthorization) keycloak.onAuthRefreshSuccess = previousRefresh;
    };
  }, [isCurrent, refresh]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function submit(mutation: RefrigerationEdgeMutation) {
    const signal = lifetime.current?.signal;
    if (!signal || !isCurrent(signal) || writing.current || reading.current || writeDenied
      || hasInterruptedWrite(scope) || inventory.status !== "loaded"
      || inventory.authorization !== authorization.current
      || (mutation.kind === "register" && (!currentRoles().register || (mutation.operatingMode ?? "PRODUCTION") !== operatingMode
        || (operatingMode === "DEMO" && !currentRoles().root)))) return;
    if (mutation.kind !== "register") {
      const targetId = mutation.edge.edgeId;
      const target = inventory.edges.find((edge) => edge.edgeId === targetId);
      if (!target || !canManageRefrigerationEdge(target, mutation.kind)) return;
      mutation = { ...mutation, edge: target };
    }

    const permission = authorization.current;
    writing.current = true;
    markInterruptedWrite(scope, true);
    setRecovery("refresh");
    setSaving(true);
    setDialog(undefined);
    setNotice(undefined);
    let refreshAfterWrite = false;
    try {
      const credential = await submitRefrigerationEdgeMutation(tenantId, siteId, mutation, signal);
      if (!isCurrent(signal)) return;
      markInterruptedWrite(scope, false);
      setRecovery(undefined);
      if (credential && permission === authorization.current && currentRoles().root) {
        setDialog({ kind: "credential", credential });
      }
      setNotice({ text: confirmedMessages[mutation.kind] });
      refreshAfterWrite = true;
    } catch (error) {
      if (!isCurrent(signal)) return;
      const failure = error instanceof RefrigerationEdgeError ? error : new RefrigerationEdgeError("unconfirmed");
      if (failure.kind === "unconfirmed") return;
      markInterruptedWrite(scope, false);
      setRecovery(undefined);
      setNotice({ text: failure.message, error: true });
      if (failure.kind === "denied") setWriteDenied(true);
      if (failure.kind === "disabled") setInventory({ status: "disabled" });
      refreshAfterWrite = failure.kind === "conflict" || failure.kind === "lifecycleConflict"
        || failure.kind === "deleteConflict" || failure.kind === "missing";
    } finally {
      if (refreshAfterWrite || permission !== authorization.current) await refresh();
      if (isCurrent(signal)) {
        writing.current = false;
        setSaving(false);
      }
    }
  }

  function acknowledgeReview() {
    if (recovery !== "review" || inventory.status !== "loaded" || reading.current || writing.current) return;
    markInterruptedWrite(scope, false);
    setRecovery(undefined);
    setNotice(undefined);
  }

  const canWrite = inventory.status === "loaded" && !writeDenied && !recovery && !saving && !dialog;
  const heartbeatFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
  return (
    <BmsCard variant="section" className="min-w-0 space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-white">Edge Controller inventory</h2>
        <div className="flex flex-wrap gap-2">
          <BmsButton type="button" variant="secondary" disabled={inventory.status === "loading" || saving || Boolean(dialog)}
            onClick={() => { if (!writing.current) void refresh(); }}>Refresh inventory</BmsButton>
          {roles.register && (operatingMode === "PRODUCTION" || roles.root) && <BmsButton type="button" disabled={!canWrite}
            onClick={() => setDialog({ kind: "register" })}>Register controller</BmsButton>}
        </div>
      </div>
      {saving && <p role="status">Saving controller change…</p>}
      {!saving && recovery && (
        <div className="space-y-2">
          <p role="alert">The outcome of a previous write could not be confirmed. Refresh and review the inventory before making another change.
            If a credential was issued and its response was lost, the secret cannot be recovered.</p>
          {recovery === "review" && inventory.status === "loaded" && <BmsButton type="button" variant="secondary"
            onClick={acknowledgeReview}>Acknowledge inventory review</BmsButton>}
        </div>
      )}
      {notice && <p role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {inventory.status === "loading" && <p role="status">Loading Edge Controllers…</p>}
      {inventory.status === "disabled" && <p role="status">Refrigeration is disabled.</p>}
      {inventory.status === "denied" && <p role="alert">Access to Edge Controllers was denied. Check your session and site permissions.</p>}
      {inventory.status === "failed" && <p role="alert">Failed to refresh Edge Controller inventory. Use Refresh inventory to retry.</p>}
      {inventory.status === "loaded" && (inventory.edges.length === 0 ? (
        <p className="bms-empty-state">No Edge Controllers registered at this site.</p>
      ) : (
        <div className="bms-table-wrap">
          <div className="overflow-x-auto" role="region" tabIndex={0} aria-label="Edge Controllers table">
            <table className="bms-table">
              <thead><tr>
                <th scope="col">Controller</th><th scope="col">Mode</th><th scope="col">Lifecycle status</th><th scope="col">Credential state</th>
                <th scope="col">Reported software version</th><th scope="col">Last reported heartbeat</th>
                <th scope="col">Actions</th>
              </tr></thead>
              <tbody>{inventory.edges.map((edge) => {
                const actions = edgeActions.filter((action) => canManageRefrigerationEdge(edge, action));
                return (
                  <Fragment key={edge.edgeId}><tr>
                    <th scope="row" className="[overflow-wrap:anywhere]">{edge.displayName}
                      <span className="block font-normal text-slate-300">{edge.edgeKey}</span>
                    </th>
                    <td><BmsBadge variant={edge.operatingMode === "DEMO" ? "warning" : "neutral"}>{edge.operatingMode}</BmsBadge></td>
                    <td><BmsBadge variant={lifecycleBadges[edge.lifecycleStatus]}>{lifecycleLabels[edge.lifecycleStatus]}</BmsBadge></td>
                    <td><BmsBadge variant={credentialBadges[edge.credentialState]}>{credentialLabels[edge.credentialState]}</BmsBadge></td>
                    <td>{edge.softwareVersion?.trim() || "Not reported"}</td>
                    <td>{edge.lastSeenAt ? <time dateTime={edge.lastSeenAt}>
                      {heartbeatFormat.format(new Date(edge.lastSeenAt))}
                    </time> : "Never received"}</td>
                    <td>{actions.length ? <BmsManageMenu label={edge.displayName} actions={actions.map((action) => ({
                      label: actionLabels[action],
                      variant: destructiveActions.has(action) ? "danger" : "secondary",
                      disabled: !canWrite,
                      onClick: () => setDialog(action === "edit" ? { kind: "edit", edge } : { kind: "confirm", action, edge }),
                    }))} /> : "None"}</td>
                  </tr>
                  {edge.operatingMode === "DEMO" && <tr><td colSpan={7}>
                    <DemoAssignments tenantId={tenantId} siteId={siteId} edge={edge} root={roles.root} />
                  </td></tr>}
                  </Fragment>
                );
              })}</tbody>
            </table>
          </div>
        </div>
      ))}
      {dialog?.kind === "register" && roles.register && <DisplayNameDialog onClose={() => setDialog(undefined)}
        title="Register Edge Controller" submitLabel="Register"
        onSubmit={(displayName) => void submit({ kind: "register", displayName,
          ...(operatingMode === "DEMO" ? { operatingMode } : {}) })} />}
      {dialog?.kind === "edit" && <DisplayNameDialog onClose={() => setDialog(undefined)}
        title="Edit Edge Controller" submitLabel="Save" initialName={dialog.edge.displayName}
        onSubmit={(displayName) => void submit({ kind: "edit", edge: dialog.edge, displayName })} />}
      {dialog?.kind === "confirm" && <EdgeDialog title={actionLabels[dialog.action]} onClose={() => setDialog(undefined)}>
        <p className="font-medium [overflow-wrap:anywhere]">{dialog.edge.displayName} ({dialog.edge.edgeKey})</p>
        <p>{actionDetails[dialog.action]}</p>
        <BmsButton type="button" variant={destructiveActions.has(dialog.action) ? "danger" : "primary"}
          onClick={() => void submit({ kind: dialog.action, edge: dialog.edge })}>
          Confirm {dialog.action}
        </BmsButton>
      </EdgeDialog>}
      {dialog?.kind === "credential" && roles.root && <CredentialDialog credential={dialog.credential}
        canCopy={() => {
          const signal = lifetime.current?.signal;
          return Boolean(signal && isCurrent(signal) && currentRoles().root);
        }}
        onClose={() => setDialog(undefined)} />}
    </BmsCard>
  );
}

function DemoAssignments({ tenantId, siteId, edge, root }: {
  tenantId: string; siteId: string; edge: RefrigerationEdge; root: boolean;
}) {
  const subject = keycloak.subject;
  const [assignments, setAssignments] = useState<string[]>();
  const [sensors, setSensors] = useState<WirelessSensor[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async (signal: AbortSignal) => {
    setError(false);
    try {
      const [ids, rows] = await Promise.all([
        loadDemoSensorAssignments(tenantId, siteId, edge.edgeId, signal),
        loadWirelessSensors(tenantId, siteId, signal),
      ]);
      if (signal.aborted || keycloak.subject !== subject) return;
      setAssignments(ids);
      setSensors(rows.filter((sensor) => sensor.operatingMode === "DEMO" && sensor.lifecycleStatus === "ACTIVE"));
    } catch {
      if (!signal.aborted && keycloak.subject === subject) setError(true);
    }
  }, [edge.edgeId, siteId, subject, tenantId]);

  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = onSessionLoss(() => controller.abort());
    void refresh(controller.signal);
    return () => { unsubscribe(); controller.abort(); };
  }, [refresh]);

  async function change(sensorId: string, assigned: boolean) {
    if (!root || saving) return;
    const controller = new AbortController();
    setSaving(true);
    setError(false);
    try {
      await setDemoSensorAssignment(tenantId, siteId, edge, sensorId, assigned, controller.signal);
      await refresh(controller.signal);
      window.dispatchEvent(new Event(REFRIGERATION_REFRESH_EVENT));
      setSelected("");
    } catch { setError(true); }
    finally { setSaving(false); }
  }

  const names = new Map(sensors.map((sensor) => [sensor.sensorId.toLowerCase(), sensor.displayName]));
  const available = sensors.filter((sensor) => !assignments?.some((id) => lowerEqual(id, sensor.sensorId)));
  return <div className="space-y-2 rounded-lg border border-amber-400/20 bg-amber-500/5 p-3">
    <h3 className="font-semibold">DEMO sensor assignments</h3>
    {assignments === undefined && !error && <p role="status">Loading assignments…</p>}
    {error && <p role="alert" className="text-rose-300">Could not confirm DEMO sensor assignments.</p>}
    {assignments && (assignments.length ? <ul className="space-y-1">{assignments.map((id) => <li key={id} className="flex flex-wrap items-center gap-2">
      <span className="[overflow-wrap:anywhere]">{names.get(id.toLowerCase()) ?? id}</span>
      {root && <BmsButton type="button" size="sm" variant="ghost" disabled={saving}
        onClick={() => void change(id, false)}>Remove assignment</BmsButton>}
    </li>)}</ul> : <p>No DEMO sensors assigned.</p>)}
    {root && assignments && <div className="flex flex-wrap items-end gap-2">
      <BmsSelect label="Assign DEMO sensor" value={selected} onChange={(event) => setSelected(event.target.value)}>
        <option value="">Select sensor</option>
        {available.map((sensor) => <option key={sensor.sensorId} value={sensor.sensorId}>{sensor.displayName}</option>)}
      </BmsSelect>
      <BmsButton type="button" size="sm" disabled={!selected || saving || edge.lifecycleStatus !== "ACTIVE"}
        onClick={() => void change(selected, true)}>Assign sensor</BmsButton>
    </div>}
  </div>;
}

function lowerEqual(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase();
}

function EdgeDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const titleId = useId();
  const body = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const opener = document.activeElement;
    body.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
    }
    if (event.key !== "Tab") return;
    const panel = body.current?.closest(".bms-viewport-dialog");
    const controls = Array.from(panel?.querySelectorAll<HTMLElement>("button:enabled, input:enabled") ?? []);
    const first = controls[0];
    const last = controls.at(-1);
    const next = event.shiftKey && (document.activeElement === first || document.activeElement === body.current)
      ? last : !event.shiftKey && document.activeElement === last ? first : undefined;
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  return <div onKeyDown={handleKey}>
    <BmsFormModal open constrainToViewport eyebrow="Edge Controllers" title={<span id={titleId}>{title}</span>} onClose={onClose}>
      <div ref={body} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="space-y-4 text-slate-200">{children}</div>
    </BmsFormModal>
  </div>;
}

function DisplayNameDialog({ title, submitLabel, initialName = "", onClose, onSubmit }: {
  title: string; submitLabel: string; initialName?: string; onClose: () => void; onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const validName = Boolean(name.trim()) && name.length <= 255;
  return <EdgeDialog title={title} onClose={onClose}>
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (validName) onSubmit(name.trim());
    }}>
      <BmsInput label="Display name" value={name} onChange={(event) => setName(event.target.value)} maxLength={255} required />
      <BmsFormModalFooter submitLabel={submitLabel} canSubmit={validName} onCancel={onClose} />
    </form>
  </EdgeDialog>;
}

function CredentialDialog({ credential, canCopy, onClose }: {
  credential: RefrigerationEdgeCredential; canCopy: () => boolean; onClose: () => void;
}) {
  const [copyMessage, setCopyMessage] = useState("");
  async function copy() {
    if (!canCopy()) return;
    try {
      await navigator.clipboard.writeText(credential.secret);
      setCopyMessage("Credential copied.");
    } catch {
      setCopyMessage("Copy failed. You can select and copy the displayed secret.");
    }
  }

  return <EdgeDialog title="One-time controller credential" onClose={onClose}>
    <p>Securely store this secret before closing. It is shown only once.</p>
    <dl className="space-y-1 [overflow-wrap:anywhere]">
      <dt>Controller key</dt><dd className="font-mono">{credential.edgeKey}</dd>
      <dt>Credential epoch</dt><dd>{credential.credentialEpoch}</dd>
      <dt>Secret</dt><dd className="select-all font-mono">{credential.secret}</dd>
    </dl>
    <p>Copied credentials stay in the operating-system clipboard until replaced or cleared.</p>
    <BmsButton type="button" onClick={() => void copy()}>Copy secret</BmsButton>
    {copyMessage && <p role="status">{copyMessage}</p>}
  </EdgeDialog>;
}
