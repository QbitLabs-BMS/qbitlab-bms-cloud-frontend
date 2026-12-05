import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useRef, useState,
  type Dispatch, type MouseEvent, type PointerEvent, type ReactNode, type Ref, type SetStateAction,
} from "react";
import type { GeometryDocument } from "./geometry";
import { verifiedSourceRaster } from "./sourcePlanImage";

export type PlanView = { zoom: number; center: readonly [number, number] };
export const FITTED_PLAN_VIEW: PlanView = { zoom: 1, center: [0.5, 0.5] };
export const MAX_PLAN_ZOOM = 6;

// Keeping the viewport centre on the raster lets every corner reach the middle
// of the viewport, with part of the plan always visible.
function boundedCenter(x: number, y: number): PlanView["center"] {
  return [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))];
}

function readSourceImage(imageUrl: string, sha256: string, signal: AbortSignal) {
  return fetch(imageUrl, { signal }).then(async (response) => {
    if (!response.ok) throw new Error("Could not read the protected floor plan image.");
    return verifiedSourceRaster(await (await response.blob()).text(), sha256);
  });
}

export default function RegisteredPlan({ resolvedImageUrl, imageLoadError, source, verifiedRaster, viewportLabel = "Plan viewport", onReady, children, imageRef, onPick, fallback, viewport, fillViewport = false }: {
  resolvedImageUrl: string | null;
  imageLoadError: string | null;
  source: Pick<GeometryDocument["source"], "width" | "height" | "sha256">;
  verifiedRaster?: Blob;
  viewportLabel?: string;
  fillViewport?: boolean;
  onReady?: (ready: boolean) => void;
  children: ReactNode | ((ready: boolean) => ReactNode);
  fallback?: ReactNode;
  imageRef?: Ref<HTMLImageElement>;
  onPick?: (event: MouseEvent<HTMLImageElement>) => void;
  viewport?: {
    view: PlanView;
    opacity: number;
    panning: boolean;
    canNavigate: () => boolean;
    onViewChange: Dispatch<SetStateAction<PlanView>>;
    resetNavigationRef?: Ref<() => void>;
  };
}) {
  const [result, setResult] = useState<{ wrapperUrl: string | null; raster?: Blob; sha256: string; url?: string; error?: string }>();
  const image = result?.wrapperUrl === resolvedImageUrl && result?.raster === verifiedRaster && result?.sha256 === source.sha256 ? result : undefined;
  const [verifiedUrl, setVerifiedUrl] = useState<string>();
  const [dimensionError, setDimensionError] = useState(false);
  const plan = useRef<HTMLDivElement>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const pointerOver = useRef(false);
  const space = useRef(false);
  const suppressClick = useRef(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [grabbing, setGrabbing] = useState(false);
  const pan = useRef<{ pointer: number; x: number; y: number; width: number; height: number; view: PlanView } | null>(null);
  const ready = !!image?.url && image.url === verifiedUrl;
  const navigationReady = ready && !!viewport;
  const grab = navigationReady && (viewport.panning || spaceHeld || grabbing);

  const resetNavigation = useCallback((element = plan.current) => {
    const gesture = pan.current;
    pan.current = null;
    space.current = false;
    suppressClick.current = false;
    setSpaceHeld(false);
    setGrabbing(false);
    if (gesture && element?.hasPointerCapture(gesture.pointer)) element.releasePointerCapture(gesture.pointer);
  }, []);
  useImperativeHandle(viewport?.resetNavigationRef, () => resetNavigation, [resetNavigation]);

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (pan.current) return;
    suppressClick.current = false;
    const panButton = event.button === 1 || event.button === 0 && (viewport?.panning || space.current);
    if (!navigationReady || !panButton || !viewport.canNavigate()) return;
    const rect = (drawing.current ?? event.currentTarget).getBoundingClientRect();
    const width = rect.width / viewport.view.zoom, height = rect.height / viewport.view.zoom;
    if (!width || !height) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick.current = true;
    pan.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, width, height, view: viewport.view };
    event.currentTarget.setPointerCapture(event.pointerId);
    setGrabbing(true);
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const gesture = pan.current;
    if (!viewport || gesture?.pointer !== event.pointerId) return;
    event.stopPropagation();
    const { zoom, center } = gesture.view;
    viewport.onViewChange({ zoom, center: boundedCenter(
      center[0] - (event.clientX - gesture.x) / gesture.width / zoom,
      center[1] - (event.clientY - gesture.y) / gesture.height / zoom,
    ) });
  }

  function finishPan(event: PointerEvent<HTMLDivElement>) {
    if (pan.current?.pointer !== event.pointerId) return;
    event.stopPropagation();
    pan.current = null;
    setGrabbing(false);
  }

  function ignorePanClick(event: MouseEvent<HTMLDivElement>) {
    if (!suppressClick.current && event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick.current = false;
  }

  const zoomAtPointer = useEffectEvent((event: WheelEvent, element: HTMLDivElement) => {
    if (!viewport || event.deltaY === 0) return;
    event.preventDefault();
    if (pan.current || !viewport.canNavigate()) return;
    const bounds = element.getBoundingClientRect();
    const rect = (drawing.current ?? element).getBoundingClientRect();
    const width = rect.width / viewport.view.zoom, height = rect.height / viewport.view.zoom;
    if (!width || !height) return;
    const x = (event.clientX - bounds.left - bounds.width / 2) / width;
    const y = (event.clientY - bounds.top - bounds.height / 2) / height;
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
    viewport.onViewChange((view) => {
      const zoom = Math.max(1, Math.min(MAX_PLAN_ZOOM, view.zoom * Math.exp(-pixels * 0.002)));
      if (zoom === view.zoom) return view;
      const shift = 1 / view.zoom - 1 / zoom;
      return { zoom, center: boundedCenter(view.center[0] + x * shift, view.center[1] + y * shift) };
    });
  });

  useEffect(() => {
    const element = plan.current;
    if (!navigationReady || !element) return;
    const wheel = (event: WheelEvent) => zoomAtPointer(event, element);
    function holdSpace(event: KeyboardEvent) {
      if (event.code !== "Space" || event.altKey || event.ctrlKey || event.metaKey ||
          (event.repeat && !space.current) ||
          (!pointerOver.current && document.activeElement !== element)) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select"))) return;
      event.preventDefault();
      space.current = true;
      setSpaceHeld(true);
    }
    function releaseSpace(event: KeyboardEvent) {
      if (event.code !== "Space") return;
      if (space.current) event.preventDefault();
      space.current = false;
      setSpaceHeld(false);
    }
    const reset = () => resetNavigation(element);
    function resetWhenHidden() {
      if (document.visibilityState === "hidden") reset();
    }

    element.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("keydown", holdSpace);
    window.addEventListener("keyup", releaseSpace);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", resetWhenHidden);
    return () => {
      element.removeEventListener("wheel", wheel);
      window.removeEventListener("keydown", holdSpace);
      window.removeEventListener("keyup", releaseSpace);
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", resetWhenHidden);
      pointerOver.current = false;
      reset();
    };
  }, [navigationReady, resetNavigation]);

  useEffect(() => {
    if (!resolvedImageUrl && !verifiedRaster) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const raster = verifiedRaster ? Promise.resolve(verifiedRaster) : readSourceImage(resolvedImageUrl!, source.sha256, controller.signal);
    void raster.then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setDimensionError(false);
      setResult({ wrapperUrl: resolvedImageUrl, raster: verifiedRaster, sha256: source.sha256, url: objectUrl });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setResult({
          wrapperUrl: resolvedImageUrl,
          raster: verifiedRaster,
          sha256: source.sha256,
          error: error instanceof Error ? error.message : "Could not verify the source image.",
        });
      }
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [resolvedImageUrl, source.sha256, verifiedRaster]);

  const error = imageLoadError || image?.error || (dimensionError && "Image dimensions do not match this draft.");
  const imageMarkup = !error && image?.url && (
    <>
      <img
        ref={imageRef}
        src={image?.url}
        alt="Original floor plan"
        className="block w-full select-none"
        width={source.width}
        height={source.height}
        draggable={false}
        style={viewport ? { opacity: viewport.opacity } : undefined}
        onClick={ready ? onPick : undefined}
        onLoad={({ currentTarget }) => {
          const matched = currentTarget.naturalWidth === source.width && currentTarget.naturalHeight === source.height;
          setDimensionError(!matched);
          setVerifiedUrl(matched ? image?.url : undefined);
          onReady?.(matched);
        }}
        onError={() => {
          setDimensionError(true);
          setVerifiedUrl(undefined);
          onReady?.(false);
        }}
      />
      {typeof children === "function" ? children(ready) : children}
    </>
  );
  return (
    <div className={`min-w-0 rounded-xl border border-white/15 bg-slate-950 p-2 ${fillViewport
      ? "flex min-h-0 flex-col overflow-hidden" : "self-start"}`}>
      {error && <><p role="alert" className="p-2 text-sm text-amber-200">{error}</p>{fallback}</>}
      {!error && !image?.url && <p role="status" className="p-2 text-sm text-slate-300">Verifying original floor plan image…</p>}
      {!error && image?.url && (
        <div
          ref={viewport ? plan : undefined}
          className={`relative mx-auto ${fillViewport ? "grid min-h-0 w-full flex-1 place-items-center [container-type:size]" : ""} ${viewport ? "touch-none overflow-hidden" : ""} ${grab ? grabbing ? "cursor-grabbing" : "cursor-grab" : ""}`}
          style={fillViewport ? undefined : { width: `min(100%, calc(70dvh * ${source.width / source.height}))` }}
          aria-label={viewport ? viewportLabel : undefined}
          tabIndex={viewport ? 0 : undefined}
          onPointerEnter={viewport ? () => { pointerOver.current = true; } : undefined}
          onPointerLeave={viewport ? () => { pointerOver.current = false; } : undefined}
          onPointerDownCapture={viewport ? startPan : undefined}
          onPointerMoveCapture={viewport ? movePan : undefined}
          onPointerUpCapture={viewport ? finishPan : undefined}
          onPointerCancelCapture={viewport ? finishPan : undefined}
          onLostPointerCapture={viewport ? finishPan : undefined}
          onClickCapture={viewport ? ignorePanClick : undefined}
          onAuxClickCapture={viewport ? ignorePanClick : undefined}
        >
          {viewport ? (
            <div ref={drawing} className="relative" style={{
              width: fillViewport ? `min(100cqw, calc(100cqh * ${source.width / source.height}))` : undefined,
              transform: `translate(${(0.5 - viewport.view.center[0]) * viewport.view.zoom * 100}%, ${(0.5 - viewport.view.center[1]) * viewport.view.zoom * 100}%) scale(${viewport.view.zoom})`,
              pointerEvents: grab ? "none" : undefined,
            }}>{imageMarkup}</div>
          ) : imageMarkup}
        </div>
      )}
    </div>
  );
}
