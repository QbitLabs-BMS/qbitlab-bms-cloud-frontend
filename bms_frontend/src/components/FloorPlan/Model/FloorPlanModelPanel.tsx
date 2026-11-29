import { Box, Map } from "lucide-react";
import { Component, lazy, Suspense, useState, type ReactNode } from "react";

import { floorPlanModelApi, type FloorPlanModelScope } from "@/api/floorPlanModel";
import { BmsButton, BmsCard } from "@/components/UI";
import { PROVISIONAL_OPENING_HEIGHTS } from "./geometry";
import { useFloorPlanModel, type FloorPlanModelReader, type ModelAudience } from "./useFloorPlanModel";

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

function ScopedModelPanel({ scope, audience, reader = floorPlanModelApi, children }: Props) {
  const [selectedView, setSelectedView] = useState<"plan" | "model" | null>(null);
  const model = useFloorPlanModel(scope, audience, reader);
  const scene = model.scene;
  const showModel = !!scene && (selectedView === "model" || (selectedView === null && model.autoPreview));

  return (
    <div className="space-y-4">
      <BmsCard variant="section" className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2" aria-label="Floor plan views">
          <BmsButton
            type="button"
            size="sm"
            variant={!showModel ? "primary" : "secondary"}
            aria-pressed={!showModel}
            onClick={() => setSelectedView("plan")}
          >
            <Map size={16} aria-hidden /> 2D Plan
          </BmsButton>
          <BmsButton
            type="button"
            size="sm"
            variant={showModel ? "primary" : "secondary"}
            aria-pressed={!!showModel}
            disabled={!scene}
            onClick={() => setSelectedView("model")}
          >
            <Box size={16} aria-hidden /> {audience === "admin" ? "3D Draft" : "3D Model"}
          </BmsButton>
          {audience === "admin" && model.status?.canGenerate && (
            <BmsButton type="button" size="sm" disabled={model.busy} onClick={() => {
              setSelectedView(null);
              model.generate();
            }}>
              {model.status.state === "NOT_REQUESTED" ? "Generate 3D Model" : "Retry 3D Generation"}
            </BmsButton>
          )}
          {model.canCheckAgain && (
            <BmsButton type="button" size="sm" variant="secondary" onClick={model.checkAgain}>Check again</BmsButton>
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
        </div>
      </BmsCard>

      <div hidden={!!showModel} className={showModel ? "hidden" : "space-y-6"}>
        {children}
      </div>
      {showModel && scene && (
        <div className="space-y-2">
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
          <ViewerBoundary onReturnToPlan={() => setSelectedView("plan")}>
            <Suspense fallback={<p role="status" className="p-4 text-slate-300">Loading 3D viewer…</p>}>
              <BuildingModelViewer scene={scene} onReturnToPlan={() => setSelectedView("plan")} />
            </Suspense>
          </ViewerBoundary>
        </div>
      )}
    </div>
  );
}
