import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, type ComponentProps } from "react";
import { BmsApi } from "@/api/bms";
import { matchesSavedDraft } from "@/api/floorPlanModel";
import { BACKEND_URL } from "@/utils/config";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { projectEquipment, type EquipmentLayer } from "@/components/Equipment/equipmentPlacement";
import type { FloorPlanPlacement } from "../types/floorplan.types";
import UserViewFloorPlan from "@/components/Buildings/FloorPlans/UserViewFloorPlan";
import ViewFloorPlan from "../ViewFloorPlan";
import FloorPlanModelPanel from "./FloorPlanModelPanel";
import { applyGeometryRepairs } from "./geometryRepair";
import type FloorPlanGeometryEditor from "./FloorPlanGeometryEditor";
import type RegisteredPlan from "./RegisteredPlan";
import { decodeFloorPlanDraft, InvalidModelGeometryError, reopenGeometryReview, type BuildingScene, type FloorPlanDraft, type GeometryDocument, type SourcePoint } from "./geometry";
import { discardDraftCorrections, type FloorPlanModelReader, type ModelAudience } from "./useFloorPlanModel";

const viewedGeometry = vi.hoisted(() => vi.fn());
vi.mock("./BuildingModelViewer", () => ({
  default: ({ scene, equipment, onReturnToPlan }: { scene: BuildingScene; equipment?: EquipmentLayer; onReturnToPlan: () => void }) => {
    viewedGeometry(scene);
    return (
      <div>
        <output aria-label="Preview wall height">{scene.walls[0]?.size[1]}</output>
        {projectEquipment(scene, equipment).map((item) => (
          <output key={item.id} aria-label={item.name}>{item.subtype} {item.position.join(",")}</output>
        ))}
        <button type="button" onClick={onReturnToPlan}>Return to plan from viewer</button>
      </div>
    );
  },
}));

vi.mock("./FloorPlanGeometryEditor", () => ({
  default: ({ geometry, imageUrl, busy, manual, onChange, onVerification, undo, redo, repairTarget, repairIssues, repairBaseline,
    mountedWallIds, actions, feedback }:
    ComponentProps<typeof FloorPlanGeometryEditor>) => (
    <div>
      {actions}
      {feedback}
      <output aria-label="Editor wall height">{geometry.wallHeightMeters}</output>
      {manual && <>
        <output aria-label="Manual source URL">{imageUrl}</output>
        <output aria-label="Manual geometry counts">{geometry.buildingBoundary.polygon.length},{geometry.walls.length},{geometry.rooms.length}</output>
        <button type="button" onClick={() => onChange({
          ...geometry,
          buildingBoundary: testDraft.geometry.buildingBoundary,
          rooms: testDraft.geometry.rooms,
          walls: testDraft.geometry.walls,
        })}>Draw required geometry in test</button>
      </>}
      {repairTarget && <output aria-label="Located wall">{repairTarget.wallId}</output>}
      {repairTarget && <output aria-label="Repair wall ends">{JSON.stringify(geometry.walls.map(({ end }) => end))}</output>}
      <button type="button" onClick={() => {
        const result = applyGeometryRepairs(geometry, repairIssues?.filter(({ repair }) => repair) ?? [], repairBaseline, { mountedWallIds });
        if (result.geometry) onChange(result.geometry);
      }}>Apply repairs in test</button>
      <button type="button" disabled={!undo} onClick={undo}>Undo test edit</button>
      <button type="button" disabled={!redo} onClick={redo}>Redo test edit</button>
      <button type="button" onClick={() => onVerification(true)}>Verify source in test</button>
      <button type="button" disabled={busy} onClick={() => onChange(reopenGeometryReview(geometry, {
        ...geometry, wallHeightMeters: geometry.wallHeightMeters + 1,
      }))}>
        Make test correction
      </button>
      <button type="button" onClick={() => onChange(reviewedGeometry(geometry))}>Complete review in test</button>
    </div>
  ),
}));

const transport = vi.hoisted(() => vi.fn());
const sourceTransport = vi.hoisted(() => vi.fn());
const protectedImage = vi.hoisted(() => vi.fn());
const fixture = vi.hoisted(() => ({ admin: false, sourceVerified: true }));
vi.mock("./sourcePlanImage", async (importOriginal) => ({
  ...await importOriginal<typeof import("./sourcePlanImage")>(),
  originalSourceRaster: async () => new Blob(),
}));
vi.mock("@/utils/siteNavigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/utils/siteNavigation")>(),
  hasNavigationRole: (...roles: string[]) => fixture.admin && roles.includes("ADMIN"),
}));
vi.mock("./RegisteredPlan", () => ({
  default: function MockRegisteredPlan({ imageRef, onPick, onReady, children, fallback, resolvedImageUrl, verifiedRaster }: ComponentProps<typeof RegisteredPlan>) {
    const ready = fixture.sourceVerified && !!(resolvedImageUrl || verifiedRaster);
    useEffect(() => { onReady?.(ready); }, [onReady, ready]);
    return ready ? (
      <div>
        <img src="/raster.png" alt="Original floor plan" ref={imageRef} onClick={onPick} />
        {typeof children === "function" ? children(true) : children}
      </div>
    ) : fallback;
  },
}));
vi.mock("@/api/http", () => ({
  api: (path: string, options: unknown) => path.endsWith("/model/source") ? sourceTransport(path, options) : transport(path, options),
}));
vi.mock("@/api/bms", () => ({
  BmsApi: {
    getFloorPlansByTenantSite: vi.fn(async () => [{ floorPlanId: "c71a72f8-cb20-4c4e-80c6-6977abb387b7", name: "Office" }]),
    getHvacsByTenantSite: vi.fn(async () => []),
    getHvacFloorPlanDetails: vi.fn(async () => []),
    getFloorPlanPlacements: vi.fn(async () => []),
    saveFloorPlanPlacements: vi.fn(),
    getFloorPlanFileUrl: vi.fn(() => "/office.png"),
  },
}));
vi.mock("@/hooks/useProtectedImageUrl", () => ({
  useProtectedImageUrl: (url: string) => {
    protectedImage(url);
    return { resolvedImageUrl: "/office.png", imageLoadError: null, imageLoading: false };
  },
}));

const scope = { tenantId: "tenant", siteId: "site", floorPlanId: "plan-a" };
const scene: BuildingScene = {
  bounds: { center: [0, 0, 0], radius: 1 },
  floor: null,
  rooms: [],
  walls: [],
  frames: [],
  glazing: [],
  worldUnitsPerSourcePixel: 0.05,
  estimatedScale: true,
  reviewRequired: true,
};

function createReader() {
  return {
    requestGeneration: vi.fn<FloorPlanModelReader["requestGeneration"]>(),
    getStatus: vi.fn<FloorPlanModelReader["getStatus"]>(),
    getDraft: vi.fn<FloorPlanModelReader["getDraft"]>().mockResolvedValue(testDraft),
    getPublished: vi.fn<FloorPlanModelReader["getPublished"]>().mockResolvedValue(scene),
  };
}

function view(reader: FloorPlanModelReader, audience: ModelAudience, floorPlanId = scope.floorPlanId) {
  return (
    <FloorPlanModelPanel scope={{ ...scope, floorPlanId }} audience={audience} reader={reader}>
      <p>Existing floor plan</p>
    </FloorPlanModelPanel>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
});

