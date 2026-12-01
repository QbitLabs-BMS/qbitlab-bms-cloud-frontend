import { isAlignedPlacement, isStaleWall, type EquipmentLayer } from "@/components/Equipment/equipmentPlacement";
import { Box, Map, Pencil } from "lucide-react";
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { floorPlanModelApi, isSameDraftRevision, matchesSavedDraft, type FloorPlanModelScope } from "@/api/floorPlanModel";
import { BmsButton, BmsCard } from "@/components/UI";
import { onSessionLoss } from "@/keycloak";
import FloorPlanGeometryEditor from "./FloorPlanGeometryEditor";
import { buildGeometryScene, changedWallIds, isModelReviewed, PROVISIONAL_OPENING_HEIGHTS,
  type BuildingScene, type FloorPlanDraft, type GeometryDocument } from "./geometry";
import { diagnoseGeometry, geometryIssueLabels, type RepairIssue } from "./geometryRepair";
import type { EquipmentEditing } from "./EquipmentPlacementEditor";
import {
  errorStatus, readModelRevisions, useDraftCorrections, useFloorPlanModel, type FloorPlanModelReader, type ModelAudience,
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
  children: ReactNode | ((source: BuildingScene["source"], published?: FloorPlanDraft) => ReactNode);
  imageUrl?: string;
  equipment?: EquipmentLayer;
  equipmentPreview?: EquipmentLayer & { drafts: EquipmentLayer["placements"] };
  equipmentEditing?: EquipmentEditing;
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

type ModelView = "plan" | "model" | "published" | "editor" | "latest";
type GeometryHistory = { base: FloorPlanDraft; past: GeometryDocument[]; future: GeometryDocument[] };

function validationMessage(error: unknown) {
  if (errorStatus(error) === 422) {
    const message = typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
    const detail = typeof message === "string" && message !== "Request failed (422)" ? message.slice(0, 240) : undefined;
    return detail ? `The server rejected the geometry. ${detail}` : "The server rejected the geometry. Check the geometry and try again.";
  }
}

function GeometryDiagnostics({ issues, onLocate, onRepair }: {
  issues: readonly RepairIssue[];
  onLocate?: (issue: RepairIssue, wallId: string) => void;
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
            <h3 className="font-semibold">{severity === "error" ? "Errors" : "Warnings"} ({matches.length})</h3>
            {types.map((type) => <details className="mt-1 pl-3" key={type}>
              <summary className="cursor-pointer">{geometryIssueLabels[type]} ({matches.filter((issue) => issue.type === type).length})</summary>
              <ul className="mt-1 space-y-1">
                {matches.filter((issue) => issue.type === type).map((issue) => <li key={issue.id} className="flex flex-wrap items-center gap-x-2">
                  <span>{issue.message}</span>
                  {onLocate && issue.wallIds.map((id) => <BmsButton key={id} type="button" size="sm" variant="secondary"
                    aria-label={`Locate and Repair ${id}`} onClick={() => onLocate(issue, id)}>Locate and Repair {id}</BmsButton>)}
                </li>)}
              </ul>
            </details>)}
          </section>;
        })}
      </div>
    </details>
  );
}

