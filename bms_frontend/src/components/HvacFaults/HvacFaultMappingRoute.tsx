import { Link, useParams, useSearchParams } from "react-router-dom";
import { BellRing } from "lucide-react";
import { HvacFaultMappingPage } from "./HvacFaultMappingPage";
import BackButton from "@/components/common/BackButton";
import { useNavigate } from "react-router-dom";
import { hvacReturn } from "@/utils/siteNavigation";

export function HvacFaultMappingRoute() {
  const { tenantId, siteId, hvacId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  if (!tenantId || !siteId || !hvacId) return <div className="text-rose-200">Missing tenant, site or HVAC ID.</div>;
  const parent = hvacReturn(tenantId, siteId, hvacId, searchParams.get("returnTo"));
  const externalDeviceId = searchParams.get("externalDeviceId") ?? "";

  return <div className="min-w-0 space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <BackButton label={parent.label} onClick={() => navigate(parent.path)} />
      <Link to={`/tenants/${tenantId}/sites/${siteId}/hvacs/${hvacId}/fault-alarms?returnTo=${encodeURIComponent(parent.path)}`} className="inline-flex items-center gap-2 rounded-2xl border border-cyan-400/20 px-4 py-2.5 text-sm font-medium text-cyan-100 hover:bg-cyan-500/10"><BellRing className="h-4 w-4" /> View alarms</Link>
    </div>
    <HvacFaultMappingPage tenantId={tenantId} siteId={siteId} hvacId={hvacId} externalDeviceId={externalDeviceId} />
  </div>;
}
