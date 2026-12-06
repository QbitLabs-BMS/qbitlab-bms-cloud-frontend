import { Navigate, useParams } from "react-router-dom";

export default function UploadFloorPlanPage() {
  const { tenantId, siteId } = useParams<{ tenantId: string; siteId: string }>();
  if (!tenantId || !siteId) return <p role="alert">Select a site to upload drawings.</p>;
  return <Navigate replace to={`/admin/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}/building-workspace`} />;
}
