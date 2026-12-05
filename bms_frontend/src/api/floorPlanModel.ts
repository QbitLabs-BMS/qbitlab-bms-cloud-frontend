import { z } from "zod";

import {
  decodeBuildingModel,
  decodeFloorPlanDraft,
  InvalidModelGeometryError,
  isModelReviewed,
  type FloorPlanDraft,
  type GeometryDocument,
} from "@/components/FloorPlan/Model/geometry";
import { BACKEND_URL } from "@/utils/config";
import { api } from "./http";

export type FloorPlanModelScope = {
  tenantId: string;
  siteId: string;
  floorPlanId: string;
};

const uuid = z.guid();
const revision = z.int().positive();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/i);
const dimension = z.int().min(1).max(5000);
const sourceSchema = z.object({
  floorPlanId: uuid,
  sourceRevision: revision,
  sha256,
  width: dimension,
  height: dimension,
  coordinateFrame: z.object({
    origin: z.literal("top-left"),
    positiveX: z.literal("right"),
    positiveY: z.literal("down"),
    unit: z.literal("source-pixel"),
  }),
  originalFileUrl: z.string(),
  parentDrawingId: uuid.nullable(),
  parentSourceRevision: revision.nullable(),
  parentSourceSha256: sha256.nullable(),
  crop: z.object({
    x: z.int().nonnegative(),
    y: z.int().nonnegative(),
    width: dimension,
    height: dimension,
  }).nullable(),
});
export type RegisteredFloorPlanSource = Omit<z.infer<typeof sourceSchema>,
  "floorPlanId" | "sourceRevision" | "sha256" | "width" | "height" | "coordinateFrame"> & {
  geometrySource: GeometryDocument["source"];
};

const findingSchema = z.object({ code: z.string(), message: z.string(), guidance: z.string() });
const generationSchema = z.object({
  floorPlanId: uuid,
  sourceRevision: revision,
  recognitionEnabled: z.boolean(),
  state: z.enum(["NOT_REQUESTED", "QUEUED", "PROCESSING", "DRAFT", "UNSUITABLE", "FAILED"]),
  attempts: z.int().nonnegative().optional(),
  error: z.string().nullish(),
  findings: z.array(findingSchema).optional(),
  jobSourceRevision: revision.optional(),
});

export type GenerationStatus = {
  state: z.infer<typeof generationSchema>["state"];
  sourceRevision: number;
  recognitionEnabled: boolean;
  attempts?: number;
  canGenerate: boolean;
  detail?: string;
  error?: string;
  findings?: z.infer<typeof findingSchema>[];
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

function isAdjacentStoredWidth(saved: number, submitted: number) {
  if (saved === submitted || !Number.isFinite(saved) || !Number.isFinite(submitted) || saved <= 0 || submitted <= 0 ||
      Number.isInteger(submitted)) return false;

  // Positive binary64 values are ordered by their unsigned bit patterns.
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, Math.min(saved, submitted));
  bits.setBigUint64(0, bits.getBigUint64(0) + 1n);
  return bits.getFloat64(0) === Math.max(saved, submitted);
}

function matchesCorrectionGeometry(saved: GeometryDocument, submitted: GeometryDocument) {
  // MySQL's JSON round-trip can shift a fractional window width by one representable value.
  const windows = saved.windows.map((window, index) => {
    const expected = submitted.windows[index];
    return expected?.id === window.id && isAdjacentStoredWidth(window.widthPx, expected.widthPx)
      ? { ...window, widthPx: expected.widthPx }
      : window;
  });
  return orderedGeometry({ ...saved, windows }) === orderedGeometry(submitted);
}

export function isSameDraftRevision(current: FloorPlanDraft, base: FloorPlanDraft) {
  return sameSource(current, base) && current.revisionNo === base.revisionNo &&
    current.revisionId.toLowerCase() === base.revisionId.toLowerCase();
}

export function matchesSavedDraft(saved: FloorPlanDraft, base: FloorPlanDraft, geometry: GeometryDocument) {
  return !saved.geometryReadOnly && sameSource(saved, base) && saved.revisionNo === base.revisionNo + 1 &&
    saved.revisionId.toLowerCase() !== base.revisionId.toLowerCase() &&
    matchesCorrectionGeometry(saved.geometry, geometry);
}

function decodeGeneration(scope: FloorPlanModelScope, payload: unknown): GenerationStatus {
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
    error: status.error ?? undefined,
    findings: status.findings,
  };
}

function sourceExpectation({ geometrySource }: RegisteredFloorPlanSource) {
  return { expectedSourceRevision: geometrySource.revision, expectedSourceSha256: geometrySource.sha256 };
}

export const floorPlanModelApi = {
  async getSource(scope: FloorPlanModelScope, signal: AbortSignal): Promise<RegisteredFloorPlanSource> {
    const base = modelBase(scope);
    const payload = await api<unknown>(`${base}/source`, { signal, handle403Redirect: false });
    const { floorPlanId, sourceRevision, sha256, width, height, coordinateFrame, originalFileUrl, ...provenance } =
      sourceSchema.parse(payload);
    const expectedPath = `${base.slice(0, -"/model".length)}/original-file`;
    if (floorPlanId.toLowerCase() !== scope.floorPlanId.toLowerCase() ||
        originalFileUrl.toLowerCase() !== expectedPath.toLowerCase()) {
      throw new Error("Registered source is for a different floor plan");
    }
    return {
      ...provenance,
      originalFileUrl: `${BACKEND_URL}${originalFileUrl}`,
      geometrySource: { revision: sourceRevision, sha256, width, height, coordinateFrame },
    };
  },
  async requestGeneration(scope: FloorPlanModelScope, signal: AbortSignal) {
    return decodeGeneration(scope, await api<unknown>(`${modelBase(scope)}/generations`, {
      method: "POST", signal, handle403Redirect: false,
    }));
  },
  async regenerate(scope: FloorPlanModelScope, signal: AbortSignal, source: RegisteredFloorPlanSource) {
    return decodeGeneration(scope, await api<unknown>(`${modelBase(scope)}/generations/regenerate`, {
      method: "POST", body: JSON.stringify(sourceExpectation(source)), signal, handle403Redirect: false,
    }));
  },
  async getStatus(scope: FloorPlanModelScope, signal: AbortSignal) {
    return decodeGeneration(scope, await api<unknown>(`${modelBase(scope)}/status`, {
      signal, handle403Redirect: false,
    }));
  },
  async createManualDraft(scope: FloorPlanModelScope, signal: AbortSignal, source: RegisteredFloorPlanSource, geometry: GeometryDocument) {
    // With no current model, request the first revision. Any intervening or historical revision causes a conflict.
    const payload = await api<unknown>(`${modelBase(scope)}/drafts/manual`, {
      method: "POST",
      body: JSON.stringify({ ...sourceExpectation(source), expectedLatestRevisionNo: 0, geometry }),
      signal,
      handle403Redirect: false,
    });
    const draft = decodeFloorPlanDraft(payload, source.geometrySource.revision);
    if (draft.revisionNo !== 1 || draft.sourceSha256.toLowerCase() !== source.geometrySource.sha256.toLowerCase() ||
        orderedGeometry(draft.geometry) !== orderedGeometry(geometry)) {
      throw new InvalidModelGeometryError("The server returned an unexpected manual draft.");
    }
    return draft;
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
