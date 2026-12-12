import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  isRefrigerationDisabled,
  refrigerationError,
  refrigerationErrorMessage,
  submitRefrigerationMutation,
  type RefrigerationMutation,
} from "@/api/refrigeration";
import { keycloak, onSessionLoss } from "@/keycloak";
import { canManageRefrigeration } from "./refrigerationAccess";

type RefreshTarget = {
  equipmentId?: string;
  registration: boolean;
  uncertain: boolean;
};

type MutationState = RefreshTarget & {
  phase: "pending" | "refreshing" | "needsRefresh" | "review";
  message: string;
};

const uncertainMessage = "The outcome could not be confirmed. Refresh the records to review their current state.";
const confirmedMessage = "Change saved.";

// Keep an interrupted write guarded when returning to the same site or reloading this tab.
const states = new Map<string, MutationState>();
const listeners = new Set<() => void>();

function mutationMessage(error: unknown, mutation: RefrigerationMutation) {
  const { status, code } = refrigerationError(error);
  if (status === 409 && code === "PARENT_LIFECYCLE_CONFLICT") {
    switch (mutation.kind) {
      case "editEquipment":
        return "The category can only change while the equipment is inactive and has no shelves, including decommissioned shelves.";
      case "equipmentLifecycle":
        if (mutation.action === "deactivate") return "Deactivate all active shelves before deactivating this equipment.";
        if (mutation.action === "decommission") return "Decommission all shelves before decommissioning this equipment.";
        break;
      case "shelfLifecycle":
        if (mutation.action === "activate") return "Activate the parent equipment before activating this shelf.";
        break;
      case "registerShelf":
        return "This equipment is decommissioned and cannot accept new shelves.";
    }
  }
  return refrigerationErrorMessage(error, "The server rejected this change.");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getState(scope: string): MutationState | undefined {
  const active = states.get(scope);
  if (active) return active;
  try {
    const saved = sessionStorage.getItem(scope);
    if (saved) {
      const target = JSON.parse(saved) as RefreshTarget;
      const state: MutationState = { ...target, phase: "needsRefresh", message: target.uncertain
        ? uncertainMessage : "Refresh the records to see the current state." };
      states.set(scope, state);
      return state;
    }
  } catch {
    // The in-memory guard also works when session storage is unavailable.
  }
}

function setState(scope: string, state?: MutationState) {
  if (state) states.set(scope, state);
  else states.delete(scope);
  try {
    if (state) {
      const { equipmentId, registration, uncertain, phase } = state;
      sessionStorage.setItem(scope, JSON.stringify({ equipmentId, registration, uncertain: uncertain || phase === "pending" }));
    } else {
      sessionStorage.removeItem(scope);
    }
  } catch {
    // The state stays available for this page session.
  }
  listeners.forEach((listener) => listener());
}

export function useRefrigerationMutation(
  tenantId: string,
  siteId: string,
  refreshRecords: (target: RefreshTarget, signal: AbortSignal) => Promise<boolean>,
) {
  const subject = keycloak.subject;
  const scope = `refrigeration:mutation:${JSON.stringify([subject, tenantId.toLowerCase(), siteId.toLowerCase()])}`;
  const state = useSyncExternalStore(subscribe, () => getState(scope));
  const lifetime = useRef<AbortController>(null);
  const [notice, setNotice] = useState<{ message: string; error: boolean }>();

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const unsubscribe = onSessionLoss(() => controller.abort());
    return () => {
      unsubscribe();
      controller.abort();
      const current = states.get(scope);
      if (current?.phase === "review") setState(scope, { ...current, phase: "needsRefresh" });
    };
  }, [scope]);

  function isCurrent(signal: AbortSignal) {
    return !signal.aborted && keycloak.authenticated && keycloak.subject === subject;
  }

  async function refresh(previous: MutationState, signal: AbortSignal) {
    setState(scope, { ...previous, phase: "refreshing" });
    const loaded = await refreshRecords(previous, signal);
    if (!loaded || !isCurrent(signal)) {
      setState(scope, { ...previous, phase: "needsRefresh" });
      if (isCurrent(signal)) {
        setNotice({ message: "Could not refresh all affected records. Try refreshing again.", error: true });
      }
      return;
    }
    if (previous.uncertain) {
      setState(scope, { ...previous, phase: "review" });
      return;
    }
    setState(scope);
    setNotice({ message: previous.message, error: previous.message !== confirmedMessage });
  }

  function submit(mutation: RefrigerationMutation) {
    const signal = lifetime.current?.signal;
    if (!signal || !isCurrent(signal) || !canManageRefrigeration() || getState(scope)) return false;

    const pending: MutationState = {
      equipmentId: "equipmentId" in mutation ? mutation.equipmentId : undefined,
      registration: mutation.kind === "registerEquipment" || mutation.kind === "registerShelf",
      uncertain: false,
      phase: "pending",
      message: "Saving change…",
    };
    setNotice(undefined);
    setState(scope, pending);

    void (async () => {
      let result = { ...pending, message: confirmedMessage };
      try {
        await submitRefrigerationMutation(tenantId, siteId, mutation, signal);
      } catch (error) {
        const { status } = refrigerationError(error);
        const message = mutationMessage(error, mutation);
        if (!signal.aborted && (status === 400 || status === 401 || status === 403 || isRefrigerationDisabled(error))) {
          setState(scope);
          if (isCurrent(signal)) setNotice({ message, error: true });
          return;
        }
        if (!signal.aborted && (status === 404 || status === 409)) {
          result = { ...pending, message };
        } else {
          setState(scope, { ...pending, phase: "needsRefresh", uncertain: true, message: uncertainMessage });
          return;
        }
      }

      if (isCurrent(signal)) void refresh(result, signal);
      else setState(scope, { ...result, phase: "needsRefresh" });
    })();
    return true;
  }

  function reconcile() {
    const signal = lifetime.current?.signal;
    const previous = getState(scope);
    if (!signal || !isCurrent(signal) || previous?.phase !== "needsRefresh") return;
    setNotice(undefined);
    void refresh(previous, signal);
  }

  function acknowledgeReview() {
    if (getState(scope)?.phase !== "review") return;
    setState(scope);
    setNotice(undefined);
  }

  return { state, notice, submit, reconcile, acknowledgeReview };
}
