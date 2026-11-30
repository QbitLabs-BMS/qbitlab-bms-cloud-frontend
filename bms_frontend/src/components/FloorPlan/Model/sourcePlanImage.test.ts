import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pointInSourceImage, verifiedSourceRaster } from "./sourcePlanImage";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yOuEAAAAASUVORK5CYII=";
const sha = (encoded: string) => createHash("sha256").update(Buffer.from(encoded, "base64")).digest("hex");
function wrapper(raster = `data:image/png;base64,${png}`) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid meet">
    <image href="${raster}" x="0" y="0" width="1000" height="1000"/>
  </svg>`;
}

function readBlob(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = reject;
    reader.readAsArrayBuffer(blob);
  });
}

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => vi.unstubAllGlobals());

it("extracts only the expected protected wrapper PNG and verifies the original bytes", async () => {
  const raster = await verifiedSourceRaster(wrapper(), sha(png));
  expect(raster.type).toBe("image/png");
  expect(Buffer.from(await readBlob(raster)).toString("base64")).toBe(png);
  await expect(verifiedSourceRaster(wrapper(), "b".repeat(64))).rejects.toThrow(/does not match this draft/);
});

it("rejects active markup, external URLs and non-raster bytes", async () => {
  for (const markup of [
    wrapper().replace("</svg>", "<script>alert(1)</script></svg>"),
    wrapper().replace("<image ", '<image onload="alert(1)" '),
    wrapper("https://example.test/plan.png"),
    wrapper(`data:image/svg+xml;base64,${png}`),
    wrapper(`data:image/png;base64,${btoa("<svg/>")}`),
  ]) {
    await expect(verifiedSourceRaster(markup, sha(png))).rejects.toThrow();
  }
});

it("hashes the original JPEG bytes before removing EXIF orientation metadata from the display copy", async () => {
  const jpeg = [255, 216, 255, 225, 0, 8, 69, 120, 105, 102, 0, 0, 255, 217];
  const encoded = Buffer.from(jpeg).toString("base64");
  const blob = await verifiedSourceRaster(wrapper(`data:image/jpeg;base64,${encoded}`), sha(encoded));
  expect(blob.type).toBe("image/jpeg");
  expect([...await readBlob(blob)]).toEqual([255, 216, 255, 217]);
});

it("maps desktop and narrow display coordinates to the same source pixel", () => {
  expect(pointInSourceImage(350, 210, { left: 100, top: 60, width: 1000, height: 600 }, 500, 300))
    .toEqual([125, 75]);
  expect(pointInSourceImage(90, 95, { left: 15, top: 50, width: 300, height: 180 }, 500, 300))
    .toEqual([125, 75]);
  expect(pointInSourceImage(14, 95, { left: 15, top: 50, width: 300, height: 180 }, 500, 300)).toBeNull();
});
