import type { FC } from "react";
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useNavigate,
} from "react-router-dom";
import { useEffect } from "react";

import { setNavigator } from "./utils/navigation";

import AppLayout from "./components/Layout/AppLayout";
import ProtectedRoute from "./components/Auth/ProtectedRoute";

import Hvac from "./components/Pages/Hvac";
import DashboardWrapper from "./components/Pages/DashboardWrapper";
import OnboardingPage from "./components/Pages/Onboarding/OnboardingPage";
import AccessDeniedPage from "./components/Pages/AccessDenied/AccessDeniedPage";

import ViewFloorPlan from "./components/FloorPlan/ViewFloorPlan";
import UploadFloorPlanPage from "./components/FloorPlan/UploadFloorPlanPage";

import UserViewFloorPlan from "./components/Buildings/FloorPlans/UserViewFloorPlan";
import UserViewTenants from "./components/Buildings/Tenants/UserViewTenants";
import UserViewSites from "./components/Buildings/Sites/UserViewSites";
import RefrigerationSitePage from "./components/Refrigeration/RefrigerationSitePage";
import {
  refrigerationRoles,
  refrigerationTenantsPath,
  useRefrigerationSession,
} from "./components/Refrigeration/refrigerationAccess";

import HvacDeviceMappingPage from "./components/DeviceMapping/HvacDeviceMappingPage";
import SiteHvacDetailsPage from "./components/ViewHvacDetails/SiteHvacDetailsPage";

import TenantsPage from "./components/Forms/UpdateTenants/TenantsPage";
import SitesPage from "./components/Forms/UpdateTenants/SitesPage";
import HvacsPages from "./components/Forms/UpdateTenants/HvacsPages";

import UserManagementPage from "./components/UserManagement/UserManagementPage";
import UpdateUserProfile from "./components/UserManagement/UpdateUserProfile";
import DeleteUserPage from "./components/UserManagement/DeleteUserPage";
import ViewUsersPage from "./components/UserManagement/ViewUsersPage";

import SimulatorHvacsRoute from "./components/Simulator/SimulatorHvacsRoute";
import RoleBasedDashboardPage from "./components/RoleBaseDashboard/RoleBasedDashboardPage";
import EdgeControllerSetupPage from "./components/Edge/EdgeControllerSetupPage";

import CommandAuditReportPage from "./components/Reports/CommandAuditReportPage";
import ComplianceEvidenceReportPage from "./components/Reports/ComplianceEvidenceReportPage";

import EnergyPowerDashboardPage from "./components/Energy/EnergyPowerDashboardPage";
import EnergyMeterMappingPage from "./components/Energy/EnergyMeterMappingPage";
import EnergyMeterPointMappingPage from "./components/Energy/EnergyMeterPointMappingPage";

import { HvacFaultMappingRoute } from "./components/HvacFaults/HvacFaultMappingRoute";
import { HvacFaultAlarmsRoute } from "./components/HvacFaults/HvacFaultAlarmsRoute";
import { ContinuousCommissioningRoute } from "./components/continuousCommissioning/ContinuousCommissioningRoute";

function RefrigerationSession() {
  const session = useRefrigerationSession();
  return session === null ? <Navigate to="/access-denied" replace /> : <Outlet key={session} />;
}

