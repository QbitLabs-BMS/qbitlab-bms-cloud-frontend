import { api } from "./http";
import { hasNavigationRole } from "@/utils/siteNavigation";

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
export type BuildingModel = { buildingId: string; name: string; levels: PublishedLevel[] };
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

export const canManageBuildings = () => hasNavigationRole("BMS_ADMIN", "ADMIN", "ROOT_ADMIN");
export const canUploadLegacyFloor = () => hasNavigationRole("BMS_ADMIN", "ROOT_ADMIN");

function sitePath({ tenantId, siteId }: BuildingScope) {
  return `/api/tenants/${encodeURIComponent(tenantId)}/sites/${encodeURIComponent(siteId)}`;
}

function buildingPath(scope: BuildingScope, id?: string) {
  return `${sitePath(scope)}/buildings${id ? `/${encodeURIComponent(id)}` : ""}`;
}

function json(method: "POST" | "PATCH", request: object) {
  return { method, body: JSON.stringify(request), handle403Redirect: false };
}

function upload(path: string, name: string, file: File) {
  const body = new FormData();
  body.append("name", name);
  body.append("file", file);
  return api<UploadResponse>(path, { method: "POST", body, handle403Redirect: false });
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
};

export function buildingError(error: unknown, fallback: string) {
  if (typeof error !== "object" || !error) return fallback;
  if ("status" in error && error.status === 403) return "Your account does not have permission for this operation.";
  return "message" in error && typeof error.message === "string" && error.message
    ? error.message : fallback;
}