afterEach(() => {
  cleanup();
  discardDraftCorrections(scope);
  discardDraftCorrections({ ...scope, floorPlanId: "plan-b" });
  discardDraftCorrections({ tenantId, siteId, floorPlanId });
  transport.mockReset();
  sourceTransport.mockReset();
  protectedImage.mockClear();
  fixture.admin = false;
  fixture.sourceVerified = true;
  viewedGeometry.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("floor plan model workflow", () => {
  it("requests generation from the admin view and automatically presents the completed draft", async () => {
    const reader = createReader();
    reader.getStatus.mockResolvedValueOnce({ state: "NOT_REQUESTED", sourceRevision: 1, recognitionEnabled: true, canGenerate: true });
    reader.requestGeneration.mockResolvedValueOnce({ state: "DRAFT", sourceRevision: 1, recognitionEnabled: true, canGenerate: false });
    render(view(reader, "admin"));

    expect(screen.getByText("Existing floor plan")).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "Generate 3D Model" }));
    expect(await screen.findByText("Manual review required.")).toBeVisible();
    expect(screen.getByText("Uncalibrated scale. Estimated preview proportions.")).toBeVisible();
    expect(reader.requestGeneration).toHaveBeenCalledExactlyOnceWith(scope, expect.anything());
    expect(reader.getDraft).toHaveBeenCalledExactlyOnceWith(scope, expect.anything(), 1);
    expect(reader.getPublished).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: "Return to plan from viewer" }));
    expect(screen.getByText("Existing floor plan")).toBeVisible();
  });

  it.each([true, false])("labels opening estimates according to the scale (estimated: %s)", async (estimatedScale) => {
    const reader = createReader();
    reader.getPublished.mockResolvedValueOnce({
      ...scene,
      estimatedScale,
      frames: [{ position: [1, 1, 1], size: [1, 1, 1], rotationY: 0 }],
    });
    render(view(reader, "published"));
    const openModel = screen.getByRole("button", { name: "3D Model" });
    await waitFor(() => expect(openModel).toBeEnabled());
    fireEvent.click(openModel);

    if (estimatedScale) {
      expect(screen.getByText("Uncalibrated scale. Estimated preview proportions.")).toBeVisible();
      expect(screen.getByText("Opening heights are estimated.")).toBeVisible();
      expect(screen.queryByText(/2\.05 m/)).toBeNull();
    } else {
      expect(screen.getByText("Calibrated plan scale.")).toBeVisible();
      expect(screen.getByText(/Display estimates are up to 2\.05 m/)).toBeVisible();
    }
  });

  it("uses only published models on the user page and preserves 2D if none exists", async () => {
    const reader = createReader();
    reader.getPublished.mockRejectedValue({ status: 404 });
    render(view(reader, "published"));

    expect(await screen.findByText(/No published 3D model is available/)).toBeVisible();
    expect(screen.getByText("Existing floor plan")).toBeVisible();
    expect(screen.getByRole("button", { name: "3D Model" })).toBeDisabled();
    expect(reader.getPublished).toHaveBeenCalledExactlyOnceWith(scope, expect.anything());
    expect(reader.getDraft).not.toHaveBeenCalled();
    expect(reader.getStatus).not.toHaveBeenCalled();
    expect(reader.requestGeneration).not.toHaveBeenCalled();
  });

  it("aborts an earlier draft when the scope changes and ignores its late response", async () => {
    const reader = createReader();
    let completeOld!: (result: FloorPlanDraft) => void;
    reader.getStatus
      .mockResolvedValueOnce({ state: "DRAFT", sourceRevision: 1, recognitionEnabled: true, canGenerate: false })
      .mockResolvedValueOnce({ state: "FAILED", sourceRevision: 1, recognitionEnabled: true, canGenerate: true });
    reader.getDraft.mockReturnValueOnce(new Promise((resolve) => { completeOld = resolve; }));
    const { rerender } = render(view(reader, "admin"));
    await waitFor(() => expect(reader.getDraft).toHaveBeenCalled());
    const signal = reader.getDraft.mock.calls[0][1];

    rerender(view(reader, "admin", "plan-b"));
    expect(await screen.findByRole("button", { name: "Retry 3D Generation" })).toBeEnabled();
    expect(signal.aborted).toBe(true);
    await act(async () => { completeOld(testDraft); });
    expect(screen.getByRole("button", { name: "3D Draft" })).toBeDisabled();
  });

  it("stops polling after a terminal result and cancels a queued timer on unmount", async () => {
    vi.useFakeTimers();
    const reader = createReader();
    reader.getStatus
      .mockResolvedValueOnce({ state: "QUEUED", sourceRevision: 1, recognitionEnabled: true, canGenerate: false })
      .mockResolvedValueOnce({ state: "UNSUITABLE", sourceRevision: 1, recognitionEnabled: true, canGenerate: false })
      .mockResolvedValueOnce({ state: "PROCESSING", sourceRevision: 1, recognitionEnabled: true, canGenerate: false });
    const { rerender, unmount } = render(view(reader, "admin"));
    await act(async () => {});
    expect(screen.getByText("3D generation queued.")).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText(/unsuitable for automatic/)).toBeVisible();
    expect(reader.getStatus).toHaveBeenCalledTimes(2);

    rerender(view(reader, "admin", "plan-b"));
    await act(async () => {});
    expect(screen.getByText("Generating 3D model.")).toBeVisible();
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reader.getStatus).toHaveBeenCalledTimes(3);
  });

  it("continues polling a long-running job until a terminal result", async () => {
    vi.useFakeTimers();
    const reader = createReader();
    reader.getStatus.mockResolvedValue({ state: "PROCESSING", sourceRevision: 1, recognitionEnabled: true, canGenerate: false });
    render(view(reader, "admin"));
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    const callsAfterTwoMinutes = reader.getStatus.mock.calls.length;
    reader.getStatus.mockRejectedValueOnce(new Error("Network unavailable"));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reader.getStatus.mock.calls.length).toBeGreaterThan(callsAfterTwoMinutes);

    reader.getStatus.mockResolvedValue({ state: "FAILED", sourceRevision: 1, recognitionEnabled: true, canGenerate: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByRole("button", { name: "Retry 3D Generation" })).toBeEnabled();
    expect(reader.requestGeneration).not.toHaveBeenCalled();
  });
});

const tenantId = "00000000-0000-4000-8000-000000000001";
const siteId = "00000000-0000-4000-8000-000000000002";
const floorPlanId = "c71a72f8-cb20-4c4e-80c6-6977abb387b7";
const modelPath = `/api/tenants/${tenantId}/sites/${siteId}/floor-plans/${floorPlanId}/model`;
const square = [[0, 0], [100, 0], [100, 100], [0, 100]];
const sha256 = "a".repeat(64);
const modelPayload = {
  revisionId: "00000000-0000-4000-8000-000000000003",
  revisionNo: 1,
  sourceRevision: 1,
  sourceSha256: sha256,
  geometry: {
    schemaVersion: "1.0",
    source: {
      revision: 1, sha256, width: 100, height: 100,
      coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" },
    },
    scale: { calibrated: false, metersPerPixel: null },
    wallHeightMeters: 3,
    buildingBoundary: { polygon: square },
    walls: [{ id: "w1", start: [0, 0], end: [100, 0], thicknessPx: 2, uncertain: true, detectorEvidence: { support: 0.75 } }],
    suitability: { manualReview: true, classification: "architectural_candidate" },
    rooms: [{ id: "office", polygon: square }],
    doors: [],
    windows: [],
  },
};

const testDraft = { ...decodeFloorPlanDraft(modelPayload), scene };
const missing = { status: 404 };
const originalFileUrl = modelPath.replace(/\/model$/, "/original-file");
const registeredSource = {
  floorPlanId, sourceRevision: 1, sha256, width: 100, height: 100,
  coordinateFrame: testDraft.geometry.source.coordinateFrame,
  originalFileUrl, parentDrawingId: null, parentSourceRevision: null, parentSourceSha256: null, crop: null,
};

function reviewedGeometry(geometry: GeometryDocument): GeometryDocument {
  const confirm = <T extends object>(item: T) => ({ ...item, uncertain: false, manualReview: false });
  return {
    ...geometry,
    buildingBoundary: confirm(geometry.buildingBoundary),
    walls: geometry.walls.map(confirm),
    rooms: geometry.rooms.map(confirm),
    doors: geometry.doors.map(confirm),
    windows: geometry.windows.map(confirm),
    suitability: confirm(geometry.suitability ?? {}),
    reviewConfirmed: true,
  };
}

