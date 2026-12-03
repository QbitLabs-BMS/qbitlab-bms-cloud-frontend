import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useParams } from "react-router-dom";
import HvacsPages from "@/components/Forms/UpdateTenants/HvacsPages";
import HvacWsTable from "@/components/ViewHvacDetails/HvacWsTable";
import SiteHvacDetailsPage from "@/components/ViewHvacDetails/SiteHvacDetailsPage";
import ViewFloorPlan from "@/components/FloorPlan/ViewFloorPlan";
import UserViewFloorPlan from "@/components/Buildings/FloorPlans/UserViewFloorPlan";
import Dashboard from "@/components/RoleBaseDashboard/RoleBasedDashboardPage";
import { keycloak } from "@/keycloak";
import "@/index.css";

const role = new URLSearchParams(location.search).get("role") ?? "BMS_ADMIN";
keycloak.authenticated = true;
keycloak.token = "disposable-lifecycle-fixture";
keycloak.updateToken = async () => false;
keycloak.isTokenExpired = () => false;
keycloak.hasRealmRole = candidate => candidate === role;

function Fixture() {
  const { tenantId, siteId } = useParams();
  return <>
    <section aria-label="Management"><HvacsPages /></section>
    <section aria-label="Live"><HvacWsTable tenantId={tenantId!} siteId={siteId!} edgeControllerId="fixture-edge" /></section>
    <section aria-label="Admin plan"><ViewFloorPlan /></section>
    <section aria-label="User plan"><UserViewFloorPlan /></section>
    <section aria-label="Dashboard"><Dashboard /></section>
  </>;
}

createRoot(document.getElementById("root")!).render(
  <BrowserRouter><Routes>
    <Route path="/fixture/:tenantId/:siteId" element={<Fixture />} />
    <Route path="/user/tenants/:tenantId/sites/:siteId/hvacs" element={<SiteHvacDetailsPage />} />
  </Routes></BrowserRouter>,
);
