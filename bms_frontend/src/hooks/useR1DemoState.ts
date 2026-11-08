import { useCallback, useEffect, useRef, useState } from "react";
import { requestR1State, type R1State } from "@/api/r1Demo";
import { keycloak, onSessionLoss } from "@/keycloak";

// Short-lived, scope-bound memory only. Every command also revalidates on the server.
export function useR1DemoState(tenantId: string, siteId: string, controllerId: string) {
  const scope = `${tenantId}/${siteId}/${controllerId}`;
  const [snapshot, setSnapshot] = useState<{ scope: string; state: R1State; readAt: number } | null>(null);
  const [expiredScope, setExpiredScope] = useState<string | null>(null);
  const [backgroundVerification, setBackgroundVerification] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionValid, setSessionValid] = useState(true);
  const generation = useRef(0);
  const sequence = useRef(0);
  const mutation = useRef(false);
  // Foreground reads include command preflight. Polling/focus must not supersede them.
  const foregroundRequest = useRef<object | null>(null);
  const root = sessionValid && keycloak.authenticated && keycloak.hasRealmRole("ROOT_ADMIN");
  const invalidate = useCallback(() => { sequence.current += 1; setSnapshot(null); }, []);
  const refresh = useCallback(async (action: "state" | "demo/activate" | "demo/close" = "state", background = false) => {
    if (mutation.current || foregroundRequest.current) return null;
    if (action !== "state") mutation.current = true;
    const current = generation.current;
    const request = ++sequence.current;
    if (!root || !tenantId || !siteId || !controllerId) {
      mutation.current = false;
      setSnapshot(null);
      setVerifying(false);
      return null;
    }
    const owner = background ? null : {};
    if (owner) foregroundRequest.current = owner;
    setBackgroundVerification(background);
    setVerifying(true);
    try {
      const state = await requestR1State(tenantId, siteId, action);
      if (generation.current !== current || sequence.current !== request || !keycloak.authenticated || !keycloak.hasRealmRole("ROOT_ADMIN")) return null;
      if (state.edgeControllerId !== controllerId) throw new Error();
      setExpiredScope(null);
      setError(null);
      setSnapshot({ scope, state, readAt: Date.now() });
      return state;
    } catch {
      if (generation.current === current && sequence.current === request) {
        setSnapshot(null);
        setError("R1 DEMO state is unknown. Commands are disabled. Verify state before retrying any administrative action.");
      }
      return null;
    } finally {
      if (owner && foregroundRequest.current === owner) foregroundRequest.current = null;
      if (generation.current === current && sequence.current === request) setVerifying(false);
      if (action !== "state") mutation.current = false;
    }
  }, [root, tenantId, siteId, controllerId, scope]);
  useEffect(() => {
    generation.current += 1;
    const unsubscribe = onSessionLoss(() => {
      generation.current += 1;
      invalidate();
      setSessionValid(false);
    });
    void refresh("state", true);
    const interval = window.setInterval(() => { void refresh("state", true); }, 15_000);
    const onFocus = () => { void refresh("state", true); };
    window.addEventListener("focus", onFocus);
    return () => {
      generation.current += 1;
      foregroundRequest.current = null;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      unsubscribe();
    };
  }, [refresh, invalidate]);
  // Expiry must also update the UI when telemetry and the network are idle.
  useEffect(() => {
    if (!snapshot) return;
    const timer = window.setTimeout(() => {
      setExpiredScope(snapshot.scope);
      setSnapshot(current => current === snapshot ? null : current);
    }, Math.max(0, snapshot.readAt + 30_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [snapshot]);
  const displayState = root && snapshot?.scope === scope && Date.now() - snapshot.readAt < 30_000 ? snapshot.state : null;
  const state = verifying ? null : displayState;
  return { state, displayState, verifying, backgroundVerification, expired: expiredScope === scope, root, error, refresh, invalidate };
}