function openFloorPlan(audience: ModelAudience, source = registeredSource) {
  sourceTransport.mockImplementation(async () => source);
  return render(
    <MemoryRouter initialEntries={[`/floor/${tenantId}/${siteId}`]}>
      <Routes>
        <Route path="/floor/:tenantId/:siteId" element={audience === "admin" ? <ViewFloorPlan /> : <UserViewFloorPlan />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("floor-plan page model requests", () => {
  it("sends a bodyless generation request and decodes the resulting admin draft", async () => {
    const status = { floorPlanId, sourceRevision: 1, recognitionEnabled: true };
    transport
      .mockResolvedValueOnce({ ...status, state: "NOT_REQUESTED" })
      .mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ ...status, state: "DRAFT", jobSourceRevision: 1, attempts: 1, error: null })
      .mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing);
    openFloorPlan("admin");

    await screen.findByText("3D generation has not been requested.", undefined, { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Generate 3D Model" }));
    expect(await screen.findByText("Manual review required.")).toBeVisible();
    expect(transport.mock.calls.map(([path]) => path)).toEqual(
      ["/status", "/draft", "/published", "/generations", "/draft", "/published"].map((suffix) => modelPath + suffix),
    );
    expect(transport.mock.calls[3][1]).toMatchObject({ method: "POST", handle403Redirect: false });
    expect(transport.mock.calls[3][1]).not.toHaveProperty("body");
  });

  it("loads registered source and only published geometry from the user floor-plan page", async () => {
    transport.mockResolvedValueOnce({ ...modelPayload, geometry: reviewedGeometry(testDraft.geometry) });
    openFloorPlan("published");

    expect(await screen.findByRole("img", { name: "Original floor plan" })).toBeVisible();
    const openModel = screen.getByRole("button", { name: "3D Model" });
    await waitFor(() => expect(openModel).toBeEnabled());
    fireEvent.click(openModel);
    expect(await screen.findByText(/Uncalibrated scale/)).toBeVisible();
    expect(transport.mock.calls.map(([path]) => path)).toEqual([modelPath + "/published"]);
    expect(sourceTransport).toHaveBeenCalledExactlyOnceWith(modelPath + "/source", expect.anything());
    expect(protectedImage).toHaveBeenCalledWith(BACKEND_URL + originalFileUrl);
    expect(screen.queryByRole("button", { name: /draft|generation/i })).toBeNull();
  });

  const legacy: FloorPlanPlacement = {
    itemId: "legacy", itemType: "HVAC", itemName: "Legacy cassette", x: 12, y: 34, locked: false,
    coordinateFrame: "LEGACY_WRAPPER_PERCENT", alignmentStatus: "UNVERIFIED_LEGACY",
    rotationDegrees: 90, mountingElevationMeters: 2.4,
  };
  const hvac = { hvacId: legacy.itemId, hvacName: legacy.itemName, visualEquipmentSubtype: "CEILING_CASSETTE" as const };

  it("shows one primary plan in Buildings and lists the historical equipment in the sidebar", async () => {
    transport.mockResolvedValueOnce({ ...modelPayload, geometry: reviewedGeometry(testDraft.geometry) });
    vi.mocked(BmsApi.getFloorPlanPlacements).mockResolvedValueOnce([legacy]);
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValueOnce([hvac]);
    openFloorPlan("published");

    expect(await screen.findByRole("img", { name: "Original floor plan" })).toBeVisible();
    expect(screen.getAllByAltText(/floor plan/i)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Align equipment/ })).toBeNull();
    expect(screen.queryByText("Legacy placement reference")).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Equipment sidebar" })).toHaveTextContent(legacy.itemName);
    expect(screen.getByText(/12.0% · Y: 34.0% · Unlocked · 90° · 2.4 m/)).toBeVisible();
  });

  it("uses only the wrapper when raster verification fails", async () => {
    fixture.sourceVerified = false;
    transport.mockResolvedValueOnce({ ...modelPayload, geometry: reviewedGeometry(testDraft.geometry) });
    vi.mocked(BmsApi.getFloorPlanPlacements).mockResolvedValueOnce([legacy]);
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValueOnce([hvac]);
    openFloorPlan("published");

    await waitFor(() => expect(screen.getByRole("button", { name: "3D Model" })).toBeEnabled());
    expect(screen.getAllByRole("img", { name: "Floor plan" })).toHaveLength(1);
    expect(screen.queryByText("Legacy placement reference")).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Equipment sidebar" })).toHaveTextContent(legacy.itemName);
  });

  it("shows equipment in the 3D draft after the administrator saves a confirmed alignment", async () => {
    fixture.admin = true;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(BmsApi.getFloorPlanPlacements).mockResolvedValueOnce([legacy]);
    vi.mocked(BmsApi.getHvacsByTenantSite).mockResolvedValueOnce([hvac]);
    vi.mocked(BmsApi.saveFloorPlanPlacements).mockImplementationOnce(async (_tenant, _site, _plan, requested) =>
      requested.map((item) => ({ ...item, alignmentStatus: "CURRENT_SOURCE", rotationDegrees: 90, mountingElevationMeters: 2.4 })));
    transport
      .mockResolvedValueOnce({ floorPlanId, sourceRevision: 1, state: "DRAFT", recognitionEnabled: true })
      .mockResolvedValueOnce(modelPayload)
      .mockRejectedValueOnce(missing);
    openFloorPlan("admin");

    const preview = await screen.findByRole("button", { name: "3D Draft" });
    await screen.findByRole("img", { name: "Original floor plan" });
    fireEvent.click(preview);
    expect(await screen.findByRole("button", { name: "Return to plan from viewer" })).toBeVisible();
    expect(screen.queryByLabelText(legacy.itemName)).toBeNull();
    expect(screen.queryByAltText(/floor plan/i)).not.toBeInTheDocument();
    expect(screen.getByText("Unaligned equipment: 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Return to plan from viewer" }));

    const image = await screen.findByRole("img", { name: "Original floor plan" });
    vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
    fireEvent.click(screen.getByRole("button", { name: `Align equipment: ${legacy.itemName}` }));
    fireEvent.click(image, { clientX: 200, clientY: 150 });
    fireEvent.click(screen.getByRole("button", { name: "Save and Lock" }));
    await screen.findByText("Unaligned equipment: 0");
    expect(BmsApi.saveFloorPlanPlacements).toHaveBeenCalledExactlyOnceWith(tenantId, siteId, floorPlanId, [
      expect.objectContaining({ itemId: legacy.itemId, x: 50, y: 50, locked: true, alignmentConfirmed: true }),
    ]);
    fireEvent.click(preview);
    expect(await screen.findByLabelText(legacy.itemName)).toHaveTextContent(/CEILING_CASSETTE .*?,2\.4,/);
    expect(transport.mock.calls.map(([path]) => path)).toEqual(["/status", "/draft", "/published"].map((suffix) => modelPath + suffix));
  });

  it("preserves the user 2D view if the published model is missing", async () => {
    transport.mockRejectedValueOnce({ status: 404 });
    openFloorPlan("published");

    expect(await screen.findByText(/No published 3D model is available/)).toBeVisible();
    expect(await screen.findByRole("img", { name: "Original floor plan" })).toBeVisible();
    expect(screen.queryByText(/no registered source image/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create Manual Model" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Regenerate 3D Model" })).not.toBeInTheDocument();
    expect(transport.mock.calls.map(([path]) => path)).toEqual([modelPath + "/published"]);
  });

  it("shows disabled recognition without offering generation", async () => {
    transport.mockResolvedValueOnce({ floorPlanId, sourceRevision: 1, recognitionEnabled: false, state: "NOT_REQUESTED" })
      .mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);
    openFloorPlan("admin");

    expect(await screen.findByText(/recognition is disabled/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Generate 3D Model" })).toBeNull();
    expect(transport.mock.calls.map(([path]) => path)).toEqual(["/status", "/draft", "/published"].map((suffix) => modelPath + suffix));
  });
});

