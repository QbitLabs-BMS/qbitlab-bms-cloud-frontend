import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import type { SiteDto } from "@/api/bms";
import {
  isRefrigerationDisabled,
  loadRefrigerationEquipment,
  type RefrigerationEquipment,
} from "@/api/refrigeration";
import { BmsBadge, BmsButton, BmsCard, BmsDashboardWidgetCard } from "@/components/UI";
import {
  isRefrigerationAccessDenied,
  loadRefrigerationSites,
  refrigerationSitesPath,
} from "./refrigerationAccess";

export default function RefrigerationSitePage() {
  const { tenantId, siteId } = useParams();
  if (!tenantId || !siteId) return <Navigate to="/access-denied" replace />;

  return (
    <ScopedRefrigerationSite
      key={JSON.stringify([tenantId, siteId])}
      tenantId={tenantId}
      siteId={siteId}
    />
  );
}

function ScopedRefrigerationSite({ tenantId, siteId }: { tenantId: string; siteId: string }) {
  const navigate = useNavigate();
  const [site, setSite] = useState<SiteDto>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void loadRefrigerationSites(tenantId, signal)
      .then((sites) => {
        if (signal.aborted) return;
        const selectedId = siteId.toLowerCase();
        const selected = sites.find((row) => row.siteId.toLowerCase() === selectedId);
        if (selected) setSite(selected);
        else navigate("/access-denied", { replace: true });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (isRefrigerationAccessDenied(error)) navigate("/access-denied", { replace: true });
        else setFailed(true);
      });

    return () => controller.abort();
  }, [navigate, siteId, tenantId]);

  return (
    <div className="space-y-6">
      <BmsButton type="button" variant="ghost" onClick={() => navigate(refrigerationSitesPath(tenantId))}>
        <ArrowLeft className="h-4 w-4" />
        Back to Sites
      </BmsButton>

      {failed ? (
        <BmsCard variant="section" className="border-rose-500/20 bg-rose-500/10 p-6 text-rose-300">
          Failed to load the site.
        </BmsCard>
      ) : site ? (
        <>
          <BmsCard variant="section" className="p-6 text-white">
            <h1 className="text-3xl font-bold">Refrigeration</h1>
            <p className="mt-2 text-slate-300">{site.siteName}</p>
          </BmsCard>
          <RefrigerationInventory tenantId={tenantId} siteId={site.siteId} />
        </>
      ) : (
        <BmsCard variant="section" className="p-6 text-slate-300">
          Loading site...
        </BmsCard>
      )}
    </div>
  );
}

const categoryLabels: Record<RefrigerationEquipment["category"], string> = {
  FREEZER: "Freezer",
  REFRIGERATOR: "Refrigerator",
  COLD_ROOM: "Cold room",
};

const lifecycleLabels: Record<RefrigerationEquipment["lifecycleStatus"], string> = {
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  DECOMMISSIONED: "Decommissioned",
};

function RefrigerationEquipmentSummary({ equipment }: { equipment: RefrigerationEquipment[] }) {
  const categories = { FREEZER: 0, REFRIGERATOR: 0, COLD_ROOM: 0 };
  const lifecycles = { ACTIVE: 0, INACTIVE: 0, DECOMMISSIONED: 0 };
  for (const item of equipment) {
    categories[item.category] += 1;
    lifecycles[item.lifecycleStatus] += 1;
  }

  const metrics = [
    { label: "Total equipment", count: equipment.length },
    { label: "Freezers", count: categories.FREEZER },
    { label: "Refrigerators", count: categories.REFRIGERATOR },
    { label: "Cold rooms", count: categories.COLD_ROOM },
    { label: "Active lifecycle", count: lifecycles.ACTIVE },
    { label: "Inactive lifecycle", count: lifecycles.INACTIVE },
  ];

  return (
    <section aria-labelledby="refrigeration-equipment-summary" className="space-y-4">
      <h2 id="refrigeration-equipment-summary" className="text-xl font-semibold text-white">
        Equipment summary
      </h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {metrics.map(({ label, count }) => (
          <BmsDashboardWidgetCard
            key={label}
            title={label}
            subtitle={null}
            showDragHandle={false}
            contentClassName="min-h-0!"
          >
            <p className="wrap-break-word text-3xl font-bold tabular-nums text-white">{count}</p>
          </BmsDashboardWidgetCard>
        ))}
      </div>
    </section>
  );
}

type InventoryState =
  | { status: "loading" | "disabled" | "failed" | "denied" }
  | { status: "loaded"; equipment: RefrigerationEquipment[] };

function RefrigerationInventory({ tenantId, siteId }: { tenantId: string; siteId: string }) {
  const [state, setState] = useState<InventoryState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void loadRefrigerationEquipment(tenantId, siteId, signal)
      .then((equipment) => {
        if (!signal.aborted) setState({ status: "loaded", equipment });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (isRefrigerationAccessDenied(error)) setState({ status: "denied" });
        else if (isRefrigerationDisabled(error)) setState({ status: "disabled" });
        else setState({ status: "failed" });
      });

    return () => controller.abort();
  }, [tenantId, siteId]);

  if (state.status === "denied") return <Navigate to="/access-denied" replace />;

  return (
    <>
      {state.status === "loaded" && <RefrigerationEquipmentSummary equipment={state.equipment} />}
      <BmsCard variant="section" className="min-w-0 space-y-4 p-4 sm:p-6">
        <h2 className="text-xl font-semibold text-white">Equipment inventory</h2>
        {state.status === "loading" && <p role="status" className="text-slate-300">Loading equipment...</p>}
        {state.status === "disabled" && <p role="status" className="bms-empty-state">Refrigeration inventory is disabled.</p>}
        {state.status === "failed" && (
          <p role="alert" className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4 text-rose-300">
            Failed to load equipment inventory.
          </p>
        )}
        {state.status === "loaded" && (state.equipment.length === 0 ? (
          <p className="bms-empty-state">No refrigeration equipment found.</p>
        ) : (
          <div className="bms-table-wrap">
            <div className="overflow-x-auto" role="region" aria-label="Equipment inventory table" tabIndex={0}>
              <table className="bms-table min-w-80">
                <thead>
                  <tr>
                    <th scope="col">Equipment</th>
                    <th scope="col">Category</th>
                    <th scope="col">Lifecycle status</th>
                  </tr>
                </thead>
                <tbody>
                  {state.equipment.map((item) => (
                    <tr key={item.equipmentId}>
                      <td className="font-medium [overflow-wrap:anywhere]">{item.displayName}</td>
                      <td>{categoryLabels[item.category]}</td>
                      <td><BmsBadge>{lifecycleLabels[item.lifecycleStatus]}</BmsBadge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </BmsCard>
    </>
  );
}
