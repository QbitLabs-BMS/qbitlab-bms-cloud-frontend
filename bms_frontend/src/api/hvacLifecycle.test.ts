import { expect, it, vi } from "vitest";
import { BmsApi } from "./bms";
import { api } from "./http";

vi.mock("./http", () => ({ api: vi.fn() }));
vi.mock("@/keycloak", () => ({ keycloak: {} }));

it("uses the confirmed scoped lifecycle and historical-list endpoints", async () => {
  const scope = "/api/admin/tenants/tenant/sites/site/hvacs/hvac";
  const records = "/api/hvacs/query/tenant/sites/site/hvacs";

  await BmsApi.getHvacLifecycle("tenant", "site", "hvac");
  for (const action of ["deactivate", "reactivate", "decommission"] as const) {
    await BmsApi.changeHvacLifecycle("tenant", "site", "hvac", action);
  }
  await BmsApi.getHvacsByTenantSite("tenant", "site");
  await BmsApi.getHvacsByTenantSite("tenant", "site", true);
  await BmsApi.deleteHvacPointMapping("tenant", "site", "hvac");

  expect(vi.mocked(api).mock.calls).toEqual([
    [`${scope}/lifecycle`, { handle403Redirect: false }],
    [`${scope}/lifecycle/deactivate`, { method: "POST", handle403Redirect: false }],
    [`${scope}/lifecycle/reactivate`, { method: "POST", handle403Redirect: false }],
    [`${scope}/lifecycle/decommission`, { method: "POST", handle403Redirect: false }],
    [records, { handle403Redirect: true }],
    [`${records}?includeDecommissioned=true`, { handle403Redirect: true }],
    [`${scope}/point-mapping`, { method: "DELETE", handle403Redirect: false }],
  ]);
});
