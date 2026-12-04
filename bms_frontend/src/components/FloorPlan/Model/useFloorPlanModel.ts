import { useEffect, useRef, useState } from "react";

import type { floorPlanModelApi, FloorPlanModelScope, GenerationStatus, RegisteredFloorPlanSource } from "@/api/floorPlanModel";
import { useProtectedImageUrl } from "@/hooks/useProtectedImageUrl";
import { onSessionLoss } from "@/keycloak";
import { InvalidModelGeometryError, type BuildingScene, type FloorPlanDraft, type GeometryDocument } from "./geometry";
import { originalSourceRaster } from "./sourcePlanImage";

export type ModelAudience = "admin" | "published";
export type SourceRegistration = "loading" | "verified" | "missing" | "unavailable";

// Each reader validates its response before supplying data to the view.
export type FloorPlanModelReader = {
  requestGeneration(scope: FloorPlanModelScope, signal: AbortSignal): Promise<GenerationStatus>;
  getStatus(scope: FloorPlanModelScope, signal: AbortSignal): Promise<GenerationStatus>;
  getSource?: typeof floorPlanModelApi.getSource;
  regenerate?: typeof floorPlanModelApi.regenerate;
  createManualDraft?: typeof floorPlanModelApi.createManualDraft;
  getDraft(scope: FloorPlanModelScope, signal: AbortSignal, sourceRevision: number): Promise<FloorPlanDraft>;
  correctDraft?(scope: FloorPlanModelScope, signal: AbortSignal, base: FloorPlanDraft, geometry: GeometryDocument): Promise<FloorPlanDraft>;
  publishDraft?(scope: FloorPlanModelScope, signal: AbortSignal, draft: FloorPlanDraft): Promise<FloorPlanDraft>;
  getPublishedRevision?(scope: FloorPlanModelScope, signal: AbortSignal, sourceRevision: number): Promise<FloorPlanDraft>;
  getPublished(scope: FloorPlanModelScope, signal: AbortSignal): Promise<BuildingScene>;
};

type ModelRevisions = {
  draft?: FloorPlanDraft;
  published?: FloorPlanDraft;
  draftProblem?: string;
};

type ModelState = ModelRevisions & {
  status?: GenerationStatus;
  scene?: BuildingScene;
  busy?: boolean;
  problem?: string;
  canCheckAgain?: boolean;
  autoPreview?: boolean;
};

const POLL_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 12_000;

