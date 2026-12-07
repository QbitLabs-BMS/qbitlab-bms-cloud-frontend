import { api } from "./http";
import { serializeFloorPlanPlacement } from "./bms";
import type { FloorPlanPlacement, UpsertFloorPlanPlacementRequest } from "@/components/FloorPlan/types/floorplan.types";
import { hasNavigationRole } from "@/utils/siteNavigation";
import type { GeometryDocument } from "@/components/FloorPlan/Model/geometry";

export type BuildingScope = { tenantId: string; siteId: string };
export const levelTypes = ["GROUND", "UPPER", "BASEMENT", "ROOF", "TERRACE"] as const;
export type LevelRequest = {
  levelKey: string;
  name: string;
  levelType: typeof levelTypes[number];
  levelNumber: number;
  elevationMeters: number;
  floorToFloorHeightMeters: number;
  defaultWallHeightMeters: number;
  offsetXMeters: number;
  offsetYMeters: number;
  orientationDegrees: number;
  alignmentStatus: "ESTIMATED" | "CALIBRATED";
  alignmentConfirmed: boolean;
  floorPlanId: string | null;
};
export type Level = Omit<LevelRequest, "alignmentConfirmed"> & { levelId: string };
export type Building = BuildingScope & { buildingId: string; name: string; virtual: boolean; levels: Level[] };
export type PublishedLevel = {
  level: Level;
  modelStatus: "MISSING" | "UNPUBLISHED" | "STALE" | "PUBLISHED";
  publishedRevisionId: string | null;
  publishedRevisionNo: number | null;
  sourceRevision: number | null;
  sourceSha256: string | null;
  publishedWallHeightMeters: number | null;
  modelUrl: string | null;
};
export type DraftLevel = Omit<PublishedLevel, "modelStatus"> & {
  modelStatus: "READY" | "MISSING" | "STALE" | "NOT_REQUESTED" | "QUEUED" | "PROCESSING" | "DRAFT" | "FAILED" | "UNSUITABLE";
};
export type BuildingModel<TLevel = PublishedLevel> = { buildingId: string; name: string; levels: TLevel[] };
export type PixelRectangle = { x: number; y: number; width: number; height: number };
type UploadResponse = { floorPlanId: string; sourceRevision: number; sha256: string; name: string };
export type Region = PixelRectangle & {
  floorPlanId: string;
  parentDrawingId: string;
  parentSourceRevision: number;
  parentSourceSha256: string;
  cropToParentTransform: { translateXPixels: number; translateYPixels: number; scaleX: number; scaleY: number };
  floorPlan: UploadResponse | null;
};
export type Drawing = {
  drawingId: string;
  name: string;
  sourceRevision: number;
  sourceSha256: string;
  originalFileUrl: string;
  regions: Region[];
};

export type DrawingDiagnostic = {
  severity: string; code: string; drawingId: string | null; levelId: string | null;
  evidence: string; region: PixelRectangle | null; explanation: string; action: string;
  retryable: boolean; replacementRequired: boolean; confirmationRequired: boolean;
};
export type DrawingCandidate = {
  drawingId: string; pageNumber: number; filename: string; width: number; height: number;
  region: PixelRectangle | null; suggestedLevelName: string | null; confidence: string;
  suggestedFloorToFloorHeightMeters: number; heightStatus: string; confirmed: boolean; diagnostics: DrawingDiagnostic[];
};
export type DrawingImportFile = {
  fileId: string; filename: string; state: string; candidates: DrawingCandidate[];
  diagnostics: DrawingDiagnostic[]; previewUrl: string | null;
};
export type DrawingImport = {
  buildingId: string; batchId: string; candidates: DrawingCandidate[]; files: DrawingImportFile[];
  diagnostics: DrawingDiagnostic[];
};
export type GenerationInput = {
  levelId?: string; floorPlanId?: string; sourceRevision: number; sourceSha256: string;
  drawingId?: string; region?: PixelRectangle; newLevel?: LevelRequest;
};
type RestartFloor = Pick<GenerationFloor, "levelId" | "floorPlanId" | "sourceRevision" | "sourceSha256"> & {
  modelRevisionId: string; reviewedHeadRevisionId?: string;
};
export type GenerationFloor = {
  levelId: string; floorPlanId: string; sourceRevision: number; sourceSha256: string;
  state: string; modelRevisionId: string | null; latestModelRevisionId: string | null;
  modelUrl: string | null; diagnostics: DrawingDiagnostic[];
};
export const hasNewerModelRevision = (floor: GenerationFloor) =>
  floor.diagnostics.some(item => item.code === "NEWER_MODEL_REVISION");
