import { z } from "zod";

import {
  decodeBuildingModel,
  decodeFloorPlanDraft,
  InvalidModelGeometryError,
  isModelReviewed,
  type FloorPlanDraft,
  type GeometryDocument,
} from "@/components/FloorPlan/Model/geometry";
import { api } from "./http";

export type FloorPlanModelScope = {
  tenantId: string;
  siteId: string;
  floorPlanId: string;
};

const uuid = z.guid();
const revision = z.int().positive();
const generationSchema = z.object({
  floorPlanId: uuid,
  sourceRevision: revision,
  recognitionEnabled: z.boolean(),
  state: z.enum(["NOT_REQUESTED", "QUEUED", "PROCESSING", "DRAFT", "UNSUITABLE", "FAILED"]),
  attempts: z.int().nonnegative().optional(),
  error: z.unknown().optional(),
  jobSourceRevision: revision.optional(),
});

export type GenerationStatus = {
  state: z.infer<typeof generationSchema>["state"];
  sourceRevision: number;
  recognitionEnabled: boolean;
  attempts?: number;
  canGenerate: boolean;
  detail?: string;
};

function modelBase({ tenantId, siteId, floorPlanId }: FloorPlanModelScope) {
  if (![tenantId, siteId, floorPlanId].every((id) => uuid.safeParse(id).success)) {
    throw new Error("Invalid floor plan scope");
  }
  return `/api/tenants/${tenantId}/sites/${siteId}/floor-plans/${floorPlanId}/model`;
}

function readPublished(scope: FloorPlanModelScope, signal: AbortSignal) {
  return api<unknown>(`${modelBase(scope)}/published`, { signal, handle403Redirect: false });
}

function sameSource(saved: FloorPlanDraft, base: FloorPlanDraft) {
  return saved.sourceRevision === base.sourceRevision &&
    saved.sourceSha256.toLowerCase() === base.sourceSha256.toLowerCase() &&
    saved.geometry.source.width === base.geometry.source.width &&
    saved.geometry.source.height === base.geometry.source.height;
}

function orderedGeometry(geometry: GeometryDocument) {
  return JSON.stringify(geometry, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map((key) => [key, object[key]]));
  });
}

export function isSameDraftRevision(current: FloorPlanDraft, base: FloorPlanDraft) {
  return sameSource(current, base) && current.revisionNo === base.revisionNo &&
    current.revisionId.toLowerCase() === base.revisionId.toLowerCase();
}

export function matchesSavedDraft(saved: FloorPlanDraft, base: FloorPlanDraft, geometry: GeometryDocument) {
  return sameSource(saved, base) && saved.revisionNo === base.revisionNo + 1 &&
    saved.revisionId.toLowerCase() !== base.revisionId.toLowerCase() &&
    orderedGeometry(saved.geometry) === orderedGeometry(geometry);
}

async function readGeneration(scope: FloorPlanModelScope, signal: AbortSignal, request = false): Promise<GenerationStatus> {
  const base = modelBase(scope);
  const payload = await api<unknown>(request ? `${base}/generations` : `${base}/status`, {
    method: request ? "POST" : "GET",
    signal,
    handle403Redirect: false,
  });
  const status = generationSchema.parse(payload);
  if (status.floorPlanId.toLowerCase() !== scope.floorPlanId.toLowerCase() ||
      (status.jobSourceRevision !== undefined && status.jobSourceRevision !== status.sourceRevision)) {
    throw new Error("Generation status is for a different floor plan source");
  }

  return {
    state: status.state,
    sourceRevision: status.sourceRevision,
    recognitionEnabled: status.recognitionEnabled,
    attempts: status.attempts,
    canGenerate: status.recognitionEnabled && (status.state === "NOT_REQUESTED" || status.state === "FAILED"),
    detail: status.recognitionEnabled ? undefined : "Automatic 3D recognition is disabled.",
  };
}

export const floorPlanModelApi = {
  requestGeneration(scope: FloorPlanModelScope, signal: AbortSignal) {
    return readGeneration(scope, signal, true);
  },
  getStatus(scope: FloorPlanModelScope, signal: AbortSignal) {
    return readGeneration(scope, signal);
  },
  async getDraft(scope: FloorPlanModelScope, signal: AbortSignal, sourceRevision: number) {
    const payload = await api<unknown>(`${modelBase(scope)}/draft`, { signal, handle403Redirect: false });
    return decodeFloorPlanDraft(payload, sourceRevision);
  },
  async correctDraft(scope: FloorPlanModelScope, signal: AbortSignal, base: FloorPlanDraft, geometry: GeometryDocument) {
    const revisionId = uuid.parse(base.revisionId);
    const payload = await api<unknown>(`${modelBase(scope)}/drafts/${revisionId}`, {
      method: "PUT",
      body: JSON.stringify({ expectedRevisionNo: base.revisionNo, geometry }),
      signal,
      handle403Redirect: false,
    });
    const saved = decodeFloorPlanDraft(payload, base.sourceRevision);
    if (!matchesSavedDraft(saved, base, geometry)) {
      throw new InvalidModelGeometryError("The server returned a draft that differs from the submitted correction.");
    }
    return saved;
  },
  async publishDraft(scope: FloorPlanModelScope, signal: AbortSignal, draft: FloorPlanDraft) {
    const revisionId = uuid.parse(draft.revisionId);
    const payload = await api<unknown>(`${modelBase(scope)}/drafts/${revisionId}/publish`, {
      method: "POST",
      body: JSON.stringify({ expectedRevisionNo: draft.revisionNo }),
      signal,
      handle403Redirect: false,
    });
    const published = decodeFloorPlanDraft(payload, draft.sourceRevision);
    if (!sameSource(published, draft) || published.revisionId.toLowerCase() !== revisionId.toLowerCase() ||
        published.revisionNo !== draft.revisionNo || !isModelReviewed(published.geometry)) {
      throw new InvalidModelGeometryError("The server returned an unexpected published revision.");
    }
    return published;
  },
  async getPublishedRevision(scope: FloorPlanModelScope, signal: AbortSignal, sourceRevision: number) {
    return decodeFloorPlanDraft(await readPublished(scope, signal), sourceRevision);
  },
  async getPublished(scope: FloorPlanModelScope, signal: AbortSignal) {
    return decodeBuildingModel(await readPublished(scope, signal));
  },
};
