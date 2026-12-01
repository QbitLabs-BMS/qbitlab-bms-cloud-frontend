import { expect, it, vi } from "vitest";

import { BmsApi } from "./bms";
import { api } from "./http";

vi.mock("./http", () => ({ api: vi.fn() }));

it("serializes only supplied placement attributes and preserves explicit nulls", async () => {
  const placement = {
    itemId: "hvac", itemType: "HVAC", itemName: "AHU", x: 20, y: 30, locked: false,
    heightMeters: null, widthMeters: 2.1, mountingMode: "FLOOR", wallId: null, wallModelRevisionId: null,
  } as const;
  const responseOnlyFields = { alignmentStatus: "CURRENT_SOURCE", wallReferenceStatus: "CURRENT" } as const;
  await BmsApi.saveFloorPlanPlacements("tenant", "site", "plan", [{ ...placement, ...responseOnlyFields }]);
  const [url, options] = vi.mocked(api).mock.calls[0];
  expect(url).toBe("/api/tenants/tenant/sites/site/floor-plans/plan/placements");
  expect(options?.method).toBe("PUT");
  expect(JSON.parse(options?.body as string)).toEqual([placement]);
});
