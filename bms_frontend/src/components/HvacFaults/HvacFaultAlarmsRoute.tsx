import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { HvacFaultAlarmsPage } from "./HvacFaultAlarmsPage";
import BackButton from "@/components/common/BackButton";
import { hvacReturn } from "@/utils/siteNavigation";

export function HvacFaultAlarmsRoute() {
  const { tenantId, siteId, hvacId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  if (!tenantId || !siteId) return <div className="text-rose-200">Missing tenant or site ID.</div>;
  const selectedHvacId = hvacId ?? searchParams.get("hvacId") ?? "";
  const parent = hvacReturn(tenantId, siteId, selectedHvacId, searchParams.get("returnTo"));

  return <div className="min-w-0 space-y-5">
    <BackButton label={parent.label} onClick={() => navigate(parent.path)} />
    <HvacFaultAlarmsPage tenantId={tenantId} siteId={siteId} initialHvacId={selectedHvacId} />
  </div>;
}
