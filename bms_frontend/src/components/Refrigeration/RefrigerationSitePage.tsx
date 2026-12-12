import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import type { SiteDto } from "@/api/bms";
import { BmsButton, BmsCard } from "@/components/UI";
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
        <BmsCard variant="section" className="p-6 text-white">
          <h1 className="text-3xl font-bold">Refrigeration</h1>
          <p className="mt-2 text-slate-300">{site.siteName}</p>
        </BmsCard>
      ) : (
        <BmsCard variant="section" className="p-6 text-slate-300">
          Loading site...
        </BmsCard>
      )}
    </div>
  );
}
