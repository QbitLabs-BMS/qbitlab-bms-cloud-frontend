import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const baseline = process.argv.includes("--baseline");
const output = resolve(process.env.RENDERING_AUDIT_OUTPUT ?? "/tmp/qbitlabs-rendering-audit");
await mkdir(output, { recursive: true });
const cacheDir = await mkdtemp(resolve(tmpdir(), "qbitlabs-rendering-vite-"));
const server = await createServer({
  configFile: false,
  cacheDir,
  optimizeDeps: { entries: ["scripts/rendering-audit-fixture.tsx"], exclude: ["three/src/extras/Earcut.js"] },
  plugins: [(await import("@vitejs/plugin-react")).default(), (await import("@tailwindcss/vite")).default(), {
    name: "rendering-audit",
    configureServer({ middlewares }) {
      middlewares.use("/audit", async (req, res) => {
        const html = await server.transformIndexHtml(req.url, '<!doctype html><html><body><div id="root"></div><script type="module" src="/scripts/rendering-audit-fixture.tsx"></script></body></html>');
        res.setHeader("Content-Type", "text/html");
        res.end(html);
      });
    },
  }],
  resolve: { alias: { "@": resolve("src") } },
  define: { global: "window" },
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
});

let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1320, height: 920 }, deviceScaleFactor: 1 });
  const errors = [];
  const networkWrites = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) console.error(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on("request", (request) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) networkWrites.push(request.method());
  });
  const origin = `http://127.0.0.1:${address.port}`;
  await page.route("**/*", (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const button = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.locator("main canvas");
  async function open(query = "", view = "Published 3D model") {
    await page.goto(origin + "/audit" + query);
    await button(view).click();
  }
  async function frame() {
    await canvas.waitFor();
    if (baseline) {
      await page.waitForTimeout(450);
      return;
    }
    await page.waitForFunction(() => window.auditReadScene()?.drawCalls > 0);
    return page.evaluate(() => window.auditReadScene());
  }
  async function capture(name) {
    return canvas.screenshot({ path: resolve(output, `${baseline ? "before" : "after"}-${name}.png`) });
  }
  async function writesNone() {
    assert.deepEqual(await page.evaluate(() => window.auditWrites), []);
    assert.deepEqual(networkWrites, []);
  }
  function fitted(state) {
    assert.ok(state.buildingCorners.every((corner) => corner.every((value) => Math.abs(value) <= 1)));
  }
  function sameVector(actual, expected) {
    actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-7,
      `Expected ${actual} to match ${expected}`));
  }
  const notes = {};
  let adminImage;
  for (const [name, query] of [["calibrated", ""], ["uncalibrated", "?uncalibrated"]]) {
    await open(query);
    const state = await frame();
    const image = await capture(`${name}-isometric`);
    if (name === "calibrated") adminImage = image;
    if (!baseline) {
      fitted(state);
      assert.deepEqual(state.probes, { door: 0, doorLintel: 1, corner: 1, tee: 1, cross: 1, floor: 1 });
      assert.equal(state.models.length, 7);
      for (const { subtype, size, expected, elevation } of state.models) {
        size.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-5, `${subtype} dimensions`));
        assert.ok(Math.abs(elevation - ({ WALL_MOUNTED_AC: 2.1, CEILING_CASSETTE: 2.95 }[subtype] ?? 0)) < 1e-5);
      }
      notes[name] = { renderer: state.renderer, probes: state.probes, fittedSubtypes: state.models.map(({ subtype }) => subtype) };
    }
    await button("Top-down").click();
    await frame();
    await capture(`${name}-top`);
    await writesNone();
  }

  if (!baseline) {
    await open("?user", "3D Model");
    await frame();
    assert.deepEqual(await capture("buildings-user"), adminImage, "both audiences render identical pixels");

    await open("?bad-draft");
    await page.getByText(/draft could not be decoded/).waitFor();
    await frame();

    await open("?invalid");
    await page.getByText("Invalid geometry: invalid-room.").waitFor();
    fitted(await frame());
    assert.ok(await button("Publish model").isDisabled());

    await open();
    const initial = await frame();
    const originalCanvas = await canvas.elementHandle();
    await button("3D Draft").click();
    await frame();
    await button("Published 3D model").click();
    await frame();
    assert.ok(await originalCanvas.evaluate((element) => element === document.querySelector("main canvas")));
    await button("Transparent walls").click();
    await frame();
    const transparentImage = await capture("transparent");
    const [opaque, transparent] = await page.evaluate(async (data) => Promise.all(data.map(async (base64) => {
      const image = new Image();
      image.src = "data:image/png;base64," + base64;
      await image.decode();
      const sample = document.createElement("canvas");
      sample.width = sample.height = 1;
      const context = sample.getContext("2d");
      context.drawImage(image, -Math.round(image.width * 0.505), -Math.round(image.height * 0.743));
      return context.getImageData(0, 0, 1, 1).data[0];
    })), [adminImage, transparentImage].map((png) => png.toString("base64")));
    assert.ok(opaque - transparent > 20, `The foreground wall should be visibly translucent (${opaque} → ${transparent})`);
    await button("Transparent walls").click();
    const rect = await canvas.boundingBox();
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2 + 180, rect.y + rect.height / 2 - 60, { steps: 7 });
    await page.mouse.up();
    const orbit = await frame();
    assert.notDeepEqual(orbit.camera, initial.camera);
    await page.setViewportSize({ width: 910, height: 840 });
    sameVector((await frame()).camera, orbit.camera);
    await button("Full screen").click();
    await button("Exit full screen").waitFor();
    sameVector((await frame()).camera, orbit.camera);
    sameVector((await frame()).target, orbit.target);
    await button("Exit full screen").click();
    await page.setViewportSize({ width: 1320, height: 920 });
    await button("Reset camera").click();
    const reset = await frame();
    fitted(reset);
    sameVector(reset.camera, initial.camera);

    await page.getByLabel("Select equipment").selectOption("1");
    await page.getByLabel("Width (m)").fill("1.05");
    assert.ok(await button("Save").isEnabled());
    await page.getByLabel("Mounting", { exact: true }).selectOption("WALL");
    await frame();
    const [x, y] = await page.evaluate(() => window.auditProject(300 * 0.022, 2.23, 547 * 0.022));
    await page.mouse.click(x, y);
    await page.getByText("Wall south-a", { exact: true }).waitFor();
    await page.getByLabel("Width (m)").fill("100");
    await page.getByText(/equipment must fit on an exposed wall face/).waitFor();
    assert.equal(await page.getByLabel("Width (m)").inputValue(), "1.05");
    await capture("wall-mount");
    await button("Discard").click();
    await button("Close equipment editor").click();

    await button("Edit geometry").click();
    const height = page.getByLabel("Global wall height (m)");
    await height.fill("3.5");
    assert.ok(await button("Save corrected draft").isEnabled());
    await button("Undo").click();
    assert.equal(await height.inputValue(), "3.15");
    await button("Redo").click();
    assert.equal(await height.inputValue(), "3.5");
    page.once("dialog", (dialog) => dialog.accept());
    await button("Discard corrections").click();

    await button("2D Plan").click();
    await page.getByText(/Drag equipment from the sidebar/).waitFor();
    const plan = page.getByAltText("Original floor plan");
    const image = await plan.boundingBox();
    const dataTransfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.setData(window.auditDropType, JSON.stringify(["audit", "0"]));
      return data;
    });
    await plan.dispatchEvent("drop", { dataTransfer, clientX: image.x + image.width / 2, clientY: image.y + image.height / 2 });
    await page.getByRole("button", { name: "Save", exact: true }).first().waitFor();

    for (let cycle = 0; cycle < 3; cycle++) {
      await button("Published 3D model").click();
      await frame();
      await button("3D Draft").click();
      await frame();
      await button("2D Plan").click();
      await canvas.waitFor({ state: "detached" });
    }
    await button("Published 3D model").click();
    await frame();
    await page.waitForFunction(() => window.auditReadScene()?.canvasCount === 1);
    const lostCanvas = await canvas.elementHandle();
    await canvas.evaluate((element) => {
      const extension = element.getContext("webgl2").getExtension("WEBGL_lose_context");
      if (!extension) throw Error("WEBGL_lose_context is unavailable");
      extension.loseContext();
    });
    await page.getByText("The 3D graphics connection was lost.").waitFor();
    await page.screenshot({ path: resolve(output, "after-context-loss.png") });
    await canvas.waitFor({ state: "detached" });
    await button("Retry 3D").click();
    fitted(await frame());
    assert.ok(await lostCanvas.evaluate((element) => element !== document.querySelector("main canvas")));
    await capture("context-recovered");

    await page.evaluate(() => window.auditFailDrawing());
    await page.getByText("The 3D scene could not be rendered.").waitFor();
    await button("Return to 2D plan").click();
    await page.getByText("Fixture 2D plan").waitFor();
    await writesNone();

    await page.evaluate(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === "webgl2") return null;
        return getContext.call(this, type, ...args);
      };
    });
    await button("Published 3D model").click();
    await page.getByText("3D graphics could not initialize on this device.").waitFor();
    await button("Retry 3D").click();
    await page.getByText("3D graphics could not initialize on this device.").waitFor();
    await button("Return to 2D plan").click();
    await page.getByText("Fixture 2D plan").waitFor();
    await writesNone();

    assert.deepEqual(errors, []);
    notes.validation = ["audience pixel parity", "draft fallback", "invalid geometry isolation", "camera navigation",
      "resize/fullscreen", "transparency", "wall picking and resize clearance", "geometry editing and undo/redo",
      "2D equipment drop", "canvas reuse and cleanup", "context loss/retry", "draw exception/fallback",
      "initialization failure/retry", "zero writes"];
    await writeFile(resolve(output, "results.json"), JSON.stringify(notes, null, 2) + "\n");
  }
  console.log(output);
} catch (error) {
  if (browser) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    const page = pages.at(-1);
    if (page) {
      console.error(await page.locator("body").innerText().catch(() => ""));
      await page.screenshot({ path: resolve(output, "failure.png"), timeout: 2000 }).catch(() => undefined);
    }
  }
  throw error;
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
}
