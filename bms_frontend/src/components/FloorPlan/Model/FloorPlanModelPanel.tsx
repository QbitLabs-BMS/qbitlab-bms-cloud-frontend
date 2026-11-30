import { Box, Map, Pencil } from "lucide-react";
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { floorPlanModelApi, type FloorPlanModelScope } from "@/api/floorPlanModel";
import { BmsButton, BmsCard } from "@/components/UI";
import { onSessionLoss } from "@/keycloak";
import FloorPlanGeometryEditor from "./FloorPlanGeometryEditor";
import { buildGeometryScene, PROVISIONAL_OPENING_HEIGHTS, type FloorPlanDraft } from "./geometry";
import {
  errorStatus, useDraftCorrections, useFloorPlanModel, type FloorPlanModelReader, type ModelAudience,
} from "./useFloorPlanModel";

const BuildingModelViewer = lazy(() => import("./BuildingModelViewer"));

class ViewerBoundary extends Component<
  { children: ReactNode; onReturnToPlan: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <div role="alert" className="space-y-2 rounded-2xl border border-white/10 bg-slate-950 p-4 text-sm text-slate-200">
        <p>The 3D viewer could not start on this device.</p>
        <BmsButton type="button" variant="secondary" onClick={this.props.onReturnToPlan}>
          Return to 2D plan
        </BmsButton>
      </div>
    ) : this.props.children;
  }
}

type Props = {
  scope: FloorPlanModelScope;
  audience: ModelAudience;
  reader?: FloorPlanModelReader;
  children: ReactNode;
  imageUrl?: string;
};

const statusLabels = {
  NOT_REQUESTED: "3D generation has not been requested.",
  QUEUED: "3D generation queued.",
  PROCESSING: "Generating 3D model.",
  DRAFT: "3D draft ready for review.",
  UNSUITABLE: "This floor plan is unsuitable for automatic 3D generation.",
  FAILED: "3D generation failed.",
};

export default function FloorPlanModelPanel(props: Props) {
  const { tenantId, siteId, floorPlanId } = props.scope;
  return <ScopedModelPanel key={JSON.stringify([props.audience, tenantId, siteId, floorPlanId])} {...props} />;
}

type ModelView = "plan" | "model" | "editor" | "latest";

function correctionMessage(error: unknown) {
  if (errorStatus(error) === 422) {
    const message = typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
    const detail = typeof message === "string" && message !== "Request failed (422)" ? message.slice(0, 240) : undefined;
    return detail ? `The server rejected the geometry. ${detail}` : "The server rejected the geometry. Check the geometry and try again.";
  }
  return "Could not confirm the draft save. Your corrections are still available.";
}