export type AlignmentSuggestion = {
  levelId: string; referenceLevelId: string; offsetXMeters: number; offsetYMeters: number;
  orientationDegrees: number; confidence: string; evidence: string;
};
export type BuildingGeneration = {
  operationId: string; buildingId: string; state: string; completed: number; total: number;
  complete: boolean; floors: GenerationFloor[]; alignmentSuggestions: AlignmentSuggestion[];
  activationVersion: number; activeOperationId: string | null; baseActivationVersion: number; draftVersion: number;
};
export type PlacementCompatibility = {
  levelId: string; itemId: string; itemType: string; status: string; reason: string; decisionRequired: boolean;
};
export type PlacementDecision = {
  itemId: string; itemType: string; action: "CONFIRM_POSITION" | "REBIND_WALL";
  x: number; y: number; wallId: string | null; roomId: string | null; zoneId: string | null;
};
export type BuildingDraft = {
  model: BuildingModel<DraftLevel>; generation: BuildingGeneration; placements: PlacementCompatibility[];
};
export type DraftPlacement = {
  operationId: string; levelId: string; floorPlanId: string; placement: FloorPlanPlacement; draftVersion: number;
};
export type BuildingEquipment = {
  hvacId: string; name: string; unitType: string | null; levelId: string | null;
  floorPlanId: string | null; placementStatus: string;
};
export type PublishedSnapshot = {
  model: BuildingModel; activationVersion: number; activeOperationId: string | null;
  floors: { levelId: string; modelRevisionId: string; geometry: unknown; placements: FloorPlanPlacement[] }[];
};
export type Calibration = {
  expectedRevisionNo: number; x1: number; y1: number; x2: number; y2: number; knownDistanceMeters: number;
};
type RoomSensor = {
  levelId: string; roomId: string; hvacId: string; pointKey: string; modelRevisionId: string; verifiedBy: string;
};
export type RoomTemperature = { sensor: RoomSensor; celsius: number | null; observedAt: string | null; stale: boolean };

export const canManageBuildings = () => hasNavigationRole("BMS_ADMIN", "ADMIN", "ROOT_ADMIN");
export const canUploadLegacyFloor = () => hasNavigationRole("BMS_ADMIN", "ROOT_ADMIN");

function sitePath({ tenantId, siteId }: BuildingScope) {
  return `/api/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}`;
}

function buildingPath(scope: BuildingScope, id?: string) {
  return `${sitePath(scope)}/buildings${id ? `/${encodeURIComponent(id)}` : ""}`;
}

function json(method: "POST" | "PATCH" | "PUT", request: object) {
  return { method, body: JSON.stringify(request), handle403Redirect: false };
}

function upload(path: string, name: string, file: File) {
  const body = new FormData();
  body.append("name", name);
  body.append("file", file);
  return api<UploadResponse>(path, { method: "POST", body, handle403Redirect: false });
}

function operationPath(scope: BuildingScope, id: string, operationId?: string) {
  return `${buildingPath(scope, id)}/generations${operationId ? `/${encodeURIComponent(operationId)}` : ""}`;
}

function floorPath(scope: BuildingScope, id: string, operation: string, level: string) {
  return `${operationPath(scope, id, operation)}/floors/${encodeURIComponent(level)}`;
}

function temperaturePath(scope: BuildingScope, id: string, level: string, room: string) {
  return `${buildingPath(scope, id)}/rooms/${encodeURIComponent(level)}/${encodeURIComponent(room)}`;
}

function read<T>(path: string, signal?: AbortSignal) {
  return api<T>(path, { signal, handle403Redirect: false });
}

function fileBody(file: File) {
  const body = new FormData();
  body.append("file", file);
  return body;
}

