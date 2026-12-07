import { isAlignedPlacement, isStaleWall, type EquipmentLayer } from "@/components/Equipment/equipmentPlacement";
import { Box, Map as MapIcon, Pencil } from "lucide-react";
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { floorPlanModelApi, isSameDraftRevision, matchesSavedDraft,
  type FloorPlanModelScope, type RegisteredFloorPlanSource } from "@/api/floorPlanModel";
import { buildingError, buildingsApi } from "@/api/buildings";
import { BmsButton, BmsCard } from "@/components/UI";
import { onSessionLoss } from "@/keycloak";
import FloorPlanGeometryEditor, { geometryIssueGuidance } from "./FloorPlanGeometryEditor";
import { buildGeometryScene, changedWallIds, decodeFloorPlanDraft, emptyManualGeometry, isModelReviewed, manualGeometryIssue, PROVISIONAL_OPENING_HEIGHTS,
  type BuildingScene, type FloorPlanDraft, type GeometryDocument } from "./geometry";
import { diagnoseGeometry, geometryIssueLabels, type RepairIssue } from "./geometryRepair";
import type { EquipmentEditing } from "./EquipmentPlacementEditor";
import { inspectRaster } from "./sourcePlanImage";
import {
  errorStatus, readModelRevisions, useDraftCorrections, useFloorPlanImage, useFloorPlanModel,
  type FloorPlanModelReader, type ModelAudience, type SourceRegistration,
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
        <p>The 3D viewer could not load.</p>
        <BmsButton type="button" onClick={() => this.setState({ failed: false })}>Retry 3D</BmsButton>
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
  children: ReactNode | ((source: BuildingScene["source"], published: FloorPlanDraft | undefined,
    imageUrl: string | undefined, registration: SourceRegistration) => ReactNode);
  imageUrl?: string;
  equipment?: EquipmentLayer;
  equipmentPreview?: EquipmentLayer & { drafts: EquipmentLayer["placements"] };
  equipmentEditing?: EquipmentEditing;
  geometryOnly?: boolean;
  buildingDraft?: {
    buildingId: string; operationId: string; levelId: string; draftVersion: number;
    model: FloorPlanDraft; published?: FloorPlanDraft; pending: boolean; newerRevision: boolean; wallHeightMeters: number;
  };
  onGeometryRefresh?: () => void;
  onGeometrySaved?: () => void;
  onPendingRepairs?: (pending: boolean) => void;
  onWorkingChange?: () => void;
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
  return <ScopedModelPanel key={JSON.stringify([props.audience, tenantId, siteId, floorPlanId,
    props.buildingDraft?.operationId, props.buildingDraft?.levelId])} {...props} />;
}

export function buildingCorrectionScope(scope: FloorPlanModelScope, operationId: string, levelId: string) {
  return { ...scope, floorPlanId: JSON.stringify([scope.floorPlanId, operationId, levelId]) };
}

type ModelView = "plan" | "model" | "published" | "editor" | "latest" | "manual";
type GeometryHistory = { base: FloorPlanDraft; past: GeometryDocument[]; future: GeometryDocument[] };

function sourceKey(source: RegisteredFloorPlanSource) {
  const { revision, sha256, width, height } = source.geometrySource;
  return JSON.stringify([source.originalFileUrl, revision, sha256.toLowerCase(), width, height]);
}

function validationMessage(error: unknown) {
  if (errorStatus(error) === 422) {
    const message = typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
    const detail = typeof message === "string" && message !== "Request failed (422)" ? message.slice(0, 240) : undefined;
    if (detail && /calibrat|scale/i.test(detail)) return `The server rejected the model calibration. ${detail}`;
    if (detail && /equipment|wall binding/i.test(detail)) return `The server rejected an equipment reference. ${detail}`;
    return detail ? `The server rejected the geometry. ${detail}` : "The server rejected the geometry. Check the geometry and try again.";
  }
}

function GeometryDiagnostics({ issues, onLocate, onRepair }: {
  issues: readonly RepairIssue[];
  onLocate?: (issue: RepairIssue, wallId?: string) => void;
  onRepair?: () => void;
}) {
  if (!issues.length) return null;
  return (
    <details className="rounded-lg border border-white/15 bg-slate-950 px-3 py-2 text-sm text-slate-200">
      <summary className="cursor-pointer font-medium">{issues.length} geometry {issues.length === 1 ? "issue" : "issues"}</summary>
      <div className="mt-2 space-y-3">
        {onRepair && <BmsButton type="button" size="sm" variant="secondary" onClick={onRepair}>Repair Geometry</BmsButton>}
        {(["error", "warning"] as const).map((severity) => {
          const matches = issues.filter((issue) => issue.severity === severity);
          if (!matches.length) return null;
          const types = [...new Set(matches.map(({ type }) => type))];
          return <section key={severity} aria-label={severity === "error" ? "Errors" : "Warnings"}>
            <h3 className="font-semibold">{severity === "error" ? "Errors" : "Advisory warnings"} ({matches.length})</h3>
            {types.map((type) => <details className="mt-1 pl-3" key={type}>
              <summary className="cursor-pointer">{geometryIssueLabels[type]} ({matches.filter((issue) => issue.type === type).length})</summary>
              <ul className="mt-1 space-y-1">
                {matches.filter((issue) => issue.type === type).map((issue) => <li key={issue.id} className="flex flex-wrap items-center gap-x-2">
                  <span>{issue.message} {geometryIssueGuidance(issue)}</span>
                  {onLocate && (issue.opening || issue.type === "boundary") && <BmsButton type="button" size="sm"
                    variant="secondary" onClick={() => onLocate(issue)}>Show on drawing</BmsButton>}
                  {onLocate && !issue.opening && issue.type !== "boundary" && issue.wallIds.map((id) => <BmsButton key={id} type="button" size="sm" variant="secondary"
                    aria-label={`Show wall ${id} on drawing`} onClick={() => onLocate(issue, id)}>Show wall {id}</BmsButton>)}
                </li>)}
              </ul>
            </details>)}
          </section>;
        })}
      </div>
    </details>
  );
}

