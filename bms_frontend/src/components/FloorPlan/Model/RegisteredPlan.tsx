import { useEffect, useState, type MouseEvent, type ReactNode, type Ref } from "react";
import type { GeometryDocument } from "./geometry";
import { verifiedSourceRaster } from "./sourcePlanImage";

function readSourceImage(imageUrl: string, sha256: string, signal: AbortSignal) {
  return fetch(imageUrl, { signal }).then(async (response) => {
    if (!response.ok) throw new Error("Could not read the protected floor plan image.");
    return verifiedSourceRaster(await (await response.blob()).text(), sha256);
  });
}

export default function RegisteredPlan({ resolvedImageUrl, imageLoadError, source, onReady, children, imageRef, onPick, fallback }: {
  resolvedImageUrl: string | null;
  imageLoadError: string | null;
  source: GeometryDocument["source"];
  onReady?: (ready: boolean) => void;
  children: ReactNode | ((ready: boolean) => ReactNode);
  fallback?: ReactNode;
  imageRef?: Ref<HTMLImageElement>;
  onPick?: (event: MouseEvent<HTMLImageElement>) => void;
}) {
  const [result, setResult] = useState<{ wrapperUrl: string; sha256: string; url?: string; error?: string }>();
  const image = result?.wrapperUrl === resolvedImageUrl && result.sha256 === source.sha256 ? result : undefined;
  const [verifiedUrl, setVerifiedUrl] = useState<string>();
  const [dimensionError, setDimensionError] = useState(false);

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
  return (
    <div className="min-w-0 self-start rounded-xl border border-white/15 bg-slate-950 p-2">
      {error && <><p role="alert" className="p-2 text-sm text-amber-200">{error}</p>{fallback}</>}
      {!error && !image?.url && <p role="status" className="p-2 text-sm text-slate-300">Verifying original floor plan image…</p>}
      {!error && image?.url && (
        <div className="relative mx-auto" style={{ width: `min(100%, calc(70dvh * ${source.width / source.height}))` }}>
          <img
            ref={imageRef}
            src={image.url}
            alt="Original floor plan"
            className="block w-full select-none"
            width={source.width}
            height={source.height}
            draggable={false}
            onClick={ready ? onPick : undefined}
            onLoad={({ currentTarget }) => {
              const matched = currentTarget.naturalWidth === source.width && currentTarget.naturalHeight === source.height;
              setDimensionError(!matched);
              setVerifiedUrl(matched ? image.url : undefined);
              onReady?.(matched);
            }}
            onError={() => {
              setDimensionError(true);
              setVerifiedUrl(undefined);
              onReady?.(false);
            }}
          />
          {typeof children === "function" ? children(ready) : children}
        </div>
      )}
    </div>
  );
}