describe("recognition recovery", () => {
  const status = { floorPlanId, sourceRevision: 1, recognitionEnabled: true };
  const unsuitable = {
    ...status, state: "UNSUITABLE", attempts: 1, jobSourceRevision: 1, error: "Insufficient architectural evidence",
    findings: [{
      code: "INSUFFICIENT_ARCHITECTURAL_EVIDENCE",
      message: "Insufficient architectural evidence",
      guidance: "Review the crop or model supported geometry manually.",
    }],
  };

  it("shows a verified original while model status is still pending", async () => {
    transport.mockImplementation(() => new Promise(() => {}));
    openFloorPlan("admin");
    expect(await screen.findByRole("img", { name: "Original floor plan" })).toBeVisible();
    expect(screen.getByText("Checking for a 3D model…")).toBeVisible();
    expect(screen.queryByText(/no registered source image/i)).not.toBeInTheDocument();
  });

  it("renders UNSUITABLE findings and regenerates a cropped floor once through queued and processing to a draft", async () => {
    vi.useFakeTimers();
    let accept!: (value: unknown) => void;
    transport.mockResolvedValueOnce(unsuitable).mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
      .mockImplementationOnce(() => new Promise((resolve) => { accept = resolve; }))
      .mockResolvedValueOnce({ ...status, state: "PROCESSING" })
      .mockResolvedValueOnce({ ...status, state: "DRAFT" })
      .mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing);
    openFloorPlan("admin");
    sourceTransport.mockResolvedValue({
      ...registeredSource, parentDrawingId: "00000000-0000-4000-8000-000000000008",
      parentSourceRevision: 6, parentSourceSha256: "c".repeat(64), crop: { x: 140, y: 260, width: 100, height: 100 },
    });
    await act(async () => {});
    expect(screen.getByText(/unsuitable for automatic/)).toBeVisible();
    expect(screen.getByRole("list", { name: "Recognition findings" })).toHaveTextContent(
      "Insufficient architectural evidence (INSUFFICIENT_ARCHITECTURAL_EVIDENCE). Review the crop or model supported geometry manually.",
    );
    const regenerate = screen.getByRole("button", { name: "Regenerate 3D Model" });
    act(() => { regenerate.click(); regenerate.click(); });
    expect(transport.mock.calls.filter(([path]) => path.endsWith("/regenerate"))).toHaveLength(1);
    expect(transport).toHaveBeenCalledWith(modelPath + "/generations/regenerate", expect.objectContaining({
      method: "POST", body: JSON.stringify({ expectedSourceRevision: 1, expectedSourceSha256: sha256 }),
    }));
    await act(async () => { accept({ ...status, state: "QUEUED" }); });
    expect(screen.getByText("3D generation queued.")).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByText("Generating 3D model.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Create Manual Model" })).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByText("3D draft ready for review.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Publish model" })).toBeDisabled();
  });

  it("refreshes source and status after a regeneration conflict and uses the new source only on explicit retry", async () => {
    const updatedHash = "b".repeat(64);
    const updatedStatus = { ...status, sourceRevision: 2, state: "FAILED" };
    transport.mockResolvedValueOnce({ ...status, state: "FAILED" }).mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
      .mockRejectedValueOnce({ status: 409 }).mockResolvedValueOnce(updatedStatus)
      .mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ ...updatedStatus, state: "QUEUED" });
    openFloorPlan("admin");
    sourceTransport.mockResolvedValueOnce(registeredSource)
      .mockResolvedValue({ ...registeredSource, sourceRevision: 2, sha256: updatedHash });
    const action = { name: "Regenerate 3D Model" };
    const firstAttempt = await screen.findByRole("button", action);
    fireEvent.click(firstAttempt);
    expect(await screen.findByText(/source or generation state changed/)).toBeVisible();
    await waitFor(() => expect(sourceTransport).toHaveBeenCalledTimes(2));
    expect(transport.mock.calls.filter(([path]) => path.endsWith("/regenerate"))).toHaveLength(1);
    const retry = await screen.findByRole("button", action);
    await act(async () => { fireEvent.click(retry); });
    expect(transport).toHaveBeenLastCalledWith(modelPath + "/generations/regenerate", expect.objectContaining({
      body: JSON.stringify({ expectedSourceRevision: 2, expectedSourceSha256: updatedHash }),
    }));
  });

  it("creates an unreviewed manual draft using the crop's own verified coordinates", async () => {
    const crop = { x: 450, y: 600, width: 120, height: 100 };
    const croppedSource = { ...registeredSource, width: 120, crop, parentDrawingId: floorPlanId,
      parentSourceRevision: 8, parentSourceSha256: "b".repeat(64) };
    transport.mockImplementation(async (path: string, options: { body?: string }) => {
      if (path.endsWith("/status")) return unsuitable;
      if (path.endsWith("/drafts/manual")) {
        const { geometry } = JSON.parse(options.body!);
        return { ...modelPayload, geometry };
      }
      throw missing;
    });
    openFloorPlan("admin");
    sourceTransport.mockResolvedValue(croppedSource);
    fireEvent.click(await screen.findByRole("button", { name: "Create Manual Model" }));
    expect(screen.getByLabelText("Manual geometry counts")).toHaveTextContent("0,0,0");
    expect(screen.getByLabelText("Manual source URL")).toHaveTextContent(BACKEND_URL + originalFileUrl);
    const save = screen.getByRole("button", { name: "Save manual draft" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Draw required geometry in test" }));
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Verify source in test" }));
    act(() => { save.click(); save.click(); });
    expect(await screen.findByText(/Manual draft saved/)).toBeVisible();
    const writes = transport.mock.calls.filter(([path]) => path.endsWith("/drafts/manual"));
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0][1].body)).toMatchObject({
      expectedSourceRevision: 1, expectedSourceSha256: sha256, expectedLatestRevisionNo: 0,
      geometry: { schemaVersion: "1.0", reviewConfirmed: false, source: { revision: 1, sha256, width: 120, height: 100 },
        buildingBoundary: { polygon: square } },
    });
    expect(screen.getByRole("button", { name: "Publish model" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit geometry" })).toBeEnabled();
  });

  it("refreshes after a manual draft conflict and prevents submitting the old drawing", async () => {
    transport.mockResolvedValueOnce(unsuitable).mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce({ ...status, state: "DRAFT" }).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing);
    openFloorPlan("admin");
    fireEvent.click(await screen.findByRole("button", { name: "Create Manual Model" }));
    fireEvent.click(screen.getByRole("button", { name: "Draw required geometry in test" }));
    fireEvent.click(screen.getByRole("button", { name: "Verify source in test" }));
    const save = screen.getByRole("button", { name: "Save manual draft" });
    fireEvent.click(save);
    expect(await screen.findByText(/source, generation job, or model revision changed/)).toBeVisible();
    expect(await screen.findByText("3D draft ready for review.")).toBeVisible();
    expect(save).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit geometry" })).toBeEnabled();
    expect(transport.mock.calls.filter(([path]) => path.endsWith("/drafts/manual"))).toHaveLength(1);
  });

  it("aborts an old source read and ignores its response after switching floor and site", async () => {
    const reader = {
      ...createReader(),
      getSource: vi.fn<NonNullable<FloorPlanModelReader["getSource"]>>(),
    };
    let completeFirst!: (source: Awaited<ReturnType<typeof reader.getSource>>) => void;
    const first = { originalFileUrl: "/first", geometrySource: testDraft.geometry.source,
      parentDrawingId: null, parentSourceRevision: null, parentSourceSha256: null, crop: null };
    reader.getSource.mockImplementationOnce(() => new Promise((resolve) => { completeFirst = resolve; }))
      .mockResolvedValue({ ...first, originalFileUrl: "/second", geometrySource: { ...first.geometrySource, width: 140 } });
    function plan(siteId: string, floorPlanId: string) {
      return <FloorPlanModelPanel audience="published" reader={reader} scope={{ ...scope, siteId, floorPlanId }}>
        {(source, _published, url) => <output>{url} {source?.width}</output>}
      </FloorPlanModelPanel>;
    }
    const { rerender } = render(plan("site-a", "plan-a"));
    await waitFor(() => expect(reader.getSource).toHaveBeenCalledTimes(1));
    const oldSignal = reader.getSource.mock.calls[0][1];
    rerender(plan("site-b", "plan-b"));
    expect(await screen.findByText("/second 140")).toBeVisible();
    expect(oldSignal.aborted).toBe(true);
    await act(async () => { completeFirst(first); });
    expect(screen.queryByText("/first 100")).not.toBeInTheDocument();
    expect(screen.getByText("/second 140")).toBeVisible();
  });
});