function ScopedModelPanel({ scope, audience, reader: floorReader = floorPlanModelApi, imageUrl, children, equipment,
  equipmentPreview, equipmentEditing, geometryOnly = false, buildingDraft, onGeometrySaved, onGeometryRefresh,
  onPendingRepairs, onWorkingChange }: Props) {
  const selectedDraft = buildingDraft?.model;
  const reader = useMemo<FloorPlanModelReader>(() => selectedDraft ? {
    requestGeneration: floorPlanModelApi.requestGeneration,
    getPublished: floorPlanModelApi.getPublished,
    getSource: floorPlanModelApi.getSource,
    getStatus: async () => ({ state: "DRAFT", sourceRevision: selectedDraft.sourceRevision, recognitionEnabled: false, canGenerate: false }),
    getDraft: async () => selectedDraft,
  } : floorReader, [floorReader, selectedDraft]);
  const { working, stage, setAttemptedGeometry, clear } = useDraftCorrections(buildingDraft
    ? buildingCorrectionScope(scope, buildingDraft.operationId, buildingDraft.levelId) : scope, audience);
  const hasWorking = !!working;
  useEffect(() => { onWorkingChange?.(); }, [hasWorking, onWorkingChange]);
  const [selectedView, setSelectedView] = useState<ModelView | null>(working || geometryOnly ? "editor" : null);
  const [repairTarget, setRepairTarget] = useState<{ issueId?: string; wallId?: string }>();
  const [repairNotice, setRepairNotice] = useState("");
  const [editorCycle, setEditorCycle] = useState(0);
  const [verifiedSource, setVerifiedSource] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [pendingRepairs, setPendingRepairs] = useState(false);
  const reportPendingRepairs = useCallback((pending: boolean) => {
    setPendingRepairs(pending);
    onPendingRepairs?.(pending);
  }, [onPendingRepairs]);
  const [saveMessage, setSaveMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const [publicationConflict, setPublicationConflict] = useState(false);
  const [publicationBaseline, setPublicationBaseline] = useState<FloorPlanDraft>();
  const [checkedLatest, setCheckedLatest] = useState(false);
  const [history, setHistory] = useState<GeometryHistory>();
  const [manual, setManual] = useState<{ source: RegisteredFloorPlanSource; geometry: GeometryDocument; conflict?: boolean }>();
  const [latest, setLatest] = useState<{
    revisions: Awaited<ReturnType<typeof readModelRevisions>>;
    status: Awaited<ReturnType<FloorPlanModelReader["getStatus"]>>;
  }>();
  const pending = useRef<AbortController | null>(null);
  const loaded = useFloorPlanModel(scope, audience, reader);
  const model = buildingDraft ? { ...loaded, published: buildingDraft.published } : loaded;
  const registered = model.sourceChanged ? undefined : model.source;
  const registeredKey = registered && sourceKey(registered);
  const currentRevision = model.draft ?? model.published;
  const publicationSourceChanged = publicationBaseline && (
    !!model.status && model.status.sourceRevision !== publicationBaseline.sourceRevision ||
    !!registered && (registered.geometrySource.revision !== publicationBaseline.sourceRevision ||
      registered.geometrySource.sha256.toLowerCase() !== publicationBaseline.sourceSha256.toLowerCase())
  );
  const publicationRevisionChanged = publicationBaseline && currentRevision &&
    currentRevision.sourceRevision === publicationBaseline.sourceRevision &&
    !isSameDraftRevision(publicationBaseline, currentRevision);
  const originalImageUrl = registered?.originalFileUrl ?? imageUrl;
  const manualSourceKey = manual && sourceKey(manual.source);
  const currentBase = buildingDraft ? selectedDraft : model.draft ?? model.published;
  const base = working?.base ?? currentBase;
  const activeHistory = base && history && isSameDraftRevision(base, history.base) ? history : undefined;
  const differentBase = working && currentBase && !isSameDraftRevision(currentBase, working.base)
    ? currentBase
    : undefined;
  const newestBase = latest?.revisions.draft ?? latest?.revisions.published ?? differentBase;
  const latestSourceChanged = newestBase && base && (newestBase.sourceRevision !== base.sourceRevision ||
    newestBase.sourceSha256.toLowerCase() !== base.sourceSha256.toLowerCase());
  const hasConflict = conflict || !!differentBase ||
    !!(working && model.status && working.base.sourceRevision !== model.status.sourceRevision) ||
    !!(working && registered && working.base.sourceSha256.toLowerCase() !== registered.geometrySource.sha256.toLowerCase());
  const source = base?.geometry.source;
  const editorSourceKey = source ? JSON.stringify([originalImageUrl, source.revision, source.sha256, source.width, source.height, editorCycle]) : undefined;
  const verified = !!editorSourceKey && verifiedSource === editorSourceKey;
  const canEdit = audience === "admin" && !!base && !base.geometryReadOnly && !!originalImageUrl &&
    (!!buildingDraft || !!reader.correctDraft);
  const workingScene = useMemo(() => {
    if (!working) return undefined;
    try {
      return buildGeometryScene(working.geometry, true);
    } catch {
      return undefined;
    }
  }, [working]);
  const previewOnPublishedGeometry = audience === "admin" && !working && !model.draft && !!equipmentPreview && !!model.published;
  const draftScene = working ? workingScene : model.draft?.scene ?? model.scene ?? (previewOnPublishedGeometry ? model.published?.scene : undefined);
  const view = selectedView ?? (model.autoPreview ? "model" : "plan");
  const scene = view === "latest" ? newestBase?.scene : view === "published" ? model.published?.scene : draftScene;
  const showModel = !!scene && (view === "model" || view === "published" || view === "latest");
  const editorGeometry = working?.geometry ?? base?.geometry;
  const editorScene = working ? workingScene : base?.scene;
  const visibleGeometry = view === "published" ? model.published?.geometry :
    view === "latest" ? newestBase?.geometry : working?.geometry ?? model.draft?.geometry ??
      (previewOnPublishedGeometry ? model.published?.geometry : undefined);
  const mountedWallIds = useMemo(() => [...new Set([
    ...equipment?.placements ?? [], ...equipmentPreview?.drafts ?? [],
  ].flatMap((item) => item.mountingMode === "WALL" && item.wallId ? [item.wallId] : []))], [equipment, equipmentPreview]);
  const editorIssues = useMemo(() => diagnoseGeometry(editorGeometry, editorScene, mountedWallIds), [editorGeometry, editorScene, mountedWallIds]);
  const visibleIssues = useMemo(() => visibleGeometry === editorGeometry && scene === editorScene ? editorIssues :
    diagnoseGeometry(visibleGeometry, scene, mountedWallIds), [visibleGeometry, scene, editorGeometry, editorScene, editorIssues, mountedWallIds]);
  const planSource = registered?.geometrySource ?? (!reader.getSource ? (currentBase?.scene ?? model.scene)?.source : undefined);
  const registration = model.sourceChanged ? "unavailable" : model.sourceRegistration;
  const registeredAndIdle = audience === "admin" && !!registered && !!model.status && !model.busy &&
    !model.problem && !model.draftProblem && !saving;
  const canRegenerate = registeredAndIdle && !!reader.regenerate && !!model.status?.recognitionEnabled &&
    (model.status.state === "FAILED" || model.status.state === "UNSUITABLE") && !manual;
  const canStartManual = registeredAndIdle && !!reader.createManualDraft && !currentBase && !working &&
    model.status?.state !== "QUEUED" && model.status?.state !== "PROCESSING" && model.status?.state !== "DRAFT";
  const showManual = audience === "admin" && view === "manual" && !!manual;
  const manualBlocked = !!manual && (manual.conflict || manualSourceKey !== registeredKey || !canStartManual);
  const manualIssue = useMemo(() => manual && manualGeometryIssue(manual.geometry), [manual]);
  const publishedPlacementView = !!scene && scene === model.published?.scene && (view === "published" || view === "model" && previewOnPublishedGeometry);
  const draftPlacementView = view === "model" && !working && !!scene && scene === model.draft?.scene &&
    !!scene.floorMesh?.length;
  const placementView = audience === "admin" && equipmentEditing && (publishedPlacementView || draftPlacementView);
  const sceneSource = scene?.source;
  const registeredSource = registered?.geometrySource;
  const placementSource = placementView && equipmentEditing.onPlace && registered && sceneSource &&
    sceneSource.revision === registeredSource?.revision && sceneSource.sha256.toLowerCase() === registeredSource.sha256.toLowerCase() &&
    sceneSource.width === registeredSource.width && sceneSource.height === registeredSource.height ? registered : undefined;
  const { verifiedRaster, verificationError, imageLoadError } = useFloorPlanImage(
    placementSource?.originalFileUrl ?? "", placementSource?.geometrySource.sha256,
  );
  const [rasterCheck, setRasterCheck] = useState<{ raster: Blob; source: string; valid: boolean }>();
  const placementSourceKey = placementSource && sourceKey(placementSource);
  const sourceWidth = placementSource?.geometrySource.width;
  const sourceHeight = placementSource?.geometrySource.height;
  useEffect(() => {
    if (!verifiedRaster || !placementSourceKey) return;
    let cancelled = false;
    function finish(valid: boolean) {
      if (!cancelled && verifiedRaster && placementSourceKey) setRasterCheck({ raster: verifiedRaster, source: placementSourceKey, valid });
    }
    void verifiedRaster.arrayBuffer().then(bytes => {
      const { dimensions } = inspectRaster(new Uint8Array(bytes));
      finish(dimensions?.width === sourceWidth && dimensions?.height === sourceHeight);
    }).catch(() => finish(false));
    return () => { cancelled = true; };
  }, [placementSourceKey, sourceHeight, sourceWidth, verifiedRaster]);
  const currentRasterCheck = rasterCheck?.raster === verifiedRaster && rasterCheck?.source === placementSourceKey ? rasterCheck : undefined;
  const editing = placementView && (equipmentEditing.onPlace ? currentRasterCheck?.valid : publishedPlacementView)
    ? equipmentEditing : undefined;
  const activeEquipmentPreview = audience === "admin" && (view === "model" || editing) ? equipmentPreview : undefined;
  const displayedEquipment = activeEquipmentPreview ?? equipment;
  const alignmentRevision = (showModel ? scene.source : planSource)?.revision;
  const unsavedEquipment = activeEquipmentPreview?.drafts.filter((item) => isAlignedPlacement(item, alignmentRevision)) ?? [];
  const unalignedCount = equipment?.placements.filter((item) => !isAlignedPlacement(item, alignmentRevision)).length;
  const staleWallEquipment = showModel
    ? displayedEquipment?.placements.filter((item) => isStaleWall(item, model.published)) : undefined;
  const draftGeometry = working?.geometry ?? model.draft?.geometry;
  const wallBindings = useMemo(() => {
    const published = model.published;
    if (!published || !draftGeometry || audience !== "admin") return undefined;
    const current = equipment?.placements.filter((item) => item.wallId && item.mountingMode === "WALL" &&
      !isStaleWall(item, published)) ?? [];
    const ids = changedWallIds(published.geometry, draftGeometry);
    for (const layer of ["doors", "windows"] as const) {
      const earlier = new Map(published.geometry[layer].map((opening) => [opening.id, opening]));
      const next = new Map(draftGeometry[layer].map((opening) => [opening.id, opening]));
      for (const id of new Set([...earlier.keys(), ...next.keys()])) {
        const before = earlier.get(id);
        const after = next.get(id);
        if (!before?.placementMode && !after?.placementMode) continue;
        const placement = (opening: typeof before) => opening &&
          [opening.placementMode, opening.wallRefs, opening.start, opening.end];
        if (JSON.stringify(placement(before)) !== JSON.stringify(placement(after))) {
          for (const wallId of [...before?.wallRefs ?? [], ...after?.wallRefs ?? []]) ids.add(wallId);
        }
      }
    }
    const heightChanged = published.geometry.wallHeightMeters !== draftGeometry.wallHeightMeters;
    return { current: current.length, affected: current.filter((item) => heightChanged || (item.wallId && ids.has(item.wallId))) };
  }, [audience, draftGeometry, equipment, model.published]);

  const equipmentWallWarning = !!wallBindings?.current && (
    <p className="text-sm text-amber-200">
      {wallBindings.affected.length > 0 && `Draft changes affect the mounting walls for ${wallBindings.affected.map((item) => item.itemName).join(", ")}. `}
      Publishing makes {wallBindings.current} existing {wallBindings.current === 1 ? "wall reference" : "wall references"} stale.
      Equipment poses are retained.
    </p>
  );

  const previewAvailable = !!draftScene;
  const saveUnconfirmed = !!working?.attemptedGeometry;
  const buildingSaveBlocked = !!(buildingDraft?.pending || buildingDraft?.newerRevision);
  const canRepair = canEdit && !buildingSaveBlocked && !saving && !saveUnconfirmed && !hasConflict && !model.busy && !model.problem && !model.draftProblem;
  const workingValid = !!workingScene && !workingScene.invalidElementIds?.length;
  const saveBlockers = [
    buildingDraft?.pending && "Wait for the selected building draft to refresh.",
    buildingDraft?.newerRevision && "Review the newer floor revision before saving corrections to this floor.",
    buildingDraft && working && Math.abs(working.geometry.wallHeightMeters - buildingDraft.wallHeightMeters) > 0.000001 &&
      `Set the wall height to the level’s saved height of ${buildingDraft.wallHeightMeters} m.`,
    saving && "A save is in progress.",
    !saving && saveUnconfirmed && "Check the outcome of the previous save before trying again.",
    pendingRepairs && "Review and apply the staged repairs, or discard them.",
    !working && !pendingRepairs && "Make a correction before saving.",
    !verified && "The source drawing must pass verification before saving.",
    model.busy && "Wait for the current model check to finish.",
    model.problem && `Could not check the model. ${model.problem}`,
    model.draftProblem && `Could not load the current draft. ${model.draftProblem}`,
    hasConflict && "The source or draft revision changed. Inspect the latest draft first.",
    !!working && !workingValid && (workingScene ? "Fix the geometry errors below before saving."
      : "The floor model could not be built from these corrections. Use Undo or inspect the geometry in repair mode."),
  ].filter((message): message is string => typeof message === "string");
  const canSave = canEdit && !saveBlockers.length;
  const publicationBlockers = model.draft ? [
    model.draft.geometryReadOnly && "The draft geometry is read-only.",
    !!model.draft.scene.invalidElementIds?.length && "Invalid geometry must be corrected before publication.",
    !isModelReviewed(model.draft.geometry) && "Complete the required administrator review and save the draft.",
    (!!working || pendingRepairs) && "Save the current geometry corrections before publishing.",
    publicationConflict && "Reload source and model revisions to confirm publication state.",
  ].filter(Boolean) : [];
  const canPublish = !!model.draft && !publicationBlockers.length && !model.busy && !model.problem;

  useEffect(() => {
    const abort = () => pending.current?.abort();
    const unsubscribe = onSessionLoss(() => {
      abort();
      setSaving(false);
      setHistory(undefined);
      setManual(undefined);
    });
    return () => { abort(); unsubscribe(); };
  }, []);

  function openRepairs(issue?: RepairIssue, wallId?: string) {
    if (!canRepair) return;
    const match = issue && editorIssues.find(({ id }) => id === issue.id);
    if (issue && visibleGeometry !== editorGeometry && !match) {
      setRepairNotice("This issue belongs to another revision. Open Repair Geometry to inspect the current editable revision.");
      return;
    }
    setRepairNotice("");
    setRepairTarget({ issueId: match?.id ?? issue?.id, wallId: wallId ?? match?.wallIds[0] ?? issue?.wallIds[0] });
    setSelectedView("editor");
  }

  function recordGeometry(next: GeometryDocument) {
    if (buildingDraft && (buildingSaveBlocked || hasConflict)) return;
    if (!base || saving || saveUnconfirmed) return;
    const current = working?.geometry ?? base.geometry;
    if (buildingDraft && (next.scale.calibrated !== base.geometry.scale.calibrated ||
        next.scale.metersPerPixel !== base.geometry.scale.metersPerPixel)) {
      setRepairNotice("Use Measure scale on drawing in Building Setup to save a verified measurement.");
      return;
    }
    if (next === current) return;
    setHistory({ base, past: [...(activeHistory?.past ?? []).slice(-49), current], future: [] });
    stage(base, next);
  }

  function restoreGeometry(direction: "undo" | "redo") {
    if (!base || !activeHistory || saving || saveUnconfirmed) return;
    const { past, future } = activeHistory;
    const current = working?.geometry ?? base.geometry;
    const next = (direction === "undo" ? past : future).at(-1);
    if (!next) return;
    setHistory(direction === "undo" ? { base, past: past.slice(0, -1), future: [...future, current] }
      : { base, past: [...past, current], future: future.slice(0, -1) });
    if (next === base.geometry && !hasConflict) clear();
    else stage(base, next);
  }

  function finishRequest(controller: AbortController) {
    if (pending.current === controller) pending.current = null;
    if (!controller.signal.aborted) setSaving(false);
  }

  function requestSignal(controller: AbortController) {
    return AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
  }

  async function regenerate() {
    if (!canRegenerate || !registered || !reader.regenerate || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSelectedView(null);
    setSaveMessage("");
    try {
      const status = await reader.regenerate(scope, requestSignal(controller), registered);
      if (!controller.signal.aborted) model.checkAgain(status);
    } catch (error) {
      if (controller.signal.aborted) return;
      setSaveMessage(errorStatus(error) === 409
        ? "The source or generation state changed. Refreshing the registered source and generation status."
        : "Could not confirm regeneration. Refreshing generation status before you can retry.");
      model.checkAgain();
    } finally {
      finishRequest(controller);
    }
  }

  async function saveManual() {
    if (!manual || manualBlocked || manualIssue || verifiedSource !== manualSourceKey || !reader.createManualDraft || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSaveMessage("");
    try {
      const draft = await reader.createManualDraft(scope, requestSignal(controller), manual.source, manual.geometry);
      if (controller.signal.aborted) return;
      model.adoptRevisions({ draft }, model.status && { ...model.status, state: "DRAFT", canGenerate: false, error: undefined, findings: undefined });
      setManual(undefined);
      setSelectedView("model");
      setSaveMessage("Manual draft saved. Administrator review is required before publication.");
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = errorStatus(error);
      if (status === 409 || status === 404) {
        setManual({ ...manual, conflict: true });
        setSaveMessage("The source, generation job, or model revision changed. Review the refreshed state before starting another manual draft.");
        model.checkAgain();
      } else if (status === 422 || status === 401 || status === 403) {
        setSaveMessage(validationMessage(error) ?? "You don’t have permission to save a manual draft.");
      } else {
        setSaveMessage("Could not confirm the manual draft save. Checking the current source and model before you can retry.");
        model.checkAgain();
      }
    } finally {
      finishRequest(controller);
    }
  }

  function confirmSave(saved: NonNullable<typeof model.draft>, server?: NonNullable<typeof latest>) {
    model.adoptRevisions({ draft: saved, published: server ? server.revisions.published : model.published }, server?.status);
    clear();
    setHistory(undefined);
    setConflict(false);
    setLatest(undefined);
    setPublicationConflict(false);
    onGeometrySaved?.();
    const review = buildingDraft ? "The selected building draft now uses this revision. The active building still uses its published geometry."
      : geometryOnly ? "Start a fresh building review to use this revision."
      : isModelReviewed(saved.geometry) ? "Ready to publish." : "Finish the floor model review before publication.";
    setSaveMessage(`Draft revision ${saved.revisionNo} saved. ${review}`);
  }

  async function readLatest(controller: AbortController) {
    const status = await reader.getStatus(scope, requestSignal(controller));
    if (buildingDraft) {
      const { buildingId, operationId, levelId } = buildingDraft;
      const draft = decodeFloorPlanDraft(
        await buildingsApi.draftFloor(scope, buildingId, operationId, levelId, requestSignal(controller)), status.sourceRevision);
      return { status, revisions: { draft, published: buildingDraft.published } };
    }
    const revisions = await readModelRevisions(scope, status, reader, requestSignal(controller));
    if (revisions.draftProblem) throw new Error(revisions.draftProblem);
    return { status, revisions };
  }

  async function reconcileSave(base: NonNullable<typeof model.draft>, attempted: GeometryDocument, controller: AbortController) {
    setSaveMessage("Checking the save outcome against the server…");
    try {
      const server = await readLatest(controller);
      if (controller.signal.aborted) return;
      const { draft, published } = server.revisions;
      if (draft && server.status.sourceRevision === base.sourceRevision && matchesSavedDraft(draft, base, attempted)) {
        confirmSave(draft, server);
        return;
      }
      setCheckedLatest(true);
      const current = draft ?? published;
      if (!current || isSameDraftRevision(current, base)) {
        setSaveMessage("The submitted correction is not visible yet. Editing is paused. Check the save outcome again.");
        return;
      }
      setLatest(server);
      setConflict(true);
      setSaveMessage("The server revision differs from your save attempt. Editing is paused and your corrections are retained.");
    } catch {
      if (!controller.signal.aborted) {
        setSaveMessage("Could not check the save outcome. Editing is paused and your corrections are retained.");
      }
    }
  }

  async function save() {
    if (!working || !canSave || pending.current) return;
    const correct = reader.correctDraft;
    if (!buildingDraft && !correct) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSaveMessage("");
    setAttemptedGeometry(working.geometry);
    try {
      const signal = requestSignal(controller);
      const saved = buildingDraft ? decodeFloorPlanDraft(await buildingsApi.correctFloor(scope, buildingDraft.buildingId,
        buildingDraft.operationId, buildingDraft.levelId, {
          expectedDraftVersion: buildingDraft.draftVersion, expectedModelRevisionId: working.base.revisionId,
          expectedRevisionNo: working.base.revisionNo, geometry: working.geometry,
        }, signal), working.base.sourceRevision) : await correct!(scope, signal, working.base, working.geometry);
      if (controller.signal.aborted) return;
      if (matchesSavedDraft(saved, working.base, working.geometry)) confirmSave(saved);
      else await reconcileSave(working.base, working.geometry, controller);
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = errorStatus(error);
      if (status === 409 || status === 404) {
        setAttemptedGeometry();
        setConflict(true);
        if (buildingDraft) onGeometryRefresh?.();
      } else if (status === 400 && buildingDraft) {
        setAttemptedGeometry();
        setSaveMessage(buildingError(error, "The server rejected the correction."));
      } else if (status === 422 || status === 401 || status === 403) {
        setAttemptedGeometry();
        setSaveMessage(validationMessage(error) ?? (status === 401
          ? "Your session has expired. Sign in before saving."
          : "You don’t have permission to save this draft."));
      } else {
        await reconcileSave(working.base, working.geometry, controller);
      }
    } finally {
      finishRequest(controller);
    }
  }

  async function publish() {
    const draft = model.draft;
    if (!draft || !canPublish || pending.current || !reader.publishDraft) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSaveMessage("");
    try {
      const published = await reader.publishDraft(scope, requestSignal(controller), draft);
      if (controller.signal.aborted) return;
      model.adoptRevisions({ published });
      setPublicationBaseline(undefined);
      setSelectedView("published");
      setSaveMessage(`Model revision ${published.revisionNo} published.`);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (errorStatus(error) === 422) {
        setSaveMessage(validationMessage(error) ?? "Check the geometry and review before publishing again.");
      } else {
        setPublicationConflict(true);
        if (errorStatus(error) === 409 || errorStatus(error) === 404) setPublicationBaseline(draft);
        const sourceChanged = model.sourceChanged || (registered && (
          registered.geometrySource.revision !== draft.sourceRevision ||
          registered.geometrySource.sha256.toLowerCase() !== draft.sourceSha256.toLowerCase()
        ));
        setSaveMessage(sourceChanged
          ? "The floor plan source revision changed. Reload model revisions for the current source."
          : errorStatus(error) === 409 || errorStatus(error) === 404
            ? "The draft or source changed on the server. Reload model revisions before publishing."
            : "Could not confirm publication. Reload model revisions to check the outcome.");
      }
    } finally {
      finishRequest(controller);
    }
  }

  async function reviewLatest() {
    if (!working || pending.current || model.busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSaveMessage("");
    try {
      if (working.attemptedGeometry) {
        await reconcileSave(working.base, working.attemptedGeometry, controller);
        return;
      }
      const server = await readLatest(controller);
      if (controller.signal.aborted) return;
      setLatest(server);
      setCheckedLatest(true);
      if (server.revisions.draft || server.revisions.published) setSelectedView("latest");
    } catch {
      if (controller.signal.aborted) return;
      setCheckedLatest(true);
      setSaveMessage("The latest model revisions are unavailable. Your unsaved corrections are still available.");
    } finally {
      finishRequest(controller);
    }
  }

  function discard() {
    if (pending.current || saveUnconfirmed || !window.confirm("Discard your unsaved geometry corrections?")) return;
    clear();
    setHistory(undefined);
    setEditorCycle((cycle) => cycle + 1);
    setConflict(false);
    setCheckedLatest(false);
    setLatest(undefined);
    setSaveMessage("");
    if (buildingDraft) {
      setSelectedView("editor");
      onGeometryRefresh?.();
      return;
    }
    if (latest) model.adoptRevisions(latest.revisions, latest.status);
    if (saveUnconfirmed || (hasConflict && !newestBase)) {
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
            disabled={pendingRepairs}
            onClick={() => setSelectedView("plan")}
          >
            <MapIcon size={16} aria-hidden /> 2D Plan
          </BmsButton>
          {model.published && (
            <BmsButton type="button" size="sm" variant={view === "published" ? "primary" : "secondary"}
              aria-pressed={view === "published"} disabled={pendingRepairs} onClick={() => setSelectedView("published")}>
              Published 3D model
            </BmsButton>
          )}
          <BmsButton
            type="button"
            size="sm"
            variant={view === "model" ? "primary" : "secondary"}
            aria-pressed={view === "model"}
            disabled={!previewAvailable || pendingRepairs}
            onClick={() => setSelectedView("model")}
          >
            <Box size={16} aria-hidden /> {audience === "admin" ? (previewOnPublishedGeometry ? "3D Equipment Preview" : "3D Draft") : "3D Model"}
          </BmsButton>
          {canEdit && (
            <BmsButton type="button" size="sm" variant={view === "editor" ? "primary" : "secondary"}
              aria-pressed={view === "editor"} onClick={() => {
                setRepairTarget(undefined);
                setRepairNotice("");
                setSelectedView("editor");
              }}>
              <Pencil size={16} aria-hidden /> Edit geometry
            </BmsButton>
          )}
          {!geometryOnly && audience === "admin" && (model.status?.state === "NOT_REQUESTED" && model.status.canGenerate ||
            !reader.regenerate && model.status?.canGenerate) && !currentBase && !manual && (
            <BmsButton type="button" size="sm" disabled={model.busy || saving || pendingRepairs} onClick={() => {
              setSelectedView(null);
              model.generate();
            }}>
              {model.status.state === "NOT_REQUESTED" ? "Generate 3D Model" : "Retry 3D Generation"}
            </BmsButton>
          )}
          {!geometryOnly && canRegenerate && (
            <BmsButton type="button" size="sm" disabled={pendingRepairs} onClick={() => void regenerate()}>Regenerate 3D Model</BmsButton>
          )}
          {!geometryOnly && canStartManual && registered && !showManual && (
            <BmsButton type="button" size="sm" disabled={pendingRepairs} onClick={() => {
              setVerifiedSource(undefined);
              if (!manual || manual.conflict || manualSourceKey !== registeredKey) {
                setManual({ source: registered, geometry: emptyManualGeometry(registered.geometrySource) });
              }
              setSaveMessage("");
              setSelectedView("manual");
            }}>{manual && !manual.conflict && manualSourceKey === registeredKey ? "Resume Manual Model" : "Create Manual Model"}</BmsButton>
          )}
          {(model.canCheckAgain || registration === "unavailable") && (
            <BmsButton type="button" size="sm" variant="secondary" disabled={saving || pendingRepairs} onClick={() => model.checkAgain()}>Check again</BmsButton>
          )}
          {!geometryOnly && audience === "admin" && reader.publishDraft && model.draft && (
            <BmsButton type="button" size="sm" disabled={saving || !canPublish} onClick={() => void publish()}>
              Publish model
            </BmsButton>
          )}
          {publicationConflict && (
            <BmsButton type="button" size="sm" variant="secondary" disabled={saving || model.busy || pendingRepairs} onClick={() => {
              setPublicationConflict(false);
              setSaveMessage("");
              model.checkAgain();
            }}>Reload model revisions</BmsButton>
          )}
        </div>
        <div role="status" className="space-y-1 text-sm text-slate-300">
          {model.draft ? <p>{statusLabels.DRAFT}</p> : model.status &&
            (model.status.state !== "DRAFT" || model.busy) &&
            (model.status.state !== "NOT_REQUESTED" || !model.published) && <p>{statusLabels[model.status.state]}</p>}
          {(model.published || audience === "published" && model.scene) && <p>Published 3D model available.</p>}
          {audience === "admin" && publicationBlockers.length > 0 && <ul aria-label="Publication blockers" className="space-y-1 text-amber-200">
            {publicationBlockers.map(message => <li key={String(message)}>{message}</li>)}
          </ul>}
          {publicationSourceChanged ? <p>The registered floor plan source has changed since the attempted publication.</p>
            : publicationRevisionChanged && <p>The server model is now revision {currentRevision.revisionNo}. Review that revision before publishing.</p>}
          {audience === "admin" && model.draft?.scene.estimatedScale && <p>Scale is unverified. The 3D preview uses estimated proportions.</p>}
          {model.status?.detail && <p>{model.status.detail}</p>}
          {model.status?.error && !model.status.findings?.some(({ message }) => message === model.status?.error) &&
            <p className="text-amber-200">{model.status.error}</p>}
          {!!model.status?.findings?.length && (
            <ul aria-label="Recognition findings" className="space-y-1 text-amber-200">
              {model.status.findings.map(({ code, message, guidance }, index) => (
                <li key={`${code}-${index}`}><strong>{message}</strong> ({code}). {guidance}</li>
              ))}
            </ul>
          )}
          {model.status?.attempts !== undefined && model.status.attempts > 0 && (
            <p>Generation attempts {model.status.attempts}</p>
          )}
          {model.busy && !model.status && <p>Checking for a 3D model…</p>}
          {model.busy && model.status?.state === "DRAFT" && <p>Loading 3D draft…</p>}
          {model.busy && (model.status?.state === "QUEUED" || model.status?.state === "PROCESSING") && (
            <progress className="w-full max-w-xs accent-cyan-400" aria-label="3D generation progress" />
          )}
          {unalignedCount !== undefined && <p>Unaligned equipment: {unalignedCount}</p>}
          {model.problem && <p className="text-amber-200">{model.problem}</p>}
          {model.draftProblem && <p className="text-amber-200">{model.draftProblem}</p>}
          {audience === "admin" && <p>{buildingDraft ? "Active published" : "Published"} revision {model.published?.revisionNo ?? "—"}
            {" · "}{buildingDraft ? "Selected building draft" : "Draft"} revision {buildingDraft ? selectedDraft?.revisionNo : model.draft?.revisionNo ?? "—"}</p>}
          {working && <p>Unsaved geometry corrections for model revision {working.base.revisionNo}.</p>}
          {buildingDraft && !canEdit && working && <BmsButton type="button" size="sm" disabled={saving}
            onClick={() => saveUnconfirmed ? void reviewLatest() : discard()}>
            {saveUnconfirmed ? "Check save outcome" : "Cancel corrections"}
          </BmsButton>}
          {!(canEdit && view === "editor" && originalImageUrl) && equipmentWallWarning}
          {saveMessage && !(canEdit && view === "editor" && originalImageUrl) && <p className="text-amber-200">{saveMessage}</p>}
        </div>
      </BmsCard>

      {!(canEdit && view === "editor") && !showModel && !showManual && (
        <div className="space-y-6">
          {typeof children === "function" ? children(planSource, model.published, originalImageUrl, registration) : children}
        </div>
      )}
      {showManual && (
        <FloorPlanGeometryEditor key={manualSourceKey} manual
          imageUrl={manual.source.originalFileUrl} geometry={manual.geometry} busy={manualBlocked} repairDisabled
          onChange={(geometry) => setManual({ ...manual, geometry })}
          onVerification={(ready) => setVerifiedSource(ready ? manualSourceKey : undefined)}
          feedback={manualIssue && <p className="text-sm text-slate-300">{manualIssue}</p>}
          actions={<>
            <BmsButton type="button" size="sm" disabled={manualBlocked || !!manualIssue || verifiedSource !== manualSourceKey}
              onClick={() => void saveManual()}>{saving ? "Saving…" : "Save manual draft"}</BmsButton>
            <BmsButton type="button" size="sm" variant="secondary" disabled={saving} onClick={() => {
              setManual(undefined);
              setSelectedView("plan");
            }}>Discard manual model</BmsButton>
          </>} />
      )}
      {canEdit && view === "editor" && originalImageUrl && (
        <FloorPlanGeometryEditor
          key={editorSourceKey}
          imageUrl={originalImageUrl}
          originalImage={!!registered}
          geometry={working?.geometry ?? base.geometry}
          busy={saving || saveUnconfirmed || buildingSaveBlocked || !!buildingDraft && hasConflict}
          repairDisabled={!canRepair}
          repairIssues={editorIssues}
          repairTarget={repairTarget}
          buildingReview={geometryOnly}
          onPendingRepairs={reportPendingRepairs}
          repairBaseline={editorScene}
          mountedWallIds={mountedWallIds}
          onChange={recordGeometry}
          onVerification={(ready) => setVerifiedSource(ready ? editorSourceKey : undefined)}
          undo={activeHistory?.past.length ? () => restoreGeometry("undo") : undefined}
          redo={activeHistory?.future.length ? () => restoreGeometry("redo") : undefined}
          feedback={<>
            {equipmentWallWarning}
            {buildingDraft && <p>Use Building Setup to measure scale. The saved model must use the level’s wall height of {buildingDraft.wallHeightMeters} m.</p>}
            {buildingDraft && repairNotice && <p role="status">{repairNotice}</p>}
            {hasConflict && (!saveUnconfirmed || conflict) && (
              <p role="alert" className="text-sm text-amber-200">
                The draft or source changed on the server. Your unsaved corrections remain on the original draft.
              </p>
            )}
            {saveMessage && <p className="text-sm text-amber-200">{saveMessage}</p>}
            {saveUnconfirmed && !saving && !saveMessage && (
              <p className="text-sm text-slate-300">Editing is paused while the previous save outcome is unresolved.</p>
            )}
            {!!saveBlockers.length && (
              <ul aria-label="Save corrections availability" className="list-inside list-disc text-sm text-slate-300">
                {saveBlockers.map((message) => <li key={message}>{message}</li>)}
              </ul>
            )}
            {working && !workingValid && <GeometryDiagnostics issues={editorIssues.filter(({ severity }) => severity === "error")}
              onLocate={canRepair && !pendingRepairs ? openRepairs : undefined} />}
            {hasConflict && !saveUnconfirmed && checkedLatest && !newestBase && (
              <p className="text-sm text-slate-300">You can keep editing this local copy or discard it and reload the current model.</p>
            )}
          </>}
          actions={<>
            <BmsButton type="button" size="sm" variant="secondary" disabled={pendingRepairs || !previewAvailable && (!!working || !model.published)}
              onClick={() => setSelectedView(previewAvailable ? "model" : "published")}>Preview in 3D</BmsButton>
            <BmsButton type="button" size="sm" disabled={!canSave}
              onClick={() => void save()}>{saving ? "Saving…" : "Save corrections"}</BmsButton>
            {saveUnconfirmed && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving || model.busy}
                onClick={() => void reviewLatest()}>Check save outcome</BmsButton>
            )}
            {hasConflict && (!saveUnconfirmed || conflict) && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving || model.busy || pendingRepairs}
                onClick={() => {
                  if (newestBase) setSelectedView("latest");
                  else void reviewLatest();
                }}>Inspect latest draft</BmsButton>
            )}
            {working && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving || saveUnconfirmed || pendingRepairs} onClick={discard}>
                {newestBase && !buildingDraft ? "Cancel corrections and use latest draft" : "Cancel corrections"}
              </BmsButton>
            )}
          </>} />
      )}
      {showModel && scene && (
        <div className="space-y-2">
          {view === "latest" && (
            <p className="text-sm text-slate-300">
              Server {newestBase?.revisionId === (latest?.revisions.published ?? model.published)?.revisionId ? "published" : "draft"} revision {newestBase?.revisionNo}, source revision {newestBase?.sourceRevision}.
              {latestSourceChanged && " The source image changed."}
            </p>
          )}
          {view === "model" && working && <p className="text-sm text-slate-300">Preview of unsaved geometry corrections.</p>}
          {draftPlacementView && editing && <p className="text-sm text-amber-200">Draft equipment placement. Wall and ceiling attachment are available on the published model.</p>}
          {placementView && equipmentEditing.onPlace && !editing && <p role="status" className="text-sm text-amber-200">
            {!placementSource || verificationError || imageLoadError || currentRasterCheck?.valid === false
              ? "Placement requires a verified source image matching this model."
              : "Verifying the source image for equipment placement…"}
          </p>}
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-amber-200" aria-label="Model review notes">
            {unsavedEquipment.length > 0 && <li>Unsaved equipment placements: {unsavedEquipment.map((item) => item.itemName).join(", ")}.</li>}
            {displayedEquipment?.placements.some((item) => isAlignedPlacement(item, alignmentRevision) &&
              (item.widthMeters == null || item.heightMeters == null || item.depthMeters == null)) && <li>Equipment without custom dimensions uses subtype estimates.</li>}
            {!!staleWallEquipment?.length && <li>Stale wall references: {staleWallEquipment.map((item) => item.itemName).join(", ")}.</li>}
            {scene.reviewRequired && <li>Manual review required.</li>}
            {scene.frames.length === 0 && scene.glazing.length === 0 && <li>Optional opening details are unavailable.</li>}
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
          <GeometryDiagnostics issues={visibleIssues} onLocate={canRepair ? openRepairs : undefined}
            onRepair={canRepair ? () => openRepairs() : undefined} />
          {repairNotice && <p role="status" className="text-sm text-amber-200">{repairNotice}</p>}
          <ViewerBoundary onReturnToPlan={() => setSelectedView(working ? "editor" : "plan")}>
            <Suspense fallback={<p role="status" className="p-4 text-slate-300">Loading 3D viewer…</p>}>
              <BuildingModelViewer scene={scene} equipment={displayedEquipment}
                editing={editing} published={model.published}
                operationalScope={audience === "published" && scene === model.scene && !scene.reviewRequired && !scene.invalidElementIds?.length ? scope : undefined}
                onReturnToPlan={() => setSelectedView(working ? "editor" : "plan")} />
            </Suspense>
          </ViewerBoundary>
        </div>
      )}
    </div>
  );
}
