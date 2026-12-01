import { useEffect, useState } from "react";

import type { FloorPlanModelScope, GenerationStatus } from "@/api/floorPlanModel";
import { onSessionLoss } from "@/keycloak";
import { InvalidModelGeometryError, type BuildingScene, type FloorPlanDraft, type GeometryDocument } from "./geometry";

export type ModelAudience = "admin" | "published";

// Each reader validates its response before supplying data to the view.
export type FloorPlanModelReader = {
  requestGeneration(scope: FloorPlanModelScope, signal: AbortSignal): Promise<GenerationStatus>;
  getStatus(scope: FloorPlanModelScope, signal: AbortSignal): Promise<GenerationStatus>;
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
const POLL_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 12_000;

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
  const [command, setCommand] = useState({ action: "read", count: 0 });
  const [result, setResult] = useState<{ count: number; model: ModelState }>();

  useEffect(() => {
    const scope = { tenantId, siteId, floorPlanId };
    const controller = new AbortController();
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout>;
    let sawActiveJob = command.action === "generate";
    const requestSignal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    const update = (model: ModelState) => {
      if (!controller.signal.aborted) setResult({ count: command.count, model });
    };

    async function checkStatus(initialStatus?: GenerationStatus) {
      try {
        const status = initialStatus ?? await reader.getStatus(scope, requestSignal());
        if (controller.signal.aborted) return;
        if (status.recognitionEnabled && (status.state === "QUEUED" || status.state === "PROCESSING")) {
          sawActiveJob = true;
          const timeLeft = deadline - Date.now();
          if (timeLeft <= 0) {
            update({
              status,
              problem: "Generation is still running. Check the status again in a moment.",
              canCheckAgain: true,
            });
            return;
          }
          update({ status, busy: true });
          timer = setTimeout(() => void checkStatus(), Math.min(POLL_INTERVAL_MS, timeLeft));
          return;
        }

        if (status.state === "DRAFT" || reader.getPublishedRevision) {
          update({ status, busy: true });
          const revisions = await readModelRevisions(scope, status, reader, requestSignal());
          update({ status, ...revisions, autoPreview: sawActiveJob && !!revisions.draft });
          return;
        }

        update({ status });
      } catch (error) {
        update(readError(error, audience));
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
          : undefined;
        if (!controller.signal.aborted) await checkStatus(initialStatus);
      } catch (error) {
        update(readError(error, audience));
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [audience, command, floorPlanId, reader, siteId, tenantId]);

  const model = result?.count === command.count ? result.model : { busy: true };
  return {
    ...model,
    adoptRevisions: (revisions: ModelRevisions, status = model.status) => setResult({
      count: command.count,
      model: { status, ...revisions },
    }),
    checkAgain: () => setCommand(({ count }) => ({ action: "read", count: count + 1 })),
    generate: () => {
      if (audience === "admin" && model.status?.canGenerate && !model.busy) {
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
