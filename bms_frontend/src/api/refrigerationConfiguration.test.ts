import { beforeEach, expect, it, vi } from "vitest";
import {
  loadRefrigerationEquipment,
  loadRefrigerationShelves,
  submitRefrigerationMutation,
  type RefrigerationEquipment,
  type RefrigerationShelf,
} from "./refrigeration";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./http", () => ({ api: request }));

const tenantId = "11111111-1111-1111-1111-111111111111";
const siteId = "22222222-2222-2222-2222-222222222222";
const equipmentId = "33333333-3333-3333-3333-333333333333";
const shelfId = "44444444-4444-4444-4444-444444444444";
const equipmentPath = `/api/tenants/${tenantId}/sites/${siteId}/refrigeration/equipment`;
const shelvesPath = `${equipmentPath}/${equipmentId}/shelves`;
const equipment: RefrigerationEquipment = {
  equipmentId, tenantId, siteId, displayName: "Cold store", category: "COLD_ROOM",
  lifecycleStatus: "INACTIVE", operatingMode: "PRODUCTION",
};
const shelf: RefrigerationShelf = {
  shelfId, equipmentId, displayName: "Storage bay", lifecycleStatus: "INACTIVE",
};

beforeEach(() => request.mockReset());

it("accepts absent, null, and valid partial configuration responses", async () => {
  request.mockResolvedValueOnce([
    equipment,
    { ...equipment, equipmentId: "55555555-5555-5555-5555-555555555555", physicalConfiguration: null },
    { ...equipment, equipmentId: "66666666-6666-6666-6666-666666666666", physicalConfiguration: {
      physicalModel: "CHEST", doorType: "TOP_LID", doorCount: 2, widthMm: 1200,
    } },
  ]).mockResolvedValueOnce([
    shelf,
    { ...shelf, shelfId: "77777777-7777-7777-7777-777777777777", storageConfiguration: null },
    { ...shelf, shelfId: "88888888-8888-8888-8888-888888888888", storageConfiguration: {
      storageKind: "RACK", rackGroup: "A", storagePosition: "1",
    } },
  ]);

  await expect(loadRefrigerationEquipment(tenantId, siteId, new AbortController().signal)).resolves.toHaveLength(3);
  await expect(loadRefrigerationShelves(tenantId, siteId, equipmentId, new AbortController().signal)).resolves.toHaveLength(3);
});

it.each([
  { physicalModel: "UNKNOWN" },
  { doorType: "UNKNOWN" },
  { doorCount: 1 },
  { physicalModel: "UPRIGHT_CABINET", doorType: "TOP_LID" },
  { widthMm: 0 },
  { heightMm: 50_001 },
  { depthMm: 1.5 },
])("rejects invalid physical configuration $physicalModel $doorType", async (physicalConfiguration) => {
  request.mockResolvedValue([{ ...equipment, physicalConfiguration }]);
  await expect(loadRefrigerationEquipment(tenantId, siteId, new AbortController().signal))
    .rejects.toThrow("Invalid refrigeration inventory response.");
});

it.each([
  { storageKind: "UNKNOWN" },
  { rackGroup: "" },
  { rackGroup: " A" },
  { storagePosition: " ".repeat(2) },
  { storagePosition: "x".repeat(101) },
])("rejects invalid storage configuration $storageKind $rackGroup", async (storageConfiguration) => {
  request.mockResolvedValue([{ ...shelf, storageConfiguration }]);
  await expect(loadRefrigerationShelves(tenantId, siteId, equipmentId, new AbortController().signal))
    .rejects.toThrow("Invalid refrigeration shelf inventory response.");
});

it("serializes replacement and all-null clearing and confirms the returned configuration", async () => {
  const replacement = { physicalModel: "CHEST" as const, doorType: "TOP_LID" as const, doorCount: 2 };
  request.mockResolvedValueOnce({ ...equipment, physicalConfiguration: replacement })
    .mockResolvedValueOnce({ ...shelf, storageConfiguration: null });

  await submitRefrigerationMutation(tenantId, siteId, {
    kind: "editEquipment", equipmentId, details: { displayName: equipment.displayName,
      category: equipment.category, physicalConfiguration: replacement },
  }, new AbortController().signal);
  await submitRefrigerationMutation(tenantId, siteId, {
    kind: "editShelf", equipmentId, shelfId, details: { displayName: shelf.displayName,
      storageConfiguration: { storageKind: null, rackGroup: null, storagePosition: null } },
  }, new AbortController().signal);

  expect(request.mock.calls.map(([path, options]) => [path, options.method, JSON.parse(options.body)])).toEqual([
    [`${equipmentPath}/${equipmentId}`, "PUT", { displayName: equipment.displayName,
      category: equipment.category, physicalConfiguration: replacement }],
    [`${shelvesPath}/${shelfId}`, "PUT", { displayName: shelf.displayName,
      storageConfiguration: { storageKind: null, rackGroup: null, storagePosition: null } }],
  ]);
});

it("rejects invalid outgoing configuration before making a request", async () => {
  await expect(submitRefrigerationMutation(tenantId, siteId, {
    kind: "editEquipment", equipmentId, details: { displayName: equipment.displayName,
      category: equipment.category, physicalConfiguration: { doorCount: 101 } },
  }, new AbortController().signal)).rejects.toThrow("Invalid refrigeration physical configuration.");
  expect(request).not.toHaveBeenCalled();
});