export function useFloorPlanImage(imageUrl: string, originalSha256?: string) {
  const image = useProtectedImageUrl(imageUrl);
  const { resolvedImageUrl } = image;
  const [original, setOriginal] = useState<{ url: string; sha256: string; raster?: Blob; error?: string }>();

  useEffect(() => {
    if (!originalSha256 || !resolvedImageUrl) return;
    const controller = new AbortController();
    const unsubscribe = onSessionLoss(() => controller.abort());
    void (async () => {
      try {
        const response = await fetch(resolvedImageUrl, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load the original floor plan image.");
        const raster = await originalSourceRaster(await response.blob(), originalSha256);
        if (!controller.signal.aborted) setOriginal({ url: resolvedImageUrl, sha256: originalSha256, raster });
      } catch (error) {
        if (!controller.signal.aborted) setOriginal({
          url: resolvedImageUrl, sha256: originalSha256,
          error: error instanceof Error ? error.message : "Could not verify the original floor plan image.",
        });
      }
    })();
    return () => { controller.abort(); unsubscribe(); };
  }, [originalSha256, resolvedImageUrl]);

  const verified = original?.url === resolvedImageUrl && original.sha256 === originalSha256 ? original : undefined;
  return { ...image, verifiedRaster: verified?.raster, verificationError: verified?.error ?? null };
}

export function errorStatus(error: unknown) {
  if (typeof error === "object" && error !== null && "status" in error) return error.status;
}

async function optionalRevision(read: Promise<FloorPlanDraft>) {
  try {
    return await read;
  } catch (error) {
    if (errorStatus(error) !== 404) throw error;
  }
}

export async function readModelRevisions(
  scope: FloorPlanModelScope, status: GenerationStatus, reader: FloorPlanModelReader, signal: AbortSignal,
): Promise<ModelRevisions> {
  const [draftResult, published] = await Promise.all([
    (reader.getPublishedRevision || status.state === "DRAFT"
      ? optionalRevision(reader.getDraft(scope, signal, status.sourceRevision))
      : Promise.resolve(undefined)).then((draft) => ({ draft, error: undefined }), (error: unknown) => ({ draft: undefined, error })),
    reader.getPublishedRevision && optionalRevision(reader.getPublishedRevision(scope, signal, status.sourceRevision)),
  ]);
  if (draftResult.error) {
    if (published && draftResult.error instanceof InvalidModelGeometryError) {
      return { published, draftProblem: "The 3D draft could not be decoded. The published model is still available." };
    }
    throw draftResult.error;
  }
  const { draft } = draftResult;
  // The draft endpoint can still return an older draft after a newer revision is published.
  return { published, draft: draft && draft.revisionNo > (published?.revisionNo ?? 0) ? draft : undefined };
}

function readError(error: unknown, audience: ModelAudience): ModelState {
  if (error instanceof InvalidModelGeometryError) {
    return { problem: "The 3D model geometry is invalid or exceeds the viewer limits. You can still view the 2D plan." };
  }
  switch (errorStatus(error)) {
    case 401:
      return { problem: "Your session has expired. Sign in again to access 3D models." };
    case 403:
      return { problem: "You don’t have permission to access this 3D model." };
    case 404:
      return {
        problem: audience === "published"
          ? "No published 3D model is available. You can still view the 2D plan."
          : "The 3D model is unavailable. You can still view the 2D plan.",
      };
    default:
      return {
        problem: "Could not load the 3D model. You can still view the 2D plan.",
        canCheckAgain: true,
      };
  }
}

export function useFloorPlanModel(
  { tenantId, siteId, floorPlanId }: FloorPlanModelScope,
  audience: ModelAudience,
  reader: FloorPlanModelReader,
) {
  const [command, setCommand] = useState<{ action: string; count: number; initialStatus?: GenerationStatus }>({ action: "read", count: 0 });
  const [result, setResult] = useState<{ count: number; model: ModelState }>();
  const [registration, setRegistration] = useState<{
    count: number;
    state: SourceRegistration;
    source?: RegisteredFloorPlanSource;
  }>();
  const submittedGeneration = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!reader.getSource) return;
    const controller = new AbortController();
    const unsubscribe = onSessionLoss(() => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    const update = (state: SourceRegistration, source?: RegisteredFloorPlanSource) => {
      if (!controller.signal.aborted) setRegistration({ count: command.count, state, source });
    };
    void reader.getSource({ tenantId, siteId, floorPlanId }, signal).then(
      (source) => update("verified", source),
      (error: unknown) => update(errorStatus(error) === 404 ? "missing" : "unavailable"),
    );
    return () => { controller.abort(); unsubscribe(); };
  }, [command.count, floorPlanId, reader, siteId, tenantId]);

  useEffect(() => {
    const scope = { tenantId, siteId, floorPlanId };
    const controller = new AbortController();
    const unsubscribe = onSessionLoss(() => controller.abort());
    let timer: ReturnType<typeof setTimeout>;
    let sawActiveJob = command.action === "generate" || command.initialStatus !== undefined;
    let activeStatus: GenerationStatus | undefined;
    const requestSignal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    const update = (model: ModelState) => {
      if (!controller.signal.aborted) setResult({ count: command.count, model });
    };

    async function checkStatus(initialStatus?: GenerationStatus) {
      if (controller.signal.aborted) return;
      let checkedStatus: GenerationStatus | undefined;
      try {
        const status = initialStatus ?? await reader.getStatus(scope, requestSignal());
        checkedStatus = status;
        if (controller.signal.aborted) return;
        if (status.state === "QUEUED" || status.state === "PROCESSING") {
          sawActiveJob = true;
          activeStatus = status;
          update({ status, busy: true });
          timer = setTimeout(() => void checkStatus(), POLL_INTERVAL_MS);
          return;
        }
        activeStatus = undefined;

        if (status.state === "DRAFT" || reader.getPublishedRevision) {
          update({ status, busy: true });
          const revisions = await readModelRevisions(scope, status, reader, requestSignal());
          update({ status, ...revisions, autoPreview: sawActiveJob && !!revisions.draft });
          return;
        }

        update({ status });
      } catch (error) {
        if (controller.signal.aborted) return;
        const failure = readError(error, audience);
        if (activeStatus && failure.canCheckAgain) {
          update({ status: activeStatus, busy: true, problem: "Could not refresh generation status. Retrying…" });
          timer = setTimeout(() => void checkStatus(), POLL_INTERVAL_MS);
        } else {
          update({ status: checkedStatus, ...failure });
        }
      }
    }

    async function load() {
      try {
        if (audience === "published") {
          const scene = await reader.getPublished(scope, requestSignal());
          update({ scene });
          return;
        }
        const initialStatus = command.action === "generate"
          ? await reader.requestGeneration(scope, requestSignal())
          : command.initialStatus;
        if (!controller.signal.aborted) await checkStatus(initialStatus);
      } catch (error) {
        update(readError(error, audience));
      }
    }

    void load();
    return () => {
      controller.abort();
      unsubscribe();
      clearTimeout(timer);
    };
  }, [audience, command, floorPlanId, reader, siteId, tenantId]);

  const model = result?.count === command.count ? result.model : { busy: true };
  const currentRegistration = registration?.count === command.count ? registration : undefined;
  const source = currentRegistration?.source;
  const sourceChanged = !!source && !!model.status && model.status.sourceRevision !== source.geometrySource.revision;
  return {
    ...model,
    source,
    sourceChanged,
    sourceRegistration: currentRegistration?.state ?? (reader.getSource ? "loading" : "missing"),
    adoptRevisions: (revisions: ModelRevisions, status = model.status) => setResult({
      count: command.count,
      model: { status, ...revisions },
    }),
    checkAgain: (initialStatus?: GenerationStatus) => setCommand(({ count }) => ({ action: "read", count: count + 1, initialStatus })),
    generate: () => {
      if (audience === "admin" && model.status?.canGenerate && !model.busy && submittedGeneration.current !== command.count) {
        submittedGeneration.current = command.count;
        setCommand(({ count }) => ({ action: "generate", count: count + 1 }));
      }
    },
  };
}