function ScopedModelPanel({ scope, audience, reader = floorPlanModelApi, imageUrl, children, equipment, equipmentPreview, equipmentEditing }: Props) {
  const { working, stage, setAttemptedGeometry, clear } = useDraftCorrections(scope, audience);
  const [selectedView, setSelectedView] = useState<ModelView | null>(working ? "editor" : null);
  const [repairTarget, setRepairTarget] = useState<{ issueId?: string; wallId?: string }>();
  const [repairNotice, setRepairNotice] = useState("");
  const [editorCycle, setEditorCycle] = useState(0);
  const [verifiedSource, setVerifiedSource] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const [publicationConflict, setPublicationConflict] = useState(false);
  const [checkedLatest, setCheckedLatest] = useState(false);
  const [history, setHistory] = useState<GeometryHistory>();
  const [latest, setLatest] = useState<{
    revisions: Awaited<ReturnType<typeof readModelRevisions>>;
    status: Awaited<ReturnType<FloorPlanModelReader["getStatus"]>>;
  }>();
  const pending = useRef<AbortController | null>(null);
  const model = useFloorPlanModel(scope, audience, reader);
  const currentBase = model.draft ?? model.published;
  const base = working?.base ?? currentBase;
  const activeHistory = base && history && isSameDraftRevision(base, history.base) ? history : undefined;
  const differentBase = working && currentBase && !isSameDraftRevision(currentBase, working.base)
    ? currentBase
    : undefined;
  const newestBase = latest?.revisions.draft ?? latest?.revisions.published ?? differentBase;
  const latestSourceChanged = newestBase && base && (newestBase.sourceRevision !== base.sourceRevision ||
    newestBase.sourceSha256.toLowerCase() !== base.sourceSha256.toLowerCase());
  const hasConflict = conflict || !!differentBase ||
    !!(working && model.status && working.base.sourceRevision !== model.status.sourceRevision);
  const source = base?.geometry.source;
  const sourceKey = source ? JSON.stringify([imageUrl, source.revision, source.sha256, source.width, source.height, editorCycle]) : undefined;
  const verified = !!sourceKey && verifiedSource === sourceKey;
  const canEdit = audience === "admin" && !!base && !base.geometryReadOnly && !!imageUrl && !!reader.correctDraft;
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
  const mountedWallIds = useMemo(() => equipment?.placements.flatMap((item) =>
    item.mountingMode === "WALL" && item.wallId ? [item.wallId] : []) ?? [], [equipment]);
  const editorIssues = useMemo(() => diagnoseGeometry(editorGeometry, editorScene, mountedWallIds), [editorGeometry, editorScene, mountedWallIds]);
  const visibleIssues = useMemo(() => visibleGeometry === editorGeometry && scene === editorScene ? editorIssues :
    diagnoseGeometry(visibleGeometry, scene, mountedWallIds), [visibleGeometry, scene, editorGeometry, editorScene, editorIssues, mountedWallIds]);
  const planSource = (currentBase?.scene ?? model.scene)?.source;
  const editing = audience === "admin" && (view === "published" || view === "model" && previewOnPublishedGeometry)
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
    const heightChanged = published.geometry.wallHeightMeters !== draftGeometry.wallHeightMeters;
    return { current: current.length, affected: current.filter((item) => heightChanged || (item.wallId && ids.has(item.wallId))) };
  }, [audience, draftGeometry, equipment, model.published]);

  const previewAvailable = !!draftScene;
  const saveUnconfirmed = !!working?.attemptedGeometry;
  const canRepair = canEdit && !saving && !saveUnconfirmed && !hasConflict && !model.busy && !model.problem && !model.draftProblem;
  const workingValid = !!workingScene && !workingScene.invalidElementIds?.length;
  const canSave = !!working && canEdit && !saveUnconfirmed && workingValid && verified && !model.busy &&
    !model.problem && !model.draftProblem && !hasConflict;
  const canPublish = !!model.draft && !model.draft.geometryReadOnly && !model.draft.scene.invalidElementIds?.length &&
    isModelReviewed(model.draft.geometry) && !working &&
    !model.busy && !model.problem && !publicationConflict;

  useEffect(() => {
    const abort = () => pending.current?.abort();
    const unsubscribe = onSessionLoss(() => {
      abort();
      setSaving(false);
      setHistory(undefined);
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
    if (!base || saving || saveUnconfirmed) return;
    const current = working?.geometry ?? base.geometry;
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

  function confirmSave(saved: NonNullable<typeof model.draft>, server?: NonNullable<typeof latest>) {
    model.adoptRevisions({ draft: saved, published: server ? server.revisions.published : model.published }, server?.status);
    clear();
    setHistory(undefined);
    setConflict(false);
    setLatest(undefined);
    setPublicationConflict(false);
    setSaveMessage(`Draft revision ${saved.revisionNo} saved. ${isModelReviewed(saved.geometry)
      ? "Ready to publish." : "Administrator review is still required."}`);
  }

  async function save() {
    if (!working || !canSave || pending.current || !reader.correctDraft) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setSaveMessage("");
    setAttemptedGeometry(working.geometry);
    try {
      const saved = await reader.correctDraft(scope, requestSignal(controller), working.base, working.geometry);
      if (controller.signal.aborted) return;
      confirmSave(saved);
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = errorStatus(error);
      if (status === 409 || status === 404) {
        setAttemptedGeometry();
        setConflict(true);
      } else if (status === 422 || status === 401 || status === 403) {
        setAttemptedGeometry();
        setSaveMessage(validationMessage(error) ?? (status === 401
          ? "Your session has expired. Sign in before saving."
          : "You don’t have permission to save this draft."));
      } else {
        const timedOut = error instanceof DOMException && error.name === "TimeoutError";
        setSaveMessage(timedOut ? "The draft save timed out. Check the save outcome before retrying."
          : "Could not confirm the draft save. Check the save outcome before retrying.");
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
      setSelectedView("published");
      setSaveMessage(`Model revision ${published.revisionNo} published.`);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (errorStatus(error) === 422) {
        setSaveMessage(validationMessage(error) ?? "Check the geometry and review before publishing again.");
      } else {
        setPublicationConflict(true);
        setSaveMessage(errorStatus(error) === 409 || errorStatus(error) === 404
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
      const status = await reader.getStatus(scope, requestSignal(controller));
      const revisions = await readModelRevisions(scope, status, reader, requestSignal(controller));
      if (controller.signal.aborted) return;
      if (revisions.draftProblem) throw new Error(revisions.draftProblem);
      if (working.attemptedGeometry) {
        const { draft, published } = revisions;
        const current = draft ?? published;
        if (draft && matchesSavedDraft(draft, working.base, working.attemptedGeometry)) {
          confirmSave(draft, { revisions, status });
          return;
        }
        if (current && isSameDraftRevision(current, working.base)) {
          setAttemptedGeometry();
          setConflict(false);
          model.adoptRevisions(revisions, status);
          setSaveMessage("The original revision is still current. Save again to retry.");
          return;
        }
        setConflict(true);
        setSaveMessage("The server revision differs from your save attempt. Your unsaved corrections are still available.");
      }
      setLatest({ revisions, status });
      setCheckedLatest(true);
      if (!working.attemptedGeometry && (revisions.draft || revisions.published)) setSelectedView("latest");
    } catch {
      if (controller.signal.aborted) return;
      setCheckedLatest(true);
      setSaveMessage(working.attemptedGeometry
        ? "Could not check the save outcome. Your corrections are still available. Check again before retrying."
        : "The latest model revisions are unavailable. Your unsaved corrections are still available.");
    } finally {
      finishRequest(controller);
    }
  }

  function discard() {
    if (pending.current || !window.confirm("Discard your unsaved geometry corrections?")) return;
    clear();
    setHistory(undefined);
    setEditorCycle((cycle) => cycle + 1);
    setConflict(false);
    setCheckedLatest(false);
    setLatest(undefined);
    setSaveMessage("");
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
            onClick={() => setSelectedView("plan")}
          >
            <Map size={16} aria-hidden /> 2D Plan
          </BmsButton>
          {model.published && (
            <BmsButton type="button" size="sm" variant={view === "published" ? "primary" : "secondary"}
              aria-pressed={view === "published"} onClick={() => setSelectedView("published")}>
              Published 3D model
            </BmsButton>
          )}
          <BmsButton
            type="button"
            size="sm"
            variant={view === "model" ? "primary" : "secondary"}
            aria-pressed={view === "model"}
            disabled={!previewAvailable}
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
          {audience === "admin" && reader.publishDraft && model.draft && (
            <BmsButton type="button" size="sm" disabled={saving || !canPublish} onClick={() => void publish()}>
              Publish model
            </BmsButton>
          )}
          {publicationConflict && (
            <BmsButton type="button" size="sm" variant="secondary" disabled={saving || model.busy} onClick={() => {
              setPublicationConflict(false);
              setSaveMessage("");
              model.checkAgain();
            }}>Reload model revisions</BmsButton>
          )}
        </div>
        <div role="status" className="space-y-1 text-sm text-slate-300">
          {model.status && (model.status.state !== "DRAFT" || model.draft || model.busy) && <p>{statusLabels[model.status.state]}</p>}
          {model.status?.detail && <p>{model.status.detail}</p>}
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
          {audience === "admin" && <p>Published revision {model.published?.revisionNo ?? "—"} · Draft revision {model.draft?.revisionNo ?? "—"}</p>}
          {working && <p>Unsaved geometry corrections for model revision {working.base.revisionNo}.</p>}
          {!!wallBindings?.current && (
            <p className="text-amber-200">
              {wallBindings.affected.length > 0 && `Draft changes affect the mounting walls for ${wallBindings.affected.map((item) => item.itemName).join(", ")}. `}
              Publishing makes {wallBindings.current} existing {wallBindings.current === 1 ? "wall reference" : "wall references"} stale.
              Equipment poses are retained.
            </p>
          )}
          {saveMessage && <p className="text-amber-200">{saveMessage}</p>}
        </div>
      </BmsCard>

      {!(canEdit && view === "editor") && !showModel && (
        <div className="space-y-6">
          {typeof children === "function" ? children(planSource, model.published) : children}
        </div>
      )}
      {canEdit && view === "editor" && (
        <div className="space-y-3">
          <FloorPlanGeometryEditor
            key={sourceKey}
            imageUrl={imageUrl}
            geometry={working?.geometry ?? base.geometry}
            busy={saving || saveUnconfirmed}
            repairDisabled={!canRepair}
            repairIssues={editorIssues}
            repairTarget={repairTarget}
            repairBaseline={editorScene}
            onChange={recordGeometry}
            onVerification={(ready) => setVerifiedSource(ready ? sourceKey : undefined)}
            undo={activeHistory?.past.length ? () => restoreGeometry("undo") : undefined}
            redo={activeHistory?.future.length ? () => restoreGeometry("redo") : undefined}
          />
          {hasConflict && (!saveUnconfirmed || conflict) && (
            <p role="alert" className="text-sm text-amber-200">
              The draft or source changed on the server. Your unsaved corrections remain on the original draft.
            </p>
          )}
          {saveUnconfirmed && !conflict && (
            <p className="text-sm text-slate-300">Check the current server revision to resume editing or retry the save.</p>
          )}
          {working && !workingValid && (
            <p role="alert" className="text-sm text-amber-200">
              Correct invalid geometry before saving. {workingScene?.invalidElementIds?.join(", ")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <BmsButton type="button" size="sm" variant="secondary" disabled={!previewAvailable && !model.published}
              onClick={() => setSelectedView(previewAvailable ? "model" : "published")}>Preview in 3D</BmsButton>
            <BmsButton type="button" size="sm" disabled={!canSave || saving}
              onClick={() => void save()}>{saving ? "Working…" : working && isModelReviewed(working.geometry) ? "Save reviewed draft" : "Save corrected draft"}</BmsButton>
            {saveUnconfirmed && !conflict && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving || model.busy}
                onClick={() => void reviewLatest()}>Check save outcome</BmsButton>
            )}
            {hasConflict && (!saveUnconfirmed || conflict) && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving || model.busy}
                onClick={() => {
                  if (newestBase) setSelectedView("latest");
                  else void reviewLatest();
                }}>Inspect latest draft</BmsButton>
            )}
            {working && (
              <BmsButton type="button" size="sm" variant="secondary" disabled={saving} onClick={discard}>
                {newestBase ? "Discard edits and use latest draft" : "Discard corrections"}
              </BmsButton>
            )}
          </div>
          {hasConflict && !saveUnconfirmed && checkedLatest && !newestBase && (
            <p className="text-sm text-slate-300">You can keep editing this local copy or discard it and reload the current model.</p>
          )}
        </div>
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
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-amber-200" aria-label="Model review notes">
            {unsavedEquipment.length > 0 && <li>Unsaved equipment placements: {unsavedEquipment.map((item) => item.itemName).join(", ")}.</li>}
            {displayedEquipment?.placements.some((item) => isAlignedPlacement(item, alignmentRevision) &&
              (item.widthMeters == null || item.heightMeters == null || item.depthMeters == null)) && <li>Equipment without custom dimensions uses subtype estimates.</li>}
            {!!staleWallEquipment?.length && <li>Stale wall references: {staleWallEquipment.map((item) => item.itemName).join(", ")}.</li>}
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
          <GeometryDiagnostics issues={visibleIssues} onLocate={canRepair ? openRepairs : undefined}
            onRepair={canRepair ? () => openRepairs() : undefined} />
          {repairNotice && <p role="status" className="text-sm text-amber-200">{repairNotice}</p>}
          <ViewerBoundary onReturnToPlan={() => setSelectedView(working ? "editor" : "plan")}>
            <Suspense fallback={<p role="status" className="p-4 text-slate-300">Loading 3D viewer…</p>}>
              <BuildingModelViewer scene={scene} equipment={displayedEquipment}
                editing={editing} published={model.published}
                onReturnToPlan={() => setSelectedView(working ? "editor" : "plan")} />
            </Suspense>
          </ViewerBoundary>
        </div>
      )}
    </div>
  );
}