describe("admin geometry correction", () => {
  const status = { floorPlanId, sourceRevision: 1, recognitionEnabled: true, state: "DRAFT" };
  function changeDraft() {
    fireEvent.click(screen.getByRole("button", { name: "Verify source in test" }));
    fireEvent.click(screen.getByRole("button", { name: "Make test correction" }));
  }

  const successorId = "00000000-0000-4000-8000-000000000004";
  const successor = { ...modelPayload, revisionId: successorId, revisionNo: 2, geometry: reviewedGeometry(testDraft.geometry) };

  async function saveReviewedDraft() {
    const page = openFloorPlan("admin");
    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    fireEvent.click(screen.getByRole("button", { name: "Verify source in test" }));
    fireEvent.click(screen.getByRole("button", { name: "Complete review in test" }));
    fireEvent.click(screen.getByRole("button", { name: "Save reviewed draft" }));
    return page;
  }

  function putCount() {
    return transport.mock.calls.filter(([, options]) => options?.method === "PUT").length;
  }

  const diningStart: SourcePoint = [45, 316];
  const diningEnd: SourcePoint = [45.4, 411.5];
  const diningWidth = 95.50083769266111;
  const storedDiningWidth = 95.50083769266112;
  const savedRevisionId = "f9c82773-dabd-43bf-b00c-1a25e4b12b53";

  function draftWithWindow(start: SourcePoint, end: SourcePoint, widthPx: number) {
    const vertical = Math.abs(end[1] - start[1]) > Math.abs(end[0] - start[0]);
    const geometry: GeometryDocument = {
      ...testDraft.geometry,
      source: { ...testDraft.geometry.source, width: 1600, height: 500 },
      walls: [
        { id: "before", start: vertical ? [start[0], start[1] - 20] : [start[0] - 20, start[1]], end: start, thicknessPx: 6.5 },
        { id: "after", start: end, end: vertical ? [end[0], end[1] + 20] : [end[0] + 20, end[1]], thicknessPx: 6.5 },
      ],
      windows: [{ id: "da9ee658-dfb7-4e7c-9599-7927575eb61f", start, end, widthPx, wallRefs: ["before", "after"], placementMode: "ALIGNED_GAP" }],
    };
    return { ...modelPayload, revisionNo: 4, geometry };
  }

  it.each([
    { name: "the dining-room PUT", start: diningStart, end: diningEnd,
      submittedWidth: diningWidth, storedWidth: storedDiningWidth, timeout: false },
    { name: "the reproduced MySQL drift after a timeout", start: [50, 20] as SourcePoint, end: [1490.2757264685285, 20] as SourcePoint,
      submittedWidth: 1440.2757264685285, storedWidth: 1440.2757264685283, timeout: true },
  ])("adopts $name and saves again without refreshing or replaying the first write", async ({ start, end, submittedWidth, storedWidth, timeout }) => {
    expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBe(submittedWidth);
    const initial = draftWithWindow(start, end, submittedWidth);
    let persisted = initial;
    transport.mockImplementation(async (path: string, options: { method: string; body: string }) => {
      if (path === `${modelPath}/status`) return status;
      if (path === `${modelPath}/draft`) return persisted;
      if (path === `${modelPath}/published`) throw missing;
      expect(options.method).toBe("PUT");
      expect(path).toBe(`${modelPath}/drafts/${persisted.revisionId}`);
      const { expectedRevisionNo, geometry } = JSON.parse(options.body) as { expectedRevisionNo: number; geometry: GeometryDocument };
      expect(expectedRevisionNo).toBe(persisted.revisionNo);
      expect(geometry.windows[0]).toMatchObject({
        widthPx: expectedRevisionNo === 4 ? submittedWidth : storedWidth,
        placementMode: "ALIGNED_GAP", wallRefs: ["before", "after"],
      });
      persisted = {
        ...persisted, revisionNo: expectedRevisionNo + 1,
        revisionId: expectedRevisionNo === 4 ? savedRevisionId : successorId,
        geometry: { ...geometry, windows: [{ ...geometry.windows[0], widthPx: storedWidth }] },
      };
      if (expectedRevisionNo === 4 && timeout) throw new DOMException("Timed out", "TimeoutError");
      return persisted;
    });
    openFloorPlan("admin", { ...registeredSource, width: 1600, height: 500 });
    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    changeDraft();
    const save = () => fireEvent.click(screen.getByRole("button", { name: "Save corrected draft" }));
    save();
    expect(await screen.findByText(/Draft revision 5 saved/)).toBeVisible();
    expect(putCount()).toBe(1);
    expect(transport.mock.calls.filter(([path]) => path === `${modelPath}/draft`)).toHaveLength(timeout ? 2 : 1);
    const edit = screen.getByRole("button", { name: "Make test correction" });
    expect(edit).toBeEnabled();
    fireEvent.click(edit);
    save();
    expect(await screen.findByText(/Draft revision 6 saved/)).toBeVisible();
    expect(putCount()).toBe(2);
  });

  it("allows one step for a fractional window width and compares other fields exactly", () => {
    const initial = draftWithWindow(diningStart, diningEnd, diningWidth);
    const base = decodeFloorPlanDraft(initial);
    const stored = { ...base.geometry.windows[0], widthPx: storedDiningWidth };
    const saved = decodeFloorPlanDraft({
      ...initial, revisionNo: 5, revisionId: savedRevisionId, geometry: { ...initial.geometry, windows: [stored] },
    });
    expect(matchesSavedDraft(saved, base, base.geometry)).toBe(true);
    for (const window of [
      { ...stored, widthPx: 95.50083769266114 },
      { ...stored, id: "another-window" },
      { ...stored, start: [45.00000000000001, 316] },
      { ...stored, wallRefs: ["after", "before"] },
      { ...stored, placementMode: undefined },
      { ...stored, placementMode: "CORNER_GAP" },
      { ...stored, manualReview: true },
    ] satisfies GeometryDocument["windows"]) {
      expect(matchesSavedDraft({ ...saved, geometry: { ...saved.geometry, windows: [window] } }, base, base.geometry)).toBe(false);
    }
    expect(matchesSavedDraft({ ...saved, revisionId: base.revisionId }, base, base.geometry)).toBe(false);
    expect(matchesSavedDraft({ ...saved, geometry: { ...saved.geometry, windows: [] } }, base, base.geometry)).toBe(false);
    expect(matchesSavedDraft({ ...saved, geometryReadOnly: true }, base, base.geometry)).toBe(false);
  });

  it("automatically verifies a committed save after timeout without replaying the PUT", async () => {
    const reordered = JSON.parse(JSON.stringify(successor, (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse()) : value));
    let completeRead!: (value: typeof status) => void;
    const checking = new Promise<typeof status>((resolve) => { completeRead = resolve; });
    transport.mockResolvedValueOnce(status).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing)
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"))
      .mockReturnValueOnce(checking).mockResolvedValueOnce(reordered).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ ...successor, revisionId: "00000000-0000-4000-8000-000000000005", revisionNo: 3,
        geometry: reopenGeometryReview(successor.geometry, { ...successor.geometry, wallHeightMeters: 4 }) });
    await saveReviewedDraft();
    expect(await screen.findByText(/Checking the save outcome against the server/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    const edit = screen.getByRole("button", { name: "Make test correction" });
    expect(edit).toBeDisabled();
    const publish = screen.getByRole("button", { name: "Publish model" });
    expect(publish).toBeDisabled();
    expect(putCount()).toBe(1);
    await act(async () => completeRead(status));
    expect(await screen.findByText("Draft revision 2 saved. Ready to publish.")).toBeVisible();
    expect(publish).toBeEnabled();
    expect(edit).toBeEnabled();
    expect(putCount()).toBe(1);
    fireEvent.click(edit);
    fireEvent.click(screen.getByRole("button", { name: "Save corrected draft" }));
    expect(await screen.findByText(/Draft revision 3 saved/)).toBeVisible();
    expect(putCount()).toBe(2);
  });

  it("keeps editing paused after failed read-back and while the original revision is still current", async () => {
    transport.mockResolvedValueOnce(status).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing)
      .mockRejectedValueOnce({ status: 502 }).mockRejectedValueOnce(new Error("Read failed"))
      .mockResolvedValueOnce(status).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(status).mockResolvedValueOnce(successor).mockRejectedValueOnce(missing);
    await saveReviewedDraft();
    expect(await screen.findByText(/Could not check the save outcome/)).toBeVisible();
    const save = screen.getByRole("button", { name: "Save reviewed draft" });
    const publish = screen.getByRole("button", { name: "Publish model" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Check save outcome" }));
    expect(await screen.findByText(/submitted correction is not visible yet/)).toBeVisible();
    expect(save).toBeDisabled();
    expect(publish).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard corrections" })).toBeDisabled();
    expect(putCount()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Check save outcome" }));
    expect(await screen.findByText("Draft revision 2 saved. Ready to publish.")).toBeVisible();
    expect(publish).toBeEnabled();
    expect(putCount()).toBe(1);
  });

  it("retains the pending save after leaving the editor during its read-back", async () => {
    let readSignal: AbortSignal | undefined;
    transport.mockResolvedValueOnce(status).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing)
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"))
      .mockImplementationOnce((_path: string, options: { signal: AbortSignal }) => {
        readSignal = options.signal;
        return new Promise((_, reject) => readSignal?.addEventListener("abort", () => reject(readSignal?.reason)));
      })
      .mockResolvedValueOnce(status).mockResolvedValueOnce(successor).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(status).mockResolvedValueOnce(successor).mockRejectedValueOnce(missing);
    const page = await saveReviewedDraft();
    expect(await screen.findByText(/Checking the save outcome against the server/)).toBeVisible();
    page.unmount();
    expect(readSignal?.aborted).toBe(true);

    openFloorPlan("admin");
    const check = () => screen.getByRole("button", { name: "Check save outcome" });
    await waitFor(() => expect(check()).toBeEnabled());
    expect(screen.getByRole("button", { name: "Make test correction" })).toBeDisabled();
    fireEvent.click(check());
    expect(await screen.findByText("Draft revision 2 saved. Ready to publish.")).toBeVisible();
    expect(putCount()).toBe(1);
  });

  it.each([
    ["geometry", { ...successor, geometry: { ...successor.geometry, reviewConfirmed: false } }],
    ["revision", { ...successor, revisionNo: 3 }],
    ["source", { ...successor, sourceSha256: "b".repeat(64),
      geometry: { ...successor.geometry, source: { ...successor.geometry.source, sha256: "b".repeat(64) } } }],
  ] as const)("blocks replay and publication when the read-back %s differs", async (_reason, different) => {
    transport.mockResolvedValueOnce(status).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(different)
      .mockResolvedValueOnce(status).mockResolvedValueOnce(different).mockRejectedValueOnce(missing);
    await saveReviewedDraft();
    expect(await screen.findByText(/server revision differs from your save attempt/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save reviewed draft" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Publish model" })).toBeDisabled();
    expect(putCount()).toBe(1);
  });

  it("saves review separately, publishes, and corrects from the publication when the remaining draft is older", async () => {
    let draft = testDraft;
    let published: FloorPlanDraft | undefined;
    const writes: [string, string, number][] = [];
    transport.mockImplementation(async (path: string, options: { method?: string; body?: string }) => {
      const suffix = path.slice(modelPath.length);
      if (suffix === "/status") return status;
      if (suffix === "/draft") return draft;
      if (suffix === "/published") {
        if (published) return published;
        throw missing;
      }
      const input = JSON.parse(options.body!);
      writes.push([suffix, options.method!, input.expectedRevisionNo]);
      if (options.method === "PUT") {
        const revisionNo = input.expectedRevisionNo + 1;
        draft = decodeFloorPlanDraft({
          ...modelPayload, revisionNo, geometry: input.geometry,
          revisionId: `00000000-0000-4000-8000-00000000000${revisionNo + 3}`,
        });
        return draft;
      }
      if (suffix.endsWith("/publish")) {
        published = draft;
        draft = testDraft;
        return published;
      }
      throw new Error("Unexpected request");
    });

    const firstAdmin = openFloorPlan("admin");
    const publish = () => screen.getByRole("button", { name: "Publish model" });
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    click("Verify source in test");
    expect(publish()).toBeDisabled();
    click("Complete review in test");
    expect(publish()).toBeDisabled();
    click("Save reviewed draft");
    expect(await screen.findByText("Draft revision 2 saved. Ready to publish.")).toBeVisible();
    expect(published).toBeUndefined();
    const firstId = draft.revisionId;
    click("Publish model");
    expect(await screen.findByText("Model revision 2 published.")).toBeVisible();
    firstAdmin.unmount();

    const secondAdmin = openFloorPlan("admin");
    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    expect(screen.getByText("Published revision 2 · Draft revision —")).toBeVisible();
    changeDraft();
    click("Complete review in test");
    click("Save reviewed draft");
    expect(await screen.findByText("Published revision 2 · Draft revision 3")).toBeVisible();
    const secondId = draft.revisionId;
    expect(published?.revisionId).toBe(firstId);
    click("Publish model");
    expect(await screen.findByText("Model revision 3 published.")).toBeVisible();
    expect(writes).toEqual([
      [`/drafts/${testDraft.revisionId}`, "PUT", 1],
      [`/drafts/${firstId}/publish`, "POST", 2],
      [`/drafts/${firstId}`, "PUT", 2],
      [`/drafts/${secondId}/publish`, "POST", 3],
    ]);
    secondAdmin.unmount();

    transport.mockClear();
    openFloorPlan("published");
    const model = await screen.findByRole("button", { name: "3D Model" });
    await waitFor(() => expect(model).toBeEnabled());
    fireEvent.click(model);
    expect(await screen.findByLabelText("Preview wall height")).toHaveTextContent("4");
    expect(transport.mock.calls.map(([path]) => path)).toEqual([modelPath + "/published"]);
  });

  it("keeps a previous publication available across 422 and 409 and reloads after a publication conflict", async () => {
    const published = { ...modelPayload, geometry: reviewedGeometry(testDraft.geometry) };
    const draft = {
      ...published, revisionNo: 2, revisionId: "00000000-0000-4000-8000-000000000004",
      geometry: { ...published.geometry, wallHeightMeters: 4 },
    };
    transport.mockResolvedValueOnce(status).mockResolvedValueOnce(draft).mockResolvedValueOnce(published)
      .mockRejectedValueOnce({ status: 422, message: "Review geometry again" })
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce(status).mockResolvedValueOnce(draft).mockResolvedValueOnce(published)
      .mockResolvedValueOnce(draft);
    openFloorPlan("admin");
    const publish = await screen.findByRole("button", { name: "Publish model" });
    fireEvent.click(publish);
    expect(await screen.findByText(/Review geometry again/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Published 3D model" }));
    expect(await screen.findByLabelText("Preview wall height")).toHaveTextContent("3");
    fireEvent.click(publish);
    expect(await screen.findByText(/draft or source changed/)).toBeVisible();
    expect(publish).toBeDisabled();
    expect(screen.getByLabelText("Preview wall height")).toHaveTextContent("3");
    fireEvent.click(screen.getByRole("button", { name: "Reload model revisions" }));
    fireEvent.click(await screen.findByRole("button", { name: "Publish model" }));
    expect(await screen.findByText("Model revision 2 published.")).toBeVisible();
    expect(screen.getByLabelText("Preview wall height")).toHaveTextContent("4");
  });

  it("sends the complete document, previews local edits and adopts the returned revision", async () => {
    const revisionId = "00000000-0000-4000-8000-000000000004";
    const geometry = reopenGeometryReview(testDraft.geometry, { ...testDraft.geometry, wallHeightMeters: 4 });
    transport.mockResolvedValueOnce(status).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ ...modelPayload, revisionId, revisionNo: 2, geometry })
      .mockResolvedValueOnce({ ...modelPayload, revisionId: "00000000-0000-4000-8000-000000000005",
        revisionNo: 3, geometry: { ...geometry, wallHeightMeters: 5 } });
    openFloorPlan("admin");

    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "Preview in 3D" }));
    expect(await screen.findByLabelText("Preview wall height")).toHaveTextContent("4");
    expect(transport).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: "Edit geometry" }));
    fireEvent.click(screen.getByRole("button", { name: "Save corrected draft" }));
    expect(await screen.findByText(/Draft revision 2 saved/)).toBeVisible();
    const [path, options] = transport.mock.calls[3];
    expect(path).toBe(`${modelPath}/drafts/${modelPayload.revisionId}`);
    expect(options.method).toBe("PUT");
    expect(JSON.parse(options.body)).toEqual({ expectedRevisionNo: 1, geometry });

    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "Save corrected draft" }));
    expect(await screen.findByText(/Draft revision 3 saved/)).toBeVisible();
    expect(transport.mock.calls[4][0]).toBe(`${modelPath}/drafts/${revisionId}`);
    expect(JSON.parse(transport.mock.calls[4][1].body).expectedRevisionNo).toBe(2);
  });

  it("retains edits after validation and conflict and confirms before restarting from the latest draft", async () => {
    const latest = { ...modelPayload, revisionId: "00000000-0000-4000-8000-000000000008", revisionNo: 8 };
    transport.mockResolvedValueOnce(status).mockResolvedValueOnce(modelPayload).mockRejectedValueOnce(missing)
      .mockRejectedValueOnce({ status: 422, message: "Invalid opening width" })
      .mockRejectedValueOnce({ status: 409 }).mockResolvedValueOnce(status).mockResolvedValueOnce(latest).mockRejectedValueOnce(missing);
    openFloorPlan("admin");

    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "Save corrected draft" }));
    expect(await screen.findByText(/Invalid opening width/)).toBeVisible();
    expect(screen.getByLabelText("Editor wall height")).toHaveTextContent("4");
    fireEvent.click(screen.getByRole("button", { name: "Save corrected draft" }));
    expect(await screen.findByText(/draft or source changed/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save corrected draft" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Inspect latest draft" }));
    expect(await screen.findByText(/Server draft revision 8/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Edit geometry" }));
    expect(screen.getByLabelText("Editor wall height")).toHaveTextContent("4");

    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const discard = screen.getByRole("button", { name: "Discard edits and use latest draft" });
    fireEvent.click(discard);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Editor wall height")).toHaveTextContent("4");
    fireEvent.click(discard);
    expect(screen.getByLabelText("Editor wall height")).toHaveTextContent("3");
    expect(screen.queryByText(/Unsaved geometry corrections/)).toBeNull();
  });

  it("keeps unsaved corrections in their original scope across navigation", async () => {
    const reader = createReader();
    reader.getStatus.mockResolvedValue({ state: "DRAFT", sourceRevision: 1, recognitionEnabled: true, canGenerate: false });
    const editableReader = { ...reader, correctDraft: vi.fn() };
    const panel = (site: string) => (
      <FloorPlanModelPanel scope={{ ...scope, siteId: site }} audience="admin" imageUrl="/office.svg" reader={editableReader}>
        <p>Existing floor plan</p>
      </FloorPlanModelPanel>
    );
    const { rerender } = render(panel("geometry-site-a"));
    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    changeDraft();
    rerender(panel("geometry-site-b"));
    fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
    expect(screen.getByLabelText("Editor wall height")).toHaveTextContent("3");
    rerender(panel("geometry-site-a"));
    expect(await screen.findByLabelText("Editor wall height")).toHaveTextContent("4");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Discard corrections" }));
  });
});

