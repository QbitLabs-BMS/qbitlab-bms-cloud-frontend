import { useEffect, useState, type FormEvent } from "react";
import { buildingError } from "@/api/buildings";
import { inspectRaster } from "./Model/sourcePlanImage";

export const uploadLimits = { bytes: 30 * 1024 * 1024, side: 10_000, pixels: 40_000_000 };
export const recognitionLimits = { bytes: 20_000_000, side: 5_000, pixels: 12_000_000 };

type Quality = { failures: string[]; warnings: string[]; width?: number; height?: number; display?: Blob };

function outsideDimensions(width: number, height: number, limits: typeof uploadLimits) {
  return width < 1 || height < 1 || Math.max(width, height) > limits.side || width * height > limits.pixels;
}

function readabilityWarnings(image: ImageBitmap) {
  const canvas = document.createElement("canvas");
  const ratio = Math.min(1, 320 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * ratio));
  canvas.height = Math.max(1, Math.round(image.height * ratio));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const luminance = new Float32Array(data.length / 4);
  let min = 255;
  let max = 0;
  let gradients = 0;
  let sharp = 0;
  for (let index = 0; index < luminance.length; index++) {
    const pixel = index * 4;
    const value = 0.2126 * data[pixel] + 0.7152 * data[pixel + 1] + 0.0722 * data[pixel + 2];
    luminance[index] = value;
    min = Math.min(min, value);
    max = Math.max(max, value);
    const horizontal = index % canvas.width > 0 ? Math.abs(value - luminance[index - 1]) : 0;
    const vertical = index >= canvas.width ? Math.abs(value - luminance[index - canvas.width]) : 0;
    const edge = Math.max(horizontal, vertical);
    if (edge >= 6) gradients++;
    if (edge >= 30) sharp++;
  }
  const warnings: string[] = [];
  if (max - min < 80) warnings.push("Low contrast. Export with dark lines on a light background and remove shadows.");
  if (gradients === 0 || sharp / gradients < 0.12) warnings.push("Lines may be blurred or faint. Re-scan in focus or export directly from the drawing.");
  return warnings;
}

export async function inspectUpload(file: File, combined: boolean): Promise<Quality> {
  const maxBytes = combined ? recognitionLimits.bytes : uploadLimits.bytes;
  const failed = (message: string): Quality => ({ failures: [message], warnings: [] });
  if (file.size === 0) return failed("The file is empty. Export the drawing again.");
  if (file.size > maxBytes) return failed(`The file exceeds ${maxBytes.toLocaleString()} bytes. Reduce the file size and select it again.`);
  const extension = file.name.match(/\.(png|jpe?g)$/i)?.[1].toLowerCase();
  if (!extension) return failed("Export the drawing as PNG or JPEG and select it again.");
  try {
    const { mime, display, dimensions, hasOrientationMetadata } = inspectRaster(new Uint8Array(await file.arrayBuffer()));
    if (mime !== (extension === "png" ? "image/png" : "image/jpeg")) {
      return failed("The file content and extension disagree. Export a new PNG or JPEG.");
    }
    const sizeError = "The image exceeds 10,000 pixels per side or 40 million pixels total. Resize or split the drawing.";
    if (dimensions && outsideDimensions(dimensions.width, dimensions.height, uploadLimits)) return failed(sizeError);
    const image = await createImageBitmap(display);
    try {
      const { width, height } = image;
      if (outsideDimensions(width, height, uploadLimits)) return failed(sizeError);
      const warnings = readabilityWarnings(image);
      if (Math.min(width, height) < 600) warnings.push("The drawing has low resolution. Export at a higher resolution so walls and dimensions are legible.");
      if (hasOrientationMetadata) warnings.push("The image contains orientation metadata. Check the stored-pixel preview. If it looks rotated or mirrored, rotate or flip it in an editor and re-export.");
      if (!combined && (file.size > recognitionLimits.bytes || outsideDimensions(width, height, recognitionLimits))) {
        warnings.push("This image exceeds recognition limits of 20,000,000 bytes, 5,000 pixels per side or 12 million pixels total. Resize before uploading if you need automatic recognition.");
      }
      if (combined) warnings.push("Confirm each level’s region after upload. Each crop must fit within 5,000 pixels per side and 12 million pixels total.");
      return { failures: [], warnings, width, height, display };
    } finally {
      image.close();
    }
  } catch {
    return failed("The browser could not decode this PNG or JPEG. Re-export the original and select it again.");
  }
}

