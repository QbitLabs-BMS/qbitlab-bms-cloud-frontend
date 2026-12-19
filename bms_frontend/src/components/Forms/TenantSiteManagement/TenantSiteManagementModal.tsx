import { useCallback, useEffect, useState } from "react";
import { Building2 } from "lucide-react";
import {
  apiErrorMessage,
  moduleCodes,
  tenantSiteManagementApi,
  type LifecycleProfile,
  type DeletionEligibility,
  type ManagementScope,
  type ModuleCode,
} from "@/api/tenantSiteManagement";
import { BmsButton, BmsFormModal, BmsModalMessage } from "@/components/UI";

type Props = {
  open: boolean;
  scope: ManagementScope;
  entityName: string;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
};

const displayState = (value: string | null | undefined) => value
  ? value.toLowerCase().replaceAll("_", " ")
  : "Not assigned";

export default function TenantSiteManagementModal({ open, scope, entityName, onClose, onChanged }: Props) {
  const [profile, setProfile] = useState<LifecycleProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [eligibility, setEligibility] = useState<DeletionEligibility | null>(null);
  const [eligibilityError, setEligibilityError] = useState<string | null>(null);
  const isSite = Boolean(scope.siteId);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    setEligibilityError(null);
    try {
      setProfile(await tenantSiteManagementApi.getLifecycle(scope, signal));
      try {
        setEligibility(await tenantSiteManagementApi.getDeletionEligibility(scope, signal));
      } catch (cause) {
        if (!signal?.aborted) {
          setEligibility(null);
          setEligibilityError(apiErrorMessage(cause));
        }
      }
    } catch (cause) {
      if (!signal?.aborted) setError(apiErrorMessage(cause));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [scope.tenantId, scope.siteId]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [open, load]);

  async function mutate(operation: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await operation();
      await load();
      await onChanged();
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function action(name: string) {
    return profile?.permittedActions.includes(name) === true;
  }

  function moduleAction(code: ModuleCode, verb: "ADD" | "ENABLE" | "DISABLE") {
    const level = isSite ? "SITE" : "TENANT";
    return `${verb}_${level}_${code}`;
  }

  const lifecycleVerb = profile?.lifecycleStatus === "ACTIVE" ? "INACTIVATE" : "ACTIVATE";
  const lifecycleAction = `${lifecycleVerb}_${isSite ? "SITE" : "TENANT"}`;

  return (
    <BmsFormModal
      open={open}
      eyebrow={`${isSite ? "Site" : "Tenant"} lifecycle and modules`}
      title={entityName}
      subtitle="Administrative management remains available when lifecycle or modules are inactive."
      icon={<Building2 className="h-5 w-5" />}
      saving={busy}
      onClose={onClose}
    >
      {error && <BmsModalMessage type="error">{error}</BmsModalMessage>}
      {loading && !profile ? <p className="text-sm text-slate-300">Loading management status...</p> : null}
      {profile ? (
        <div className="space-y-5">
          <section className="rounded-2xl border border-white/10 bg-white/4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-wide text-slate-400">Lifecycle</p>
                <p className="mt-1 font-semibold text-white">{profile.lifecycleStatus}</p>
              </div>
              {action(lifecycleAction) && (
                <BmsButton disabled={busy} variant={profile.lifecycleStatus === "ACTIVE" ? "warning" : "success"}
                  onClick={() => void mutate(() => tenantSiteManagementApi.setLifecycle(
                    scope, profile.lifecycleStatus === "ACTIVE" ? "INACTIVE" : "ACTIVE"))}>
                  {profile.lifecycleStatus === "ACTIVE" ? "Inactivate" : "Activate"}
                </BmsButton>
              )}
            </div>
          </section>

          <section>
            <h3 className="font-semibold text-white">Module states</h3>
            <p className="mt-1 text-xs text-slate-400">
              Assigned state is configured on this record. Effective state also includes parent lifecycle and module state.
            </p>
            <div className="mt-3 space-y-3">
              {moduleCodes.map((code) => {
                const assigned = profile.moduleAssignmentStates[code];
                const effective = profile.effectiveModuleStates[code];
                return (
                  <div key={code} className="rounded-2xl border border-white/10 bg-white/4 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold text-white">{code === "REFRIGERATION" ? "Refrigeration" : "HVAC"}</p>
                        <p className="mt-1 text-sm text-slate-300">Assigned: <span className="font-medium">{displayState(assigned)}</span></p>
                        <p className="text-sm text-slate-300">Effective: <span className="font-medium">{displayState(effective)}</span></p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {!assigned && action(moduleAction(code, "ADD")) && (
                          <BmsButton disabled={busy} variant="secondary"
                            onClick={() => void mutate(() => tenantSiteManagementApi.addModule(scope, code))}>
                            Add module
                          </BmsButton>
                        )}
                        {assigned === "ENABLED" && action(moduleAction(code, "DISABLE")) && (
                          <BmsButton disabled={busy} variant="warning"
                            onClick={() => void mutate(() => tenantSiteManagementApi.setModuleState(scope, code, "DISABLED"))}>
                            Disable
                          </BmsButton>
                        )}
                        {assigned === "DISABLED" && action(moduleAction(code, "ENABLE")) && (
                          <BmsButton disabled={busy} variant="success"
                            onClick={() => void mutate(() => tenantSiteManagementApi.setModuleState(scope, code, "ENABLED"))}>
                            Enable
                          </BmsButton>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl border border-white/10 bg-white/4 p-4">
            <h3 className="font-semibold text-white">Permanent deletion eligibility</h3>
            {eligibilityError ? (
              <p className="mt-2 text-sm text-amber-200">{eligibilityError}</p>
            ) : eligibility?.deletionAvailable ? (
              <p className="mt-2 text-sm text-emerald-200">Eligible. Deletion is still available only when permitted by the backend.</p>
            ) : eligibility ? (
              <div className="mt-2 text-sm text-amber-200">
                <p>Blocked by dependencies:</p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {eligibility.blockerCodes.map((code) => <li key={code}>{code}</li>)}
                </ul>
              </div>
            ) : <p className="mt-2 text-sm text-slate-400">Checking eligibility...</p>}
          </section>
        </div>
      ) : null}
    </BmsFormModal>
  );
}
