import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import type { GeometryDocument } from "./geometry";
import { verifiedSourceRaster } from "./sourcePlanImage";

function readSourceImage(imageUrl: string, sha256: string, signal: AbortSignal) {
  return fetch(imageUrl, { signal }).then(async (response) => {
    if (!response.ok) throw new Error("Could not read the protected floor plan image.");
    return verifiedSourceRaster(await (await response.blob()).text(), sha256);
  });
}

export default function RegisteredPlan({ resolvedImageUrl, imageLoadError, source, onReady, children, imageRef, onPick, fallback, viewport }: {
  resolvedImageUrl: string | null;
  imageLoadError: string | null;
  source: GeometryDocument["source"];
  onReady?: (ready: boolean) => void;
  children: ReactNode | ((ready: boolean) => ReactNode);
  fallback?: ReactNode;
  imageRef?: Ref<HTMLImageElement>;
  onPick?: (event: MouseEvent<HTMLImageElement>) => void;
  viewport?: {
    zoom: number;
    offset: [number, number];
    opacity: number;
    panning: boolean;
    onPan: (offset: [number, number]) => void;
  };
}) {
  const [result, setResult] = useState<{ wrapperUrl: string; sha256: string; url?: string; error?: string }>();
  const image = result?.wrapperUrl === resolvedImageUrl && result.sha256 === source.sha256 ? result : undefined;
  const [verifiedUrl, setVerifiedUrl] = useState<string>();
  const [dimensionError, setDimensionError] = useState(false);
  const pan = useRef<{ pointer: number; x: number; y: number; offset: [number, number] } | null>(null);

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (!viewport?.panning || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    pan.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, offset: viewport.offset };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const gesture = pan.current;
    if (!viewport || gesture?.pointer !== event.pointerId) return;
    const maxX = event.currentTarget.clientWidth * (viewport.zoom - 1) / 2;
    const maxY = event.currentTarget.clientHeight * (viewport.zoom - 1) / 2;
    viewport.onPan([
      Math.max(-maxX, Math.min(maxX, gesture.offset[0] + event.clientX - gesture.x)),
      Math.max(-maxY, Math.min(maxY, gesture.offset[1] + event.clientY - gesture.y)),
    ]);
  }

  useEffect(() => {
    if (!resolvedImageUrl) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void readSourceImage(resolvedImageUrl, source.sha256, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setDimensionError(false);
      setResult({ wrapperUrl: resolvedImageUrl, sha256: source.sha256, url: objectUrl });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setResult({
          wrapperUrl: resolvedImageUrl,
          sha256: source.sha256,
          error: error instanceof Error ? error.message : "Could not verify the source image.",
        });
      }
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [resolvedImageUrl, source.sha256]);

  const ready = !!image?.url && image.url === verifiedUrl;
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
    <div className="min-w-0 self-start rounded-xl border border-white/15 bg-slate-950 p-2">
      {error && <><p role="alert" className="p-2 text-sm text-amber-200">{error}</p>{fallback}</>}
      {!error && !image?.url && <p role="status" className="p-2 text-sm text-slate-300">Verifying original floor plan image…</p>}
      {!error && image?.url && (
        <div className={`relative mx-auto ${viewport ? "touch-none overflow-hidden" : ""} ${viewport?.panning ? "cursor-grab active:cursor-grabbing" : ""}`}
          style={{ width: `min(100%, calc(70dvh * ${source.width / source.height}))` }}
          aria-label={viewport ? "Plan viewport" : undefined}
          onPointerDownCapture={viewport ? startPan : undefined} onPointerMove={viewport ? movePan : undefined}
          onLostPointerCapture={viewport ? () => { pan.current = null; } : undefined}>
          {viewport ? (
            <div className="relative" style={{
              transform: `translate(${viewport.offset[0]}px, ${viewport.offset[1]}px) scale(${viewport.zoom})`,
              pointerEvents: viewport.panning ? "none" : undefined,
            }}>{imageMarkup}</div>
          ) : imageMarkup}
        </div>
      )}
    </div>
  );
}