type WorkingDraft = { base: FloorPlanDraft; geometry: GeometryDocument; attemptedGeometry?: GeometryDocument };
const workingCopies = new Map<string, WorkingDraft>();

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

function clearWorkingCopies() {
  workingCopies.clear();
  window.removeEventListener("beforeunload", warnBeforeUnload);
}

onSessionLoss(clearWorkingCopies);

function workspaceKey({ tenantId, siteId, floorPlanId }: FloorPlanModelScope) {
  return JSON.stringify([tenantId, siteId, floorPlanId]);
}

export function hasDraftCorrections(scope: FloorPlanModelScope) {
  return workingCopies.has(workspaceKey(scope));
}

export function discardDraftCorrections(scope: FloorPlanModelScope) {
  workingCopies.delete(workspaceKey(scope));
  if (workingCopies.size === 0) window.removeEventListener("beforeunload", warnBeforeUnload);
}

// Keep corrections in memory when navigating within the app and resume only in their original scope.
export function useDraftCorrections(scope: FloorPlanModelScope, audience: ModelAudience) {
  const key = workspaceKey(scope);
  const [working, setWorking] = useState(() => audience === "admin" ? workingCopies.get(key) : undefined);

  useEffect(() => onSessionLoss(() => setWorking(undefined)), []);

  function update(draft: WorkingDraft) {
    workingCopies.set(key, draft);
    window.addEventListener("beforeunload", warnBeforeUnload);
    setWorking(draft);
  }

  return {
    working,
    stage: (base: FloorPlanDraft, geometry: GeometryDocument) => {
      if (!working?.attemptedGeometry) update({ base, geometry });
    },
    setAttemptedGeometry: (attemptedGeometry?: GeometryDocument) => {
      if (working) update({ ...working, attemptedGeometry });
    },
    clear: () => {
      discardDraftCorrections(scope);
      setWorking(undefined);
    },
  };
}