it.each(["admin", "published"] as const)("updates the %s equipment layer while retaining the loaded building scene", async (audience) => {
  const reader = createReader();
  const base = decodeFloorPlanDraft(modelPayload);
  reader.getStatus.mockResolvedValue({ state: "DRAFT", sourceRevision: base.sourceRevision, recognitionEnabled: true, canGenerate: false });
  reader.getDraft.mockResolvedValue(base);
  reader.getPublished.mockResolvedValue(base.scene);

  const current: FloorPlanPlacement = {
    itemId: "current", itemType: "HVAC", itemName: "Cassette", x: 25, y: 30, locked: true,
    coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: base.sourceRevision, alignmentStatus: "CURRENT_SOURCE",
    mountingElevationMeters: 2.1,
  };
  const unaligned: FloorPlanPlacement = { ...current, itemId: "legacy", coordinateFrame: "LEGACY_WRAPPER_PERCENT" };
  const equipment = {
    placements: [current, unaligned],
    hvacs: [{ hvacId: "current", visualEquipmentSubtype: "CEILING_CASSETTE" as const }],
  };
  function panel(layer: EquipmentLayer) {
    return <FloorPlanModelPanel scope={scope} audience={audience} reader={reader} equipment={layer}><p>2D plan</p></FloorPlanModelPanel>;
  }
  const { rerender } = render(panel(equipment));
  const preview = screen.getByRole("button", { name: audience === "admin" ? /3D Draft/i : "3D Model" });
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  expect(await screen.findByLabelText("Cassette")).toHaveTextContent("CEILING_CASSETTE");
  expect(screen.getByText("Unaligned equipment: 1")).toBeVisible();
  const initialScene = viewedGeometry.mock.lastCall?.[0];
  rerender(panel({ ...equipment, placements: [{ ...current, mountingElevationMeters: 1.8 }, unaligned] }));
  expect(screen.getByLabelText("Cassette")).toHaveTextContent(/,1\.8,/);
  expect(viewedGeometry.mock.lastCall?.[0]).toBe(initialScene);
  expect(reader.getDraft).toHaveBeenCalledTimes(audience === "admin" ? 1 : 0);
  expect(reader.getPublished).toHaveBeenCalledTimes(audience === "published" ? 1 : 0);
  expect(reader.requestGeneration).not.toHaveBeenCalled();
});

