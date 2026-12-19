/* eslint-disable @typescript-eslint/no-explicit-any */
import { BmsApi, type TenantDto } from "@/api/bms";
import { useEffect, useMemo, useState, type FC } from "react";
import { useNavigate } from "react-router-dom";
import { Building2, Plus, Sparkles } from "lucide-react";

import { BmsButton, BmsEntityCard } from "@/components/UI";

import AddSiteModal from "./AddSiteModal";
import UpdateTenantModel from "./UpdateTenantModel";
import ConfirmDeleteTenantModal from "./ConfirmDeleteTenantModel";
import TenantSiteManagementModal from "@/components/Forms/TenantSiteManagement/TenantSiteManagementModal";
import {
  apiErrorMessage,
  tenantSiteManagementApi,
  type DeletionEligibility,
  type LifecycleProfile,
} from "@/api/tenantSiteManagement";

const TenantsPage: FC = () => {
  const nav = useNavigate();

  const [tenants, setTenants] = useState<TenantDto[]>([]);
  const [loading, setLoading] = useState(true);

  const [addSiteTenantId, setAddSiteTenantId] = useState<string>("");
  const [addSiteTenantTitle, setAddSiteTenantTitle] = useState<string>("");

  const [openUpdateTenant, setOpenUpdateTenant] = useState(false);
  const [selectedTenant, setSelectedTenant] = useState<TenantDto | undefined>(
    undefined
  );
  const [, setRefreshing] = useState(false);

  const [openDeleteTenant, setOpenDeleteTenant] = useState(false);
  const [deleteTenantId, setDeleteTenantId] = useState<string>("");
  const [deleteTenantName, setDeleteTenantName] = useState<string>("");
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const [deleteSuccess, setDeleteSuccess] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deletionEligibility, setDeletionEligibility] = useState<DeletionEligibility | null>(null);
  const [profiles, setProfiles] = useState<Record<string, LifecycleProfile>>({});
  const [profileFailures, setProfileFailures] = useState<Set<string>>(new Set());
  const [managementTenant, setManagementTenant] = useState<TenantDto | null>(null);

  const refetch = async () => {
    try {
      if (tenants.length === 0) setLoading(true);
      else setRefreshing(true);

      const data = await BmsApi.getMyTenants();

      const list = Array.isArray(data)
        ? data
        : Array.isArray((data as any)?.data)
        ? (data as any).data
        : Array.isArray((data as any)?.content)
        ? (data as any).content
        : Array.isArray((data as any)?.tenants)
        ? (data as any).tenants
        : [];

      setTenants(list);
      const loaded = await Promise.all(list.map(async (tenant: TenantDto) => {
        try {
          return [tenant.tenantId, await tenantSiteManagementApi.getLifecycle({ tenantId: tenant.tenantId })] as const;
        } catch {
          return [tenant.tenantId, null] as const;
        }
      }));
      setProfiles(Object.fromEntries(loaded.filter((item): item is readonly [string, LifecycleProfile] => item[1] !== null)));
      setProfileFailures(new Set(loaded.filter(([, profile]) => profile === null).map(([id]) => id)));
    } catch (e) {
      console.log("Failed to fetch tenants:", e);
      setTenants([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cards = useMemo(() => tenants ?? [], [tenants]);

  const openAddSite = (t: TenantDto) => {
    setAddSiteTenantId(t.tenantId);
    setAddSiteTenantTitle(t.tenantName ?? t.name ?? "Unnamed Tenant");
  };

  const openEditTenant = async (t: TenantDto) => {
    setOpenUpdateTenant(true);
    setSelectedTenant(t);

    try {
      const fullTenant = await BmsApi.getTenantById(t.tenantId);
      setSelectedTenant(fullTenant);
    } catch (e) {
      alert(`Failed to fetch tenant details: ${e instanceof Error ? e.message : ""}`);
      setOpenUpdateTenant(false);
      setSelectedTenant(undefined);
    }
  };

  const closeEditTenant = () => {
    setOpenUpdateTenant(false);
    setSelectedTenant(undefined);
  };

  const closeAddSite = () => {
    setAddSiteTenantId("");
    setAddSiteTenantTitle("");
  };

  const handleOpenDeleteTenant = async (t: TenantDto) => {
    setDeleteTenantId(t.tenantId);
    setDeleteTenantName(t.tenantName ?? t.name ?? "");
    setDeleteErr(null);
    setDeleteSuccess(false);
    setDeletionEligibility(null);
    setOpenDeleteTenant(true);
    try {
      const eligibility = await tenantSiteManagementApi.getDeletionEligibility({ tenantId: t.tenantId });
      setDeletionEligibility(eligibility);
      if (!eligibility.deletionAvailable) {
        setDeleteErr(`Permanent deletion is blocked: ${eligibility.blockerCodes.join(", ") || "dependencies remain"}.`);
      }
    } catch (cause) {
      setDeleteErr(apiErrorMessage(cause));
    }
  };

  const handleCloseDeleteTenant = () => {
    if (deleting) return;
    setOpenDeleteTenant(false);
    setDeleteTenantId("");
    setDeleteTenantName("");
    setDeleteErr(null);
    setDeleteSuccess(false);
    setDeletionEligibility(null);
  };

  const confirmDeleteTenant = async () => {
    if (!deleteTenantId || !deletionEligibility?.deletionAvailable
      || !profiles[deleteTenantId]?.permittedActions.includes("DELETE_TENANT")) return;

    try {
      setDeleting(true);
      setDeleteErr(null);

      await tenantSiteManagementApi.delete({ tenantId: deleteTenantId });
      setDeleteSuccess(true);

      await refetch();

      setTimeout(() => {
        handleCloseDeleteTenant();
      }, 1200);
    } catch (e: any) {
      setDeleteErr(apiErrorMessage(e));
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="bms-section">
        <div className="flex items-center gap-3 text-slate-300">
          <Sparkles className="h-5 w-5 text-cyan-300" />
          <span>Loading tenants...</span>
        </div>
      </div>
    );
  }

  if (cards.length === 0) {
    return (
      <div className="bms-section">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-300/15 bg-slate-900/55 text-cyan-200">
            <Building2 className="h-6 w-6" />
          </div>

          <div>
            <h2 className="text-xl font-semibold text-slate-100">
              No tenants found
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Create your first tenant to begin building setup.
            </p>
          </div>
        </div>

        <div className="mt-5">
          <BmsButton variant="primary" onClick={() => nav("/onboarding")}>
            <Plus className="h-4 w-4" />
            New Tenant Setup
          </BmsButton>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="bms-dashboard-bg bms-dashboard-shell space-y-6">
        <section className="bms-dashboard-hero">
         <div className="bms-dashboard-hero-content">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">
                <Sparkles className="h-4 w-4" />
                Tenants
              </div>

              <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-100">
                Manage Tenants
              </h1>

              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
                View tenant accounts, open sites, add new sites, and manage
                tenant records.
              </p>
            </div>

            <BmsButton
              variant="primary"
              size="lg"
              onClick={() => nav("/onboarding")}
            >
              <Plus className="h-4 w-4" />
              New Tenant Setup
            </BmsButton>
          </div>
          </div>
        </section>

        <div className="bms-entity-grid">
          {cards.map((t) => {
            const tenantTitle = t.tenantName ?? t.name ?? "Unnamed Tenant";
            const created = t.createdAt ? new Date(t.createdAt) : null;
            const profile = profiles[t.tenantId];
            const permitted = (action: string) => profile?.permittedActions.includes(action) === true;

            return (
              <BmsEntityCard
                key={t.tenantId}
                eyebrow="Tenant"
                title={tenantTitle}
                icon={<Building2 className="h-5 w-5" />}
                entityId={t.tenantId}
                helperText={profileFailures.has(t.tenantId) ? "Module status unavailable. Management actions were not loaded." : undefined}
                meta={created && !Number.isNaN(created.getTime()) && (
                  <p>
                    <span className="text-slate-500">Created:</span>{" "}
                    <span className="text-slate-300">{created.toLocaleString()}</span>
                  </p>
                )}
                actions={[
                  {
                    label: (
                      <>
                        View Sites <span>→</span>
                      </>
                    ),
                    variant: "primary",
                    onClick: () =>
                      nav(`/admin/tenants/query/${t.tenantId}/sites`),
                  },
                  ...(permitted("CREATE_SITE") ? [{
                    label: "Add Site",
                    variant: "secondary",
                    onClick: () => openAddSite(t),
                  } as const] : []),
                  ...(permitted("EDIT_TENANT") ? [{
                    label: "Edit Tenant",
                    variant: "ghost",
                    onClick: () => openEditTenant(t),
                  } as const] : []),
                  ...(profile ? [{
                    label: "Lifecycle & Modules",
                    variant: "secondary" as const,
                    onClick: () => setManagementTenant(t),
                  }] : []),
                  ...(permitted("DELETE_TENANT") ? [{
                    label: "Delete Tenant",
                    variant: "danger",
                    onClick: () => void handleOpenDeleteTenant(t),
                  } as const] : []),
                ]}
              />
            );
          })}
        </div>
      </div>

      <AddSiteModal
        open={!!addSiteTenantId}
        tenantId={addSiteTenantId}
        tenantTitle={addSiteTenantTitle}
        onClose={closeAddSite}
        onCreated={refetch}
      />

      {selectedTenant && (
        <UpdateTenantModel
          open={openUpdateTenant}
          tenantId={selectedTenant.tenantId}
          tenantTitle={selectedTenant.tenantName ?? selectedTenant.name}
          onClose={closeEditTenant}
          onCreated={refetch}
          tenant={selectedTenant}
        />
      )}

      <ConfirmDeleteTenantModal
        open={openDeleteTenant}
        tenantId={deleteTenantId}
        tenantName={deleteTenantName}
        deleting={deleting}
        error={deleteErr}
        success={deleteSuccess}
        eligible={deletionEligibility?.deletionAvailable === true}
        onClose={handleCloseDeleteTenant}
        onConfirmDelete={confirmDeleteTenant}
      />

      {managementTenant && <TenantSiteManagementModal
        open
        scope={{ tenantId: managementTenant.tenantId }}
        entityName={managementTenant.tenantName ?? managementTenant.name ?? "Tenant"}
        onClose={() => setManagementTenant(null)}
        onChanged={refetch}
      />}
    </>
  );
};

export default TenantsPage;
