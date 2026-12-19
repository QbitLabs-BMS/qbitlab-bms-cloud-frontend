import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Building2,
  Search,
  Sparkles,
} from "lucide-react";

import { BmsApi, type TenantDto } from "@/api/bms";
import { BmsCard, BmsEntityCard, BmsInput } from "@/components/UI";
import {
  isRefrigerationAccessDenied,
  loadRefrigerationTenants,
  refrigerationSitesPath,
} from "@/components/Refrigeration/refrigerationAccess";
import { isModuleEffective, tenantSiteManagementApi } from "@/api/tenantSiteManagement";

export default function UserViewTenants({ refrigeration = false }: { refrigeration?: boolean }) {
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [tenants, setTenants] = useState<Partial<TenantDto>[]>([]);
  const [search, setSearch] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const request = refrigeration
      ? loadRefrigerationTenants(signal)
      : BmsApi.getMyTenants().then(async (page) => {
          const rows = page?.content ?? [];
          const profiles = await Promise.all(rows.map((tenant) =>
            tenantSiteManagementApi.getTenantProfile(tenant.tenantId, signal)));
          return rows.filter((_, index) => isModuleEffective(profiles[index].moduleProfile, "HVAC"));
        });

    void request
      .then((rows) => {
        if (!signal.aborted) setTenants(rows);
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (refrigeration && isRefrigerationAccessDenied(error)) {
          navigate("/access-denied", { replace: true });
          return;
        }
        setErrorMessage("Failed to load tenants.");
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [navigate, refrigeration]);

  const filteredTenants = useMemo(() => {
    const query = search.trim().toLowerCase();

    if (!query) return tenants;

    return tenants.filter((tenant) => {
      const values = [
        tenant.name,
        tenant.tenantName,
        tenant.city,
        tenant.country,
        tenant.addressLine1,
        tenant.postcode,
        tenant.timezone,
        tenant.tenantId,
        tenant.id != null ? String(tenant.id) : "",
      ]
        .filter(Boolean)
        .map((value) => String(value).toLowerCase());

      return values.some((value) => value.includes(query));
    });
  }, [tenants, search]);

  function handleOpenTenantSites(tenantId: string) {
    navigate(refrigeration ? refrigerationSitesPath(tenantId) : `/user/tenants/${tenantId}/sites`);
  }

  function buildLocationText(tenant: Partial<TenantDto>) {
    return [tenant.addressLine1, tenant.city, tenant.postcode]
      .filter((value) => value && String(value).trim().length > 0)
      .join(", ");
  }

  function buildRegionText(tenant: Partial<TenantDto>) {
    return [tenant.country, tenant.timezone]
      .filter((value) => value && String(value).trim().length > 0)
      .join(" • ");
  }

  if (loading) {
    return (
      <BmsCard variant="section" className="p-6 text-slate-300">
        Loading tenants...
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

  return (
    <div className="space-y-6">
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

            <h1 className="mt-3 text-3xl font-bold">Tenants</h1>

            <p className="mt-2 max-w-2xl text-sm text-slate-300">
              {refrigeration
                ? "Select a tenant to view its refrigeration sites."
                : "Select a tenant to explore sites, floor plans, and HVAC equipment."}
            </p>
          </div>

          <div className="w-full max-w-md">
            <label
              htmlFor="tenant-search"
              className="mb-2 block text-xs font-medium uppercase tracking-wide text-slate-300"
            >
              Search tenants
            </label>

            <div className="relative">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-300" />

              <BmsInput
                id="tenant-search"
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by tenant, city, country..."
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
              Tenant directory
            </p>

            <h2 className="mt-1 text-xl font-semibold text-white">
              Available Tenants
            </h2>

            <p className="mt-1 text-sm text-slate-400">
              Choose a tenant to continue to its sites.
            </p>
          </div>

          <div className="rounded-full border border-white/10 bg-white/4 px-4 py-2 text-sm font-medium text-slate-200">
            {filteredTenants.length} tenant
            {filteredTenants.length === 1 ? "" : "s"}
          </div>
        </div>

        {filteredTenants.length === 0 ? (
          <BmsCard variant="glass" className="border-dashed p-10 text-center">
            <p className="text-base font-medium text-white">No tenants found</p>
            <p className="mt-1 text-sm text-slate-400">
              {refrigeration && !search.trim() ? "No tenants are available." : "Try another search keyword."}
            </p>
          </BmsCard>
        ) : (
          <div className="bms-entity-grid">
            {filteredTenants.map((tenant) => {
              const tenantId = String(
                tenant.tenantId ?? tenant.id ?? ""
              ).trim();
              const tenantName =
                tenant.name ?? tenant.tenantName ?? "Unnamed Tenant";

              const locationText = buildLocationText(tenant);
              const regionText = buildRegionText(tenant);
              const hasTimezone =
                tenant.timezone && String(tenant.timezone).trim().length > 0;

              return (
                <BmsEntityCard
                  key={tenantId}
                  eyebrow="Tenant"
                  title={tenantName}
                  entityId={tenantId}
                  icon={<Building2 className="h-5 w-5" />}
                  meta={(locationText || regionText || hasTimezone) && (
                    <>
                      {locationText && <p>{locationText}</p>}
                      {regionText && <p>{regionText}</p>}
                      {hasTimezone && <p>Timezone: {tenant.timezone}</p>}
                    </>
                  )}
                  actions={[{
                    label: <>Open Sites <ArrowRight className="h-4 w-4 shrink-0" /></>,
                    variant: "primary",
                    onClick: () => handleOpenTenantSites(tenantId),
                  }]}
                />
              );
            })}
          </div>
        )}
      </BmsCard>
    </div>
  );
}