function ScopedModelPanel({ scope, audience, reader = floorPlanModelApi, imageUrl, children }: Props) {
  const { working, stage, clear } = useDraftCorrections(scope, audience);
  const [selectedView, setSelectedView] = useState<ModelView | null>(working ? "editor" : null);
  const [editorOpened, setEditorOpened] = useState(!!working);
  const [editorCycle, setEditorCycle] = useState(0);
  const [verifiedSource, setVerifiedSource] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const [checkedLatest, setCheckedLatest] = useState(false);
  const [latest, setLatest] = useState<FloorPlanDraft>();
  const pending = useRef<AbortController | null>(null);
  const model = useFloorPlanModel(scope, audience, reader);
  const base = working?.base ?? model.draft;
  const differentDraft = working && model.draft && model.draft.revisionId !== working.base.revisionId
    ? model.draft
    : undefined;
  const newestDraft = latest ?? differentDraft;
  const latestSourceChanged = newestDraft && base && (newestDraft.sourceRevision !== base.sourceRevision ||
    newestDraft.sourceSha256.toLowerCase() !== base.sourceSha256.toLowerCase());
  const hasConflict = conflict || !!differentDraft;
  const source = base?.geometry.source;
  const sourceKey = source ? JSON.stringify([imageUrl, source.revision, source.sha256, source.width, source.height, editorCycle]) : undefined;
  const verified = !!sourceKey && verifiedSource === sourceKey;
  const canEdit = audience === "admin" && !!base && !!imageUrl && !!reader.correctDraft;
  const workingScene = useMemo(() => {
    if (!working) return undefined;
    try {
      return buildGeometryScene(working.geometry);
    } catch {
      return undefined;
    }
  }, [working]);
  const draftScene = working ? workingScene : model.scene;
  const view = selectedView ?? (model.autoPreview ? "model" : "plan");
  const scene = view === "latest" ? newestDraft?.scene : draftScene;
  const showModel = !!scene && (view === "model" || view === "latest");
  const previewAvailable = !!draftScene;

  useEffect(() => {
    const abort = () => pending.current?.abort();
    const unsubscribe = onSessionLoss(() => {
      abort();
      setSaving(false);
    });
    return () => { abort(); unsubscribe(); };
  }, []);

  function openEditor() {
    setEditorOpened(true);
    setSelectedView("editor");
  }

  function finishRequest(controller: AbortController) {
    if (pending.current === controller) pending.current = null;
    if (!controller.signal.aborted) setSaving(false);
  }

  function requestSignal(controller: AbortController) {
    return AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
  }

  async function save() {
    if (!working || !workingScene || !verified || model.busy || hasConflict || pending.current || !reader.correctDraft) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSaveMessage("");
    try {
      const saved = await reader.correctDraft(scope, requestSignal(controller), working.base, working.geometry);
      if (controller.signal.aborted) return;
      model.adoptDraft(saved);
      clear();
      setSaveMessage(`Draft revision ${saved.revisionNo} saved. Administrator review is still required.`);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (errorStatus(error) === 409 || errorStatus(error) === 404) {
        setConflict(true);
      } else {
        setSaveMessage(correctionMessage(error));
      }
    } finally {
      finishRequest(controller);
    }
  }

  async function reviewLatest() {
    if (!working || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSaveMessage("");
    try {
      const status = await reader.getStatus(scope, requestSignal(controller));
      const draft = await reader.getDraft(scope, requestSignal(controller), status.sourceRevision);
      if (controller.signal.aborted) return;
      setLatest(draft);
      setCheckedLatest(true);
      setSelectedView("latest");
    } catch {
      if (controller.signal.aborted) return;
      setCheckedLatest(true);
      setSaveMessage("The latest draft is unavailable. Your unsaved corrections are still available.");
    } finally {
      finishRequest(controller);
    }
  }

  function discard() {
    if (pending.current || !window.confirm("Discard your unsaved geometry corrections?")) return;
    clear();
    setEditorCycle((cycle) => cycle + 1);
    setConflict(false);
    setCheckedLatest(false);
    setLatest(undefined);
    setSaveMessage("");
    if (newestDraft) model.adoptDraft(newestDraft);
    else if (hasConflict) {
      setSelectedView("plan");
      model.checkAgain();
    }
  }

  return (
    <div className="space-y-4">
      <BmsCard variant="section" className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2" aria-label="Floor plan views">
          <BmsButton
            type="button"
            size="sm"
            variant={view === "plan" ? "primary" : "secondary"}
            aria-pressed={view === "plan"}
            onClick={() => setSelectedView("plan")}
          >
            <Map size={16} aria-hidden /> 2D Plan
          </BmsButton>
          <BmsButton
            type="button"
            size="sm"
            variant={view === "model" ? "primary" : "secondary"}
            aria-pressed={view === "model"}
            disabled={!previewAvailable}
            onClick={() => setSelectedView("model")}
          >
            <Box size={16} aria-hidden /> {audience === "admin" ? "3D Draft" : "3D Model"}
          </BmsButton>
          {canEdit && (
            <BmsButton type="button" size="sm" variant={view === "editor" ? "primary" : "secondary"}
              aria-pressed={view === "editor"} onClick={openEditor}>
              <Pencil size={16} aria-hidden /> Edit geometry
            </BmsButton>
          )}
          {audience === "admin" && model.status?.canGenerate && (
            <BmsButton type="button" size="sm" disabled={model.busy || saving} onClick={() => {
              setSelectedView(null);
              model.generate();
            }}>
              {model.status.state === "NOT_REQUESTED" ? "Generate 3D Model" : "Retry 3D Generation"}
            </BmsButton>
          )}
          {model.canCheckAgain && (
            <BmsButton type="button" size="sm" variant="secondary" disabled={saving} onClick={model.checkAgain}>Check again</BmsButton>
          )}
        </div>
        <div role="status" className="space-y-1 text-sm text-slate-300">
          {model.status && <p>{statusLabels[model.status.state]}</p>}
          {model.status?.detail && <p>{model.status.detail}</p>}
          {model.status?.attempts !== undefined && model.status.attempts > 0 && (
            <p>Generation attempts {model.status.attempts}</p>
          )}
          {model.busy && !model.status && <p>Checking for a 3D model…</p>}
          {model.busy && model.status?.state === "DRAFT" && <p>Loading 3D draft…</p>}
          {model.busy && (model.status?.state === "QUEUED" || model.status?.state === "PROCESSING") && (
            <progress className="w-full max-w-xs accent-cyan-400" aria-label="3D generation progress" />
          )}
          {model.problem && <p className="text-amber-200">{model.problem}</p>}
          {working && <p>Unsaved geometry corrections for draft revision {working.base.revisionNo}.</p>}
          {saveMessage && <p className="text-amber-200">{saveMessage}</p>}
        </div>
      </BmsCard>

      <div hidden={view !== "plan" && (canEdit || showModel)} className="space-y-6">
        {children}
      </div>
      {canEdit && editorOpened && (
        <div hidden={view !== "editor"} className="space-y-3">
          <FloorPlanGeometryEditor
            key={sourceKey}
            imageUrl={imageUrl}
            geometry={working?.geometry ?? base.geometry}
            busy={saving}
            onChange={(geometry) => stage(base, geometry)}
            onVerification={(ready) => setVerifiedSource(ready ? sourceKey : undefined)}
          />
          {hasConflict && (
            <p role="alert" className="text-sm text-amber-200">
              The draft or source changed on the server. Your unsaved corrections remain on the original draft.
            </p>
          )}
          {working && !workingScene && (
            <p role="alert" className="text-sm text-amber-200">
              Fix invalid dimensions, duplicate walls or opening endpoints and references before previewing or saving.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <BmsButton type="button" size="sm" variant="secondary" disabled={!previewAvailable}
              onClick={() => setSelectedView("model")}>Preview in 3D</BmsButton>
            <BmsButton type="button" size="sm" disabled={!working || !verified || !workingScene || saving || model.busy || hasConflict}
              onClick={() => void save()}>{saving ? "Working…" : "Save corrected draft"}</BmsButton>
            {hasConflict && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving}
                onClick={() => {
                  if (newestDraft) setSelectedView("latest");
                  else void reviewLatest();
                }}>Inspect latest draft</BmsButton>
            )}
            {working && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving} onClick={discard}>
                {newestDraft ? "Discard edits and use latest draft" : "Discard corrections"}
              </BmsButton>
            )}
          </div>
          {hasConflict && checkedLatest && !newestDraft && (
            <p className="text-sm text-slate-300">You can keep editing this local copy or discard it and reload the current model.</p>
          )}
        </div>
      )}
      {showModel && scene && (
        <div className="space-y-2">
          {view === "latest" && (
            <p className="text-sm text-slate-300">
              Server draft revision {newestDraft?.revisionNo}, source revision {newestDraft?.sourceRevision}.
              {latestSourceChanged && " The source image changed."}
            </p>
          )}
          {view === "model" && working && <p className="text-sm text-slate-300">Preview of unsaved geometry corrections.</p>}
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-amber-200" aria-label="Model review notes">
            {scene.reviewRequired && <li>Manual review required.</li>}
            <li>{scene.estimatedScale ? "Uncalibrated scale. Estimated preview proportions." : "Calibrated plan scale."}</li>
            {(scene.frames.length > 0 || scene.glazing.length > 0) && (
              scene.estimatedScale ? <li>Opening heights are estimated.</li> : (
                <li>
                  Display estimates are up to {PROVISIONAL_OPENING_HEIGHTS.door} m for door height,{" "}
                  {PROVISIONAL_OPENING_HEIGHTS.window} m for window height, and {PROVISIONAL_OPENING_HEIGHTS.sill} m for sill height.
                </li>
              )
            )}
          </ul>
          <ViewerBoundary key={view} onReturnToPlan={() => setSelectedView(working ? "editor" : "plan")}>
            <Suspense fallback={<p role="status" className="p-4 text-slate-300">Loading 3D viewer…</p>}>
              <BuildingModelViewer scene={scene} onReturnToPlan={() => setSelectedView(working ? "editor" : "plan")} />
            </Suspense>
          </ViewerBoundary>
        </div>
      )}
    </div>
  );
}