it("previews unsaved equipment on published geometry and only shows it in the published view after save", async () => {
  const base = decodeFloorPlanDraft(modelPayload);
  const reader = { ...createReader(), getPublishedRevision: vi.fn().mockResolvedValue(base), publishDraft: vi.fn() };
  reader.getStatus.mockResolvedValue({ state: "DRAFT", sourceRevision: base.sourceRevision, recognitionEnabled: true, canGenerate: false });
  reader.getDraft.mockResolvedValue(base);
  const placement: FloorPlanPlacement = {
    itemId: "ac", itemType: "HVAC", itemName: "Wall AC", x: 30, y: 25, locked: false,
    coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: base.sourceRevision, alignmentStatus: "CURRENT_SOURCE",
  };
  const hvacs = [{ hvacId: placement.itemId, visualEquipmentSubtype: "WALL_MOUNTED_AC" as const }];
  function panel(saved: boolean) {
    return <FloorPlanModelPanel scope={scope} audience="admin" reader={reader}
      equipment={{ placements: saved ? [{ ...placement, locked: true }] : [], hvacs }}
      equipmentPreview={saved ? undefined : { placements: [placement], drafts: [placement], hvacs }}>2D plan</FloorPlanModelPanel>;
  }
  const { rerender } = render(panel(false));
  fireEvent.click(await screen.findByRole("button", { name: "3D Equipment Preview" }));
  expect(await screen.findByLabelText("Wall AC")).toHaveTextContent("WALL_MOUNTED_AC");
  expect(screen.getByText("Unsaved equipment placements: Wall AC.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Published 3D model" }));
  expect(screen.queryByLabelText("Wall AC")).toBeNull();
  rerender(panel(true));
  expect(await screen.findByLabelText("Wall AC")).toHaveTextContent("WALL_MOUNTED_AC");
  expect(viewedGeometry.mock.lastCall?.[0]).toBe(base.scene);
  expect(reader.publishDraft).not.toHaveBeenCalled();
  expect(reader.requestGeneration).not.toHaveBeenCalled();
});

