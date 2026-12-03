import { expect, it, vi } from "vitest";
import { BmsApi } from "./bms";
import { api } from "./http";

vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("@/keycloak", () => ({ keycloak: {} }));

it("uses the confirmed scoped lifecycle and historical-list endpoints", async () => {
  const scope = "/api/admin/tenants/tenant/sites/site/hvacs/hvac";
  const records = "/api/hvacs/query/tenant/sites/site/hvacs";

  await BmsApi.getHvacLifecycle("tenant", "site", "hvac");
  for (const action of ["deactivate", "reactivate", "decommission", "recommission"] as const) {
    await BmsApi.changeHvacLifecycle("tenant", "site", "hvac", action);
  }
  await BmsApi.getHvacsByTenantSite("tenant", "site");
  await BmsApi.getHvacsByTenantSite("tenant", "site", true);
  await BmsApi.getHvacDeletionEligibility("tenant", "site", "hvac");
  await BmsApi.deleteHvac("tenant", "site", "hvac");
  await BmsApi.deleteHvacs("tenant", "site", ["hvac", "other"]);
  await BmsApi.getHistoricalFloorPlanPlacements("tenant", "site", "plan");
  await BmsApi.deleteHvacPointMapping("tenant", "site", "hvac");

  expect(vi.mocked(api).mock.calls).toEqual([
    [`${scope}/lifecycle`, { handle403Redirect: false }],
    [`${scope}/lifecycle/deactivate`, { method: "POST", handle403Redirect: false }],
    [`${scope}/lifecycle/reactivate`, { method: "POST", handle403Redirect: false }],
    [`${scope}/lifecycle/decommission`, { method: "POST", handle403Redirect: false }],
    [`${scope}/lifecycle/recommission`, { method: "POST", handle403Redirect: false }],
    [records, { handle403Redirect: true }],
    [`${records}?includeDecommissioned=true`, { handle403Redirect: true }],
    [`${scope}/lifecycle/deletion-eligibility`, { handle403Redirect: false }],
    ["/api/tenants/deleteHvac/tenant/sites/site/hvacs/hvac", { method: "DELETE", handle403Redirect: false, expectedStatus: 204 }],
    ["/api/tenants/deleteHvacs/tenant/sites/site/hvacs/delete", {
      method: "POST", body: '{"hvacIds":["hvac","other"]}', handle403Redirect: false, expectedStatus: 204,
    }],
    ["/api/tenants/tenant/sites/site/floor-plans/plan/placements/historical", { handle403Redirect: false }],
    [`${scope}/point-mapping`, { method: "DELETE", handle403Redirect: false }],
  ]);
});
