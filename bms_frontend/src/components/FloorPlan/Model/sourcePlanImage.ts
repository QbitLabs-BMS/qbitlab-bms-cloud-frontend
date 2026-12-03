import type { SourcePoint } from "./geometry";

const SVG_NS = "http://www.w3.org/2000/svg";
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const EXIF_SIGNATURE = [69, 120, 105, 102, 0, 0];

function hasBytes(bytes: Uint8Array, offset: number, signature: number[]) {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function readEmbeddedRaster(wrapper: string) {
  const document = new DOMParser().parseFromString(wrapper, "image/svg+xml");
  const svg = document.documentElement;
  const image = svg.firstElementChild;
  if (document.doctype || svg.localName !== "svg" || svg.namespaceURI !== SVG_NS ||
      svg.getAttribute("viewBox") !== "0 0 1000 1000" ||
      svg.getAttribute("preserveAspectRatio") !== "xMidYMid meet" ||
      svg.attributes.length !== 3 || svg.childElementCount !== 1 ||
      image?.localName !== "image" || image.namespaceURI !== SVG_NS || image.childElementCount !== 0 ||
      image.attributes.length !== 5 ||
      image.getAttribute("x") !== "0" || image.getAttribute("y") !== "0" ||
      image.getAttribute("width") !== "1000" || image.getAttribute("height") !== "1000") {
    throw new Error("The floor plan file does not contain the expected source image.");
  }

  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.getAttribute("href") ?? "");
  if (!match) throw new Error("The source image must be an embedded PNG or JPEG.");
  const [, mime, encoded] = match;
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  if (!hasBytes(bytes, 0, mime === "image/png" ? PNG_SIGNATURE : [255, 216, 255])) {
    throw new Error("The embedded source image does not match its declared format.");
  }
  return { bytes, mime };
}

// Recognition uses stored pixel order. Omit EXIF metadata from the display copy so
// the browser cannot rotate or mirror the pixels relative to the source coordinates.
function rasterDisplayParts(bytes: Uint8Array<ArrayBuffer>, mime: string): BlobPart[] {
  const parts: BlobPart[] = [];
  const view = new DataView(bytes.buffer);
  let keptFrom = 0;
  if (mime === "image/png") {
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const end = offset + 12 + view.getUint32(offset);
      if (end > bytes.length) break;
      if (hasBytes(bytes, offset + 4, [101, 88, 73, 102])) {
        parts.push(bytes.subarray(keptFrom, offset));
        keptFrom = end;
      }
      offset = end;
    }
  } else {
    for (let offset = 2; offset + 4 <= bytes.length && bytes[offset] === 255;) {
      let markerIndex = offset + 1;
      while (bytes[markerIndex] === 255) markerIndex++;
      const marker = bytes[markerIndex];
      if (marker === 0xda || marker === 0xd9 || markerIndex + 2 >= bytes.length) break;
      const length = view.getUint16(markerIndex + 1);
      const end = markerIndex + 1 + length;
      if (length < 2 || end > bytes.length) break;
      if (marker === 0xe1 && length >= 8 && hasBytes(bytes, markerIndex + 3, EXIF_SIGNATURE)) {
        parts.push(bytes.subarray(keptFrom, offset));
        keptFrom = end;
      }
      offset = end;
    }
  }
  return [...parts, bytes.subarray(keptFrom)];
}

export async function verifiedSourceRaster(wrapper: string, expectedSha256: string): Promise<Blob> {
  const { bytes, mime } = readEmbeddedRaster(wrapper);
  return verifyRasterBytes(bytes, mime, expectedSha256);
}

async function verifyRasterBytes(bytes: Uint8Array<ArrayBuffer>, mime: string, expectedSha256: string) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("A secure browser context is required to verify the source image.");
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (sha256 !== expectedSha256.toLowerCase()) {
    throw new Error("The original image does not match this draft. Reload the current draft before editing.");
  }
  return new Blob(rasterDisplayParts(bytes, mime), { type: mime });
}

export function rasterType(bytes: Uint8Array) {
  if (hasBytes(bytes, 0, PNG_SIGNATURE)) return "image/png";
  if (hasBytes(bytes, 0, [255, 216, 255])) return "image/jpeg";
  throw new Error("Choose a PNG or JPEG image.");
}

function rasterDimensions(bytes: Uint8Array<ArrayBuffer>, mime: string) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "image/png" && bytes.length >= 24 && data.getUint32(12) === 0x49484452) {
    return { width: data.getUint32(16), height: data.getUint32(20) };
  }
  if (mime !== "image/jpeg") return;
  for (let offset = 2; offset + 4 <= bytes.length && bytes[offset] === 255;) {
    let markerIndex = offset + 1;
    while (bytes[markerIndex] === 255) markerIndex++;
    const marker = bytes[markerIndex];
    if (marker === 0xda || marker === 0xd9 || markerIndex + 2 >= bytes.length) break;
    const length = data.getUint16(markerIndex + 1);
    if (length < 2 || markerIndex + 1 + length > bytes.length) break;
    if (length >= 8 && marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: data.getUint16(markerIndex + 6), height: data.getUint16(markerIndex + 4) };
    }
    offset = markerIndex + 1 + length;
  }
}

export function inspectRaster(bytes: Uint8Array<ArrayBuffer>) {
  const mime = rasterType(bytes);
  const parts = rasterDisplayParts(bytes, mime);
  const display = new Blob(parts, { type: mime });
  return { mime, display, dimensions: rasterDimensions(bytes, mime), hasOrientationMetadata: display.size !== bytes.byteLength };
}

export async function originalSourceRaster(file: Blob, expectedSha256: string) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return verifyRasterBytes(bytes, rasterType(bytes), expectedSha256);
}

export function pointInSourceImage(
  clientX: number,
  clientY: number,
  bounds: Pick<DOMRect, "left" | "top" | "width" | "height">,
  sourceWidth: number,
  sourceHeight: number,
): SourcePoint | null {
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const x = (clientX - bounds.left) / bounds.width;
  const y = (clientY - bounds.top) / bounds.height;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
  return [x * sourceWidth, y * sourceHeight];
}