export const buildingsApi = {
  list: (scope: BuildingScope, signal?: AbortSignal) =>
    api<Building[]>(buildingPath(scope), { signal, handle403Redirect: false }),
  get: (scope: BuildingScope, id: string, signal?: AbortSignal) =>
    api<Building>(buildingPath(scope, id), { signal, handle403Redirect: false }),
  save: (scope: BuildingScope, id: string | null, name: string) =>
    api<Building>(buildingPath(scope, id ?? undefined), json(id ? "PATCH" : "POST", { name })),
  levels: (scope: BuildingScope, id: string, signal?: AbortSignal) =>
    api<Level[]>(`${buildingPath(scope, id)}/levels`, { signal, handle403Redirect: false }),
  saveLevel: (scope: BuildingScope, id: string, levelId: string | null, request: LevelRequest) =>
    api<Level>(`${buildingPath(scope, id)}/levels${levelId ? `/${encodeURIComponent(levelId)}` : ""}`,
      json(levelId ? "PATCH" : "POST", request)),
  uploadLevel: (scope: BuildingScope, id: string, levelId: string, name: string, file: File) =>
    upload(`${buildingPath(scope, id)}/levels/${encodeURIComponent(levelId)}/floor-plan`, name, file),
  uploadDrawing: (scope: BuildingScope, id: string, name: string, file: File) =>
    upload(`${buildingPath(scope, id)}/drawings`, name, file),
  drawings: (scope: BuildingScope, id: string, signal?: AbortSignal) =>
    api<Drawing[]>(`${buildingPath(scope, id)}/drawings`, { signal, handle403Redirect: false }),
  original: (scope: BuildingScope, id: string, signal?: AbortSignal) =>
    api<Blob>(`${sitePath(scope)}/floor-plans/${encodeURIComponent(id)}/original-file`,
      { signal, responseType: "blob", handle403Redirect: false }),
  confirmRegion: (scope: BuildingScope, id: string, drawingId: string,
    rectangle: PixelRectangle, levelId: string, expectedSourceRevision: number) =>
    api<Region>(`${buildingPath(scope, id)}/drawings/${encodeURIComponent(drawingId)}/regions`,
      json("POST", { ...rectangle, levelId, expectedSourceRevision, confirmed: true })),
  model: (scope: BuildingScope, id: string, signal?: AbortSignal) =>
    api<BuildingModel>(`${buildingPath(scope, id)}/model`, { signal, handle403Redirect: false }),
  import: (scope: BuildingScope, target: { buildingId: string } | { buildingName: string }, files: File[]) => {
    const body = new FormData();
    files.forEach(file => body.append("files", file));
    return api<DrawingImport>(`${buildingPath(scope)}/imports?${new URLSearchParams(target)}`,
      { method: "POST", body, handle403Redirect: false });
  },
  importBatch: (scope: BuildingScope, batch: string, signal?: AbortSignal) =>
    read<DrawingImport>(`${buildingPath(scope)}/imports/${encodeURIComponent(batch)}`, signal),
  recoverImport: (scope: BuildingScope, batch: string, id: string, file: File, retry: boolean) =>
    api<DrawingImportFile>(`${buildingPath(scope)}/imports/${encodeURIComponent(batch)}/files/${encodeURIComponent(id)}${retry ? "/retry" : ""}`,
      { method: retry ? "POST" : "PUT", body: fileBody(file), handle403Redirect: false }),
  generations: (scope: BuildingScope, id: string, signal?: AbortSignal) =>
    read<BuildingGeneration[]>(operationPath(scope, id), signal),
  generate: (scope: BuildingScope, id: string, idempotencyKey: string, floors: GenerationInput[]) =>
    api<BuildingGeneration>(operationPath(scope, id), json("POST", { idempotencyKey, floors })),
  restart: (scope: BuildingScope, generation: BuildingGeneration, idempotencyKey: string, floors: RestartFloor[]) =>
    api<BuildingGeneration>(operationPath(scope, generation.buildingId), json("POST", {
      idempotencyKey, floors, predecessorOperationId: generation.operationId,
      expectedPredecessorDraftVersion: generation.draftVersion,
    })),
  draft: (scope: BuildingScope, id: string, operation: string, signal?: AbortSignal) =>
    read<BuildingDraft>(`${buildingPath(scope, id)}/model?view=draft&operationId=${encodeURIComponent(operation)}`, signal),
  snapshot: (scope: BuildingScope, id: string, signal?: AbortSignal) =>
    read<PublishedSnapshot>(`${buildingPath(scope, id)}/model?includeSnapshot=true`, signal),
  draftFloor: (scope: BuildingScope, id: string, operation: string, level: string, signal?: AbortSignal) =>
    read<unknown>(`${floorPath(scope, id, operation, level)}/model`, signal),
  correctFloor: (scope: BuildingScope, id: string, operation: string, level: string,
    request: { expectedDraftVersion: number; expectedModelRevisionId: string; expectedRevisionNo: number; geometry: GeometryDocument },
    signal: AbortSignal) =>
    api<unknown>(`${floorPath(scope, id, operation, level)}/corrections`, { ...json("POST", request), signal }),
  align: (scope: BuildingScope, id: string, operation: string, level: string,
    request: Omit<LevelRequest, "floorPlanId"> & { expectedDraftVersion: number }) =>
    api<BuildingGeneration>(`${floorPath(scope, id, operation, level)}/alignment`, json("PATCH", request)),
  calibrate: (scope: BuildingScope, id: string, operation: string, level: string, request: Calibration) =>
    api<BuildingGeneration>(`${floorPath(scope, id, operation, level)}/calibration`, json("POST", request)),
  retryFloor: (scope: BuildingScope, id: string, operation: string, level: string) =>
    api<BuildingGeneration>(`${floorPath(scope, id, operation, level)}/retry`,
      { method: "POST", handle403Redirect: false }),
  replaceFloor: async (scope: BuildingScope, id: string, operation: string, level: string, file: File,
    region?: PixelRectangle, pageNumber?: number) => {
    const params = new URLSearchParams();
    if (pageNumber != null) params.set("pageNumber", String(pageNumber));
    if (region) Object.entries(region).forEach(([key, value]) => params.set(key, String(value)));
    const result = await api<{ generation: BuildingGeneration; replacementFloorPlanId: string }>(
      `${floorPath(scope, id, operation, level)}/replacement?${params}`,
      { method: "POST", body: fileBody(file), handle403Redirect: false });
    return result.generation;
  },
  draftEquipment: (scope: BuildingScope, id: string, operation: string, signal?: AbortSignal) =>
    read<BuildingEquipment[]>(`${operationPath(scope, id, operation)}/equipment`, signal),
  draftPlacements: (scope: BuildingScope, id: string, operation: string, signal?: AbortSignal) =>
    read<DraftPlacement[]>(`${operationPath(scope, id, operation)}/placements`, signal),
  stagePlacement: (scope: BuildingScope, id: string, operation: string, levelId: string,
    expectedDraftVersion: number, placement: UpsertFloorPlanPlacementRequest) =>
    api<DraftPlacement>(`${operationPath(scope, id, operation)}/placements`,
      json("PUT", { expectedDraftVersion, levelId, placement: serializeFloorPlanPlacement(placement) })),
  discardPlacement: (scope: BuildingScope, id: string, operation: string, itemId: string, expectedDraftVersion: number) =>
    api<{ draftVersion: number }>(`${operationPath(scope, id, operation)}/placements/${encodeURIComponent(itemId)}?expectedDraftVersion=${expectedDraftVersion}`,
      { method: "DELETE", handle403Redirect: false }),
  publish: (scope: BuildingScope, id: string, generation: BuildingGeneration, decisions: PlacementDecision[]) =>
    api<{ operationId: string; activationVersion: number }>(
      `${operationPath(scope, id, generation.operationId)}/publish`, json("POST", {
        expectedActivationVersion: generation.activationVersion, expectedDraftVersion: generation.draftVersion,
        expectedModelRevisions: Object.fromEntries(generation.floors.map(floor => [floor.levelId, floor.modelRevisionId])),
        placementDecisions: decisions, reviewConfirmed: true,
      })),
  bindRoomSensor: (scope: BuildingScope, id: string, level: string, room: string,
    request: Pick<RoomSensor, "hvacId" | "pointKey" | "modelRevisionId">) =>
    api<RoomSensor>(`${temperaturePath(scope, id, level, room)}/sensor`, json("PUT", request)),
  roomTemperature: (scope: BuildingScope, id: string, level: string, room: string, signal?: AbortSignal) =>
    read<RoomTemperature>(`${temperaturePath(scope, id, level, room)}/temperature`, signal),

};

export function buildingError(error: unknown, fallback: string) {
  if (typeof error !== "object" || !error) return fallback;
  if ("status" in error && error.status === 403) return "Your account does not have permission for this operation.";
  if ("body" in error && typeof error.body === "object" && error.body) {
    if ("diagnostics" in error.body && Array.isArray(error.body.diagnostics)) {
      const diagnostic = error.body.diagnostics[0] as DrawingDiagnostic | undefined;
      if (diagnostic?.explanation) return [diagnostic.explanation, diagnostic.action].filter(Boolean).join(" ");
    }
    for (const field of ["detail", "message", "error"] as const) {
      const value = (error.body as Record<string, unknown>)[field];
      if (typeof value === "string" && value) return value;
    }
  }
  return "message" in error && typeof error.message === "string" && error.message
    ? error.message : fallback;
}
