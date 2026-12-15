import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  canManageRefrigerationEdge,
  loadRefrigerationEdges,
  RefrigerationEdgeError,
  submitRefrigerationEdgeMutation,
} from "@/api/refrigeration";
import type {
  EdgeAction,
  RefrigerationEdge,
  RefrigerationEdgeCredential,
  RefrigerationEdgeMutation,
} from "@/api/refrigeration";
import { BmsBadge, BmsButton, BmsCard, BmsFormModal, BmsFormModalFooter, BmsInput } from "@/components/UI";
import { BmsManageMenu } from "@/components/UI/BmsManageMenu";
import { keycloak, onSessionLoss } from "@/keycloak";
import { lifecycleLabels } from "./RefrigerationManagement";

type SiteScope = { tenantId: string; siteId: string };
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

export function RefrigerationEdgeControllers({ tenantId, siteId }: SiteScope) {
  const subject = keycloak.subject;
  if (!keycloak.authenticated || !subject) return <p role="alert">Sign in to view Edge Controllers.</p>;
  return <EdgeInventory key={JSON.stringify([subject, tenantId, siteId])}
    subject={subject} tenantId={tenantId} siteId={siteId} />;
}

function EdgeInventory({ subject, tenantId, siteId }: SiteScope & { subject: string }) {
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
      const edges = await loadRefrigerationEdges(tenantId, siteId, signal);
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
  }, [isCurrent, scope, siteId, tenantId]);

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
      || (mutation.kind === "register" && !currentRoles().register)) return;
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
          {roles.register && <BmsButton type="button" disabled={!canWrite}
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
                <th scope="col">Controller</th><th scope="col">Lifecycle status</th><th scope="col">Credential state</th>
                <th scope="col">Reported software version</th><th scope="col">Last reported heartbeat</th>
                <th scope="col">Actions</th>
              </tr></thead>
              <tbody>{inventory.edges.map((edge) => {
                const actions = edgeActions.filter((action) => canManageRefrigerationEdge(edge, action));
                return (
                  <tr key={edge.edgeId}>
                    <th scope="row" className="[overflow-wrap:anywhere]">{edge.displayName}
                      <span className="block font-normal text-slate-300">{edge.edgeKey}</span>
                    </th>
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
                );
              })}</tbody>
            </table>
          </div>
        </div>
      ))}
      {dialog?.kind === "register" && roles.register && <DisplayNameDialog onClose={() => setDialog(undefined)}
        title="Register Edge Controller" submitLabel="Register"
        onSubmit={(displayName) => void submit({ kind: "register", displayName })} />}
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
