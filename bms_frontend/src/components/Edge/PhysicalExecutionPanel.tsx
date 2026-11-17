import { useEffect, useRef, useState } from "react";
import { keycloak, onSessionLoss } from "@/keycloak";
import { BmsButton } from "@/components/UI";
import { canManagePhysicalExecution, createPhysicalExecutionSession, getPhysicalExecutionStatus,
  physicalExecutionError, setPhysicalExecution, type ExecutionAction, type ExecutionScope,
  type PhysicalExecutionStatus } from "@/api/physicalExecution";

// Remount on every assignment change, including when used outside the setup page.
export default function PhysicalExecutionPanel(props: ExecutionScope) {
  return <ScopedPanel key={JSON.stringify([props.tenantId, props.siteId, props.edgeControllerId])} {...props} />;
}
function ScopedPanel(scope: ExecutionScope) {
  const [status, setStatus] = useState<PhysicalExecutionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [sessionValid, setSessionValid] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const allowed = () => keycloak.authenticated && ["ROOT_ADMIN", "BMS_ADMIN", "ADMIN"].some(role => keycloak.hasRealmRole(role));
  const current = (id: number) => id === generation.current && allowed();

  async function refresh(id: number) {
    setStatus(null);
    setLoading(true);
    try {
      const result = await getPhysicalExecutionStatus(scope);
      if (current(id)) setStatus(result);
    } catch (error) {
      if (current(id)) setMessage(physicalExecutionError(error));
      throw error;
    } finally {
      if (current(id)) setLoading(false);
    }
  }
  useEffect(() => {
    const id = ++generation.current;
    const unsubscribe = onSessionLoss(() => {
      generation.current += 1;
      setSessionValid(false);
      setStatus(null);
      setMessage(null);
      setLoading(false);
    });
    if (allowed()) void refresh(id).catch(() => {});
    else setLoading(false);
    return () => { generation.current += 1; unsubscribe(); };
    // Scope changes remount this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(action: ExecutionAction) {
    if (!sessionValid || !canManagePhysicalExecution() || busy.current || loading) return;
    if (action === "session" && !window.confirm(
      `Create/replace execution session for tenant ${scope.tenantId}, site ${scope.siteId}, Edge ${scope.edgeControllerId}? A new session generation replaces the old one and does not guarantee cancellation of already executing physical work.`
    )) return;
    busy.current = true;
    const id = generation.current;
    setPending(true);
    setStatus(null);
    setMessage(null);
    try {
      if (action === "session") await createPhysicalExecutionSession(scope);
      else await setPhysicalExecution(scope, action === "enable");
      if (!current(id) || !canManagePhysicalExecution()) return;
      const accepted = action === "disable" ? "Disable accepted; existing session closed."
        : action === "enable" ? "Enable accepted. An already open session is preserved; no session was created."
        : "Session creation/replacement accepted.";
      setMessage(`${accepted} Refreshing status…`);
      try { await refresh(id); }
      catch { if (current(id)) setMessage(`${accepted} Status refresh failed; current status unavailable.`); }
    } catch (error) {
      if (!current(id) || !canManagePhysicalExecution()) return;
      const safe = physicalExecutionError(error);
      setMessage(safe);
      if ((error as { status?: number } | null)?.status === 409) {
        try { await refresh(id); } catch { /* Keep status unavailable. */ }
        if (current(id)) setMessage(safe);
      }
    } finally {
      if (current(id)) { busy.current = false; setPending(false); }
    }
  }
  if (!sessionValid || !allowed()) return null;
  return <section aria-label="Physical execution" className="mt-6 space-y-3 border-t border-white/10 pt-5">
    <h2 className="text-lg font-semibold text-white">Physical execution</h2>
    <p>BACKEND PREFLIGHT ONLY — not operational equipment readiness</p>
    <p>Tenant: {scope.tenantId} · Site: {scope.siteId} · Edge: {scope.edgeControllerId}</p>
    {status ? <>
      <p>Requested physical execution: {status.requestedEnabled ? "ON" : "OFF"}</p>
      <p>Backend eligibility: {status.backendEligible ? "Eligible" : "Blocked"}</p>
      {status.blockingGates.length > 0 && <ul aria-label="Blocking gates">{status.blockingGates.map((gate, index) => <li key={index}>{gate}</li>)}</ul>}
    </> : <p>{loading ? "Loading physical-execution status…" : "Current status unavailable or stale. Refresh to verify."}</p>}
    <p>Disable closes the existing session. Enable preserves an open session; enabling after disable does not recreate one.</p>
    {canManagePhysicalExecution() && <>
      <BmsButton type="button" disabled={pending || loading} onClick={() => void act("enable")}>Enable physical execution</BmsButton>
      <BmsButton type="button" disabled={pending || loading} onClick={() => void act("disable")}>Disable physical execution</BmsButton>
      <BmsButton type="button" disabled={pending || loading} onClick={() => void act("session")}>Create/replace execution session</BmsButton>
    </>}
    <BmsButton type="button" disabled={pending || loading} onClick={() => {
      if (!busy.current) { setMessage(null); void refresh(generation.current).catch(() => {}); }
    }}>Refresh physical-execution status</BmsButton>
    {message && <p role="status">{message}</p>}
  </section>;
}
