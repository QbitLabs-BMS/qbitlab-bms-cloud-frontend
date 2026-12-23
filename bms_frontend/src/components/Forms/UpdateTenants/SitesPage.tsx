import type { SiteDto } from "@/api/bms";
import { api } from "@/api/http";
import { useEffect, useState, type FC } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Building2,
  Cpu,
  Image,
  Layers,
  MapPin,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Wind,
  Snowflake,
} from "lucide-react";

import { hasNavigationRole } from "@/utils/siteNavigation";

import { BmsEntityCard } from "@/components/UI";

import AddHvacModal from "./AddHvacModal";
import UpdateSiteModel from "./UpdateSiteModal";
import ConfirmDeleteSiteModel from "./ConfirmDeleteSiteModel";
import BackButton from "@/components/common/BackButton";
import TenantSiteManagementModal from "@/components/Forms/TenantSiteManagement/TenantSiteManagementModal";
import {
  apiErrorMessage,
  isModuleEffective,
  tenantSiteManagementApi,
  type DeletionEligibility,
  type LifecycleProfile,
} from "@/api/tenantSiteManagement";
import { refrigerationSitesPath } from "@/components/Refrigeration/refrigerationAccess";

const stateLabel = (value: string | null | undefined) => value
  ? value.toLowerCase().replaceAll("_", " ")
  : "not assigned";