it("keeps geometry history across preview and flags wall bindings before and after publication", async () => {
  const geometry = reviewedGeometry({ ...testDraft.geometry, scale: { calibrated: true, metersPerPixel: 0.04 } });
  const published = decodeFloorPlanDraft({ ...modelPayload, geometry });
  const reader = {
    ...createReader(),
    getPublishedRevision: vi.fn().mockResolvedValue(published),
    correctDraft: vi.fn<NonNullable<FloorPlanModelReader["correctDraft"]>>().mockImplementation(async (_scope, _signal, base, geometry) =>
      decodeFloorPlanDraft({ ...base, geometry, revisionNo: 2, revisionId: "00000000-0000-4000-8000-000000000013" })),
    publishDraft: vi.fn<NonNullable<FloorPlanModelReader["publishDraft"]>>().mockImplementation(async (_scope, _signal, draft) => draft),
  };
  reader.getStatus.mockResolvedValue({ state: "DRAFT", sourceRevision: published.sourceRevision, recognitionEnabled: true, canGenerate: false });
  reader.getDraft.mockRejectedValue({ status: 404 });
  const placement: FloorPlanPlacement = {
    itemId: "ac", itemType: "HVAC", itemName: "Office AC", x: 30, y: 25, locked: true,
    coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: published.sourceRevision, alignmentStatus: "CURRENT_SOURCE",
    mountingMode: "WALL", wallId: geometry.walls[0].id, wallModelRevisionId: published.revisionId,
    widthMeters: 1.2, rotationDegrees: 35, mountingElevationMeters: 2.1, wallReferenceStatus: "CURRENT",
  };
  render(<FloorPlanModelPanel scope={scope} audience="admin" reader={reader} imageUrl="image"
    equipment={{ placements: [placement], hvacs: [{ hvacId: placement.itemId }] }}>2D plan</FloorPlanModelPanel>);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit geometry" }));
  click("Verify source in test");
  click("Make test correction");
  expect(screen.getByText(/Draft changes affect the mounting walls for Office AC/)).toBeVisible();
  click("Preview in 3D");
  const preview = await screen.findByLabelText("Office AC");
  const savedPose = preview.textContent;
  expect(screen.getByLabelText("Preview wall height")).toHaveTextContent(String(geometry.wallHeightMeters + 1));
  click("Published 3D model");
  expect(await screen.findByLabelText("Preview wall height")).toHaveTextContent(String(geometry.wallHeightMeters));
  expect(screen.getByLabelText("Office AC")).toHaveTextContent(savedPose!);
  expect(reader.publishDraft).not.toHaveBeenCalled();
  click("Edit geometry");
  click("Undo test edit");
  expect(screen.queryByText(/Draft changes affect the mounting walls/)).toBeNull();
  click("Redo test edit");
  expect(screen.getByLabelText("Editor wall height")).toHaveTextContent(String(geometry.wallHeightMeters + 1));
  click("Complete review in test");
  click("Save reviewed draft");
  expect(await screen.findByText(/Draft revision 2 saved/)).toBeVisible();
  click("Publish model");
  expect(await screen.findByText("Stale wall references: Office AC.")).toBeVisible();
  expect(screen.getByLabelText("Office AC")).toHaveTextContent(savedPose!);
});

it("keeps the verified publication available when the draft cannot be decoded", async () => {
  const reader = {
    ...createReader(),
    getPublishedRevision: vi.fn<NonNullable<FloorPlanModelReader["getPublishedRevision"]>>().mockResolvedValue(testDraft),
    publishDraft: vi.fn(),
  };
  reader.getStatus.mockResolvedValue({ state: "DRAFT", recognitionEnabled: true, sourceRevision: 1, canGenerate: false });
  reader.getDraft.mockRejectedValue(new InvalidModelGeometryError());
  render(view(reader, "admin"));

  expect(await screen.findByText(/draft could not be decoded/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Published 3D model" }));
  expect(await screen.findByLabelText("Preview wall height")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Publish model" })).toBeNull();
  expect(reader.publishDraft).not.toHaveBeenCalled();
});

it("disables publication for a reviewed draft with invalid rendered elements", async () => {
  const reader = { ...createReader(), publishDraft: vi.fn() };
  reader.getStatus.mockResolvedValue({ state: "DRAFT", recognitionEnabled: true, sourceRevision: 1, canGenerate: false });
  const geometry = reviewedGeometry(testDraft.geometry);
  reader.getDraft.mockResolvedValue(decodeFloorPlanDraft({
    ...testDraft, geometry: { ...geometry, rooms: [...geometry.rooms, {
      id: "bow-tie", polygon: [[1, 1], [10, 10], [10, 1], [1, 10]], uncertain: false, manualReview: false,
    }] },
  }));
  render(view(reader, "admin"));
  expect(await screen.findByRole("button", { name: "Publish model" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "3D Draft" }));
  fireEvent.click(await screen.findByText("1 geometry issue"));
  fireEvent.click(screen.getByText("Invalid geometry (1)"));
  expect(screen.getByText("Invalid geometry: bow-tie.")).toBeVisible();
  expect(reader.publishDraft).not.toHaveBeenCalled();
});

it("applies two repairs in one undo/redo step while protecting the mounted wall and publication", async () => {
  const geometry = reviewedGeometry({
    ...testDraft.geometry,
    scale: { calibrated: true, metersPerPixel: 0.02 }, doors: [], windows: [],
    walls: [
      { id: "west", start: [10, 15], end: [35, 15], thicknessPx: 9 },
      { id: "east", start: [36, 15], end: [80, 15], thicknessPx: 9 },
      { id: "south-west", start: [10, 65], end: [35, 65], thicknessPx: 9 },
      { id: "south-east", start: [36, 65], end: [80, 65], thicknessPx: 9 },
    ],
  });
  const published = decodeFloorPlanDraft({ ...modelPayload, geometry });
  const reader = { ...createReader(), getPublishedRevision: vi.fn().mockResolvedValue(published),
    correctDraft: vi.fn(), publishDraft: vi.fn() };
  reader.getStatus.mockResolvedValue({ state: "DRAFT", sourceRevision: 1, recognitionEnabled: true, canGenerate: false });
  reader.getDraft.mockRejectedValue({ status: 404 });
  const placement: FloorPlanPlacement = {
    itemId: "ac", itemType: "HVAC", itemName: "Repair AC", x: 30, y: 25, locked: true,
    coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", sourceRevision: 1, alignmentStatus: "CURRENT_SOURCE",
    mountingMode: "WALL", wallId: "east", wallModelRevisionId: published.revisionId,
    widthMeters: 1.2, depthMeters: 0.3, rotationDegrees: 35, mountingElevationMeters: 2.1, wallReferenceStatus: "CURRENT",
  };
  render(<FloorPlanModelPanel scope={scope} audience="admin" reader={reader} imageUrl="image"
    equipment={{ placements: [placement], hvacs: [{ hvacId: placement.itemId }] }}>2D plan</FloorPlanModelPanel>);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.click(await screen.findByRole("button", { name: "Published 3D model" }));
  const count = await screen.findByText("2 geometry issues");
  expect(count.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(count);
  fireEvent.click(screen.getByText("Small gaps (2)"));
  const pose = (await screen.findByLabelText("Repair AC")).textContent;
  click("Locate and Repair east");
  expect(screen.getByLabelText("Located wall")).toHaveTextContent("east");
  click("Verify source in test");
  click("Apply repairs in test");
  expect(screen.getByLabelText("Repair wall ends")).toHaveTextContent("[[36,15],[80,15],[35.5,65],[80,65]]");
  expect(screen.queryByText(/Draft changes affect the mounting walls/)).toBeNull();
  click("Undo test edit");
  expect(screen.getByLabelText("Repair wall ends")).toHaveTextContent("[[35,15],[80,15],[35,65],[80,65]]");
  expect(screen.getByRole("button", { name: "Undo test edit" })).toBeDisabled();
  click("Redo test edit");
  expect(screen.getByLabelText("Repair wall ends")).toHaveTextContent("[[36,15],[80,15],[35.5,65],[80,65]]");
  click("Preview in 3D");
  expect(await screen.findByText("Preview of unsaved geometry corrections.")).toBeVisible();
  expect(screen.queryByText("2 geometry issues")).toBeNull();
  expect(screen.getByLabelText("Repair AC")).toHaveTextContent(pose!);
  click("Published 3D model");
  expect(await screen.findByText("2 geometry issues")).toBeVisible();
  expect(viewedGeometry.mock.lastCall?.[0]).toBe(published.scene);
  expect(reader.correctDraft).not.toHaveBeenCalled();
  expect(reader.publishDraft).not.toHaveBeenCalled();
});