export const fieldClass = "rounded-lg border border-white/20 bg-slate-950 px-3 py-2 text-sm text-white";
export const actionClass = "rounded-lg border border-cyan-400/40 bg-cyan-500/10 px-3 py-2 text-sm font-medium text-white disabled:opacity-50";

export default function FloorPlanUploadValidation({ onUpload, combined = false }: {
  onUpload: (name: string, file: File) => Promise<string>;
  combined?: boolean;
}) {
  const [name, setName] = useState("");
  const [file, setFile] = useState<File>();
  const [result, setResult] = useState<{ file: File; quality: Quality; preview?: string }>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [classified, setClassified] = useState(false);
  const [hasScaleReference, setHasScaleReference] = useState(false);
  const current = result?.file === file ? result : undefined;
  const quality = current?.quality;

  useEffect(() => {
    if (!file) return;
    let active = true;
    let preview: string | undefined;
    void inspectUpload(file, combined).then(quality => {
      if (!active) return;
      if (quality.display) preview = URL.createObjectURL(quality.display);
      setResult({ file, quality, preview });
    });
    return () => {
      active = false;
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [file, combined]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !quality || quality.failures.length || !classified || !name.trim() || busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setFeedback(undefined);
    try {
      const text = await onUpload(name.trim(), file);
      setFeedback({ text, error: false });
      setFile(undefined);
      setName("");
      setClassified(false);
      setHasScaleReference(false);
      form.reset();
    } catch (error) {
      setFeedback({ text: buildingError(error, "The upload could not be confirmed. Refresh the building or drawing list before retrying."), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={combined ? "Combined drawing upload" : "Individual floor upload"}>
      <div className="flex flex-wrap gap-3">
        <label className="grid gap-1">{combined ? "Drawing name" : "Floor plan name"}
          <input className={fieldClass} required value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1">PNG or JPEG file
          <input className={fieldClass} type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" required disabled={busy}
            onChange={event => {
              setFile(event.target.files?.[0]);
              setClassified(false);
              setHasScaleReference(false);
              setFeedback(undefined);
            }} />
        </label>
      </div>
      {file && !quality && <p role="status">Checking image…</p>}
      {quality && (
        <div className="grid gap-3 rounded-lg border border-white/15 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {current?.preview && <img className="max-h-64 max-w-full rounded bg-white object-contain" src={current.preview} alt="Upload preview in stored pixel orientation" />}
          <div className="space-y-2">
            <p role="status" className="font-semibold">{quality.failures.length ? "FAIL" : quality.warnings.length || !hasScaleReference ? "CONDITIONAL" : "PASS"}
              {quality.width && ` · ${quality.width} × ${quality.height} pixels`}</p>
            {quality.failures.length > 0 && <ul className="list-disc ps-5 text-rose-300">{quality.failures.map(message => <li key={message}>{message}</li>)}</ul>}
            {quality.warnings.length > 0 && <ul className="list-disc ps-5 text-amber-200">{quality.warnings.map(message => <li key={message}>{message}</li>)}</ul>}
            {!quality.failures.length && <>
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={hasScaleReference} disabled={busy} onChange={event => setHasScaleReference(event.target.checked)} />
                A known measurement is available for calibration.
              </label>
              <p className={hasScaleReference ? "text-slate-300" : "text-amber-200"}>{hasScaleReference
                ? "Use the known measurement to calibrate the scale in the floor editor."
                : "No scale reference indicated. Scale will be estimated until you calibrate it with a known measurement."}</p>
              <p className="text-slate-300">Input checks do not guarantee wall recognition. Review the generated geometry before publishing.</p>
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={classified} disabled={busy} onChange={event => setClassified(event.target.checked)} />
                {combined ? "This is a combined drawing. I will select and confirm each floor region." :
                  "This image contains one floor. Use Combined drawing if it contains multiple levels."}
              </label>
            </>}
          </div>
        </div>
      )}
      <button type="submit" className={actionClass} disabled={busy || !name.trim() || !quality || !!quality.failures.length || !classified}>
        {busy ? "Uploading…" : combined ? "Upload combined drawing" : "Upload floor plan"}
      </button>
      {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    </form>
  );
}

export const drawingFileAccept = ".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf";

export function drawingFilesIssue(files: File[]) {
  if (files.length < 1 || files.length > 20) return "Select between 1 and 20 drawings.";
  if (files.some(file => !/\.(png|jpe?g|pdf)$/i.test(file.name) || file.size === 0)) {
    return "Choose non-empty PNG, JPEG or PDF drawings.";
  }
  if (files.reduce((bytes, file) => bytes + file.size, 0) > 200_000_000) {
    return "Select at most 200 MB of drawings per upload.";
  }
}