const SitesPage: FC = () => {
  const nav = useNavigate();
  const { tenantId } = useParams<{ tenantId: string }>();

  const [sites, setSites] = useState<SiteDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSite, setSelectedSite] = useState<SiteDto | undefined>(
    undefined
  );

  const [openAddHvac, setOpenAddHvac] = useState(false);
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [selectedSiteTitle, setSelectedSiteTitle] = useState<string>();

  const [openUpdateSite, setOpenUpdateSite] = useState(false);

  const [openDeleteSite, setOpenDeleteSite] = useState(false);
  const [siteToDelete, setSiteToDelete] = useState<SiteDto | null>(null);
  const [deletingSite, setDeletingSite] = useState(false);
  const [deleteSiteError, setDeleteSiteError] = useState<string | null>(null);
  const [deleteSiteSuccess, setDeleteSiteSuccess] = useState(false);
  const [deletionEligibility, setDeletionEligibility] = useState<DeletionEligibility | null>(null);
  const [profiles, setProfiles] = useState<Record<string, LifecycleProfile>>({});
  const [profileFailures, setProfileFailures] = useState<Set<string>>(new Set());
  const [managementSite, setManagementSite] = useState<SiteDto | null>(null);

  const loadSites = async () => {
    if (!tenantId) return;

    setLoading(true);
    setError(null);

    try {
      const data = await api<SiteDto[]>(`/api/tenants/query/${tenantId}/sites`);
      const rows = Array.isArray(data) ? data : [];
      setSites(rows);
      const loaded = await Promise.all(rows.map(async (site) => {
        try {
          return [site.siteId, await tenantSiteManagementApi.getLifecycle({ tenantId, siteId: site.siteId })] as const;
        } catch {
          return [site.siteId, null] as const;
        }
      }));
      setProfiles(Object.fromEntries(loaded.filter((item): item is readonly [string, LifecycleProfile] => item[1] !== null)));
      setProfileFailures(new Set(loaded.filter(([, profile]) => profile === null).map(([id]) => id)));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "An unknown error occurred");
      setSites([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSites();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  const onAskDeleteSite = async (site: SiteDto) => {
    setSiteToDelete(site);
    setDeleteSiteError(null);
    setDeleteSiteSuccess(false);
    setDeletionEligibility(null);
    setOpenDeleteSite(true);
    try {
      const eligibility = await tenantSiteManagementApi.getDeletionEligibility({ tenantId: tenantId!, siteId: site.siteId });
      setDeletionEligibility(eligibility);
      if (!eligibility.deletionAvailable) {
        setDeleteSiteError(`Permanent deletion is blocked: ${eligibility.blockerCodes.join(", ") || "dependencies remain"}.`);
      }
    } catch (cause) {
      setDeleteSiteError(apiErrorMessage(cause));
    }
  };

  const onConfirmDeleteSite = async () => {
    if (!siteToDelete || !tenantId || !deletionEligibility?.deletionAvailable
      || !profiles[siteToDelete.siteId]?.permittedActions.includes("DELETE_SITE")) return;

    setDeletingSite(true);
    setDeleteSiteError(null);
    setDeleteSiteSuccess(false);

    try {
      await tenantSiteManagementApi.delete({ tenantId, siteId: siteToDelete.siteId });

      setDeleteSiteSuccess(true);
      await loadSites();

      setTimeout(() => {
        setOpenDeleteSite(false);
        setSiteToDelete(null);
        setDeleteSiteSuccess(false);
      }, 700);
    } catch (err: unknown) {
      setDeleteSiteError(apiErrorMessage(err));
    } finally {
      setDeletingSite(false);
    }
  };

  function handleOpenAddHvac(site: SiteDto) {
    setSelectedSiteId(site.siteId);
    setSelectedSiteTitle(site.siteName);
    setOpenAddHvac(true);
  }

  function handleOpenEditSite(site: SiteDto) {
    setSelectedSiteId(site.siteId);
    setSelectedSiteTitle(site.siteName);
    setOpenUpdateSite(true);
    setSelectedSite(site);
  }

  function formatAddress(site: SiteDto) {
    return [site.addressLine1, site.city, site.postcode]
      .filter(Boolean)
      .join(", ");
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl">
      <div className="mb-6 space-y-4">
        <BackButton onClick={() => nav("/admin/update-tenant")} />

        <section className="bms-dashboard-hero">
          <div className="bms-dashboard-hero-content">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">
                <Sparkles className="h-4 w-4" />
                Sites
              </div>

              <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-100">
                Manage Sites
              </h1>

              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
                View tenant sites, manage HVACs, configure mappings, upload
                floor plans, and maintain building operations.
              </p>

              <p className="mt-3 max-w-2xl break-all text-sm text-slate-400">
                <span className="font-medium text-slate-200">Tenant:</span>{" "}
                {tenantId}
              </p>
            </div>
           </div>
          </div>
        </section>
      </div>

      {loading && (
        <div className="bms-section">
          <div className="flex items-center gap-3 text-slate-300">
            <Sparkles className="h-5 w-5 text-cyan-300" />
            <span>Loading sites...</span>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-rose-300/20 bg-rose-400/10 p-4 text-sm font-medium text-rose-100">
          {error}
        </div>
      )}

      {!loading && !error && sites.length === 0 && (
        <div className="bms-section">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-300/15 bg-slate-900/55 text-cyan-200">
              <Building2 className="h-6 w-6" />
            </div>

            <div>
              <h2 className="text-xl font-semibold text-slate-100">
                No sites found
              </h2>
              <p className="mt-1 text-sm text-slate-400">
                Create a site under this tenant to continue building setup.
              </p>
            </div>
          </div>
        </div>
      )}

      {!loading && !error && sites.length > 0 && (
        <div className="bms-entity-grid">
          {sites.map((site) => {
            const address = formatAddress(site);
            const profile = profiles[site.siteId];
            const permitted = (action: string) => profile?.permittedActions.includes(action) === true;
            const hvacEnabled = profile ? isModuleEffective(profile, "HVAC") : false;
            const refrigerationEnabled = profile ? isModuleEffective(profile, "REFRIGERATION") : false;
            const refrigerationPath = tenantId
              ? `${refrigerationSitesPath(tenantId)}/${encodeURIComponent(site.siteId)}`
              : "";
            const canRegisterRefrigeration = hasNavigationRole("ROOT_ADMIN", "BMS_ADMIN", "ADMIN", "TECHNICIAN");

            return (
              <BmsEntityCard
                key={site.siteId}
                eyebrow="Site"
                title={site.siteName || "Unnamed Site"}
                icon={<Building2 className="h-5 w-5" />}
                entityId={site.siteId}
                helperText={profileFailures.has(site.siteId) ? "Module status unavailable. Operational and management actions were not loaded." : undefined}
                visibleActionCount={2}
                primaryActionOnOwnRow
                meta={
                  <div className="space-y-2">
                    {address && (
                      <p className="flex gap-2">
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300/80" />
                        <span className="text-slate-300">{address}</span>
                      </p>
                    )}

                    {site.timezone && (
                      <p className="flex gap-2">
                        <ClockIcon />
                        <span>
                          <span className="text-slate-500">Timezone:</span>{" "}
                          <span className="text-slate-300">
                            {site.timezone}
                          </span>
                        </span>
                      </p>
                    )}
                    {profile && <div aria-label="Module status" className="space-y-1 rounded-xl border border-white/10 bg-slate-950/30 p-3">
                      {(["HVAC", "REFRIGERATION"] as const).map((code) => {
                        const assigned = profile.moduleAssignmentStates[code];
                        const effective = profile.effectiveModuleStates[code];
                        const operational = effective === "ENABLED";
                        return <p key={code}>
                          <span className="font-medium text-slate-200">{code === "REFRIGERATION" ? "Refrigeration" : "HVAC"}:</span>{" "}
                          <span className={operational ? "text-emerald-200" : "text-slate-400"}>
                            {operational ? "Operational" : assigned ? `Operational actions unavailable · ${stateLabel(effective)}` : "Not assigned"}
                          </span>
                        </p>;
                      })}
                      <p className="pt-1 text-xs text-slate-500">Lifecycle and module administration is separate from operational eligibility.</p>
                    </div>}
                  </div>
                }
                actions={[
                  ...(hvacEnabled ? [{
                    label: (
                      <>
                        <Wind className="h-4 w-4" />
                        View HVACs
                      </>
                    ),
                    variant: "primary",
                    onClick: () =>
                      nav(
                        `/admin/tenants/query/${tenantId}/sites/${site.siteId}/hvacs`
                      ),
                  } as const, {
                    label: (
                      <>
                        <Layers className="h-4 w-4" />
                        View Plans
                      </>
                    ),
                    variant: "ghost",
                    onClick: () =>
                      nav(
                        `/admin/tenants/${tenantId}/sites/${site.siteId}/floor-plans/view`
                      ),
                  } as const] : []),
                  ...(hvacEnabled && tenantId && site.siteId && hasNavigationRole("ROOT_ADMIN", "ADMIN", "BMS_ADMIN") ? [{
                    label: <><Cpu className="h-4 w-4" />HVAC Edge Controller</>,
                    variant: "secondary" as const,
                    onClick: () => nav(`/admin/tenants/${tenantId}/sites/${site.siteId}/edge-controller`),
                  }] : []),
                  ...(hvacEnabled ? [{
                    label: (
                      <>
                        <Plus className="h-4 w-4" />
                        Add HVAC
                      </>
                    ),
                    variant: "secondary",
                    onClick: () => handleOpenAddHvac(site),
                  } as const, {
                    label: (
                      <>
                        <Cpu className="h-4 w-4" />
                        Device Mapping
                      </>
                    ),
                    variant: "secondary",
                    onClick: () =>
                      nav(
                        `/admin/tenants/${tenantId}/sites/${site.siteId}/hvac-device-mapping`
                      ),
                  } as const, {
                    label: (
                      <>
                        <Cpu className="h-4 w-4" />
                        Simulator HVACs
                      </>
                    ),
                    variant: "secondary",
                    onClick: () =>
                      nav(
                        `/admin/tenants/${tenantId}/sites/${site.siteId}/simulator-hvacs`,
                        {
                          state: {
                            tenantName: tenantId,
                            siteName: site.siteName,
                          },
                        }
                      ),
                  } as const, {
                    label: (
                      <>
                        <Image className="h-4 w-4" />
                        Add Floor Plan
                      </>
                    ),
                    variant: "ghost",
                    onClick: () =>
                      nav(
                        `/admin/tenants/${tenantId}/sites/${site.siteId}/floor-plans/upload`
                      ),
                  } as const] : []),
                  ...(refrigerationEnabled && refrigerationPath ? [{
                    label: <><Snowflake className="h-4 w-4" />View Refrigerators</>,
                    variant: hvacEnabled ? "secondary" as const : "primary" as const,
                    onClick: () => nav(`${refrigerationPath}?view=equipment`),
                  }, ...(canRegisterRefrigeration ? [{
                    label: <><Plus className="h-4 w-4" />Add Refrigerator</>,
                    variant: "secondary" as const,
                    onClick: () => nav(`${refrigerationPath}?view=equipment&action=register`),
                  }] : []), {
                    label: <><Cpu className="h-4 w-4" />Refrigeration Edge Controllers</>,
                    variant: "secondary" as const,
                    onClick: () => nav(`${refrigerationPath}?view=edges`),
                  }, {
                    label: <><Snowflake className="h-4 w-4" />Wireless Sensors</>,
                    variant: "secondary" as const,
                    onClick: () => nav(`${refrigerationPath}?view=sensors`),
                  }] : []),
                  ...(permitted("EDIT_SITE") ? [{
                    label: (
                      <>
                        <Pencil className="h-4 w-4" />
                        Edit Site
                      </>
                    ),
                    variant: "warning",
                    onClick: () => handleOpenEditSite(site),
                  } as const] : []),
                  ...(profile ? [{
                    label: "Lifecycle & Modules",
                    variant: "secondary" as const,
                    onClick: () => setManagementSite(site),
                  }] : []),
                  ...(permitted("DELETE_SITE") ? [{
                    label: (
                      <>
                        <Trash2 className="h-4 w-4" />
                        Delete Site
                      </>
                    ),
                    variant: "danger",
                    onClick: () => void onAskDeleteSite(site),
                  } as const] : []),
                ]}
              />
            );
          })}
        </div>
      )}

      <AddHvacModal
        open={openAddHvac}
        tenantId={tenantId!}
        siteId={selectedSiteId!}
        siteTitle={selectedSiteTitle}
        onClose={() => setOpenAddHvac(false)}
        onCreated={loadSites}
      />

      {selectedSite && (
        <UpdateSiteModel
          open={openUpdateSite}
          siteId={selectedSiteId!}
          siteName={selectedSiteTitle || ""}
          tenantId={tenantId!}
          onClose={() => setOpenUpdateSite(false)}
          onCreated={loadSites}
          site={selectedSite}
        />
      )}

      {tenantId && siteToDelete && (
        <ConfirmDeleteSiteModel
          open={openDeleteSite}
          tenantId={tenantId}
          siteId={siteToDelete.siteId}
          siteName={siteToDelete.siteName}
          deleting={deletingSite}
          error={deleteSiteError}
          success={deleteSiteSuccess}
          eligible={deletionEligibility?.deletionAvailable === true}
          onClose={() => {
            if (deletingSite) return;
            setOpenDeleteSite(false);
            setSiteToDelete(null);
            setDeleteSiteError(null);
            setDeleteSiteSuccess(false);
            setDeletionEligibility(null);
          }}
          onConfirmDelete={onConfirmDeleteSite}
        />
      )}

      {tenantId && managementSite && <TenantSiteManagementModal
        open
        scope={{ tenantId, siteId: managementSite.siteId }}
        entityName={managementSite.siteName || "Site"}
        onClose={() => setManagementSite(null)}
        onChanged={loadSites}
      />}
    </div>
  );
};

function ClockIcon() {
  return <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-violet-300/80" />;
}

export default SitesPage;
