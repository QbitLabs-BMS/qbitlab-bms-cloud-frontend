import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./http";
import { apiErrorMessage, tenantSiteManagementApi } from "./tenantSiteManagement";

vi.mock("./http", () => ({ api: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

describe("tenant/site management contract", () => {
  it("uses scoped lifecycle, module and deletion endpoints", async () => {
    vi.mocked(api).mockResolvedValue({});
    await tenantSiteManagementApi.setLifecycle({ tenantId: "t/a", siteId: "s b" }, "INACTIVE");
    await tenantSiteManagementApi.addModule({ tenantId: "t/a" }, "REFRIGERATION");
    await tenantSiteManagementApi.setModuleState({ tenantId: "t/a", siteId: "s b" }, "HVAC", "DISABLED");
    await tenantSiteManagementApi.getDeletionEligibility({ tenantId: "t/a", siteId: "s b" });
    await tenantSiteManagementApi.delete({ tenantId: "t/a", siteId: "s b" });

    expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual([
      "/api/tenants/t%2Fa/sites/s%20b/lifecycle",
      "/api/tenants/t%2Fa/modules/REFRIGERATION",
      "/api/tenants/t%2Fa/sites/s%20b/modules/HVAC/state",
      "/api/tenants/t%2Fa/sites/s%20b/deletion-eligibility",
      "/api/tenants/t%2Fa/sites/s%20b",
    ]);
    expect(vi.mocked(api).mock.calls[4][1]).toMatchObject({ method: "DELETE", expectedStatus: 204 });
  });

  it("distinguishes blockers, unavailability and authorization", () => {
    expect(apiErrorMessage({ status: 409, body: { blockerCodes: ["TENANT_HAS_SITES"] } }))
      .toContain("TENANT_HAS_SITES");
    expect(apiErrorMessage({ status: 503, body: { code: "REFRIGERATION_DATABASE_UNAVAILABLE" } }))
      .toContain("could not be verified");
    expect(apiErrorMessage({ status: 403 })).toContain("not authorized");
  });
});
