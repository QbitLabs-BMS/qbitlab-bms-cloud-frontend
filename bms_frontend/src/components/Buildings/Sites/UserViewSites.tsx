/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Building2,
  Fan,
  FileCheck2,
  LayoutTemplate,
  Search,
  Snowflake,
  Sparkles,
} from "lucide-react";

import { BmsApi, type SiteDto, type TenantDto } from "@/api/bms";
import { BmsButton, BmsCard, BmsEntityCard, BmsInput } from "@/components/UI";
import {
  isRefrigerationAccessDenied,
  loadRefrigerationSites,
  refrigerationSitesPath,
  refrigerationTenantsPath,
} from "@/components/Refrigeration/refrigerationAccess";
import { isModuleEffective, tenantSiteManagementApi } from "@/api/tenantSiteManagement";

export default function UserViewSites({ refrigeration = false }: { refrigeration?: boolean }) {
  const { tenantId } = useParams<{ tenantId: string }>();
  return <ScopedUserSites key={tenantId} tenantId={tenantId} refrigeration={refrigeration} />;
}

function ScopedUserSites({ tenantId, refrigeration }: { tenantId?: string; refrigeration: boolean }) {
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [tenant, setTenant] = useState<TenantDto | null>(null);
  const [sites, setSites] = useState<SiteDto[]>([]);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!tenantId) {
      setErrorMessage("Tenant ID is missing in the route.");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const request = refrigeration
      ? loadRefrigerationSites(tenantId, signal).then((rows) => [null, rows] as const)
      : Promise.all([BmsApi.getTenantById(tenantId), BmsApi.getSitesByTenant(tenantId)])
          .then(async ([tenantData, siteData]) => {
            const rows = Array.isArray(siteData) ? siteData : [];
            const profiles = await Promise.all(rows.map((site) =>
              tenantSiteManagementApi.getSiteProfile(tenantId, site.siteId, signal)));
            return [tenantData, rows.filter((_, index) => isModuleEffective(profiles[index].moduleProfile, "HVAC"))] as const;
          });

    void request
      .then(([tenantData, siteData]) => {
        if (signal.aborted) return;
        setTenant(tenantData ?? null);
        setSites(Array.isArray(siteData) ? siteData : []);
      })
      .catch(error => {
        if (signal.aborted) return;
        if (refrigeration ? isRefrigerationAccessDenied(error) : error?.status === 403) {
          navigate("/access-denied", { replace: true });
        } else {
          setErrorMessage("Failed to load tenant sites.");
        }
      })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [tenantId, navigate, refrigeration]);

  const filteredSites = useMemo(() => {
    const query = search.trim().toLowerCase();

    if (!query) return sites;

    return sites.filter((site) => {
      const values = [
        site.siteName,
        site.addressLine1,
        site.city,
        site.postcode,
        site.timezone,
        site.siteId,
      ]
        .filter(Boolean)
        .map((value) => String(value).toLowerCase());

      return values.some((value) => value.includes(query));
    });
  }, [sites, search]);

  function buildLocationText(site: SiteDto) {
    return [site.addressLine1, site.city, site.postcode]
      .filter((value) => value && String(value).trim().length > 0)
      .join(", ");
  }

  function handleViewPlans(siteId: string) {
    if (!tenantId || !siteId) return;

    navigate(
      `/buildings/user/tenants/${tenantId}/sites/${siteId}/building-workspace`
    );
  }

  function handleViewHvacs(siteId: string, siteName?: string) {
    if (!tenantId || !siteId) return;

    navigate(`/user/tenants/${tenantId}/sites/${siteId}/hvacs`, {
      state: { siteName: siteName ?? "Selected Site" },
    });
  }

  function handleComplianceReport(siteId: string) {
    if (!tenantId || !siteId) return;

    navigate(
      `/admin/tenants/${tenantId}/sites/${siteId}/reports/compliance-evidence`
    );
  }

  if (loading) {
    return (
      <BmsCard variant="section" className="p-6 text-slate-300">
        Loading sites...
      </BmsCard>
    );
  }

  if (errorMessage) {
    return (
      <BmsCard
        variant="section"
        className="border-rose-500/20 bg-rose-500/10 p-6 text-rose-300"
      >
        {errorMessage}
      </BmsCard>
    );
  }

  if (!tenantId) {
    return (
      <BmsCard
        variant="section"
        className="border-rose-500/20 bg-rose-500/10 p-6 text-rose-300"
      >
        Tenant ID is missing in the route.
      </BmsCard>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <BmsButton
          type="button"
          variant="ghost"
          onClick={() => navigate(refrigeration ? refrigerationTenantsPath : "/buildings/user/tenants")}
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Tenants
        </BmsButton>
      </div>

      <BmsCard
        variant="section"
        className="overflow-hidden bg-[linear-gradient(135deg,rgba(2,6,23,0.96),rgba(15,23,42,0.94),rgba(30,41,59,0.94))] p-6 text-white"
      >
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.2em] text-blue-300">
              <Sparkles className="h-4 w-4" />
              {refrigeration ? "Refrigeration" : "Buildings"}
            </div>

            <h1 className="mt-3 text-3xl font-bold">
              {tenant?.name ?? tenant?.tenantName ?? "Tenant Sites"}
            </h1>

            <p className="mt-2 max-w-2xl text-sm text-slate-300">
              {refrigeration
                ? "Select a site to open its refrigeration page."
                : "Select a site to view buildings, HVAC equipment, or compliance evidence reports."}
            </p>
          </div>

          <div className="w-full max-w-md">
            <label
              htmlFor="site-search"
              className="mb-2 block text-xs font-medium uppercase tracking-wide text-slate-300"
            >
              Search sites
            </label>

            <div className="relative">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-300" />

              <BmsInput
                id="site-search"
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by site, city, postcode..."
                className="pl-11"
              />
            </div>
          </div>
        </div>
      </BmsCard>

      <BmsCard variant="section" className="p-5">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-cyan-200/80">
              Site directory
            </p>

            <h2 className="mt-1 text-xl font-semibold text-white">
              Available Sites
            </h2>

            <p className="mt-1 text-sm text-slate-400">
              {refrigeration
                ? "Choose from the sites available to your account."
                : "Choose a site to continue to plans, HVAC equipment, or compliance reports."}
            </p>
          </div>

          <div className="rounded-full border border-white/10 bg-white/4 px-4 py-2 text-sm font-medium text-slate-200">
            {filteredSites.length} site{filteredSites.length === 1 ? "" : "s"}
          </div>
        </div>

        {filteredSites.length === 0 ? (
          <BmsCard
            variant="glass"
            className="border-dashed p-10 text-center"
          >
            <p className="text-base font-medium text-white">No sites found</p>
            <p className="mt-1 text-sm text-slate-400">
              {refrigeration && !search.trim() ? "No sites are available." : "Try another search keyword."}
            </p>
          </BmsCard>
        ) : (
          <div className="bms-entity-grid">
            {filteredSites.map((site) => {
              const siteId = String(site.siteId ?? "").trim();
              const locationText = buildLocationText(site);
              const hasTimezone =
                site.timezone && String(site.timezone).trim().length > 0;

              return (
                <BmsEntityCard
                  key={siteId}
                  eyebrow="Site"
                  title={site.siteName || "Unnamed Site"}
                  entityId={siteId}
                  icon={<Building2 className="h-5 w-5" />}
                  meta={(locationText || hasTimezone) && (
                    <>
                      {locationText && <p>{locationText}</p>}
                      {hasTimezone && <p>Timezone: {site.timezone}</p>}
                    </>
                  )}
                  visibleActionCount={2}
                  actions={refrigeration ? [{
                    label: <><Snowflake className="h-4 w-4 shrink-0" />Open Refrigeration</>,
                    variant: "primary",
                    onClick: () => {
                      if (siteId) navigate(`${refrigerationSitesPath(tenantId)}/${encodeURIComponent(siteId)}`);
                    },
                  }] : [
                    {
                      label: <><Fan className="h-4 w-4 shrink-0" />View HVACs</>,
                      variant: "primary",
                      onClick: () => handleViewHvacs(siteId, site.siteName),
                    },
                    {
                      label: <><LayoutTemplate className="h-4 w-4 shrink-0" />Live Building View</>,
                      variant: "ghost",
                      onClick: () => handleViewPlans(siteId),
                    },
                    {
                      label: <><FileCheck2 className="h-4 w-4 shrink-0" />Compliance Report</>,
                      onClick: () => handleComplianceReport(siteId),
                    },
                  ]}
                />
              );
            })}
          </div>
        )}
      </BmsCard>
    </div>
  );
}
