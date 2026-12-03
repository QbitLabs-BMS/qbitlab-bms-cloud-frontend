import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { BmsApi } from "@/api/bms";
import { canManageBuildings, canUploadLegacyFloor } from "@/api/buildings";
import FloorPlanUploadValidation, { actionClass } from "./FloorPlanUploadValidation";

export default function UploadFloorPlanPage() {
  const { tenantId, siteId } = useParams<{ tenantId: string; siteId: string }>();
  if (!tenantId || !siteId) return <p role="alert">Select a site to upload a floor plan.</p>;
  return <SiteUpload key={JSON.stringify([tenantId, siteId])} tenantId={tenantId} siteId={siteId} />;
}

function SiteUpload({ tenantId, siteId }: { tenantId: string; siteId: string }) {
  const [uploadedId, setUploadedId] = useState("");
  const floorPlans = `/admin/tenants/${tenantId}/sites/${siteId}/floor-plans/view`;
  return (
    <main className="space-y-4 text-slate-100">
      <Link className={actionClass} to={`/admin/tenants/query/${tenantId}/sites`}>Back to Sites</Link>
      <section className="space-y-4 rounded-2xl border border-white/15 bg-slate-900 p-4">
        <h1 className="text-2xl font-semibold">Upload Floor Plan</h1>
        {canManageBuildings() && <p><Link className="font-medium text-cyan-300 underline" to={`${floorPlans}?view=buildings`}>
          Upload to a building level or add a combined drawing
        </Link></p>}
        {canUploadLegacyFloor() ? <FloorPlanUploadValidation onUpload={async (name, file) => {
          const uploaded = await BmsApi.UploadFloorPlan(tenantId, siteId, file, name);
          setUploadedId(uploaded.floorPlanId ?? uploaded.id ?? "");
          return "Floor plan uploaded.";
        }} /> : <p>Use a building level to upload a floor plan with your current role.</p>}
        {uploadedId && <Link className={actionClass} to={`${floorPlans}?floorPlanId=${encodeURIComponent(uploadedId)}`}>Open uploaded floor plan</Link>}
      </section>
    </main>
  );
}