export const AppRoutes: FC = () => {
  const navigate = useNavigate();

  useEffect(() => {
    setNavigator(navigate);
  }, [navigate]);

  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />

      <Route
        path={refrigerationTenantsPath}
        element={
          <ProtectedRoute allowedRoles={refrigerationRoles}>
            <RefrigerationSession />
          </ProtectedRoute>
        }
      >
        <Route index element={<UserViewTenants refrigeration />} />
        <Route path=":tenantId/sites" element={<UserViewSites refrigeration />} />
        <Route path=":tenantId/sites/:siteId" element={<RefrigerationSitePage />} />
      </Route>

      {/* ================= USER / TECHNICIAN ROUTES ================= */}

      <Route
        path="/hvac"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "TECHNICIAN"]}
          >
            <Hvac />
          </ProtectedRoute>
        }
      />

      <Route
        path="/buildings/user/tenants"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "TECHNICIAN"]}
          >
            <UserViewTenants />
          </ProtectedRoute>
        }
      />

      <Route
        path="/user/tenants/:tenantId/sites"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "TECHNICIAN"]}
          >
            <UserViewSites />
          </ProtectedRoute>
        }
      />

      <Route
        path="/user/tenants/:tenantId/sites/:siteId/dashboard"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "TECHNICIAN"]}
          >
            <DashboardWrapper />
          </ProtectedRoute>
        }
      />

      <Route
        path="/buildings/user/tenants/:tenantId/sites/:siteId/building-workspace"
        element={<ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN", "TECHNICIAN"]}>
          <UserViewFloorPlan workspace />
        </ProtectedRoute>}
      />

      <Route
        path="/buildings/user/tenants/:tenantId/sites/:siteId/floor-plans/view"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "TECHNICIAN"]}
          >
            <UserViewFloorPlan />
          </ProtectedRoute>
        }
      />

      <Route
        path="/user/tenants/:tenantId/sites/:siteId/hvacs"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "TECHNICIAN"]}
          >
            <SiteHvacDetailsPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/user/tenants/:tenantId/sites/:siteId/energy"
        element={
          <ProtectedRoute
            allowedRoles={[
              "ADMIN",
              "BMS_ADMIN",
              "SITE_MANAGER",
              "TECHNICIAN",
            ]}
          >
            <EnergyPowerDashboardPage />
          </ProtectedRoute>
        }
      />

      {/* ================= ADMIN ROUTES ================= */}

      <Route
        path="/admin/update-tenant"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <TenantsPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/query/:tenantId/sites"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <SitesPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/query/:tenantId/sites/:siteId/hvacs"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN", "ROOT_ADMIN"]}>
            <HvacsPages />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/floor-plans/upload"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <UploadFloorPlanPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/building-workspace"
        element={<ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
          <ViewFloorPlan workspace />
        </ProtectedRoute>}
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/floor-plans/view"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <ViewFloorPlan />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/hvac-device-mapping"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN", "ROOT_ADMIN"]}>
            <HvacDeviceMappingPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/simulator-hvacs"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <SimulatorHvacsRoute />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/edge-controller"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN", "ROOT_ADMIN"]}>
            <EdgeControllerSetupPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/users"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <UserManagementPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/user-management/edit-user"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <UpdateUserProfile />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/user-management/delete-user"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <DeleteUserPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/user-management/view-users"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <ViewUsersPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/energy"
        element={
          <ProtectedRoute
            allowedRoles={[
              "ADMIN",
              "BMS_ADMIN",
              "SITE_MANAGER",
              "TECHNICIAN",
            ]}
          >
            <EnergyPowerDashboardPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/energy/mapping"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "SITE_MANAGER"]}
          >
            <EnergyMeterMappingPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/energy/meters/:energyMeterId/point-mapping"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "SITE_MANAGER"]}
          >
            <EnergyMeterPointMappingPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/onboarding"
        element={
          <ProtectedRoute allowedRoles={["ADMIN", "BMS_ADMIN"]}>
            <OnboardingPage />
          </ProtectedRoute>
        }
      />

      {/* ================= DASHBOARD ================= */}

      <Route
        path="/dashboard"
        element={
          <ProtectedRoute
            allowedRoles={[
              "ADMIN",
              "BMS_ADMIN",
              "SITE_MANAGER",
              "TECHNICIAN",
            ]}
          >
            <RoleBasedDashboardPage />
          </ProtectedRoute>
        }
      />

      {/* ================= REPORTS ================= */}

      <Route
        path="/reports/command-audit"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "SITE_MANAGER"]}
          >
            <CommandAuditReportPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/reports/command-audit"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "SITE_MANAGER"]}
          >
            <CommandAuditReportPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/reports/compliance-evidence"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "SITE_MANAGER"]}
          >
            <ComplianceEvidenceReportPage />
          </ProtectedRoute>
        }
      />

      <Route
        path="/admin/tenants/:tenantId/sites/:siteId/reports/compliance-evidence"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "SITE_MANAGER"]}
          >
            <ComplianceEvidenceReportPage />
          </ProtectedRoute>
        }
      />

      {/* ================= HVAC COMPONENT FAULT ROUTES ================= */}

      <Route
        path="/tenants/:tenantId/sites/:siteId/fault-alarms"
        element={
          <ProtectedRoute
            allowedRoles={[
              "ADMIN",
              "BMS_ADMIN",
              "SITE_MANAGER",
              "TECHNICIAN",
            ]}
          >
            <HvacFaultAlarmsRoute />
          </ProtectedRoute>
        }
      />

      <Route
        path="/tenants/:tenantId/sites/:siteId/hvacs/:hvacId/fault-alarms"
        element={
          <ProtectedRoute
            allowedRoles={[
              "ADMIN",
              "BMS_ADMIN",
              "SITE_MANAGER",
              "TECHNICIAN",
            ]}
          >
            <HvacFaultAlarmsRoute />
          </ProtectedRoute>
        }
      />

      <Route
        path="/tenants/:tenantId/sites/:siteId/hvacs/:hvacId/fault-mapping"
        element={
          <ProtectedRoute
            allowedRoles={["ADMIN", "BMS_ADMIN", "SITE_MANAGER"]}
          >
            <HvacFaultMappingRoute />
          </ProtectedRoute>
        }
      />

      {/* ================= FALLBACK ROUTES - KEEP LAST ================= */}

      <Route path="/access-denied" element={<AccessDeniedPage />} />

      <Route
        path="*"
        element={<Navigate to="/access-denied" replace />}
      />


      {/* ================= CONTINUOUS COMMISSIONING ROUTE ================= */}

      <Route
        path="/tenants/:tenantId/sites/:siteId/continuous-commissioning"
        element={
          <ProtectedRoute
            allowedRoles={[
              "ADMIN",
              "BMS_ADMIN",
              "SITE_MANAGER",
              "TECHNICIAN",
            ]}
          >
            <ContinuousCommissioningRoute />
          </ProtectedRoute>
        }
      />


    </Routes>
  );
};

const App: FC = () => (
  <BrowserRouter>
    <AppLayout>
      <AppRoutes />
    </AppLayout>
  </BrowserRouter>
);

export default App;
